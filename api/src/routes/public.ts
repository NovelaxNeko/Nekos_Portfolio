import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { CreateRequestResponse, PublicConfig, ThreadResponse } from '@novelaxneko/contracts';
import { z } from 'zod';
import { all, audit, getSecretSetting, getSetting, now, one, run } from '../db.js';
import { devSkip2fa, env } from '../env.js';
import { decryptField, encryptField, keyedHash, randomToken } from '../lib/crypto.js';
import { availabilityLabel, normalizeAvailabilityStatus } from '../lib/availability.js';
import { clientIpHash, fail } from '../lib/http.js';
import { notifyClientReply, notifyNewRequest } from '../lib/notify.js';

const clean = (max: number) => z.string().trim().min(1).max(max)
    .refine((value) => !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value), 'invalid characters');

const requestSchema = z.object({
    name: clean(80),
    email: z.string().trim().email().max(200),
    projectType: z.enum(['gta-v-mlo', 'hard-surface-prop', 'environment', 'game-ready-asset', 'other']),
    budget: clean(60).optional(),
    deadline: clean(60).optional(),
    message: clean(4000),
    website: z.string().max(200).optional(),
    elapsedMs: z.coerce.number().int().min(0).max(86_400_000).optional(),
    turnstileToken: z.string().max(4000).optional(),
}).strict();

interface ThreadRow {
    id: number;
    public_id: string;
    name_enc: string;
    project_type_enc: string;
    budget_enc: string | null;
    deadline_enc: string | null;
    message_enc: string;
    status: string;
    created_at: string;
}

async function turnstileConfig(): Promise<{ siteKey: string; secretKey: string; enabled: boolean }> {
    const [siteKey, secretKey] = await Promise.all([
        getSetting('turnstile_site_key'),
        getSecretSetting('turnstile_secret_key'),
    ]);
    return { siteKey, secretKey, enabled: siteKey.length > 0 && secretKey.length > 0 };
}

async function turnstileOk(token: string | undefined, ip: string): Promise<boolean> {
    const config = await turnstileConfig();
    if (!config.enabled) return true;
    if (!token) return false;
    try {
        const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ secret: config.secretKey, response: token, remoteip: ip }),
            signal: AbortSignal.timeout(5000),
        });
        const data = await response.json() as { success?: boolean; hostname?: string; action?: string };
        const allowedHosts = env.ALLOWED_ORIGIN.map((origin) => new URL(origin).hostname);
        return data.success === true
            && data.action === 'contact'
            && typeof data.hostname === 'string'
            && allowedHosts.includes(data.hostname);
    } catch {
        return false;
    }
}

function decryptRequest(row: ThreadRow) {
    return {
        reference: row.public_id,
        name: decryptField(row.name_enc, 'request.name'),
        projectType: decryptField(row.project_type_enc, 'request.project_type'),
        budget: row.budget_enc ? decryptField(row.budget_enc, 'request.budget') : null,
        deadline: row.deadline_enc ? decryptField(row.deadline_enc, 'request.deadline') : null,
        message: decryptField(row.message_enc, 'request.message'),
        status: row.status,
        createdAt: row.created_at,
    };
}

