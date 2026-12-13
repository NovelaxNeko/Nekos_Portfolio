/**
 * Password and second factor are separate. A successful password check creates
 * a five-minute signed, httpOnly pre-auth cookie. It is bound to the client IP
 * and user agent and cannot become a session before 2FA succeeds.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import { audit } from '../db.js';
import { devSkip2fa, env } from '../env.js';
import {
    createSession,
    destroySession,
    enrollSecondFactor,
    getAdminById,
    verifyPrimaryCredentials,
    verifySecondFactor,
} from '../lib/auth.js';
import { generateTotpSecret, keyedHash, randomToken, safeEqual, totpUri } from '../lib/crypto.js';
import {
    clearPreAuthCookie,
    clearSessionCookie,
    clientIpHash,
    fail,
    rawPreAuthToken,
    rawSessionToken,
    readSession,
    requireAdmin,
    setPreAuthCookie,
    setSessionCookie,
} from '../lib/http.js';

const PRE_AUTH_TTL_MS = 5 * 60_000;
const MAX_PRE_AUTH_CHALLENGES = 500;

interface PreAuthChallenge {
    userId: number;
    username: string;
    ipHash: string;
    userAgentHash: string;
    expiresAt: number;
    mode: 'verify' | 'enroll';
    enrollmentSecret?: string;
}

const preAuthChallenges = new Map<string, PreAuthChallenge>();

function userAgentHash(req: FastifyRequest): string {
    return keyedHash(String(req.headers['user-agent'] ?? '').slice(0, 256), 'preauth-user-agent');
}

function challengeId(token: string): string {
    return keyedHash(token, 'login-challenge');
}

function pruneChallenges(): void {
    const timestamp = Date.now();
    for (const [id, challenge] of preAuthChallenges) {
        if (challenge.expiresAt <= timestamp) preAuthChallenges.delete(id);
    }
    while (preAuthChallenges.size >= MAX_PRE_AUTH_CHALLENGES) {
        const oldest = preAuthChallenges.keys().next().value as string | undefined;
        if (!oldest) break;
        preAuthChallenges.delete(oldest);
    }
}

function removeCurrentChallenge(req: FastifyRequest): void {
    const token = rawPreAuthToken(req);
    if (token) preAuthChallenges.delete(challengeId(token));
}

export default async function authRoutes(app: FastifyInstance): Promise<void> {
    app.post('/auth/login/password', {
        config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
    }, async (req, reply) => {
        const parsed = z.object({
            username: z.string().trim().min(1).max(64),
            password: z.string().min(1).max(200),
        }).strict().safeParse(req.body);
        if (!parsed.success) return fail(reply, 400, 'invalid_credentials');

        removeCurrentChallenge(req);
        clearPreAuthCookie(reply);

        const ipHash = clientIpHash(req);
        const result = await verifyPrimaryCredentials(parsed.data.username, parsed.data.password, ipHash);
        if (!result.ok) {
            if (result.reason === 'locked') {
                reply.header('retry-after', String(result.retryAfterSec ?? 60));
                return fail(reply, 429, 'account_locked', { retryAfterSec: result.retryAfterSec });
            }
            return fail(reply, 401, 'invalid_credentials');
        }

        if (devSkip2fa) {
            const session = await createSession(result.userId, ipHash, String(req.headers['user-agent'] ?? ''));
            setSessionCookie(reply, session.token);
            await audit('login.dev_2fa_bypassed', { actor: result.username, ipHash });
            await audit('login.success', { actor: result.username, ipHash });
            return {
                ok: true,
                next: 'authenticated',
                username: result.username,
                csrfToken: session.csrfToken,
            };
        }

        pruneChallenges();
        const token = randomToken();
        const enrollmentSecret = result.requiresSecondFactorEnrollment
            ? generateTotpSecret()
            : undefined;
        preAuthChallenges.set(challengeId(token), {
            userId: result.userId,
            username: result.username,
            ipHash,
            userAgentHash: userAgentHash(req),
            expiresAt: Date.now() + PRE_AUTH_TTL_MS,
            mode: enrollmentSecret ? 'enroll' : 'verify',
            enrollmentSecret,
        });
        setPreAuthCookie(reply, token);
        if (enrollmentSecret) {
            const uri = totpUri(
                enrollmentSecret,
                result.username,
                new URL(env.ALLOWED_ORIGIN[0]!).hostname,
            );
            return {
                ok: true,
                next: 'enroll-second-factor',
                username: result.username,
                secret: enrollmentSecret,
                otpauthUri: uri,
                qrDataUri: await QRCode.toDataURL(uri, { margin: 1, width: 240 }),
            };
        }
        return { ok: true, next: 'second-factor', username: result.username };
    });

    app.post('/auth/login/2fa', {
        config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
    }, async (req, reply) => {
        const parsed = z.object({ code: z.string().trim().min(6).max(16) }).strict().safeParse(req.body);
        if (!parsed.success) return fail(reply, 400, 'invalid_second_factor');

        const token = rawPreAuthToken(req);
        const id = token ? challengeId(token) : '';
        const challenge = id ? preAuthChallenges.get(id) : undefined;
        if (!challenge || challenge.expiresAt <= Date.now()) {
            if (id) preAuthChallenges.delete(id);
            clearPreAuthCookie(reply);
            return fail(reply, 401, 'login_challenge_expired');
        }
        if (challenge.mode !== 'verify') return fail(reply, 409, 'login_challenge_wrong_stage');

        const ipHash = clientIpHash(req);
        if (!safeEqual(challenge.ipHash, ipHash) || !safeEqual(challenge.userAgentHash, userAgentHash(req))) {
            preAuthChallenges.delete(id);
            clearPreAuthCookie(reply);
            await audit('login.challenge_binding_failed', { actor: challenge.username, ipHash });
            return fail(reply, 401, 'login_challenge_expired');
        }

        const result = await verifySecondFactor(challenge.userId, parsed.data.code, ipHash);
        if (!result.ok) {
            if (result.reason === 'locked') {
                reply.header('retry-after', String(result.retryAfterSec ?? 60));
                return fail(reply, 429, 'account_locked', { retryAfterSec: result.retryAfterSec });
            }
            return fail(reply, 401, 'invalid_second_factor');
        }

        preAuthChallenges.delete(id);
        clearPreAuthCookie(reply);
        const session = await createSession(result.userId, ipHash, String(req.headers['user-agent'] ?? ''));
        setSessionCookie(reply, session.token);
        return { ok: true, csrfToken: session.csrfToken, username: result.username };
    });

    app.post('/auth/login/2fa/enroll', {
        config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
    }, async (req, reply) => {
        const parsed = z.object({ code: z.string().trim().regex(/^\d{6}$/) }).strict().safeParse(req.body);
        if (!parsed.success) return fail(reply, 400, 'invalid_second_factor');

        const token = rawPreAuthToken(req);
        const id = token ? challengeId(token) : '';
        const challenge = id ? preAuthChallenges.get(id) : undefined;
        if (!challenge || challenge.expiresAt <= Date.now()) {
            if (id) preAuthChallenges.delete(id);
            clearPreAuthCookie(reply);
            return fail(reply, 401, 'login_challenge_expired');
        }
        if (challenge.mode !== 'enroll' || !challenge.enrollmentSecret) {
            return fail(reply, 409, 'login_challenge_wrong_stage');
        }

        const ipHash = clientIpHash(req);
        if (!safeEqual(challenge.ipHash, ipHash) || !safeEqual(challenge.userAgentHash, userAgentHash(req))) {
            preAuthChallenges.delete(id);
            clearPreAuthCookie(reply);
            await audit('login.challenge_binding_failed', { actor: challenge.username, ipHash });
            return fail(reply, 401, 'login_challenge_expired');
        }

        const result = await enrollSecondFactor(
            challenge.userId,
            challenge.enrollmentSecret,
            parsed.data.code,
            ipHash,
        );
        if (!result.ok) {
            if (result.reason === 'locked') {
                reply.header('retry-after', String(result.retryAfterSec ?? 60));
                return fail(reply, 429, 'account_locked', { retryAfterSec: result.retryAfterSec });
            }
            return fail(reply, 401, 'invalid_second_factor');
        }

        preAuthChallenges.delete(id);
        clearPreAuthCookie(reply);
        const session = await createSession(result.userId, ipHash, String(req.headers['user-agent'] ?? ''));
        setSessionCookie(reply, session.token);
        return {
            ok: true,
            csrfToken: session.csrfToken,
            username: result.username,
            recoveryCodes: result.recoveryCodes,
        };
    });

    app.post('/auth/logout', async (req, reply) => {
        removeCurrentChallenge(req);
        clearPreAuthCookie(reply);
        if (!(await requireAdmin(req, reply))) {
            clearSessionCookie(reply);
            return;
        }
        const token = rawSessionToken(req);
        if (token) await destroySession(token);
        clearSessionCookie(reply);
        await audit('logout', { ipHash: clientIpHash(req) });
        return { ok: true };
    });

    app.get('/auth/me', async (req, reply) => {
        const session = await readSession(req);
        if (!session) return fail(reply, 401, 'not_authenticated');
        const user = await getAdminById(session.userId);
        if (!user) {
            clearSessionCookie(reply);
            return fail(reply, 401, 'not_authenticated');
        }
        return { ok: true, username: user.username, csrfToken: session.csrfToken };
    });
}
