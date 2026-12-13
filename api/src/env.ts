import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { parseRules } from './lib/ipallow.js';

function loadDotEnv(path = '.env'): void {
    let raw: string;
    try {
        raw = readFileSync(path, 'utf8');
    } catch {
        return;
    }
    for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq === -1) continue;
        const key = trimmed.slice(0, eq).trim();
        let value = trimmed.slice(eq + 1).trim();
        if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) {
            value = value.slice(1, -1);
        }
        if (process.env[key] === undefined) process.env[key] = value;
    }
}

loadDotEnv();

const secret = z.string()
    .regex(/^[0-9a-fA-F]{64}$/, 'must be exactly 64 hex characters - run `npm run setup:secrets`')
    .refine((value) => !/^(0+|f+)$/i.test(value), 'must not be a repeated character');

const originList = z.string().min(1)
    .transform((value) => value.split(',').map((item) => item.trim().replace(/\/$/, '')).filter(Boolean))
    .refine((list) => list.length > 0, 'at least one origin is required')
    .refine(
        (list) => list.every((origin) => /^https?:\/\/[^/]+$/.test(origin)),
        'each origin must look like https://example.com with no path',
    );

const bool = (fallback: '0' | '1') => z.string().default(fallback)
    .transform((value) => value === '1' || value.toLowerCase() === 'true');

const schema = z.object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
    PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    HOST: z.string().default('0.0.0.0'),

    // Three independent purposes: cookie signing, irreversible lookup hashes,
    // and field encryption. Reusing them couples otherwise separate failures.
    SESSION_SECRET: secret,
    HASH_SECRET: secret,
    DATA_ENCRYPTION_KEY: secret,

    ALLOWED_ORIGIN: originList,
    PUBLIC_URL: z.string().url(),

    DATABASE_HOST: z.string().min(1).default('127.0.0.1'),
    DATABASE_PORT: z.coerce.number().int().min(1).max(65535).default(3306),
    DATABASE_USER: z.string().min(1),
    DATABASE_PASSWORD: z.string().min(1),
    DATABASE_NAME: z.string().regex(/^[A-Za-z0-9_]+$/),
    DATABASE_CONNECTION_LIMIT: z.coerce.number().int().min(2).max(50).default(10),
    DATABASE_SSL: bool('0'),
    // CA certificate for managed databases with a private CA (for example
    // DigitalOcean). Accepts PEM text or base64-encoded PEM.
    DATABASE_SSL_CA: z.string().optional()
        .transform((value) => {
            const trimmed = value?.trim();
            if (!trimmed) return undefined;
            return trimmed.includes('BEGIN CERTIFICATE')
                ? trimmed.replace(/\\n/g, '\n')
                : Buffer.from(trimmed, 'base64').toString('utf8');
        }),

    TRUST_PROXY: bool('0'),
    ADMIN_ALLOWED_IPS: z.string().default(''),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
    const issues = parsed.error.issues
        .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('\n');
    console.error(`\nRefusing to start: invalid configuration.\n\n${issues}\n`);
    process.exit(1);
}

export const env = parsed.data;
export const isProd = env.NODE_ENV === 'production';

if (isProd) {
    const uniqueSecrets = new Set([env.SESSION_SECRET, env.HASH_SECRET, env.DATA_ENCRYPTION_KEY]);
    if (uniqueSecrets.size !== 3) {
        console.error('Refusing to start: SESSION_SECRET, HASH_SECRET and DATA_ENCRYPTION_KEY must differ.');
        process.exit(1);
    }
    if (env.ALLOWED_ORIGIN.some((origin) => origin.startsWith('http://'))) {
        console.error('Refusing to start: ALLOWED_ORIGIN must use https:// in production.');
        process.exit(1);
    }
    if (!env.PUBLIC_URL.startsWith('https://')) {
        console.error('Refusing to start: PUBLIC_URL must use https:// in production.');
        process.exit(1);
    }
}

export const rpId = (() => {
    const explicit = (process.env.RP_ID ?? '').trim();
    if (explicit) return explicit;
    return new URL(env.ALLOWED_ORIGIN[0]!).hostname;
})();

export const rpOrigins = env.ALLOWED_ORIGIN;

export const adminIpRules = (() => {
    try {
        return parseRules(env.ADMIN_ALLOWED_IPS);
    } catch (err) {
        console.error(`Refusing to start: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
    }
})();
export const adminIpLocked = adminIpRules.length > 0;

const devSkipFlag = (process.env.DEV_SKIP_2FA ?? '').trim() === '1';
if (devSkipFlag && isProd) {
    console.error('Refusing to start: DEV_SKIP_2FA=1 is not permitted in production.');
    process.exit(1);
}
export const devSkip2fa = devSkipFlag && !isProd;
