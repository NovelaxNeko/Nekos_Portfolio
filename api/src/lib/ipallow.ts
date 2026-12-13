/**
 * IP allowlisting for the admin surface.
 *
 * Supports single addresses and CIDR ranges, IPv4 and IPv6. Node commonly
 * reports IPv4 clients as IPv4-mapped IPv6 (::ffff:127.0.0.1), so those are
 * normalised before comparison - otherwise an allowlist of "127.0.0.1" would
 * silently never match.
 */

function v4ToBigInt(ip: string): bigint | null {
    const parts = ip.split('.');
    if (parts.length !== 4) return null;
    let out = 0n;
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) return null;
        const n = Number(part);
        if (n > 255) return null;
        out = (out << 8n) | BigInt(n);
    }
    return out;
}

function v6ToBigInt(ip: string): bigint | null {
    // Strip a zone index (fe80::1%eth0) before parsing.
    const bare = ip.split('%')[0] ?? ip;

    const halves = bare.split('::');
    if (halves.length > 2) return null;

    const expand = (chunk: string): string[] => (chunk === '' ? [] : chunk.split(':'));
    let head = expand(halves[0] ?? '');
    let tail = halves.length === 2 ? expand(halves[1] ?? '') : [];

    // A trailing IPv4 literal (::ffff:1.2.3.4) becomes two 16-bit groups.
    const last = tail.length > 0 ? tail[tail.length - 1] : head[head.length - 1];
    if (last && last.includes('.')) {
        const v4 = v4ToBigInt(last);
        if (v4 === null) return null;
        const hi = (v4 >> 16n).toString(16);
        const lo = (v4 & 0xffffn).toString(16);
        if (tail.length > 0) tail = [...tail.slice(0, -1), hi, lo];
        else head = [...head.slice(0, -1), hi, lo];
    }

    const missing = 8 - (head.length + tail.length);
    if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;

    const groups = [...head, ...Array(missing).fill('0'), ...tail];
    let out = 0n;
    for (const g of groups) {
        if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
        out = (out << 16n) | BigInt(parseInt(g, 16));
    }
    return out;
}

interface ParsedIp { value: bigint; bits: 32 | 128; }

function parseIp(ip: string): ParsedIp | null {
    const trimmed = ip.trim();

    // Unwrap IPv4-mapped IPv6 so it compares against IPv4 rules.
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(trimmed);
    if (mapped?.[1]) {
        const v4 = v4ToBigInt(mapped[1]);
        return v4 === null ? null : { value: v4, bits: 32 };
    }

    if (trimmed.includes(':')) {
        const v6 = v6ToBigInt(trimmed);
        return v6 === null ? null : { value: v6, bits: 128 };
    }

    const v4 = v4ToBigInt(trimmed);
    return v4 === null ? null : { value: v4, bits: 32 };
}

export interface Rule { value: bigint; bits: 32 | 128; prefix: number; }

/** Parses "10.0.0.0/8, 1.2.3.4, ::1" into matchable rules. Throws on garbage. */
export function parseRules(spec: string): Rule[] {
    const rules: Rule[] = [];
    for (const raw of spec.split(',').map((s) => s.trim()).filter(Boolean)) {
        const [addr, prefixStr] = raw.split('/') as [string, string | undefined];
        const parsed = parseIp(addr);
        if (!parsed) throw new Error(`ADMIN_ALLOWED_IPS: "${raw}" is not a valid address`);

        const prefix = prefixStr === undefined ? parsed.bits : Number(prefixStr);
        if (!Number.isInteger(prefix) || prefix < 0 || prefix > parsed.bits) {
            throw new Error(`ADMIN_ALLOWED_IPS: "${raw}" has an invalid prefix length`);
        }
        rules.push({ value: parsed.value, bits: parsed.bits, prefix });
    }
    return rules;
}

export function ipAllowed(ip: string, rules: Rule[]): boolean {
    if (rules.length === 0) return true; // No allowlist configured: open.
    const parsed = parseIp(ip);
    if (!parsed) return false;           // Unparseable address: fail closed.

    for (const rule of rules) {
        if (rule.bits !== parsed.bits) continue;
        const shift = BigInt(rule.bits - rule.prefix);
        if ((parsed.value >> shift) === (rule.value >> shift)) return true;
    }
    return false;
}
