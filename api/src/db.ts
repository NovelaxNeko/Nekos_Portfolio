import mariadb, { type PoolConnection } from 'mariadb';
import { env } from './env.js';
import { decryptField, encryptField } from './lib/crypto.js';

export const pool = mariadb.createPool({
    host: env.DATABASE_HOST,
    port: env.DATABASE_PORT,
    user: env.DATABASE_USER,
    password: env.DATABASE_PASSWORD,
    database: env.DATABASE_NAME,
    connectionLimit: env.DATABASE_CONNECTION_LIMIT,
    acquireTimeout: 10_000,
    bigIntAsNumber: true,
    insertIdAsNumber: true,
    ...(env.DATABASE_SSL
        ? { ssl: env.DATABASE_SSL_CA ? { ca: env.DATABASE_SSL_CA, rejectUnauthorized: true } : true }
        : {}),
});

type QueryTarget = Pick<PoolConnection, 'query'>;

export interface RunResult {
    affectedRows: number;
    insertId?: number;
}

export async function all<T>(sql: string, values: unknown[] = [], target: QueryTarget = pool): Promise<T[]> {
    const rows = await target.query(sql, values) as unknown as T[];
    return Array.from(rows);
}

export async function one<T>(sql: string, values: unknown[] = [], target: QueryTarget = pool): Promise<T | undefined> {
    return (await all<T>(sql, values, target))[0];
}

export async function run(sql: string, values: unknown[] = [], target: QueryTarget = pool): Promise<RunResult> {
    const result = await target.query(sql, values) as unknown as RunResult;
    return result;
}

export async function transaction<T>(work: (connection: PoolConnection) => Promise<T>): Promise<T> {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();
        const result = await work(connection);
        await connection.commit();
        return result;
    } catch (err) {
        await connection.rollback();
        throw err;
    } finally {
        connection.release();
    }
}

export const now = (): string => new Date().toISOString();

