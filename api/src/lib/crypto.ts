import {
    createCipheriv,
    createDecipheriv,
    createHmac,
    randomBytes,
    randomInt,
    timingSafeEqual,
} from 'node:crypto';
import { env } from '../env.js';

const HASH_KEY = Buffer.from(env.HASH_SECRET, 'hex');
const ENCRYPTION_KEY = Buffer.from(env.DATA_ENCRYPTION_KEY, 'hex');

export type CryptoPurpose =
    | 'admin.username'
    | 'admin.totp'
    | 'request.name'
    | 'request.email'
    | 'request.project_type'
    | 'request.budget'
    | 'request.deadline'
    | 'request.schedule_start'
    | 'request.schedule_end'
    | 'request.message'
    | 'request.notes'
    | 'message.body'
    | 'credential.label'
    | 'audit.actor'
    | 'audit.detail'
    | 'setting.secret'
    | 'thread.token';

export function randomToken(bytes = 32): string {
    return randomBytes(bytes).toString('base64url');
}

export function safeEqual(a: string, b: string): boolean {
    const left = createHmac('sha256', HASH_KEY).update(a).digest();
    const right = createHmac('sha256', HASH_KEY).update(b).digest();
    return timingSafeEqual(left, right);
}

/** Irreversible, domain-separated lookup hash. */
export function keyedHash(value: string, purpose = 'generic'): string {
    return createHmac('sha256', HASH_KEY)
        .update(purpose)
        .update('\0')
        .update(value)
        .digest('hex');
}

/** CSRF value is derived from the cookie token and never stored in MariaDB. */
export function deriveCsrfToken(sessionToken: string): string {
    return createHmac('sha256', HASH_KEY)
        .update('csrf\0')
        .update(sessionToken)
        .digest('base64url');
}

function keyFor(purpose: CryptoPurpose): Buffer {
    return createHmac('sha256', ENCRYPTION_KEY)
        .update(`novelaxneko/field/${purpose}/v1`)
        .digest();
}

/**
 * AES-256-GCM with purpose bound as authenticated additional data. Ciphertext
 * copied into a different column will fail authentication instead of being
 * accepted under the wrong meaning.
 */
export function encryptField(plaintext: string, purpose: CryptoPurpose): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', keyFor(purpose), iv);
    cipher.setAAD(Buffer.from(purpose));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return ['v2', iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join('.');
}

export function decryptField(payload: string, purpose: CryptoPurpose): string {
    const parts = payload.split('.');
    if (parts.length !== 4 || parts[0] !== 'v2') throw new Error('malformed ciphertext');
    const [, iv, tag, ciphertext] = parts as [string, string, string, string];
    const decipher = createDecipheriv('aes-256-gcm', keyFor(purpose), Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(purpose));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
        decipher.update(Buffer.from(ciphertext, 'base64url')),
        decipher.final(),
    ]).toString('utf8');
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buffer: Buffer): string {
    let bits = 0;
    let value = 0;
    let output = '';
    for (const byte of buffer) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            output += B32[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0) output += B32[(value << (5 - bits)) & 31];
    return output;
}

export function base32Decode(input: string): Buffer {
    const clean = input.toUpperCase().replace(/=+$/, '').replace(/\s/g, '');
    let bits = 0;
    let value = 0;
    const output: number[] = [];
    for (const character of clean) {
        const index = B32.indexOf(character);
        if (index === -1) throw new Error('invalid base32');
        value = (value << 5) | index;
        bits += 5;
        if (bits >= 8) {
            output.push((value >>> (bits - 8)) & 0xff);
            bits -= 8;
        }
    }
    return Buffer.from(output);
}

function hotp(secret: Buffer, counter: number): string {
    const buffer = Buffer.alloc(8);
    buffer.writeBigUInt64BE(BigInt(counter));
    const digest = createHmac('sha1', secret).update(buffer).digest();
    const offset = digest[digest.length - 1]! & 0x0f;
    const code =
        ((digest[offset]! & 0x7f) << 24) |
        ((digest[offset + 1]! & 0xff) << 16) |
        ((digest[offset + 2]! & 0xff) << 8) |
        (digest[offset + 3]! & 0xff);
    return (code % 1_000_000).toString().padStart(6, '0');
}

export function generateTotpSecret(): string {
    return base32Encode(randomBytes(20));
}

export function verifyTotp(secretBase32: string, token: string, window = 1): { ok: boolean; step: number } {
    if (!/^\d{6}$/.test(token)) return { ok: false, step: -1 };
    const secret = base32Decode(secretBase32);
    const step = Math.floor(Date.now() / 30_000);
    for (let drift = -window; drift <= window; drift++) {
        const candidate = hotp(secret, step + drift);
        if (timingSafeEqual(Buffer.from(candidate), Buffer.from(token))) {
            return { ok: true, step: step + drift };
        }
    }
    return { ok: false, step: -1 };
}

export function totpUri(secretBase32: string, account: string, issuer: string): string {
    const label = encodeURIComponent(`${issuer}:${account}`);
    const params = new URLSearchParams({
        secret: secretBase32,
        issuer,
        algorithm: 'SHA1',
        digits: '6',
        period: '30',
    });
    return `otpauth://totp/${label}?${params.toString()}`;
}

export function generateRecoveryCodes(count = 10): string[] {
    return Array.from({ length: count }, () => {
        const left = randomInt(0, 100_000).toString().padStart(5, '0');
        const right = randomInt(0, 100_000).toString().padStart(5, '0');
        return `${left}-${right}`;
    });
}
