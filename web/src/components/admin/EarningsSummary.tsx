'use client';

import { useEffect, useMemo, useState } from 'react';
import { getRates, putRates, type ServiceRequest } from '@/lib/api';
import { convertTotal, formatBase, type Converted } from '@/lib/money';

const isDate = (v: string | null | undefined): v is string =>
    typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

const parse = (s: string): Date => new Date(s + 'T00:00:00');

/**
 * Money at the top of the Work tab, in one currency.
 *
 * Rates are yours to set rather than fetched live: a rate API is one more thing
 * that can be down or quietly wrong, and a total that silently drifts is worse
 * than one you control. The card always shows what it converted at.
 */
export default function EarningsSummary({ requests }: { requests: ServiceRequest[] }) {
    const [base, setBase] = useState('NOK');
    const [rates, setRates] = useState<Record<string, number>>({});
    const [editing, setEditing] = useState(false);
    const [saved, setSaved] = useState(false);

    useEffect(() => {
        getRates()
            .then((r) => { setBase(r.base); setRates(r.rates); })
            .catch(() => { /* keep defaults - the totals just show what they can */ });
    }, []);

    const buckets = useMemo(() => {
        const now = new Date();
        const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
        const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);

        // Declined and archived work is not money you are going to see.
        const open = requests.filter((r) => r.status !== 'declined' && r.status !== 'archived');

        // Lands this month if it is meant to finish inside this month and you
        // have actually agreed to it - a quote is not income.
        const thisMonth = open.filter((r) => {
            if (r.status !== 'accepted') return false;
            const end = isDate(r.scheduled_end) ? parse(r.scheduled_end)
                : isDate(r.scheduled_start) ? parse(r.scheduled_start) : null;
            return end !== null && end >= monthStart && end <= monthEnd;
        });

        const undated = open.filter((r) => !isDate(r.scheduled_start));

        const conv = (rows: ServiceRequest[]) => convertTotal(rows.map((r) => r.budget), rates, base);

        return {
            potential: { total: conv(open), count: open.length },
            month: { total: conv(thisMonth), count: thisMonth.length },
            undated: { total: conv(undated), count: undated.length },
            monthName: now.toLocaleDateString(undefined, { month: 'long' }),
        };
    }, [requests, rates, base]);

    async function save(next: Record<string, number>) {
        setRates(next);
        try {
            await putRates({ base, rates: next });
            setSaved(true);
            setTimeout(() => setSaved(false), 2000);
        } catch {
            // Non-fatal: the figures on screen already reflect the new rate.
        }
    }

    const cards: Array<{ key: string; label: string; hint: string; tone: string; total: Converted; count: number }> = [
        { key: 'potential', label: 'Potential', hint: 'everything still open', tone: 'hot', ...buckets.potential },
        { key: 'month', label: `Finishing in ${buckets.monthName}`, hint: 'accepted work due this month', tone: 'good', ...buckets.month },
        { key: 'undated', label: 'Not scheduled', hint: 'money with no plan yet', tone: 'warn', ...buckets.undated },
    ];

    const usedRates = buckets.potential.total.used;

    return (
        <div className="earnings-wrap">
            <div className="earnings">
                {cards.map((card) => (
                    <div className={`earn ${card.tone}`} key={card.key}>
                        <span className="earn-label">{card.label}</span>

                        <div className="earn-values">
                            <b>
                                {card.total.min === card.total.max
                                    ? formatBase(card.total.min, base)
                                    : `${formatBase(card.total.min, base)} – ${formatBase(card.total.max, base)}`}
                            </b>
                        </div>

                        <span className="earn-hint">
                            {card.count} {card.count === 1 ? 'project' : 'projects'} · {card.hint}
                            {/* Never let a budget vanish silently into a total. */}
                            {card.total.unparsed > 0 && (
                                <em className="earn-missing"> · {card.total.unparsed} without a budget</em>
                            )}
                            {card.total.missingRates.length > 0 && (
                                <em className="earn-missing"> · no rate for {card.total.missingRates.join(', ')}</em>
                            )}
                        </span>
                    </div>
                ))}
            </div>

            <div className="rates-bar">
                <span>
                    Shown in <b>{base}</b>
                    {usedRates.length > 0 && (
                        <> · converted at {usedRates.map((r) => `1 ${r.currency} = ${r.rate} ${base}`).join(', ')}</>
                    )}
                </span>
                <button className="ghost tiny" onClick={() => setEditing((v) => !v)}>
                    {editing ? 'Done' : 'Edit rates'}
                </button>
                {saved && <span className="rates-saved">Saved</span>}
            </div>

            {editing && (
                <div className="card rates-editor">
                    <h2>Exchange rates</h2>
                    <p className="sub">
                        How much one unit of each currency is worth in {base}. Not fetched automatically -
                        set them to whatever you actually invoice at.
                    </p>

                    <div className="rates-grid">
                        {Object.entries(rates)
                            .filter(([code]) => code !== base)
                            .sort(([a], [b]) => a.localeCompare(b))
                            .map(([code, value]) => (
                                <div key={code}>
                                    <label htmlFor={`rate-${code}`}>1 {code} =</label>
                                    <input
                                        id={`rate-${code}`}
                                        type="number"
                                        min="0"
                                        step="0.01"
                                        defaultValue={value}
                                        onBlur={(e) => {
                                            const next = Number(e.target.value);
                                            if (Number.isFinite(next) && next > 0 && next !== value) {
                                                void save({ ...rates, [code]: next });
                                            }
                                        }}
                                    />
                                </div>
                            ))}
                    </div>
                </div>
            )}
        </div>
    );
}
