import argon2 from 'argon2';
import { audit, now, one, run } from '../db.js';
import { devSkip2fa, isProd } from '../env.js';
import {
    decryptField,
    deriveCsrfToken,
    encryptField,
    generateRecoveryCodes,
    keyedHash,
    randomToken,
    safeEqual,
    verifyTotp,
} from './crypto.js';

const ARGON_OPTS = {
    type: argon2.argon2id,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
} as const;

export function hashPassword(plain: string): Promise<string> {
    return argon2.hash(plain, ARGON_OPTS);
}

export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
    try {
        return await argon2.verify(hash, plain);
    } catch {
        return false;
    }
}

export function passwordProblems(password: string): string[] {
    const problems: string[] = [];
    if (password.length < 12) problems.push('must be at least 12 characters');
    if (password.length > 200) problems.push('must be at most 200 characters');
    if (!/[a-z]/.test(password)) problems.push('needs a lowercase letter');
    if (!/[A-Z]/.test(password)) problems.push('needs an uppercase letter');
    if (!/\d/.test(password)) problems.push('needs a digit');
    if (/^(.)\1+$/.test(password)) problems.push('must not be one repeated character');
    const weak = ['password', 'qwerty', '123456', 'letmein', 'admin', 'welcome', 'novelax'];
    if (weak.some((word) => password.toLowerCase().includes(word))) problems.push('contains a common word');
    return problems;
}

interface AdminRow {
    id: number;
    username_hash: string;
    username_enc: string;
    password_hash: string;
    totp_secret_enc: string | null;
    totp_last_step: number;
    totp_confirmed_at: string | null;
    recovery_code_hashes: string[] | string | null;
    failed_attempts: number;
    locked_until: string | null;
}

export interface AdminUser extends Omit<AdminRow, 'username_enc'> {
    username: string;
}

function exposeAdmin(row: AdminRow | undefined): AdminUser | undefined {
    if (!row) return undefined;
    return { ...row, username: decryptField(row.username_enc, 'admin.username') };
}

export async function getAdmin(): Promise<AdminUser | undefined> {
    return exposeAdmin(await one<AdminRow>('SELECT * FROM admin_user ORDER BY id LIMIT 1'));
}

export async function getAdminById(userId: number): Promise<AdminUser | undefined> {
    return exposeAdmin(await one<AdminRow>('SELECT * FROM admin_user WHERE id = ?', [userId]));
}

export async function getAdminByUsername(username: string): Promise<AdminUser | undefined> {
    return exposeAdmin(await one<AdminRow>(
        'SELECT * FROM admin_user WHERE username_hash = ?',
        [keyedHash(username.trim().toLowerCase(), 'username')],
    ));
}

function lockDurationMs(attempts: number): number {
    if (attempts < 5) return 0;
    return Math.min(2 ** (attempts - 5) * 60_000, 60 * 60_000);
}

function recoveryHashes(value: AdminRow['recovery_code_hashes']): string[] {
    if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
    if (!value) return [];
    try {
        const parsed = JSON.parse(value) as unknown;
        return Array.isArray(parsed)
            ? parsed.filter((item): item is string => typeof item === 'string')
            : [];
    } catch {
        return [];
    }
}

export type LoginFailure =
    | { ok: false; reason: 'invalid' | 'locked'; retryAfterSec?: number };

export type PrimaryLoginResult =
    | { ok: true; userId: number; username: string; requiresSecondFactorEnrollment: boolean }
    | LoginFailure;

export type SecondFactorResult =
    | { ok: true; userId: number; username: string }
    | LoginFailure;

async function activeLock(
    user: AdminUser,
    actor: string,
    ipHash: string,
): Promise<LoginFailure | null> {
    if (!user.locked_until) return null;
    const remainingMs = Date.parse(user.locked_until) - Date.now();
    if (remainingMs <= 0) return null;
    await audit('login.locked', { actor, ipHash });
    return { ok: false, reason: 'locked', retryAfterSec: Math.ceil(remainingMs / 1000) };
}

