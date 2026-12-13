import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { after, test } from 'node:test';
import mariadb from 'mariadb';

const testDatabase = process.env.TEST_DATABASE_NAME;
const integration = testDatabase ? test : test.skip;
let child: ChildProcess | null = null;

async function freePort(): Promise<number> {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    server.close();
    await once(server, 'close');
    return port;
}

async function waitForHealth(base: string): Promise<void> {
    for (let attempt = 0; attempt < 80; attempt++) {
        try {
            const response = await fetch(`${base}/healthz`);
            if (response.ok) return;
        } catch { /* server still booting */ }
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error('API did not become healthy');
}

async function waitForOutput(output: string[], pattern: RegExp): Promise<RegExpMatchArray> {
    for (let attempt = 0; attempt < 40; attempt++) {
        const match = output.join('').match(pattern);
        if (match) return match;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Expected startup output was not written.\n${output.join('')}`);
}

function responseCookie(response: Response, name: string): string | undefined {
    const headers = (response.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.()
        ?? [response.headers.get('set-cookie') ?? ''];
    for (const header of headers) {
        const match = header.match(new RegExp(`(?:^|,\\s*)${name}=([^;]*)`));
        if (match?.[1]) return `${name}=${match[1]}`;
    }
    return undefined;
}

function currentTotp(secretBase32: string): string {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = 0;
    let value = 0;
    const bytes: number[] = [];
    for (const character of secretBase32.toUpperCase()) {
        const index = alphabet.indexOf(character);
        assert.notEqual(index, -1);
        value = (value << 5) | index;
        bits += 5;
        if (bits >= 8) {
            bytes.push((value >>> (bits - 8)) & 0xff);
            bits -= 8;
        }
    }
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
    const digest = createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
    const offset = digest[digest.length - 1]! & 0x0f;
    const binary =
        ((digest[offset]! & 0x7f) << 24) |
        ((digest[offset + 1]! & 0xff) << 16) |
        ((digest[offset + 2]! & 0xff) << 8) |
        (digest[offset + 3]! & 0xff);
    return (binary % 1_000_000).toString().padStart(6, '0');
}

async function resetTestDatabase(name: string): Promise<void> {
    if (!/^[A-Za-z0-9_]+_test$/.test(name)) {
        throw new Error('TEST_DATABASE_NAME must end in _test before the test may reset it');
    }
    let connection: Awaited<ReturnType<typeof mariadb.createConnection>> | undefined;
    let lastError: unknown;
    for (let attempt = 0; attempt < 30 && !connection; attempt++) {
        try {
            connection = await mariadb.createConnection({
                host: process.env.TEST_DATABASE_HOST ?? '127.0.0.1',
                port: Number(process.env.TEST_DATABASE_PORT ?? '3306'),
                user: process.env.TEST_DATABASE_USER ?? 'root',
                password: process.env.TEST_DATABASE_PASSWORD ?? '',
            });
        } catch (err) {
            lastError = err;
            await new Promise((resolve) => setTimeout(resolve, 500));
        }
    }
    if (!connection) throw lastError ?? new Error('MariaDB did not become ready');
    try {
        await connection.query(`DROP DATABASE IF EXISTS \`${name}\``);
        await connection.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
        await connection.query(`USE \`${name}\``);
        // Recreate the original single-admin schema so app startup exercises
        // the in-place migration while child tables add their foreign keys.
        await connection.query(
            `CREATE TABLE admin_user (
                id TINYINT UNSIGNED PRIMARY KEY,
                username_hash CHAR(64) NOT NULL UNIQUE,
                username_enc TEXT NOT NULL,
                password_hash VARCHAR(255) NOT NULL,
                totp_secret_enc TEXT NULL,
                totp_last_step BIGINT NOT NULL DEFAULT 0,
                recovery_code_hashes JSON NULL,
                failed_attempts INT NOT NULL DEFAULT 0,
                locked_until VARCHAR(30) NULL,
                password_changed_at VARCHAR(30) NOT NULL,
                created_at VARCHAR(30) NOT NULL,
                CONSTRAINT chk_single_admin CHECK (id = 1)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
        );
    } finally {
        await connection.end();
    }
}

after(async () => {
    if (child && child.exitCode === null) {
        child.kill('SIGTERM');
        await once(child, 'exit');
    }
});

integration('complete encrypted enquiry and conversation flow', async () => {
    await resetTestDatabase(testDatabase!);
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const appOrigin = 'http://localhost:3000';
    const sessionSecret = '11'.repeat(32);
    const hashSecret = '22'.repeat(32);
    const encryptionKey = '33'.repeat(32);
    const output: string[] = [];

    const appProcess = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
        cwd: process.cwd(),
        env: {
            ...process.env,
            NODE_ENV: 'test',
            PORT: String(port),
            HOST: '127.0.0.1',
            SESSION_SECRET: sessionSecret,
            HASH_SECRET: hashSecret,
            DATA_ENCRYPTION_KEY: encryptionKey,
            ALLOWED_ORIGIN: appOrigin,
            PUBLIC_URL: base,
            DATABASE_HOST: process.env.TEST_DATABASE_HOST ?? '127.0.0.1',
            DATABASE_PORT: process.env.TEST_DATABASE_PORT ?? '3306',
            DATABASE_USER: process.env.TEST_DATABASE_USER ?? 'root',
            DATABASE_PASSWORD: process.env.TEST_DATABASE_PASSWORD ?? '',
            DATABASE_NAME: testDatabase!,
            DATABASE_SSL: '0',
            TRUST_PROXY: '0',
            DEV_SKIP_2FA: '0',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    child = appProcess;
    appProcess.stdout.on('data', (chunk) => output.push(chunk.toString()));
    appProcess.stderr.on('data', (chunk) => output.push(chunk.toString()));
    await waitForHealth(base).catch((err) => {
        throw new Error(`${String(err)}\n${output.join('')}`);
    });

    const tokenMatch = await waitForOutput(output, /#token=([\w-]+)/);
    assert.ok(tokenMatch?.[1], 'setup token should be printed once');
    const setupToken = tokenMatch[1];
    const password = 'Correct-Horse-2026';

    let response = await fetch(`${base}/setup/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: appOrigin },
        body: JSON.stringify({ token: setupToken, username: 'owner', password }),
    });
    assert.equal(response.status, 201);
    const enrolment = await response.json() as { secret: string; recoveryCodes: string[] };
    assert.equal(enrolment.recoveryCodes.length, 10);

    response = await fetch(`${base}/auth/login/password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: appOrigin },
        body: JSON.stringify({ username: 'owner', password }),
    });
    assert.equal(response.status, 200);
    const passwordResult = await response.json() as { next: string };
    assert.equal(passwordResult.next, 'second-factor');
    const preAuthCookie = responseCookie(response, 'preauth');
    assert.ok(preAuthCookie);

    response = await fetch(`${base}/auth/login/2fa`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: appOrigin, cookie: preAuthCookie! },
        body: JSON.stringify({ code: enrolment.recoveryCodes[0] }),
    });
    assert.equal(response.status, 200);
    const login = await response.json() as { csrfToken: string };
    const cookie = responseCookie(response, 'sid');
    assert.ok(cookie);

    const secondPassword = 'Another-Horse-2026';
    response = await fetch(`${base}/admin/users`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json', cookie: cookie!, origin: appOrigin,
            'x-csrf-token': login.csrfToken,
        },
        body: JSON.stringify({ username: 'teammate', password: secondPassword }),
    });
    assert.equal(response.status, 201);
    const createdAdmin = await response.json() as {
        user: { id: number; username: string };
        secret?: string;
        recoveryCodes?: string[];
    };
    assert.equal(createdAdmin.user.id, 2);
    assert.equal(createdAdmin.user.username, 'teammate');
    assert.equal(createdAdmin.secret, undefined, 'creator must not receive another user\'s TOTP secret');
    assert.equal(createdAdmin.recoveryCodes, undefined, 'creator must not receive recovery codes');

    response = await fetch(`${base}/admin/users`, {
        headers: { cookie: cookie!, origin: appOrigin },
    });
    assert.equal(response.status, 200);
    const users = await response.json() as { users: Array<{ username: string }> };
    assert.deepEqual(users.users.map((user) => user.username), ['owner', 'teammate']);

    response = await fetch(`${base}/auth/login/password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: appOrigin },
        body: JSON.stringify({ username: 'teammate', password: secondPassword }),
    });
    assert.equal(response.status, 200);
    const enrollmentChallenge = await response.json() as {
        next: string;
        secret: string;
        otpauthUri: string;
        qrDataUri: string;
    };
    assert.equal(enrollmentChallenge.next, 'enroll-second-factor');
    assert.match(enrollmentChallenge.otpauthUri, /^otpauth:\/\/totp\//);
    assert.match(enrollmentChallenge.qrDataUri, /^data:image\/png;base64,/);
    const secondPreAuthCookie = responseCookie(response, 'preauth');
    assert.ok(secondPreAuthCookie);
    response = await fetch(`${base}/auth/login/2fa/enroll`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: appOrigin, cookie: secondPreAuthCookie! },
        body: JSON.stringify({ code: currentTotp(enrollmentChallenge.secret) }),
    });
    assert.equal(response.status, 200);
    const secondLogin = await response.json() as {
        csrfToken: string;
        username: string;
        recoveryCodes: string[];
    };
    assert.equal(secondLogin.recoveryCodes.length, 10);
    const secondCookie = responseCookie(response, 'sid');
    assert.ok(secondCookie);
    assert.equal(secondLogin.username, 'teammate');
    response = await fetch(`${base}/auth/me`, { headers: { cookie: secondCookie!, origin: appOrigin } });
    assert.equal(response.status, 200);
    assert.equal((await response.json() as { username: string }).username, 'teammate');

    const availabilityCases = [
        { status: 'available', message: 'Available', acceptingRequests: true },
        { status: 'limited', message: 'Limited', acceptingRequests: true },
        { status: 'unavailable', message: 'Not Available', acceptingRequests: false },
    ] as const;
    for (const availability of availabilityCases) {
        response = await fetch(`${base}/admin/availability`, {
            method: 'PUT',
            headers: {
                'content-type': 'application/json', cookie: cookie!, origin: appOrigin,
                'x-csrf-token': login.csrfToken,
            },
            body: JSON.stringify({
                status: availability.status,
                acceptingRequests: availability.acceptingRequests,
            }),
        });
        assert.equal(response.status, 200);

        response = await fetch(`${base}/api/availability`);
        assert.equal(response.status, 200);
        assert.match(response.headers.get('cache-control') ?? '', /no-store/);
        assert.deepEqual(await response.json(), availability);
    }

    // Leave the public request form enabled for the enquiry flow below.
    response = await fetch(`${base}/admin/availability`, {
        method: 'PUT',
        headers: {
            'content-type': 'application/json', cookie: cookie!, origin: appOrigin,
            'x-csrf-token': login.csrfToken,
        },
        body: JSON.stringify({ status: 'available', acceptingRequests: true }),
    });
    assert.equal(response.status, 200);

    const clientName = 'Encrypted Client';
    const clientMessage = 'Confidential dragon model brief';
    response = await fetch(`${base}/api/requests`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: appOrigin },
        body: JSON.stringify({
            name: clientName,
            email: 'private@example.com',
            projectType: 'game-ready-asset',
            budget: '1200 EUR',
            message: clientMessage,
            elapsedMs: 100,
        }),
    });
    assert.equal(response.status, 201, 'fast real submissions must not be silently discarded');
    const created = await response.json() as { id: string; token: string; threadPath: string };
    assert.match(created.threadPath, /^\/t#token=/);

    response = await fetch(`${base}/api/thread`, { headers: { 'x-thread-token': created.token } });
    assert.equal(response.status, 200);
    const thread = await response.json() as { request: { reference: string } };
    assert.equal(thread.request.reference, created.id);

    response = await fetch(`${base}/api/thread/reply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-thread-token': created.token },
        body: JSON.stringify({ message: 'Client follow-up' }),
    });
    assert.equal(response.status, 201);

    response = await fetch(`${base}/admin/requests`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json', cookie: cookie!, origin: appOrigin,
            'x-csrf-token': login.csrfToken,
        },
        body: JSON.stringify({
            name: 'Scheduled Client', email: 'schedule@example.com',
            projectType: 'environment', scheduledStart: '2026-09-01',
            scheduledEnd: '2026-09-12', message: 'Scheduled secret',
        }),
    });
    assert.equal(response.status, 200);
    const manual = await response.json() as { id: string };

    response = await fetch(`${base}/admin/requests?status=all`, {
        headers: { cookie: cookie!, origin: appOrigin },
    });
    assert.equal(response.status, 200);
    const adminList = await response.json() as {
        requests: Array<{ public_id: string; project_type: string; scheduled_start: string; scheduled_end: string }>;
    };
    const exposedManual = adminList.requests.find((item) => item.public_id === manual.id);
    assert.deepEqual(exposedManual && {
        projectType: exposedManual.project_type,
        start: exposedManual.scheduled_start,
        end: exposedManual.scheduled_end,
    }, { projectType: 'environment', start: '2026-09-01', end: '2026-09-12' });

    response = await fetch(`${base}/admin/requests/${created.id}/reply`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json', cookie: cookie!, origin: appOrigin,
            'x-csrf-token': login.csrfToken,
        },
        body: JSON.stringify({ message: 'Admin response', status: 'read' }),
    });
    assert.equal(response.status, 201);

    response = await fetch(`${base}/api/thread`, { headers: { 'x-thread-token': created.token } });
    const completed = await response.json() as { messages: Array<{ body: string }> };
    assert.deepEqual(completed.messages.map((message) => message.body), ['Client follow-up', 'Admin response']);

    // Inspect raw MariaDB values: plaintext client content and bearer tokens
    // must not exist in the table or secret settings.
    Object.assign(process.env, {
        NODE_ENV: 'test', SESSION_SECRET: sessionSecret, HASH_SECRET: hashSecret,
        DATA_ENCRYPTION_KEY: encryptionKey, ALLOWED_ORIGIN: appOrigin, PUBLIC_URL: base,
        DATABASE_HOST: process.env.TEST_DATABASE_HOST ?? '127.0.0.1',
        DATABASE_PORT: process.env.TEST_DATABASE_PORT ?? '3306',
        DATABASE_USER: process.env.TEST_DATABASE_USER ?? 'root',
        DATABASE_PASSWORD: process.env.TEST_DATABASE_PASSWORD ?? '',
        DATABASE_NAME: testDatabase!,
    });
    const connection = await mariadb.createConnection({
        host: process.env.TEST_DATABASE_HOST ?? '127.0.0.1',
        port: Number(process.env.TEST_DATABASE_PORT ?? '3306'),
        user: process.env.TEST_DATABASE_USER ?? 'root',
        password: process.env.TEST_DATABASE_PASSWORD ?? '',
        database: testDatabase!,
    });
    try {
        const rows = await connection.query(
            `SELECT access_token_hash, access_token_enc, name_enc, project_type_enc, message_enc
               FROM service_request WHERE public_id = ?`,
            [created.id],
        ) as Array<{
            access_token_hash: string; access_token_enc: string; name_enc: string;
            project_type_enc: string; message_enc: string;
        }>;
        const raw = rows[0];
        assert.ok(raw);
        assert.notEqual(raw.access_token_hash, created.token);
        assert.doesNotMatch(raw.access_token_enc, new RegExp(created.token));
        assert.doesNotMatch(raw.name_enc, new RegExp(clientName));
        assert.doesNotMatch(raw.project_type_enc, /game-ready-asset/);
        assert.doesNotMatch(raw.message_enc, new RegExp(clientMessage));

        const manualRows = await connection.query(
            `SELECT project_type_enc, scheduled_start_enc, scheduled_end_enc
               FROM service_request WHERE public_id = ?`,
            [manual.id],
        ) as Array<{ project_type_enc: string; scheduled_start_enc: string; scheduled_end_enc: string }>;
        assert.ok(manualRows[0]);
        assert.doesNotMatch(manualRows[0].project_type_enc, /environment/);
        assert.doesNotMatch(manualRows[0].scheduled_start_enc, /2026-09-01/);
        assert.doesNotMatch(manualRows[0].scheduled_end_enc, /2026-09-12/);

        const adminRows = await connection.query(
            `SELECT username_hash, username_enc, password_hash, totp_secret_enc, recovery_code_hashes
               FROM admin_user WHERE id = 1`,
        ) as Array<{
            username_hash: string; username_enc: string; password_hash: string;
            totp_secret_enc: string; recovery_code_hashes: string | string[];
        }>;
        const rawAdmin = adminRows[0];
        assert.ok(rawAdmin);
        assert.doesNotMatch(rawAdmin.username_enc, /owner/);
        assert.notEqual(rawAdmin.username_hash, 'owner');
        assert.match(rawAdmin.password_hash, /^\$argon2id\$/);
        assert.doesNotMatch(rawAdmin.password_hash, new RegExp(password));
        assert.doesNotMatch(rawAdmin.totp_secret_enc, new RegExp(enrolment.secret));
        const storedRecoveryHashes = JSON.stringify(rawAdmin.recovery_code_hashes);
        for (const recoveryCode of enrolment.recoveryCodes) {
            assert.doesNotMatch(storedRecoveryHashes, new RegExp(recoveryCode));
        }

        const parsedRecoveryHashes = Array.isArray(rawAdmin.recovery_code_hashes)
            ? rawAdmin.recovery_code_hashes
            : JSON.parse(rawAdmin.recovery_code_hashes) as string[];
        assert.equal(parsedRecoveryHashes.length, 9, 'the used recovery code must be consumed');

        const { decryptField, encryptField, keyedHash } = await import('../src/lib/crypto.js');
        assert.ok(!parsedRecoveryHashes.includes(keyedHash(enrolment.recoveryCodes[0]!, 'recovery-code')));

        const secondRows = await connection.query(
            `SELECT username_enc, password_hash, totp_secret_enc, totp_confirmed_at, recovery_code_hashes
               FROM admin_user WHERE id = ?`,
            [createdAdmin.user.id],
        ) as Array<{
            username_enc: string;
            password_hash: string;
            totp_secret_enc: string;
            totp_confirmed_at: string | null;
            recovery_code_hashes: string | string[];
        }>;
        const rawSecond = secondRows[0];
        assert.ok(rawSecond);
        assert.doesNotMatch(rawSecond.username_enc, /teammate/);
        assert.match(rawSecond.password_hash, /^\$argon2id\$/);
        assert.doesNotMatch(rawSecond.password_hash, new RegExp(secondPassword));
        assert.doesNotMatch(rawSecond.totp_secret_enc, new RegExp(enrollmentChallenge.secret));
        assert.ok(rawSecond.totp_confirmed_at);
        const secondRecoveryHashes = JSON.stringify(rawSecond.recovery_code_hashes);
        for (const recoveryCode of secondLogin.recoveryCodes) {
            assert.doesNotMatch(secondRecoveryHashes, new RegExp(recoveryCode));
        }
        const parsedSecondRecoveryHashes = Array.isArray(rawSecond.recovery_code_hashes)
            ? rawSecond.recovery_code_hashes
            : JSON.parse(rawSecond.recovery_code_hashes) as string[];
        assert.equal(parsedSecondRecoveryHashes.length, 10);

        // A passkey must remain attached to its owning account regardless of
        // whether the current session was created by password or WebAuthn.
        await connection.query(
            `INSERT INTO webauthn_credential
                (id, user_id, public_key, counter, transports, device_type, backed_up, label_enc, created_at)
             VALUES (?, ?, ?, 0, '', 'singleDevice', 0, ?, ?)`,
            [
                'integration-owner-passkey',
                1,
                'AQ',
                encryptField('Owner Windows Hello', 'credential.label'),
                new Date().toISOString(),
            ],
        );
        response = await fetch(`${base}/admin/passkeys`, {
            headers: { cookie: cookie!, origin: appOrigin },
        });
        assert.equal(response.status, 200);
        assert.deepEqual(
            (await response.json() as { passkeys: Array<{ label: string }> }).passkeys
                .map((passkey) => passkey.label),
            ['Owner Windows Hello'],
        );
        response = await fetch(`${base}/admin/passkeys`, {
            headers: { cookie: secondCookie!, origin: appOrigin },
        });
        assert.equal(response.status, 200);
        assert.deepEqual((await response.json() as { passkeys: unknown[] }).passkeys, []);

        const encryptedSecret = encryptField('private-secret-key', 'setting.secret');
        await connection.query(
            `INSERT INTO settings (setting_key, value_text, updated_at) VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE value_text = VALUES(value_text), updated_at = VALUES(updated_at)`,
            ['turnstile_site_key', 'public-site-key', new Date().toISOString()],
        );
        await connection.query(
            `INSERT INTO secret_settings (setting_key, value_enc, updated_at) VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE value_enc = VALUES(value_enc), updated_at = VALUES(updated_at)`,
            ['turnstile_secret_key', encryptedSecret, new Date().toISOString()],
        );
        const secrets = await connection.query(
            "SELECT value_enc FROM secret_settings WHERE setting_key = 'turnstile_secret_key'",
        ) as Array<{ value_enc: string }>;
        assert.ok(secrets[0]);
        assert.doesNotMatch(secrets[0].value_enc, /private-secret-key/);
        assert.equal(decryptField(secrets[0].value_enc, 'setting.secret'), 'private-secret-key');
    } finally {
        await connection.end();
    }
});
