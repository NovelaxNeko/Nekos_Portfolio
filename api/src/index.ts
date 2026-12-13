import Fastify, { type FastifyError } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';

import { env, isProd, adminIpRules, adminIpLocked, devSkip2fa } from './env.js';
import { audit, closeDb, getSecretSetting, getSetting, housekeeping, initDb, one } from './db.js';
import { getAdmin } from './lib/auth.js';
import { keyedHash } from './lib/crypto.js';
import { ipAllowed } from './lib/ipallow.js';
import { notificationsEnabled } from './lib/notify.js';
import publicRoutes from './routes/public.js';
import authRoutes from './routes/auth.js';
import adminRoutes from './routes/admin.js';
import webauthnRoutes from './routes/webauthn.js';
import setupRoutes, { prepareSetupToken } from './routes/setup.js';

/** Capability tokens must never be copied into application logs. */
function safeLogUrl(url: string): string {
    return url
        .replace(/(\/(?:api\/thread|t)\/)[^/?#]+/gi, '$1[redacted]')
        .replace(/([?&]token=)[^&]*/gi, '$1[redacted]');
}

const app = Fastify({
    trustProxy: env.TRUST_PROXY,
    // Cap request bodies well below anything this API legitimately receives.
    bodyLimit: 64 * 1024,
    logger: {
        level: isProd ? 'info' : 'debug',
        // Strip anything that could put a credential or session into the logs.
        redact: {
            paths: [
                'req.headers.cookie',
                'req.headers.authorization',
                'req.headers["x-csrf-token"]',
                'req.headers["x-thread-token"]',
                'res.headers["set-cookie"]',
            ],
            remove: true,
        },
        serializers: {
            req: (r) => ({ method: r.method, url: safeLogUrl(r.url) }),
        },
    },
    // Do not reflect a client-supplied request id back into logs unchecked.
    genReqId: () => Math.random().toString(36).slice(2, 12),
});

// Establish MariaDB and create/upgrade the schema before any route can serve.
await initDb();

if (isProd) {
    const [turnstileSiteKey, turnstileSecretKey] = await Promise.all([
        getSetting('turnstile_site_key'),
        getSecretSetting('turnstile_secret_key'),
    ]);
    if (!turnstileSiteKey || !turnstileSecretKey) {
        throw new Error('Turnstile is not configured. Run `npm run setup:turnstile` before production start.');
    }
}

/**
 * Fastify rejects `content-type: application/json` with an empty body as a 400.
 * Several endpoints here are POSTs that legitimately carry no body (asking for
 * a WebAuthn challenge, signing out), and a client that sets the header anyway
 * is being reasonable. Treat an empty body as `{}` rather than an error.
 */
app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const raw = typeof body === 'string' ? body.trim() : '';
    if (raw === '') return done(null, {});
    try {
        done(null, JSON.parse(raw));
    } catch {
        const err = new Error('invalid JSON') as Error & { statusCode?: number };
        err.statusCode = 400;
        done(err, undefined);
    }
});

await app.register(helmet, {
    // The admin UI is served from this origin, so lock it down hard: no inline
    // script or style, no framing, nothing loaded off-origin.
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'none'"],
            scriptSrc: ["'self'"],
            styleSrc: ["'self'"],
            imgSrc: ["'self'", 'data:'],
            fontSrc: ["'self'"],
            connectSrc: ["'self'"],
            formAction: ["'none'"],
            frameAncestors: ["'none'"],
            baseUri: ["'none'"],
            objectSrc: ["'none'"],
            ...(isProd ? { upgradeInsecureRequests: [] } : {}),
        },
    },
    hsts: isProd ? { maxAge: 31_536_000, includeSubDomains: true, preload: true } : false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    crossOriginResourcePolicy: { policy: 'same-site' },
    xFrameOptions: { action: 'deny' },
});

