import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import QRCode from 'qrcode';
import { audit, getSetting, now, run, setSetting } from '../db.js';
import { env } from '../env.js';
import { getAdmin, hashPassword, passwordProblems } from '../lib/auth.js';
import {
    encryptField,
    generateRecoveryCodes,
    generateTotpSecret,
    keyedHash,
    randomToken,
    safeEqual,
    totpUri,
} from '../lib/crypto.js';
import { clientIpHash, fail } from '../lib/http.js';

const TOKEN_TTL_MS = 60 * 60_000;

export async function prepareSetupToken(): Promise<string | null> {
    if (await getAdmin()) {
        await setSetting('setup_token_hash', '');
        await setSetting('setup_token_expires', '');
        return null;
    }
    const token = randomToken(32);
    await setSetting('setup_token_hash', keyedHash(token, 'setup-token'));
    await setSetting('setup_token_expires', new Date(Date.now() + TOKEN_TTL_MS).toISOString());
    return token;
}

async function tokenValid(candidate: string): Promise<boolean> {
    if (await getAdmin()) return false;
    const expected = await getSetting('setup_token_hash');
    const expires = await getSetting('setup_token_expires');
    if (!expected || !expires || Date.parse(expires) < Date.now()) return false;
    return safeEqual(keyedHash(candidate, 'setup-token'), expected);
}

const setupSchema = z.object({
    token: z.string().min(20).max(200),
    username: z.string().trim().min(3).max(64),
    password: z.string().min(1).max(200),
}).strict();

export default async function setupRoutes(app: FastifyInstance): Promise<void> {
    app.get('/setup', async (_req, reply) => {
        if (await getAdmin()) return reply.code(404).send({ error: 'not_found' });
        return reply.redirect(`${env.ALLOWED_ORIGIN[0]}/setup`);
    });

    const setupStatus = async (req: FastifyRequest, reply: FastifyReply) => {
        if (await getAdmin()) return reply.code(404).send({ error: 'not_found' });
        const parsed = z.object({ token: z.string().max(200) }).safeParse(req.body);
        return { ok: true, valid: parsed.success ? await tokenValid(parsed.data.token) : false };
    };
    const statusOptions = { config: { rateLimit: { max: 20, timeWindow: '15 minutes' } } };
    app.post('/setup/status', statusOptions, setupStatus);

    const completeSetup = async (req: FastifyRequest, reply: FastifyReply) => {
        if (await getAdmin()) return reply.code(404).send({ error: 'not_found' });
        const parsed = setupSchema.safeParse(req.body);
        if (!parsed.success) return fail(reply, 400, 'invalid_request');

        const { token, username, password } = parsed.data;
        const ipHash = clientIpHash(req);
        if (!(await tokenValid(token))) {
            await audit('setup.bad_token', { ipHash });
            return fail(reply, 403, 'invalid_or_expired_token');
        }

        const problems = passwordProblems(password);
        if (problems.length > 0) return fail(reply, 400, 'weak_password', problems);

        const secret = generateTotpSecret();
        const recoveryCodes = generateRecoveryCodes();
        const recoveryHashes = recoveryCodes.map((code) => keyedHash(code, 'recovery-code'));
        const timestamp = now();

        await run(
            `INSERT INTO admin_user
                (id, username_hash, username_enc, password_hash, totp_secret_enc,
                 totp_last_step, totp_confirmed_at, recovery_code_hashes, failed_attempts, locked_until,
                 password_changed_at, created_at)
             VALUES (1, ?, ?, ?, ?, 0, ?, ?, 0, NULL, ?, ?)`,
            [
                keyedHash(username.toLowerCase(), 'username'),
                encryptField(username, 'admin.username'),
                await hashPassword(password),
                encryptField(secret, 'admin.totp'),
                timestamp,
                JSON.stringify(recoveryHashes),
                timestamp,
                timestamp,
            ],
        );

        await setSetting('setup_token_hash', '');
        await setSetting('setup_token_expires', '');
        await audit('setup.completed', { actor: username, ipHash });

        const uri = totpUri(secret, username, new URL(env.PUBLIC_URL).hostname);
        const qrDataUri = await QRCode.toDataURL(uri, { margin: 1, width: 240 });
        return reply.code(201).send({ ok: true, secret, otpauthUri: uri, qrDataUri, recoveryCodes });
    };

    const options = { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } };
    app.post('/setup/complete', options, completeSetup);
}
