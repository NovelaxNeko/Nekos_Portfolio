import type { FastifyInstance } from 'fastify';
import {
    generateAuthenticationOptions,
    generateRegistrationOptions,
    verifyAuthenticationResponse,
    verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { z } from 'zod';
import { all, audit, now, one, run } from '../db.js';
import { rpId, rpOrigins } from '../env.js';
import { clearLoginLockout, createSession, getAdminById } from '../lib/auth.js';
import { decryptField, encryptField } from '../lib/crypto.js';
import { clientIpHash, fail, requireAdmin, setSessionCookie } from '../lib/http.js';

const CHALLENGE_TTL_MS = 120_000;
const challenges = new Map<string, { challenge: string; expires: number }>();

function putChallenge(key: string, challenge: string): void {
    challenges.set(key, { challenge, expires: Date.now() + CHALLENGE_TTL_MS });
}

function takeChallenge(key: string): string | null {
    const entry = challenges.get(key);
    challenges.delete(key);
    return !entry || entry.expires < Date.now() ? null : entry.challenge;
}

setInterval(() => {
    const timestamp = Date.now();
    for (const [key, value] of challenges) if (value.expires < timestamp) challenges.delete(key);
}, 60_000).unref();

interface CredentialRow {
    id: string;
    user_id: number;
    public_key: string;
    counter: number;
    transports: string;
    label_enc: string;
    created_at: string;
    last_used_at: string | null;
    device_type: string;
    backed_up: number;
}

const b64 = {
    encode: (buffer: Uint8Array): string => Buffer.from(buffer).toString('base64url'),
    decode: (value: string): Uint8Array<ArrayBuffer> => {
        const source = Buffer.from(value, 'base64url');
        const output = new Uint8Array(new ArrayBuffer(source.length));
        output.set(source);
        return output as Uint8Array<ArrayBuffer>;
    },
};

export default async function webauthnRoutes(app: FastifyInstance): Promise<void> {
    app.post('/admin/passkeys/options', async (req, reply) => {
        const session = await requireAdmin(req, reply);
        if (!session) return;
        const admin = await getAdminById(session.userId);
        if (!admin) return fail(reply, 500, 'no_admin');
        const existing = await all<CredentialRow>(
            'SELECT * FROM webauthn_credential WHERE user_id = ? ORDER BY created_at', [session.userId],
        );
        const options = await generateRegistrationOptions({
            rpName: 'NovelaxNeko Admin',
            rpID: rpId,
            userID: new Uint8Array(Buffer.from(String(admin.id))),
            userName: admin.username,
            userDisplayName: admin.username,
            attestationType: 'none',
            excludeCredentials: existing.map((credential) => ({
                id: credential.id,
                transports: credential.transports ? (credential.transports.split(',') as never) : undefined,
            })),
            authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        });
        putChallenge(`reg:${session.userId}`, options.challenge);
        return options;
    });

    app.post('/admin/passkeys/verify', async (req, reply) => {
        const session = await requireAdmin(req, reply);
        if (!session) return;
        const body = z.object({
            response: z.record(z.unknown()),
            label: z.string().trim().max(60).optional(),
        }).safeParse(req.body);
        if (!body.success) return fail(reply, 400, 'invalid_request');
        const expectedChallenge = takeChallenge(`reg:${session.userId}`);
        if (!expectedChallenge) return fail(reply, 400, 'challenge_expired');

        let verification;
        try {
            verification = await verifyRegistrationResponse({
                response: body.data.response as never,
                expectedChallenge,
                expectedOrigin: rpOrigins,
                expectedRPID: rpId,
                requireUserVerification: true,
            });
        } catch (err) {
            req.log.warn({ err }, 'passkey registration failed verification');
            return fail(reply, 400, 'verification_failed');
        }
        if (!verification.verified || !verification.registrationInfo) {
            return fail(reply, 400, 'verification_failed');
        }

        const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
        await run(
            `INSERT INTO webauthn_credential
                (id, user_id, public_key, counter, transports, device_type, backed_up, label_enc, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                credential.id, session.userId, b64.encode(credential.publicKey), credential.counter,
                (credential.transports ?? []).join(','), credentialDeviceType,
                credentialBackedUp ? 1 : 0,
                encryptField(body.data.label?.slice(0, 60) || 'Passkey', 'credential.label'),
                now(),
            ],
        );
        await audit('passkey.registered', {
            detail: credential.id.slice(0, 16), ipHash: clientIpHash(req),
        });
        return { ok: true };
    });

    app.get('/admin/passkeys', async (req, reply) => {
        const session = await requireAdmin(req, reply);
        if (!session) return;
        const credentials = await all<CredentialRow>(
            'SELECT * FROM webauthn_credential WHERE user_id = ? ORDER BY created_at', [session.userId],
        );
        return {
            ok: true,
            passkeys: credentials.map((credential) => ({
                id: credential.id,
                label: decryptField(credential.label_enc, 'credential.label'),
                deviceType: credential.device_type,
                backedUp: credential.backed_up === 1,
                createdAt: credential.created_at,
                lastUsedAt: credential.last_used_at,
            })),
        };
    });

    app.delete('/admin/passkeys/:id', async (req, reply) => {
        const session = await requireAdmin(req, reply);
        if (!session) return;
        const params = z.object({ id: z.string().min(1).max(512) }).safeParse(req.params);
        if (!params.success) return fail(reply, 400, 'invalid_request');
        const result = await run(
            'DELETE FROM webauthn_credential WHERE id = ? AND user_id = ?',
            [params.data.id, session.userId],
        );
        if (result.affectedRows === 0) return fail(reply, 404, 'not_found');
        await audit('passkey.removed', {
            detail: params.data.id.slice(0, 16), ipHash: clientIpHash(req),
        });
        return { ok: true };
    });

    app.post('/auth/webauthn/options', {
        config: { rateLimit: { max: 20, timeWindow: '15 minutes' } },
    }, async (req) => {
        const options = await generateAuthenticationOptions({ rpID: rpId, userVerification: 'required' });
        putChallenge(`auth:${clientIpHash(req)}`, options.challenge);
        return options;
    });

    app.post('/auth/webauthn/verify', {
        config: { rateLimit: { max: 20, timeWindow: '15 minutes' } },
    }, async (req, reply) => {
        const body = z.object({ response: z.record(z.unknown()) }).safeParse(req.body);
        if (!body.success) return fail(reply, 400, 'invalid_request');
        const ipHash = clientIpHash(req);
        const expectedChallenge = takeChallenge(`auth:${ipHash}`);
        if (!expectedChallenge) return fail(reply, 400, 'challenge_expired');

        const credentialId = String((body.data.response as { id?: unknown }).id ?? '');
        const stored = credentialId
            ? await one<CredentialRow>('SELECT * FROM webauthn_credential WHERE id = ?', [credentialId])
            : undefined;
        if (!stored) {
            await audit('passkey.login_unknown_credential', { ipHash });
            return fail(reply, 401, 'invalid_credentials');
        }
        const admin = await getAdminById(stored.user_id);
        if (!admin || !admin.totp_confirmed_at) return fail(reply, 401, 'invalid_credentials');

        let verification;
        try {
            verification = await verifyAuthenticationResponse({
                response: body.data.response as never,
                expectedChallenge,
                expectedOrigin: rpOrigins,
                expectedRPID: rpId,
                requireUserVerification: true,
                credential: {
                    id: stored.id,
                    publicKey: b64.decode(stored.public_key),
                    counter: stored.counter,
                    transports: stored.transports ? (stored.transports.split(',') as never) : undefined,
                },
            });
        } catch (err) {
            req.log.warn({ err }, 'passkey authentication failed verification');
            await audit('passkey.login_failed', { ipHash });
            return fail(reply, 401, 'invalid_credentials');
        }
        if (!verification.verified) return fail(reply, 401, 'invalid_credentials');

        const newCounter = verification.authenticationInfo.newCounter;
        if (newCounter > 0 && newCounter <= stored.counter) {
            await audit('passkey.counter_regression', { detail: stored.id.slice(0, 16), ipHash });
            return fail(reply, 401, 'invalid_credentials');
        }
        await run(
            'UPDATE webauthn_credential SET counter = ?, last_used_at = ? WHERE id = ?',
            [newCounter, now(), stored.id],
        );
        await clearLoginLockout(stored.user_id);
        const session = await createSession(stored.user_id, ipHash, String(req.headers['user-agent'] ?? ''));
        setSessionCookie(reply, session.token);
        await audit('passkey.login_success', { actor: admin.username, ipHash });
        return { ok: true, csrfToken: session.csrfToken, username: admin.username };
    });
}