export default async function publicRoutes(app: FastifyInstance): Promise<void> {
    app.get('/api/availability', async (_req, reply) => {
        reply.header('cache-control', 'no-store, max-age=0');
        const [storedStatus, accepting] = await Promise.all([
            getSetting('availability_status'),
            getSetting('accepting_requests'),
        ]);
        const status = normalizeAvailabilityStatus(storedStatus);
        return { status, message: availabilityLabel(status), acceptingRequests: accepting === '1' };
    });

    app.get('/api/config', async () => {
        const config = await turnstileConfig();
        const response: PublicConfig = {
            turnstileSiteKey: config.enabled ? config.siteKey : null,
            devSkip2fa,
        };
        return response;
    });

    app.post('/api/requests', {
        config: { rateLimit: { max: 20, timeWindow: '1 hour' } },
    }, async (req, reply) => {
        if (await getSetting('accepting_requests') !== '1') {
            return fail(reply, 503, 'not_accepting_requests');
        }
        const parsed = requestSchema.safeParse(req.body);
        if (!parsed.success) {
            return fail(reply, 400, 'validation_failed',
                parsed.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })));
        }
        const body = parsed.data;
        const ipHash = clientIpHash(req);
        if (body.website) {
            await audit('request.rejected_bot', { ipHash, detail: 'honeypot' });
            return reply.code(202).send({ ok: true, id: randomToken(8) });
        }
        if (body.elapsedMs !== undefined && body.elapsedMs < 2000) {
            await audit('request.fast_submit', { ipHash, detail: `${body.elapsedMs}ms` });
        }
        if (!(await turnstileOk(body.turnstileToken, req.ip))) {
            await audit('request.rejected_captcha', { ipHash });
            return fail(reply, 400, 'captcha_failed');
        }

        const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
        const recent = await one<{ n: number }>(
            'SELECT COUNT(*) AS n FROM service_request WHERE ip_hash = ? AND created_at > ?',
            [ipHash, dayAgo],
        );
        if ((recent?.n ?? 0) >= 10) {
            await audit('request.rejected_quota', { ipHash });
            return fail(reply, 429, 'too_many_requests');
        }

        const publicId = randomToken(9);
        const accessToken = randomToken(24);
        const timestamp = now();
        await run(
            `INSERT INTO service_request
                (public_id, access_token_hash, access_token_enc, name_enc, email_enc,
                 project_type_enc, budget_enc, deadline_enc, message_enc, status,
                 admin_notes_enc, ip_hash, source, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, 'form', ?, ?)`,
            [
                publicId,
                keyedHash(accessToken, 'thread-token'),
                encryptField(accessToken, 'thread.token'),
                encryptField(body.name, 'request.name'),
                encryptField(body.email.toLowerCase(), 'request.email'),
                encryptField(body.projectType, 'request.project_type'),
                body.budget ? encryptField(body.budget, 'request.budget') : null,
                body.deadline ? encryptField(body.deadline, 'request.deadline') : null,
                encryptField(body.message, 'request.message'),
                encryptField('', 'request.notes'),
                ipHash,
                timestamp,
                timestamp,
            ],
        );
        await audit('request.created', { detail: publicId, ipHash });
        notifyNewRequest({
            name: body.name, projectType: body.projectType,
            budget: body.budget ?? null, deadline: body.deadline ?? null,
            message: body.message, publicId,
        });

        const response: CreateRequestResponse = {
            ok: true,
            id: publicId,
            token: accessToken,
            threadPath: `/t#token=${encodeURIComponent(accessToken)}`,
        };
        return reply.code(201).send(response);
    });

    const tokenFor = (req: FastifyRequest): string | null => {
        const header = req.headers['x-thread-token'];
        if (typeof header === 'string') return header;
        const params = z.object({ token: z.string() }).safeParse(req.params);
        return params.success ? params.data.token : null;
    };

    const rowFor = async (req: FastifyRequest): Promise<ThreadRow | undefined> => {
        const token = tokenFor(req);
        if (!token || token.length < 20 || token.length > 64) return undefined;
        return one<ThreadRow>(
            `SELECT id, public_id, name_enc, project_type_enc, budget_enc, deadline_enc,
                    message_enc, status, created_at
               FROM service_request WHERE access_token_hash = ?`,
            [keyedHash(token, 'thread-token')],
        );
    };

    const readThread = async (req: FastifyRequest, reply: FastifyReply) => {
        const row = await rowFor(req);
        if (!row) return fail(reply, 404, 'not_found');
        await run(
            "UPDATE request_message SET read_by_client = 1 WHERE request_id = ? AND author = 'admin'",
            [row.id],
        );
        const encryptedMessages = await all<{ author: 'client' | 'admin'; body_enc: string; created_at: string }>(
            'SELECT author, body_enc, created_at FROM request_message WHERE request_id = ? ORDER BY id ASC',
            [row.id],
        );
        const response: ThreadResponse = {
            ok: true,
            request: decryptRequest(row),
            messages: encryptedMessages.map((message) => ({
                author: message.author,
                body: decryptField(message.body_enc, 'message.body'),
                created_at: message.created_at,
            })),
        };
        return response;
    };

    const replyThread = async (req: FastifyRequest, reply: FastifyReply) => {
        const body = z.object({ message: clean(4000) }).strict().safeParse(req.body);
        if (!body.success) return fail(reply, 400, 'validation_failed');
        const row = await rowFor(req);
        if (!row) return fail(reply, 404, 'not_found');
        if (row.status === 'archived' || row.status === 'declined') return fail(reply, 409, 'thread_closed');

        const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
        const count = await one<{ n: number }>(
            `SELECT COUNT(*) AS n FROM request_message
              WHERE request_id = ? AND author = 'client' AND created_at > ?`,
            [row.id, hourAgo],
        );
        if ((count?.n ?? 0) >= 20) return fail(reply, 429, 'too_many_replies');

        const ipHash = clientIpHash(req);
        await run(
            `INSERT INTO request_message (request_id, author, body_enc, ip_hash, created_at)
             VALUES (?, 'client', ?, ?, ?)`,
            [row.id, encryptField(body.data.message, 'message.body'), ipHash, now()],
        );
        await audit('thread.client_replied', { detail: row.public_id, ipHash });
        notifyClientReply({
            name: decryptField(row.name_enc, 'request.name'),
            body: body.data.message,
            publicId: row.public_id,
        });
        return reply.code(201).send({ ok: true });
    };

    app.get('/api/thread', readThread);
    app.post('/api/thread/reply', { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } }, replyThread);
}
