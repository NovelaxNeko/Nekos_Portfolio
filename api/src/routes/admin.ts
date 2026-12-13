import type { FastifyInstance } from 'fastify';
import type { RequestsPayload, ServiceRequest, ThreadMessage } from '@novelaxneko/contracts';
import { z } from 'zod';
import { all, audit, getSetting, now, one, run, setSetting } from '../db.js';
import {
    destroyAllSessions,
    getAdminById,
    hashPassword,
    passwordProblems,
    verifyPassword,
} from '../lib/auth.js';
import {
    decryptField,
    encryptField,
    keyedHash,
    randomToken,
} from '../lib/crypto.js';
import { availabilityLabel, normalizeAvailabilityStatus } from '../lib/availability.js';
import { clientIpHash, fail, requireAdmin } from '../lib/http.js';

const STATUSES = ['new', 'read', 'quoted', 'accepted', 'declined', 'archived'] as const;
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, 'not a valid calendar date');

interface RequestRow {
    id: number;
    public_id: string;
    access_token_enc: string;
    name_enc: string;
    email_enc: string;
    project_type_enc: string;
    budget_enc: string | null;
    deadline_enc: string | null;
    message_enc: string;
    status: string;
    admin_notes_enc: string;
    scheduled_start_enc: string | null;
    scheduled_end_enc: string | null;
    source: 'form' | 'manual';
    created_at: string;
    updated_at: string;
    msg_count: number;
    unread: number;
    last_message_at: string | null;
}

interface FoundRequest {
    id: number;
    public_id: string;
    status: string;
    scheduled_start_enc: string | null;
    scheduled_end_enc: string | null;
}

function exposeRequest(row: RequestRow): ServiceRequest {
    return {
        public_id: row.public_id,
        access_token: decryptField(row.access_token_enc, 'thread.token'),
        name: decryptField(row.name_enc, 'request.name'),
        email: decryptField(row.email_enc, 'request.email'),
        project_type: decryptField(row.project_type_enc, 'request.project_type'),
        budget: row.budget_enc ? decryptField(row.budget_enc, 'request.budget') : null,
        deadline: row.deadline_enc ? decryptField(row.deadline_enc, 'request.deadline') : null,
        message: decryptField(row.message_enc, 'request.message'),
        status: row.status,
        admin_notes: decryptField(row.admin_notes_enc, 'request.notes'),
        scheduled_start: row.scheduled_start_enc
            ? decryptField(row.scheduled_start_enc, 'request.schedule_start') : null,
        scheduled_end: row.scheduled_end_enc
            ? decryptField(row.scheduled_end_enc, 'request.schedule_end') : null,
        source: row.source,
        created_at: row.created_at,
        updated_at: row.updated_at,
        msg_count: row.msg_count,
        unread: row.unread,
        last_message_at: row.last_message_at,
    };
}

async function findRequest(publicId: string): Promise<FoundRequest | undefined> {
    return one<FoundRequest>(
        `SELECT id, public_id, status, scheduled_start_enc, scheduled_end_enc
           FROM service_request WHERE public_id = ?`,
        [publicId],
    );
}

const DEFAULT_RATES: Record<string, number> = {
    NOK: 1, EUR: 11.7, USD: 10.5, GBP: 13.6, SEK: 1, DKK: 1.57,
};

async function readRates(): Promise<Record<string, number>> {
    try {
        const stored = await getSetting('fx_rates');
        if (!stored) return DEFAULT_RATES;
        const parsed = JSON.parse(stored) as unknown;
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? { ...DEFAULT_RATES, ...(parsed as Record<string, number>) }
            : DEFAULT_RATES;
    } catch {
        return DEFAULT_RATES;
    }
}