async function recordFailedAttempt(
    user: AdminUser,
    detail: string,
    ipHash: string,
): Promise<LoginFailure> {
    const attempts = user.failed_attempts + 1;
    const lockMs = lockDurationMs(attempts);
    await run(
        'UPDATE admin_user SET failed_attempts = ?, locked_until = ? WHERE id = ?',
        [attempts, lockMs ? new Date(Date.now() + lockMs).toISOString() : null, user.id],
    );
    await audit('login.failed', {
        actor: user.username,
        ipHash,
        detail: `${detail}; attempt ${attempts}${lockMs ? ` - locked ${Math.round(lockMs / 1000)}s` : ''}`,
    });
    return { ok: false, reason: 'invalid' };
}

/** First phase: validate only the username and password. */
export async function verifyPrimaryCredentials(
    username: string,
    password: string,
    ipHash: string,
): Promise<PrimaryLoginResult> {
    const user = await getAdminByUsername(username);
    if (!user) {
        await argon2.hash('timing-equaliser', ARGON_OPTS);
        await audit('login.failed', { actor: username.slice(0, 64), ipHash, detail: 'invalid credentials' });
        return { ok: false, reason: 'invalid' };
    }

    const lock = await activeLock(user, username, ipHash);
    if (lock) return lock;

    const passwordOk = await verifyPassword(user.password_hash, password);

    if (!passwordOk) return recordFailedAttempt(user, 'invalid credentials', ipHash);

    await audit('login.password_verified', { actor: user.username, ipHash });
    return {
        ok: true,
        userId: user.id,
        username: user.username,
        requiresSecondFactorEnrollment: !user.totp_secret_enc || !user.totp_confirmed_at,
    };
}

/** Second phase: validate TOTP/recovery only after a password challenge. */
export async function verifySecondFactor(
    userId: number,
    secondFactor: string,
    ipHash: string,
): Promise<SecondFactorResult> {
    const user = await getAdminById(userId);
    if (!user) return { ok: false, reason: 'invalid' };

    const lock = await activeLock(user, user.username, ipHash);
    if (lock) return lock;

    let factorOk = false;
    let matchedStep = -1;
    let usedRecoveryHash: string | null = null;

    if (devSkip2fa) {
        factorOk = true;
    } else if (user.totp_secret_enc && user.totp_confirmed_at) {
        const secret = decryptField(user.totp_secret_enc, 'admin.totp');
        const result = verifyTotp(secret, secondFactor);
        if (result.ok && result.step > user.totp_last_step) {
            factorOk = true;
            matchedStep = result.step;
        } else if (!result.ok && user.recovery_code_hashes) {
            const hashes = recoveryHashes(user.recovery_code_hashes);
            const candidate = keyedHash(secondFactor.trim(), 'recovery-code');
            const hit = hashes.find((hash) => safeEqual(hash, candidate));
            if (hit) {
                factorOk = true;
                usedRecoveryHash = hit;
            }
        }
    }

    if (!factorOk) {
        return recordFailedAttempt(user, 'invalid second factor', ipHash);
    }

    if (matchedStep >= 0) {
        const consumed = await run(
            'UPDATE admin_user SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?',
            [matchedStep, user.id, matchedStep],
        );
        if (consumed.affectedRows === 0) {
            await audit('login.totp_replay_blocked', { actor: user.username, ipHash });
            return { ok: false, reason: 'invalid' };
        }
    }
    await run('UPDATE admin_user SET failed_attempts = 0, locked_until = NULL WHERE id = ?', [user.id]);
    if (usedRecoveryHash && user.recovery_code_hashes) {
        const hashes = recoveryHashes(user.recovery_code_hashes);
        await run('UPDATE admin_user SET recovery_code_hashes = ? WHERE id = ?', [
            JSON.stringify(hashes.filter((hash) => hash !== usedRecoveryHash)), user.id,
        ]);
        await audit('login.recovery_code_used', { actor: user.username, ipHash });
    }
    if (devSkip2fa) await audit('login.dev_2fa_bypassed', { actor: user.username, ipHash });
    await audit('login.success', { actor: user.username, ipHash });
    return { ok: true, userId: user.id, username: user.username };
}