await app.register(cors, {
    // Only the portfolio may call this API from a browser. Anything else gets
    // no CORS headers, so the browser blocks the response.
    origin: (origin, cb) => {
        if (!origin) return cb(null, true); // curl / server-to-server
        cb(null, env.ALLOWED_ORIGIN.includes(origin.replace(/\/$/, '')));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
    allowedHeaders: ['content-type', 'x-csrf-token', 'x-thread-token'],
    maxAge: 600,
});

await app.register(cookie, {
    secret: env.SESSION_SECRET,
    parseOptions: { httpOnly: true, sameSite: 'strict', path: '/', secure: isProd },
});

await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: '15 minutes',
    // Key on the hashed IP so the limiter's own store holds no raw addresses.
    keyGenerator: (req) => keyedHash(req.ip, 'rate-limit-ip'),
    // statusCode must be carried on the object: the plugin throws this, and the
    // error handler below reads err.statusCode. Without it a 429 becomes a 500.
    errorResponseBuilder: (_req, context) => ({
        statusCode: 429,
        error: 'rate_limited',
        retryAfterSec: Math.ceil(context.ttl / 1000),
    }),
});

/**
 * Network gate on the admin surface.
 *
 * When ADMIN_ALLOWED_IPS is set, /admin and /auth stop existing for anyone
 * else. It answers 404 rather than 403 on purpose: a 403 confirms there is an
 * admin panel here, a 404 looks like an ordinary missing path. The public API
 * the portfolio needs (/api/*) is deliberately not gated.
 */
if (adminIpLocked) {
    app.addHook('onRequest', async (req, reply) => {
        const url = req.url.split('?')[0] ?? '';
        const isAdminSurface =
            url === '/admin' || url.startsWith('/admin/') ||
            url.startsWith('/auth/') ||
            url === '/setup' || url.startsWith('/setup/');
        if (!isAdminSurface) return;

        if (!ipAllowed(req.ip, adminIpRules)) {
            req.log.warn({ path: url }, 'admin surface blocked by IP allowlist');
            void audit('admin.blocked_ip', { detail: url, ipHash: keyedHash(req.ip, 'client-ip') });
            return reply.code(404).send({ error: 'not_found' });
        }
    });
    app.log.info(`Admin surface restricted to ${adminIpRules.length} allowlisted range(s)`);
}

// One maintained admin UI. Keeping a second implementation here caused the
// conversation feature to drift out of the Next.js panel.
app.get('/admin', (_req, reply) => reply.redirect(`${env.ALLOWED_ORIGIN[0]}/admin`));

app.get('/healthz', async () => {
    await one<{ ok: number }>('SELECT 1 AS ok');
    return { ok: true };
});

await app.register(publicRoutes);
await app.register(authRoutes);
await app.register(adminRoutes);
await app.register(webauthnRoutes);
await app.register(setupRoutes);

app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'not_found' }));

app.setErrorHandler((err: FastifyError, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500) {
        req.log.error({ err }, 'unhandled error');
        // Never leak stack traces or driver messages to a client.
        return reply.code(500).send({ error: 'internal_error' });
    }
    return reply.code(status).send({ error: err.code ?? 'request_failed' });
});

await housekeeping();
setInterval(() => void housekeeping().catch((err) => app.log.error({ err }, 'housekeeping failed')), 60 * 60_000).unref();

if (devSkip2fa) {
    const rule = '!'.repeat(72);
    console.warn(
        `\n${rule}\n` +
        '  DEV_SKIP_2FA IS ON - password alone signs you in, no 2FA.\n' +
        '  Development only. The server refuses to boot if this is set\n' +
        '  alongside NODE_ENV=production.\n' +
        `${rule}\n`,
    );
}

if (!notificationsEnabled) {
    app.log.warn(
        'No DISCORD_WEBHOOK_URL set. Nothing will tell you about a new enquiry - '
        + 'you will only see it by opening the panel.',
    );
}

// While no admin exists, print a one-time enrolment link. This is the only
// time a secret is ever written to the log, and it stops being usable the
// moment an account is created.
const setupToken = await prepareSetupToken();
if (setupToken) {
    const line = '='.repeat(72);
    console.log(
        `\n${line}\n` +
        `  NO ADMIN ACCOUNT YET - open this link within 60 minutes to create one:\n\n` +
        `  ${env.ALLOWED_ORIGIN[0]}/setup#token=${setupToken}\n\n` +
        `  Single use. Restart the server to get a fresh link if it expires.\n` +
        `${line}\n`,
    );
}

const close = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
    await closeDb();
    process.exit(0);
};
process.on('SIGTERM', () => void close('SIGTERM'));
process.on('SIGINT', () => void close('SIGINT'));

try {
    await app.listen({ port: env.PORT, host: env.HOST });
    await audit('server.started');
} catch (err: unknown) {
    app.log.error({ err: err instanceof Error ? err.message : String(err) }, 'failed to start');
    process.exit(1);
}