export default async function adminRoutes(app: FastifyInstance): Promise<void> {
    app.get('/admin/requests', async (req, reply) => {
        const session = await requireAdmin(req, reply);
        if (!session) return;
        const parsed = z.object({
            status: z.enum(['all', ...STATUSES]).default('all'),
            limit: z.coerce.number().int().min(1).max(100).default(50),
            offset: z.coerce.number().int().min(0).default(0),
        }).safeParse(req.query);
        if (!parsed.success) return fail(reply, 400, 'invalid_query');

        const { status, limit, offset } = parsed.data;
        const where = status === 'all' ? '' : 'WHERE r.status = ?';
        const values: unknown[] = status === 'all' ? [] : [status];
        values.push(limit, offset);
        const rows = await all<RequestRow>(
            `SELECT r.*,
                    (SELECT COUNT(*) FROM request_message m WHERE m.request_id = r.id) AS msg_count,
                    (SELECT COUNT(*) FROM request_message m
                      WHERE m.request_id = r.id AND m.author = 'client' AND m.read_by_admin = 0) AS unread,
                    (SELECT MAX(created_at) FROM request_message m WHERE m.request_id = r.id) AS last_message_at
               FROM service_request r ${where}
              ORDER BY r.created_at DESC LIMIT ? OFFSET ?`,
            values,
        );
        const totalRow = await one<{ n: number }>(
            `SELECT COUNT(*) AS n FROM service_request ${status === 'all' ? '' : 'WHERE status = ?'}`,
            status === 'all' ? [] : [status],
        );
        const statusRows = await all<{ status: string; n: number }>(
            'SELECT status, COUNT(*) AS n FROM service_request GROUP BY status',
        );
        const counts = Object.fromEntries(statusRows.map((row) => [row.status, row.n]));
        const response: RequestsPayload = {
            ok: true,
            requests: rows.map(exposeRequest),
            total: totalRow?.n ?? 0,
            counts,
        };
        return response;
    });

    app.post('/admin/requests', async (req, reply) => {
        if (!(await requireAdmin(req, reply))) return;
        const parsed = z.object({
            name: z.string().trim().min(1).max(80),
            projectType: z.enum(['gta-v-mlo', 'hard-surface-prop', 'environment', 'game-ready-asset', 'other']),
            email: z.string().trim().email().max(200).optional().or(z.literal('')),
            budget: z.string().trim().max(60).optional(),
            deadline: isoDate.nullable().optional(),
            scheduledStart: isoDate.nullable().optional(),
            scheduledEnd: isoDate.nullable().optional(),
            message: z.string().trim().max(4000).optional(),
            status: z.enum(STATUSES).optional(),
        }).strict().refine(
            (body) => !(body.scheduledStart && body.scheduledEnd) || body.scheduledStart <= body.scheduledEnd,
            'scheduledEnd must not be before scheduledStart',
        ).safeParse(req.body);
        if (!parsed.success) return fail(reply, 400, 'validation_failed', parsed.error.issues.map((issue) => issue.message));

        const body = parsed.data;
        const timestamp = now();
        const publicId = randomToken(9);
        const accessToken = randomToken(24);
        await run(
            `INSERT INTO service_request
                (public_id, access_token_hash, access_token_enc, name_enc, email_enc,
                 project_type_enc, budget_enc, deadline_enc, message_enc, status,
                 admin_notes_enc, ip_hash, source, scheduled_start_enc, scheduled_end_enc,
                 created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'manual', ?, ?, ?, ?)`,
            [
                publicId,
                keyedHash(accessToken, 'thread-token'),
                encryptField(accessToken, 'thread.token'),
                encryptField(body.name, 'request.name'),
                encryptField((body.email ?? '').toLowerCase(), 'request.email'),
                encryptField(body.projectType, 'request.project_type'),
                body.budget ? encryptField(body.budget, 'request.budget') : null,
                body.deadline ? encryptField(body.deadline, 'request.deadline') : null,
                encryptField(body.message ?? '', 'request.message'),
                body.status ?? 'accepted',
                encryptField('', 'request.notes'),
                body.scheduledStart ? encryptField(body.scheduledStart, 'request.schedule_start') : null,
                body.scheduledEnd ? encryptField(body.scheduledEnd, 'request.schedule_end') : null,
                timestamp,
                timestamp,
            ],
        );
        await audit('request.created_manually', {
            detail: publicId,
            ipHash: clientIpHash(req),
        });
        return { ok: true, id: publicId };
    });

    app.patch('/admin/requests/:id', async (req, reply) => {
        if (!(await requireAdmin(req, reply))) return;
        const params = z.object({ id: z.string().min(1).max(64) }).safeParse(req.params);
        const body = z.object({
            status: z.enum(STATUSES).optional(),
            notes: z.string().max(4000).optional(),
            scheduledStart: isoDate.nullable().optional(),
            scheduledEnd: isoDate.nullable().optional(),
        }).strict().refine(
            (value) => Object.values(value).some((item) => item !== undefined), 'nothing to update',
        ).safeParse(req.body);
        if (!params.success || !body.success) return fail(reply, 400, 'invalid_request');

        const existing = await findRequest(params.data.id);
        if (!existing) return fail(reply, 404, 'not_found');
        const currentStart = existing.scheduled_start_enc
            ? decryptField(existing.scheduled_start_enc, 'request.schedule_start') : null;
        const currentEnd = existing.scheduled_end_enc
            ? decryptField(existing.scheduled_end_enc, 'request.schedule_end') : null;
        const nextStart = body.data.scheduledStart !== undefined ? body.data.scheduledStart : currentStart;
        const nextEnd = body.data.scheduledEnd !== undefined ? body.data.scheduledEnd : currentEnd;
        if (nextStart && nextEnd && nextStart > nextEnd) return fail(reply, 400, 'invalid_schedule');

        const timestamp = now();
        if (body.data.status) {
            await run('UPDATE service_request SET status = ?, updated_at = ? WHERE public_id = ?',
                [body.data.status, timestamp, params.data.id]);
            await audit('request.status_changed', {
                detail: `${params.data.id} -> ${body.data.status}`, ipHash: clientIpHash(req),
            });
        }
        if (body.data.notes !== undefined) {
            await run('UPDATE service_request SET admin_notes_enc = ?, updated_at = ? WHERE public_id = ?',
                [encryptField(body.data.notes, 'request.notes'), timestamp, params.data.id]);
        }
        if (body.data.scheduledStart !== undefined) {
            await run('UPDATE service_request SET scheduled_start_enc = ?, updated_at = ? WHERE public_id = ?',
                [body.data.scheduledStart
                    ? encryptField(body.data.scheduledStart, 'request.schedule_start') : null,
                timestamp, params.data.id]);
        }
        if (body.data.scheduledEnd !== undefined) {
            await run('UPDATE service_request SET scheduled_end_enc = ?, updated_at = ? WHERE public_id = ?',
                [body.data.scheduledEnd
                    ? encryptField(body.data.scheduledEnd, 'request.schedule_end') : null,
                timestamp, params.data.id]);
        }
        return { ok: true };
    });

    app.get('/admin/requests/:id/thread', async (req, reply) => {
        if (!(await requireAdmin(req, reply))) return;
        const params = z.object({ id: z.string().min(1).max(64) }).safeParse(req.params);
        if (!params.success) return fail(reply, 400, 'invalid_request');
        const request = await findRequest(params.data.id);
        if (!request) return fail(reply, 404, 'not_found');
        await run(
            "UPDATE request_message SET read_by_admin = 1 WHERE request_id = ? AND author = 'client'",
            [request.id],
        );
        const rows = await all<{ author: 'client' | 'admin'; body_enc: string; created_at: string }>(
            'SELECT author, body_enc, created_at FROM request_message WHERE request_id = ? ORDER BY id ASC',
            [request.id],
        );
        const messages: ThreadMessage[] = rows.map((row) => ({
            author: row.author,
            body: decryptField(row.body_enc, 'message.body'),
            created_at: row.created_at,
        }));
        return { ok: true, messages };
    });

    app.post('/admin/requests/:id/reply', async (req, reply) => {
        if (!(await requireAdmin(req, reply))) return;
        const params = z.object({ id: z.string().min(1).max(64) }).safeParse(req.params);
        const body = z.object({
            message: z.string().trim().min(1).max(4000),
            status: z.enum(STATUSES).optional(),
        }).strict().safeParse(req.body);
        if (!params.success || !body.success) return fail(reply, 400, 'invalid_request');
        const request = await findRequest(params.data.id);
        if (!request) return fail(reply, 404, 'not_found');

        const timestamp = now();
        await run(
            `INSERT INTO request_message (request_id, author, body_enc, read_by_admin, created_at)
             VALUES (?, 'admin', ?, 1, ?)`,
            [request.id, encryptField(body.data.message, 'message.body'), timestamp],
        );
        await run(
            "UPDATE request_message SET read_by_admin = 1 WHERE request_id = ? AND author = 'client'",
            [request.id],
        );
        const nextStatus = body.data.status ?? (request.status === 'new' ? 'read' : null);
        if (nextStatus) {
            await run('UPDATE service_request SET status = ?, updated_at = ? WHERE public_id = ?',
                [nextStatus, timestamp, request.public_id]);
        }
        await audit('thread.admin_replied', { detail: request.public_id, ipHash: clientIpHash(req) });
        return reply.code(201).send({ ok: true, status: nextStatus ?? request.status });
    });

    app.delete('/admin/requests/:id', async (req, reply) => {
        if (!(await requireAdmin(req, reply))) return;
        const params = z.object({ id: z.string().min(1).max(64) }).safeParse(req.params);
        if (!params.success) return fail(reply, 400, 'invalid_request');
        const result = await run('DELETE FROM service_request WHERE public_id = ?', [params.data.id]);
        if (result.affectedRows === 0) return fail(reply, 404, 'not_found');
        await audit('request.deleted', { detail: params.data.id, ipHash: clientIpHash(req) });
        return { ok: true };
    });

    app.get('/admin/rates', async (req, reply) => {
        if (!(await requireAdmin(req, reply))) return;
        return { ok: true, base: await getSetting('fx_base') || 'NOK', rates: await readRates() };
    });

    app.put('/admin/rates', async (req, reply) => {
        if (!(await requireAdmin(req, reply))) return;
        const body = z.object({
            base: z.string().regex(/^[A-Z]{3}$/),
            rates: z.record(z.string().regex(/^[A-Z]{3}$/), z.number().positive().max(100000)),
        }).strict().safeParse(req.body);
        if (!body.success) return fail(reply, 400, 'invalid_request');
        await Promise.all([
            setSetting('fx_base', body.data.base),
            setSetting('fx_rates', JSON.stringify(body.data.rates)),
        ]);
        await audit('rates.updated', { detail: body.data.base, ipHash: clientIpHash(req) });
        return { ok: true };
    });

    app.get('/admin/availability', async (req, reply) => {
        if (!(await requireAdmin(req, reply))) return;
        const [storedStatus, accepting] = await Promise.all([
            getSetting('availability_status'), getSetting('accepting_requests'),
        ]);
        const status = normalizeAvailabilityStatus(storedStatus);
        return { ok: true, status, message: availabilityLabel(status), acceptingRequests: accepting === '1' };
    });

    app.put('/admin/availability', async (req, reply) => {
        if (!(await requireAdmin(req, reply))) return;
        const body = z.object({
            status: z.enum(['available', 'limited', 'unavailable']),
            acceptingRequests: z.boolean(),
        }).strict().safeParse(req.body);
        if (!body.success) return fail(reply, 400, 'validation_failed');
        await Promise.all([
            setSetting('availability_status', body.data.status),
            setSetting('availability_message', availabilityLabel(body.data.status)),
            setSetting('accepting_requests', body.data.acceptingRequests ? '1' : '0'),
        ]);
        await audit('availability.updated', {
            detail: `${body.data.status} / accepting=${body.data.acceptingRequests}`,
            ipHash: clientIpHash(req),
        });
        return { ok: true };
    });

    app.post('/admin/password', async (req, reply) => {
        const session = await requireAdmin(req, reply);
        if (!session) return;
        const body = z.object({
            currentPassword: z.string().min(1).max(200),
            newPassword: z.string().min(1).max(200),
        }).strict().safeParse(req.body);
        if (!body.success) return fail(reply, 400, 'invalid_request');
        const user = await getAdminById(session.userId);
        if (!user) return fail(reply, 500, 'no_admin');
        if (!(await verifyPassword(user.password_hash, body.data.currentPassword))) {
            await audit('password.change_failed', { ipHash: clientIpHash(req) });
            return fail(reply, 403, 'wrong_password');
        }
        const problems = passwordProblems(body.data.newPassword);
        if (problems.length > 0) return fail(reply, 400, 'weak_password', problems);
        await run('UPDATE admin_user SET password_hash = ?, password_changed_at = ? WHERE id = ?',
            [await hashPassword(body.data.newPassword), now(), user.id]);
        await destroyAllSessions(user.id);
        await audit('password.changed', { ipHash: clientIpHash(req) });
        return { ok: true, reauthRequired: true };
    });

    app.get('/admin/users', async (req, reply) => {
        if (!(await requireAdmin(req, reply))) return;
        const rows = await all<{
            id: number;
            username_enc: string;
            created_at: string;
            passkey_count: number;
        }>(
            `SELECT u.id, u.username_enc, u.created_at, COUNT(c.id) AS passkey_count
               FROM admin_user u
               LEFT JOIN webauthn_credential c ON c.user_id = u.id
              GROUP BY u.id, u.username_enc, u.created_at
              ORDER BY u.id`,
        );
        return {
            ok: true,
            users: rows.map((row) => ({
                id: row.id,
                username: decryptField(row.username_enc, 'admin.username'),
                createdAt: row.created_at,
                passkeyCount: Number(row.passkey_count),
            })),
        };
    });

    app.post('/admin/users', async (req, reply) => {
        const session = await requireAdmin(req, reply);
        if (!session) return;
        const parsed = z.object({
            username: z.string().trim().min(3).max(64)
                .regex(/^[\p{L}\p{N}_.-]+$/u),
            password: z.string().min(1).max(200),
        }).strict().safeParse(req.body);
        if (!parsed.success) return fail(reply, 400, 'invalid_request');

        const { username, password } = parsed.data;
        const usernameHash = keyedHash(username.toLowerCase(), 'username');
        if (await one<{ id: number }>('SELECT id FROM admin_user WHERE username_hash = ?', [usernameHash])) {
            return fail(reply, 409, 'username_taken');
        }
        const problems = passwordProblems(password);
        if (problems.length > 0) return fail(reply, 400, 'weak_password', problems);

        const timestamp = now();
        const result = await run(
            `INSERT INTO admin_user
                (username_hash, username_enc, password_hash, totp_secret_enc,
                 totp_last_step, recovery_code_hashes, failed_attempts, locked_until,
                 password_changed_at, created_at)
             VALUES (?, ?, ?, NULL, 0, NULL, 0, NULL, ?, ?)`,
            [
                usernameHash,
                encryptField(username, 'admin.username'),
                await hashPassword(password),
                timestamp,
                timestamp,
            ],
        );

        const creator = await getAdminById(session.userId);
        await audit('admin.user_created', {
            actor: creator?.username,
            detail: `created ${username}`,
            ipHash: clientIpHash(req),
        });

        return reply.code(201).send({
            ok: true,
            user: { id: result.insertId, username, createdAt: timestamp, passkeyCount: 0 },
        });
    });

    app.get('/admin/audit', async (req, reply) => {
        if (!(await requireAdmin(req, reply))) return;
        const rows = await all<{
            at: string; action: string; actor_enc: string | null; detail_enc: string | null;
        }>('SELECT at, action, actor_enc, detail_enc FROM audit_log ORDER BY id DESC LIMIT 100');
        return {
            ok: true,
            entries: rows.map((row) => ({
                at: row.at,
                action: row.action,
                actor: row.actor_enc ? decryptField(row.actor_enc, 'audit.actor') : null,
                detail: row.detail_enc ? decryptField(row.detail_enc, 'audit.detail') : null,
            })),
        };
    });
}
