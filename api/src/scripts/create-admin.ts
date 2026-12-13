import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import QRCode from 'qrcode';
import { audit, closeDb, initDb, now, run } from '../db.js';
import { env } from '../env.js';
import { getAdmin, hashPassword, passwordProblems } from '../lib/auth.js';
import {
    encryptField,
    generateRecoveryCodes,
    generateTotpSecret,
    keyedHash,
    totpUri,
    verifyTotp,
} from '../lib/crypto.js';

const rl = createInterface({ input: stdin, output: stdout });

async function askHidden(question: string): Promise<string> {
    stdout.write(question);
    const wasRaw = stdin.isRaw;
    stdin.setRawMode?.(true);
    return new Promise((resolve) => {
        let buffer = '';
        const onData = (chunk: Buffer) => {
            for (const character of chunk.toString('utf8')) {
                if (character === '\r' || character === '\n') {
                    stdin.setRawMode?.(wasRaw ?? false);
                    stdin.off('data', onData);
                    stdout.write('\n');
                    resolve(buffer);
                    return;
                }
                if (character === '\u0003') process.exit(130);
                if (character === '\u007f' || character === '\b') buffer = buffer.slice(0, -1);
                else if (character >= '\u0020') buffer += character;
            }
        };
        stdin.on('data', onData);
    });
}

async function main(): Promise<void> {
    await initDb();
    const existing = await getAdmin();
    if (existing) {
        console.log(`\nAn admin account already exists: "${existing.username}"`);
        if (await rl.question('Type RESET to replace it: ') !== 'RESET') return;
    }

    const username = (await rl.question('\nAdmin username: ')).trim();
    if (username.length < 3 || username.length > 64) throw new Error('Username must be 3-64 characters.');
    const password = await askHidden('Password (min 12 chars, hidden): ');
    const problems = passwordProblems(password);
    if (problems.length) throw new Error(`Password ${problems.join(', ')}.`);
    if (await askHidden('Confirm password: ') !== password) throw new Error('Passwords do not match.');

    const secret = generateTotpSecret();
    const uri = totpUri(secret, username, new URL(env.PUBLIC_URL).hostname);
    console.log('\nScan this with your authenticator app:\n');
    console.log(await QRCode.toString(uri, { type: 'terminal', small: true }));
    console.log(`Manual key: ${secret}\n`);

    let matchedStep = -1;
    for (let attempt = 1; attempt <= 3 && matchedStep < 0; attempt++) {
        const code = (await rl.question(`Enter the 6-digit code (${attempt}/3): `)).trim();
        const result = verifyTotp(secret, code);
        if (result.ok) matchedStep = result.step;
    }
    if (matchedStep < 0) throw new Error('TOTP enrolment failed; nothing was saved.');

    const recoveryCodes = generateRecoveryCodes();
    const recoveryHashes = recoveryCodes.map((code) => keyedHash(code, 'recovery-code'));
    const timestamp = now();
    await run('DELETE FROM admin_session');
    await run(
        `INSERT INTO admin_user
            (id, username_hash, username_enc, password_hash, totp_secret_enc,
             totp_last_step, totp_confirmed_at, recovery_code_hashes, failed_attempts, locked_until,
             password_changed_at, created_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)
         ON DUPLICATE KEY UPDATE
            username_hash = VALUES(username_hash), username_enc = VALUES(username_enc),
            password_hash = VALUES(password_hash), totp_secret_enc = VALUES(totp_secret_enc),
            totp_last_step = VALUES(totp_last_step), totp_confirmed_at = VALUES(totp_confirmed_at),
            recovery_code_hashes = VALUES(recovery_code_hashes),
            failed_attempts = 0, locked_until = NULL, password_changed_at = VALUES(password_changed_at)`,
        [
            keyedHash(username.toLowerCase(), 'username'),
            encryptField(username, 'admin.username'),
            await hashPassword(password),
            encryptField(secret, 'admin.totp'),
            matchedStep,
            timestamp,
            JSON.stringify(recoveryHashes),
            timestamp,
            timestamp,
        ],
    );
    await audit('admin.provisioned', { actor: username });

    console.log('\n' + '='.repeat(64));
    console.log('RECOVERY CODES - store these safely. Each works once.');
    for (const code of recoveryCodes) console.log(`  ${code}`);
    console.log('='.repeat(64));
    console.log(`\nDone. Sign in at ${env.ALLOWED_ORIGIN[0]}/admin\n`);
}

main().catch((err) => {
    console.error('Setup failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
}).finally(async () => {
    rl.close();
    await closeDb();
});
