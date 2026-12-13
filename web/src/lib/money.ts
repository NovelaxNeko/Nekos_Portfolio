/**
 * Budgets are free text - "1800 EUR", "$700", "500 - 1500 USD", "tbd".
 *
 * That means totals have to be parsed, and parsing can fail. Everything here
 * is built so a total is never silently wrong: unparseable budgets are counted
 * and reported rather than treated as zero, ranges stay ranges instead of
 * collapsing to a made-up midpoint, and currencies are never mixed.
 */

export interface Money {
    /** Low end of a range, or the single value. */
    min: number;
    /** High end of a range, or the same as min. */
    max: number;
    currency: string;
}

const CODES = ['EUR', 'USD', 'GBP', 'NOK', 'SEK', 'DKK', 'PLN', 'CAD', 'AUD'];

const SYMBOLS: Record<string, string> = {
    '€': 'EUR',
    '$': 'USD',
    '£': 'GBP',
    'kr': 'NOK',
};

export function parseBudget(raw: string | null | undefined): Money | null {
    if (!raw) return null;

    const text = raw.trim();
    if (text === '') return null;

    // Strip thousands separators, but only between digits so "1,500" works and
    // a stray comma elsewhere does not glue two numbers together.
    const cleaned = text.replace(/(\d),(\d{3})\b/g, '$1$2');

    const numbers = cleaned.match(/\d+(?:\.\d+)?/g);
    if (!numbers || numbers.length === 0) return null;

    // Zero is a real budget (pro bono, a favour). Excluding it would report the
    // job as having no budget at all, which is a different thing.
    const values = numbers.map(Number).filter((n) => Number.isFinite(n) && n >= 0);
    if (values.length === 0) return null;

    const upper = cleaned.toUpperCase();
    let currency = CODES.find((c) => new RegExp(`\\b${c}\\b`).test(upper)) ?? '';

    if (!currency) {
        for (const [symbol, code] of Object.entries(SYMBOLS)) {
            if (cleaned.toLowerCase().includes(symbol.toLowerCase())) {
                currency = code;
                break;
            }
        }
    }

    return {
        min: Math.min(...values),
        max: Math.max(...values),
        currency: currency || '?',
    };
}

export interface Total {
    currency: string;
    min: number;
    max: number;
    count: number;
}

/** Sums per currency. Mixing currencies into one figure would be a lie. */
export function totalByCurrency(budgets: Array<string | null | undefined>): {
    totals: Total[];
    unparsed: number;
} {
    const map = new Map<string, Total>();
    let unparsed = 0;

    for (const raw of budgets) {
        const money = parseBudget(raw);
        if (!money) {
            unparsed++;
            continue;
        }

        const existing = map.get(money.currency);
        if (existing) {
            existing.min += money.min;
            existing.max += money.max;
            existing.count += 1;
        } else {
            map.set(money.currency, { ...money, count: 1 });
        }
    }

    // Biggest first, so the figure that matters leads.
    const totals = [...map.values()].sort((a, b) => b.max - a.max);
    return { totals, unparsed };
}

const SYMBOL_FOR: Record<string, string> = { EUR: '€', USD: '$', GBP: '£' };

function amount(n: number): string {
    return n % 1 === 0 ? n.toLocaleString() : n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

export function formatTotal(t: Total): string {
    const symbol = SYMBOL_FOR[t.currency];
    const body = t.min === t.max ? amount(t.min) : `${amount(t.min)}–${amount(t.max)}`;

    if (symbol) return `${symbol}${body}`;
    if (t.currency === '?') return body; // currency unknown - show the bare number
    return `${body} ${t.currency}`;
}

/* ------------------------------------------------------------ conversion -- */

export interface Converted {
    /** Total in the base currency. */
    min: number;
    max: number;
    /** Currencies that had no rate, so were left out of the figure. */
    missingRates: string[];
    /** Budgets that could not be parsed at all. */
    unparsed: number;
    /** Which currencies actually contributed, for the "converted at" note. */
    used: Array<{ currency: string; rate: number }>;
}

/**
 * Converts a set of budgets into one base currency.
 *
 * A currency with no rate is *excluded and reported*, never silently treated
 * as 1:1 - that would quietly understate a total by an order of magnitude.
 */
export function convertTotal(
    budgets: Array<string | null | undefined>,
    rates: Record<string, number>,
    base: string,
): Converted {
    let min = 0;
    let max = 0;
    let unparsed = 0;
    const missing = new Set<string>();
    const used = new Map<string, number>();

    for (const raw of budgets) {
        const money = parseBudget(raw);
        if (!money) {
            unparsed++;
            continue;
        }

        const rate = money.currency === base ? 1 : rates[money.currency];
        if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
            missing.add(money.currency);
            continue;
        }

        min += money.min * rate;
        max += money.max * rate;
        if (money.currency !== base) used.set(money.currency, rate);
    }

    return {
        min: Math.round(min),
        max: Math.round(max),
        missingRates: [...missing],
        unparsed,
        used: [...used.entries()].map(([currency, rate]) => ({ currency, rate })),
    };
}

export function formatBase(value: number, base: string): string {
    const body = Math.round(value).toLocaleString();
    return base === 'NOK' ? `${body} kr` : `${body} ${base}`;
}