export type SecondFactorEnrollmentResult =
    | { ok: true; userId: number; username: string; recoveryCodes: string[] }
    | LoginFailure;

/** Confirm and persist a new user's TOTP only after their first valid code. */
export async function enrollSecondFactor(
    userId: number,
    secret: string,
    code: string,
    ipHash: string,
): Promise<SecondFactorEnrollmentResult> {
    const user = await getAdminById(userId);
    if (!user || user.totp_confirmed_at) return { ok: false, reason: 'invalid' };

    const lock = await activeLock(user, user.username, ipHash);
    if (lock) return lock;

    const verified = verifyTotp(secret, code);
    if (!verified.ok) return recordFailedAttempt(user, 'invalid 2FA enrolment code', ipHash);

    const recoveryCodes = generateRecoveryCodes();
    const timestamp = now();
    const saved = await run(
        `UPDATE admin_user
            SET totp_secret_enc = ?, totp_last_step = ?, totp_confirmed_at = ?,
                recovery_code_hashes = ?, failed_attempts = 0, locked_until = NULL
          WHERE id = ? AND totp_confirmed_at IS NULL`,
        [
            encryptField(secret, 'admin.totp'),
            verified.step,
            timestamp,
            JSON.stringify(recoveryCodes.map((recoveryCode) => keyedHash(recoveryCode, 'recovery-code'))),
            user.id,
        ],
    );
    if (saved.affectedRows === 0) return { ok: false, reason: 'invalid' };

    await audit('admin.2fa_enrolled', { actor: user.username, ipHash });
    await audit('login.success', { actor: user.username, ipHash });
    return { ok: true, userId: user.id, username: user.username, recoveryCodes };
}

const IDLE_TIMEOUT_MS = 30 * 60_000;
const ABSOLUTE_TIMEOUT_MS = 12 * 60 * 60_000;
export const SESSION_COOKIE = isProd ? '__Host-sid' : 'sid';

export interface NewSession { token: string; csrfToken: string }

export async function createSession(userId: number, ipHash: string, userAgent: string): Promise<NewSession> {
    const token = randomToken();
    const timestamp = now();
    await run(
        `INSERT INTO admin_session
            (id_hash, user_id, created_at, last_seen_at, expires_at, ip_hash, user_agent_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
            keyedHash(token, 'session'), userId, timestamp, timestamp,
            new Date(Date.now() + IDLE_TIMEOUT_MS).toISOString(), ipHash,
            userAgent ? keyedHash(userAgent.slice(0, 256), 'session-user-agent') : null,
        ],
    );
    return { token, csrfToken: deriveCsrfToken(token) };
}

interface SessionRow {
    id_hash: string;
    user_id: number;
    created_at: string;
    expires_at: string;
}

export interface ActiveSession { id: string; userId: number; csrfToken: string }

export async function validateSession(token: string): Promise<ActiveSession | null> {
    const id = keyedHash(token, 'session');
    const row = await one<SessionRow>('SELECT * FROM admin_session WHERE id_hash = ?', [id]);
    if (!row) return null;
    if (Date.parse(row.expires_at) < Date.now() || Date.now() - Date.parse(row.created_at) > ABSOLUTE_TIMEOUT_MS) {
        await run('DELETE FROM admin_session WHERE id_hash = ?', [id]);
        return null;
    }
    await run(
        'UPDATE admin_session SET last_seen_at = ?, expires_at = ? WHERE id_hash = ?',
        [now(), new Date(Date.now() + IDLE_TIMEOUT_MS).toISOString(), id],
    );
    return { id, userId: row.user_id, csrfToken: deriveCsrfToken(token) };
}

export async function destroySession(token: string): Promise<void> {
    await run('DELETE FROM admin_session WHERE id_hash = ?', [keyedHash(token, 'session')]);
}

export async function destroyAllSessions(userId: number): Promise<void> {
    await run('DELETE FROM admin_session WHERE user_id = ?', [userId]);
}

export async function clearLoginLockout(userId: number): Promise<void> {
    await run('UPDATE admin_user SET failed_attempts = 0, locked_until = NULL WHERE id = ?', [userId]);
}
