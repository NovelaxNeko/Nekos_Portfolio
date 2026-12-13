/**
 * Request-level helpers shared by the route modules.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { env, isProd } from '../env.js';
import { keyedHash, safeEqual } from './crypto.js';
import { SESSION_COOKIE, validateSession, type ActiveSession } from './auth.js';

export const PRE_AUTH_COOKIE = isProd ? '__Host-preauth' : 'preauth';

/**
 * Client IP, stored only as a keyed hash. Rate limiting and audit trails work
 * fine against a hash, and it keeps raw visitor IPs out of the database.
 */
export function clientIpHash(req: FastifyRequest): string {
    return keyedHash(req.ip, 'client-ip');
}

export function setSessionCookie(reply: FastifyReply, token: string): void {
    reply.setCookie(SESSION_COOKIE, token, {
        httpOnly: true,      // unreadable from JavaScript, so XSS cannot exfiltrate it
        secure: isProd,      // required by the __Host- prefix
        sameSite: 'strict',  // never sent on a cross-site request
        path: '/',
        signed: true,
        maxAge: 12 * 60 * 60,
    });
}

export function clearSessionCookie(reply: FastifyReply): void {
    reply.clearCookie(SESSION_COOKIE, { path: '/', signed: true });
}

export function setPreAuthCookie(reply: FastifyReply, token: string): void {
    reply.setCookie(PRE_AUTH_COOKIE, token, {
        httpOnly: true,
        secure: isProd,
        sameSite: 'strict',
        path: '/',
        signed: true,
        maxAge: 5 * 60,
    });
}

export function clearPreAuthCookie(reply: FastifyReply): void {
    reply.clearCookie(PRE_AUTH_COOKIE, { path: '/', signed: true });
}

export function rawPreAuthToken(req: FastifyRequest): string | null {
    const raw = req.cookies[PRE_AUTH_COOKIE];
    if (!raw) return null;
    const unsigned = req.unsignCookie(raw);
    return unsigned.valid ? unsigned.value : null;
}

/** Reads and verifies the signed session cookie. */
export async function readSession(req: FastifyRequest): Promise<ActiveSession | null> {
    const raw = req.cookies[SESSION_COOKIE];
    if (!raw) return null;
    const unsigned = req.unsignCookie(raw);
    if (!unsigned.valid || !unsigned.value) return null;
    return validateSession(unsigned.value);
}

export function rawSessionToken(req: FastifyRequest): string | null {
    const raw = req.cookies[SESSION_COOKIE];
    if (!raw) return null;
    const unsigned = req.unsignCookie(raw);
    return unsigned.valid ? unsigned.value : null;
}

/**
 * Auth guard for admin routes.
 *
 * Three independent checks, any of which is sufficient on its own to stop
 * CSRF - kept together because each fails in different edge cases:
 *   1. SameSite=Strict on the cookie (browser-enforced)
 *   2. Origin header must match the API's own origin
 *   3. A per-session CSRF token echoed in X-CSRF-Token
 */
export async function requireAdmin(req: FastifyRequest, reply: FastifyReply): Promise<ActiveSession | null> {
    const session = await readSession(req);
    if (!session) {
        await reply.code(401).send({ error: 'not_authenticated' });
        return null;
    }

    const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (mutating) {
        // Accept the API's own origin (when it serves its own admin panel) and
        // any configured front-end origin. Checking only PUBLIC_URL breaks the
        // moment the admin UI lives on a separate host, which is exactly the
        // NN-Web topology.
        const allowed = [env.PUBLIC_URL, ...env.ALLOWED_ORIGIN].map((o) => o.replace(/\/$/, ''));
        const origin = req.headers.origin;
        if (origin && !allowed.includes(origin.replace(/\/$/, ''))) {
            await reply.code(403).send({ error: 'bad_origin' });
            return null;
        }
        const token = req.headers['x-csrf-token'];
        if (typeof token !== 'string' || !safeEqual(token, session.csrfToken)) {
            await reply.code(403).send({ error: 'bad_csrf' });
            return null;
        }
    }

    return session;
}

/** Uniform error body - never echoes internals back to the client. */
export function fail(reply: FastifyReply, code: number, error: string, detail?: unknown) {
    return reply.code(code).send(detail === undefined ? { error } : { error, detail });
}