const schema = [
    `CREATE TABLE IF NOT EXISTS admin_user (
        id TINYINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        username_hash CHAR(64) NOT NULL UNIQUE,
        username_enc TEXT NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        totp_secret_enc TEXT NULL,
        totp_last_step BIGINT NOT NULL DEFAULT 0,
        totp_confirmed_at VARCHAR(30) NULL,
        recovery_code_hashes JSON NULL,
        failed_attempts INT NOT NULL DEFAULT 0,
        locked_until VARCHAR(30) NULL,
        password_changed_at VARCHAR(30) NOT NULL,
        created_at VARCHAR(30) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS admin_session (
        id_hash CHAR(64) PRIMARY KEY,
        user_id TINYINT UNSIGNED NOT NULL,
        created_at VARCHAR(30) NOT NULL,
        last_seen_at VARCHAR(30) NOT NULL,
        expires_at VARCHAR(30) NOT NULL,
        ip_hash CHAR(64) NULL,
        user_agent_hash CHAR(64) NULL,
        INDEX idx_session_expires (expires_at),
        CONSTRAINT fk_session_user FOREIGN KEY (user_id) REFERENCES admin_user(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS service_request (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        public_id VARCHAR(32) NOT NULL UNIQUE,
        access_token_hash CHAR(64) NOT NULL UNIQUE,
        access_token_enc TEXT NOT NULL,
        name_enc TEXT NOT NULL,
        email_enc TEXT NOT NULL,
        project_type_enc TEXT NOT NULL,
        budget_enc TEXT NULL,
        deadline_enc TEXT NULL,
        message_enc LONGTEXT NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'new',
        admin_notes_enc LONGTEXT NOT NULL,
        ip_hash CHAR(64) NULL,
        source VARCHAR(20) NOT NULL DEFAULT 'form',
        scheduled_start_enc TEXT NULL,
        scheduled_end_enc TEXT NULL,
        created_at VARCHAR(30) NOT NULL,
        updated_at VARCHAR(30) NOT NULL,
        INDEX idx_request_status (status),
        INDEX idx_request_created (created_at),
        CONSTRAINT chk_request_status CHECK (status IN ('new','read','quoted','accepted','declined','archived')),
        CONSTRAINT chk_request_source CHECK (source IN ('form','manual'))
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS request_message (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        request_id BIGINT UNSIGNED NOT NULL,
        author VARCHAR(10) NOT NULL,
        body_enc LONGTEXT NOT NULL,
        read_by_admin TINYINT(1) NOT NULL DEFAULT 0,
        read_by_client TINYINT(1) NOT NULL DEFAULT 0,
        ip_hash CHAR(64) NULL,
        created_at VARCHAR(30) NOT NULL,
        INDEX idx_msg_request (request_id, id),
        CONSTRAINT chk_message_author CHECK (author IN ('client','admin')),
        CONSTRAINT fk_message_request FOREIGN KEY (request_id) REFERENCES service_request(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS webauthn_credential (
        id VARCHAR(512) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
        user_id TINYINT UNSIGNED NOT NULL,
        public_key TEXT NOT NULL,
        counter BIGINT NOT NULL DEFAULT 0,
        transports VARCHAR(255) NOT NULL DEFAULT '',
        device_type VARCHAR(40) NOT NULL DEFAULT '',
        backed_up TINYINT(1) NOT NULL DEFAULT 0,
        label_enc TEXT NOT NULL,
        created_at VARCHAR(30) NOT NULL,
        last_used_at VARCHAR(30) NULL,
        INDEX idx_cred_user (user_id),
        CONSTRAINT fk_credential_user FOREIGN KEY (user_id) REFERENCES admin_user(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS settings (
        setting_key VARCHAR(100) PRIMARY KEY,
        value_text LONGTEXT NOT NULL,
        updated_at VARCHAR(30) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS secret_settings (
        setting_key VARCHAR(100) PRIMARY KEY,
        value_enc LONGTEXT NOT NULL,
        updated_at VARCHAR(30) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS audit_log (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        at VARCHAR(30) NOT NULL,
        action VARCHAR(80) NOT NULL,
        actor_enc TEXT NULL,
        detail_enc LONGTEXT NULL,
        ip_hash CHAR(64) NULL,
        INDEX idx_audit_at (at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

/**
 * Older installations deliberately allowed one administrator (id = 1).
 * Remove only that named check and add AUTO_INCREMENT in place. Foreign keys,
 * the existing account, sessions and passkeys keep their original IDs.
 */
async function migrateAdminUsers(connection: PoolConnection): Promise<void> {
    const constraints = await all<{ CONSTRAINT_NAME: string }>(
        `SELECT CONSTRAINT_NAME
           FROM information_schema.TABLE_CONSTRAINTS
          WHERE TABLE_SCHEMA = DATABASE()
            AND TABLE_NAME = 'admin_user'
            AND CONSTRAINT_NAME = 'chk_single_admin'`,
        [],
        connection,
    );
    if (constraints.length > 0) {
        await connection.query('ALTER TABLE admin_user DROP CONSTRAINT chk_single_admin');
    }
    // Checked through information_schema instead of `ADD COLUMN IF NOT EXISTS`,
    // which is MariaDB-only and a syntax error on MySQL.
    const columns = await all<{ COLUMN_NAME: string; EXTRA: string }>(
        `SELECT COLUMN_NAME, EXTRA
           FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE()
            AND TABLE_NAME = 'admin_user'
            AND COLUMN_NAME IN ('id', 'totp_confirmed_at')`,
        [],
        connection,
    );
    const idColumn = columns.find((column) => column.COLUMN_NAME === 'id');
    if (idColumn && !/auto_increment/i.test(idColumn.EXTRA)) {
        await connection.query(
            'ALTER TABLE admin_user MODIFY id TINYINT UNSIGNED NOT NULL AUTO_INCREMENT',
        );
    }
    if (!columns.some((column) => column.COLUMN_NAME === 'totp_confirmed_at')) {
        await connection.query(
            'ALTER TABLE admin_user ADD COLUMN totp_confirmed_at VARCHAR(30) NULL AFTER totp_last_step',
        );
    }

    const first = await all<{ id: number }>(
        'SELECT id FROM admin_user ORDER BY id LIMIT 1', [], connection,
    );
    if (first[0]) {
        // The original account predates the confirmation column but already
        // completed the site's setup flow. Other legacy accounts count as
        // confirmed only after a TOTP was actually consumed.
        await connection.query(
            `UPDATE admin_user
                SET totp_confirmed_at = created_at
              WHERE totp_confirmed_at IS NULL
                AND totp_secret_enc IS NOT NULL
                AND (id = ? OR totp_last_step > 0)`,
            [first[0].id],
        );
    }
    // Accounts created by the short-lived old admin UI received a secret
    // before the user ever saw or confirmed it. Clear only those unconfirmed
    // values so the owner is led through first-login enrolment.
    await connection.query(
        `DELETE s FROM admin_session s
          JOIN admin_user u ON u.id = s.user_id
         WHERE u.totp_confirmed_at IS NULL`,
    );
    await connection.query(
        `UPDATE admin_user
            SET totp_secret_enc = NULL, totp_last_step = 0, recovery_code_hashes = NULL
          WHERE totp_confirmed_at IS NULL`,
    );
}

const SETTING_DEFAULTS: Record<string, string> = {
    availability_status: 'available',
    availability_message: 'Available',
    accepting_requests: '1',
};

export async function initDb(): Promise<void> {
    const connection = await pool.getConnection();
    try {
        for (const statement of schema) await connection.query(statement);
        await migrateAdminUsers(connection);
        for (const [key, value] of Object.entries(SETTING_DEFAULTS)) {
            await connection.query(
                `INSERT IGNORE INTO settings (setting_key, value_text, updated_at) VALUES (?, ?, ?)`,
                [key, value, now()],
            );
        }
    } finally {
        connection.release();
    }
}

export async function getSetting(key: string): Promise<string> {
    const row = await one<{ value_text: string }>(
        'SELECT value_text FROM settings WHERE setting_key = ?', [key],
    );
    return row?.value_text ?? SETTING_DEFAULTS[key] ?? '';
}

export async function setSetting(key: string, value: string): Promise<void> {
    await run(
        `INSERT INTO settings (setting_key, value_text, updated_at) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE value_text = VALUES(value_text), updated_at = VALUES(updated_at)`,
        [key, value, now()],
    );
}

export async function getSecretSetting(key: string): Promise<string> {
    const row = await one<{ value_enc: string }>(
        'SELECT value_enc FROM secret_settings WHERE setting_key = ?', [key],
    );
    return row ? decryptField(row.value_enc, 'setting.secret') : '';
}

export async function setSecretSetting(key: string, value: string): Promise<void> {
    await run(
        `INSERT INTO secret_settings (setting_key, value_enc, updated_at) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE value_enc = VALUES(value_enc), updated_at = VALUES(updated_at)`,
        [key, encryptField(value, 'setting.secret'), now()],
    );
}

export async function audit(
    action: string,
    options: { actor?: string; detail?: string; ipHash?: string } = {},
): Promise<void> {
    await run(
        'INSERT INTO audit_log (at, action, actor_enc, detail_enc, ip_hash) VALUES (?, ?, ?, ?, ?)',
        [
            now(),
            action,
            options.actor ? encryptField(options.actor, 'audit.actor') : null,
            options.detail ? encryptField(options.detail, 'audit.detail') : null,
            options.ipHash ?? null,
        ],
    );
}

export async function housekeeping(): Promise<void> {
    await run('DELETE FROM admin_session WHERE expires_at < ?', [now()]);
    await run(
        `DELETE FROM audit_log WHERE id NOT IN (
            SELECT id FROM (SELECT id FROM audit_log ORDER BY id DESC LIMIT 5000) recent
        )`,
    );
}

export async function closeDb(): Promise<void> {
    await pool.end();
}
