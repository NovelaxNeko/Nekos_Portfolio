'use client';

import { useMemo, useState } from 'react';
import { api, PROJECT_TYPES, type ServiceRequest } from '@/lib/api';
import { useApiResource } from '@/lib/useApiResource';
import AddProjectForm from './AddProjectForm';
import EarningsSummary from './EarningsSummary';
import ThreadPanel from './ThreadPanel';

interface Payload { requests: ServiceRequest[] }

const STATUSES = ['new', 'read', 'quoted', 'accepted', 'declined', 'archived'] as const;

const TYPE_LABEL: Record<string, string> = Object.fromEntries(
    PROJECT_TYPES.map((t) => [t.value, t.label]),
);

/* ------------------------------------------------------------ date utils -- */

const iso = (d: Date): string =>
    new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

const parse = (s: string): Date => new Date(s + 'T00:00:00');

const isDate = (v: string | null | undefined): v is string =>
    typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

const fmt = (s: string) =>
    parse(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

const daysFromToday = (s: string, today: Date): number =>
    Math.round((parse(s).getTime() - today.getTime()) / 86_400_000);

/** "in 3 days" / "yesterday" reads faster than a bare date. */
function relative(days: number): string {
    if (days === 0) return 'today';
    if (days === 1) return 'tomorrow';
    if (days === -1) return 'yesterday';
    if (days > 0) return `in ${days} days`;
    return `${Math.abs(days)} days ago`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

interface Countdown {
    text: string;
    tone: 'ok' | 'warn' | 'bad' | 'done';
    /** 0-1 through the scheduled range, only while a job is running. */
    progress: number | null;
    detail: string;
}

/**
 * The headline number for a job: how long until it is due.
 *
 * Counts against the client's deadline where there is one, because that is the
 * date that has consequences. Falls back to your own finish date otherwise.
 */
function countdownFor(req: ServiceRequest, today: Date): Countdown {
    const start = isDate(req.scheduled_start) ? parse(req.scheduled_start) : null;
    const end = isDate(req.scheduled_end) ? parse(req.scheduled_end) : start;
    const deadline = isDate(req.deadline) ? parse(req.deadline) : null;

    if (req.status === 'declined' || req.status === 'archived') {
        return { text: 'closed', tone: 'done', progress: null, detail: '' };
    }

    let progress: number | null = null;
    let detail = '';

    if (start && end) {
        const total = Math.max(daysFromToday(iso(end), start) + 1, 1);
        const elapsed = daysFromToday(iso(today), start) + 1;
        if (today >= start && today <= end) {
            progress = Math.min(Math.max(elapsed / total, 0), 1);
            detail = `day ${elapsed} of ${total}`;
        } else if (today < start) {
            detail = `${plural(total, 'day')} of work`;
        } else {
            detail = 'finished';
        }
    }

    // If your finish date is already past their deadline, the days-left number
    // is technically true but misleading - "20 days left" next to a LATE flag
    // reads like a contradiction. Lead with the overrun instead.
    if (deadline && end && end > deadline) {
        const over = daysFromToday(iso(end), deadline);
        return {
            text: `${plural(over, 'day')} late`,
            tone: 'bad',
            progress,
            detail: `you finish ${fmt(iso(end))}, they wanted ${fmt(iso(deadline))}`,
        };
    }

    const target = deadline ?? end;
    if (!target) {
        return { text: 'no date', tone: 'warn', progress, detail };
    }

    const left = daysFromToday(iso(target), today);
    const against = deadline ? 'until their deadline' : 'until you finish';

    if (left < 0) {
        return { text: `${plural(-left, 'day')} over`, tone: 'bad', progress, detail: detail || against };
    }
    if (left === 0) {
        return { text: 'due today', tone: 'bad', progress, detail: detail || against };
    }
    return {
        text: `${plural(left, 'day')} left`,
        tone: left <= 3 ? 'bad' : left <= 7 ? 'warn' : 'ok',
        progress,
        detail: detail || against,
    };
}

/* --------------------------------------------------------------- grouping -- */

type Bucket = 'late' | 'now' | 'soon' | 'later' | 'undated' | 'closed';

const BUCKETS: Array<{ id: Bucket; label: string; hint: string }> = [
    { id: 'late', label: 'Needs attention', hint: 'finishing after the client asked, or overdue' },
    { id: 'now', label: 'Working on now', hint: 'today falls inside these dates' },
    { id: 'soon', label: 'Next 14 days', hint: '' },
    { id: 'later', label: 'Later', hint: '' },
    { id: 'undated', label: 'No dates yet', hint: 'give these a start and finish' },
    { id: 'closed', label: 'Closed', hint: 'declined or archived' },
];

export default function WorkPanel() {
    const { data, error, loading, reload } = useApiResource<Payload>('/admin/requests?status=all&limit=100');
    const [open, setOpen] = useState<string | null>(null);
    const [adding, setAdding] = useState(false);

    const today = useMemo(() => parse(iso(new Date())), []);

    const grouped = useMemo(() => {
        const out = new Map<Bucket, Array<{ req: ServiceRequest; late: boolean; note: string }>>();
        for (const b of BUCKETS) out.set(b.id, []);

        for (const req of data?.requests ?? []) {
            const start = isDate(req.scheduled_start) ? parse(req.scheduled_start) : null;
            const end = isDate(req.scheduled_end) ? parse(req.scheduled_end) : start;
            const deadline = isDate(req.deadline) ? parse(req.deadline) : null;

            const late = deadline !== null && end !== null && end > deadline;

            // Past the client's date, whatever state the job is in. Accepted
            // work that has slipped is the most important thing to surface,
            // not the least - excluding it hid genuinely late jobs.
            const overdue = deadline !== null && deadline < today;

            // Scheduled to have finished, but never closed off. Either it
            // overran or it is done and wants archiving; both deserve a look
            // rather than sitting quietly in a future-facing bucket.
            const ranOut = end !== null && end < today;

            let bucket: Bucket;
            let note = '';

            if (req.status === 'declined' || req.status === 'archived') {
                bucket = 'closed';
            } else if (late || overdue || ranOut) {
                bucket = 'late';
                note = late
                    ? 'finishing after their date'
                    : overdue ? 'deadline passed' : 'should have finished';
            } else if (start && end && start <= today && end >= today) {
                bucket = 'now';
                note = `until ${fmt(req.scheduled_end ?? req.scheduled_start!)}`;
            } else if (!start) {
                bucket = 'undated';
                note = isDate(req.deadline) ? `wants it ${relative(daysFromToday(req.deadline, today))}` : '';
            } else if (
                daysFromToday(req.scheduled_start!, today) >= 0 &&
                daysFromToday(req.scheduled_start!, today) <= 14
            ) {
                bucket = 'soon';
                note = `starts ${relative(daysFromToday(req.scheduled_start!, today))}`;
            } else {
                bucket = 'later';
                note = `starts ${fmt(req.scheduled_start!)}`;
            }

            out.get(bucket)!.push({ req, late: late || overdue || ranOut, note });
        }
        return out;
    }, [data, today]);

    async function patch(req: ServiceRequest, body: Record<string, unknown>) {
        await api(`/admin/requests/${encodeURIComponent(req.public_id)}`, { method: 'PATCH', body });
        reload();
    }

    async function remove(req: ServiceRequest) {
        if (!confirm(`Permanently delete “${req.name}”?`)) return;
        await api(`/admin/requests/${encodeURIComponent(req.public_id)}`, { method: 'DELETE' });
        reload();
    }

    return (
        <section className="stack">
            <div className="work-top">
                <div>
                    <h2>Work</h2>
                    <p className="sub">Enquiries and your own projects, in the order you need to deal with them.</p>
                </div>
                <button className="primary" onClick={() => setAdding((v) => !v)}>
                    {adding ? 'Cancel' : '+ Add project'}
                </button>
            </div>

            {adding && (
                <AddProjectForm
                    onDone={() => { setAdding(false); reload(); }}
                    onCancel={() => setAdding(false)}
                />
            )}

            {data && data.requests.length > 0 && <EarningsSummary requests={data.requests} />}

            {error && <p className="error">Could not load work ({error}).</p>}
            {loading && !data && <p className="empty">Loading…</p>}

            {BUCKETS.map((bucket) => {
                const items = grouped.get(bucket.id) ?? [];
                if (items.length === 0) return null;

                return (
                    <div className="group" key={bucket.id}>
                        <div className={`group-head ${bucket.id}`}>
                            <h3>{bucket.label}</h3>
                            <span className="count">{items.length}</span>
                            {bucket.hint && <span className="group-hint">{bucket.hint}</span>}
                        </div>

                        {items.map(({ req, late, note }) => {
                            const isOpen = open === req.public_id;
                            return (
                                <article className={`job${late ? ' late' : ''}${isOpen ? ' open' : ''}`} key={req.public_id}>
                                    <button
                                        className="job-row"
                                        onClick={() => setOpen(isOpen ? null : req.public_id)}
                                        aria-expanded={isOpen}
                                    >
                                        <span className="job-title">
                                            <strong>{req.name}</strong>
                                            <em>{TYPE_LABEL[req.project_type] ?? req.project_type}</em>
                                            {req.unread > 0 && <i className="unread-count">{req.unread} new</i>}
                                        </span>

                                        <span className="job-dates">
                                            {isDate(req.scheduled_start)
                                                ? `${fmt(req.scheduled_start)} → ${fmt(req.scheduled_end ?? req.scheduled_start)}`
                                                : <span className="muted">not scheduled</span>}
                                        </span>

                                        <span className="job-note">{note}</span>

                                        {(() => {
                                            const c = countdownFor(req, today);
                                            return (
                                                <span className={`countdown ${c.tone}`}>
                                                    <b>{c.text}</b>
                                                    {c.progress !== null && (
                                                        <i className="bar">
                                                            <i style={{ width: `${Math.round(c.progress * 100)}%` }} />
                                                        </i>
                                                    )}
                                                </span>
                                            );
                                        })()}

                                        <span className={`pill st-${req.status}`}>{req.status}</span>
                                        <span className="job-caret">{isOpen ? '▾' : '▸'}</span>
                                    </button>

                                    {isOpen && (
                                        <div className="job-body">
                                            {(() => {
                                                const c = countdownFor(req, today);
                                                return (
                                                    <div className={`job-clock ${c.tone}`}>
                                                        <strong>{c.text}</strong>
                                                        {c.detail && <span>{c.detail}</span>}
                                                        {c.progress !== null && (
                                                            <i className="bar wide">
                                                                <i style={{ width: `${Math.round(c.progress * 100)}%` }} />
                                                            </i>
                                                        )}
                                                    </div>
                                                );
                                            })()}

                                            <div className="job-meta">
                                                {req.email
                                                    ? <span className="mono">{req.email}</span>
                                                    : <span className="muted">added by you</span>}
                                                {req.budget && <span>{req.budget}</span>}
                                                {isDate(req.deadline) && <span>wants it by {fmt(req.deadline)}</span>}
                                                <span>added {new Date(req.created_at).toLocaleDateString()}</span>
                                            </div>

                                            {req.message && (
                                                // React escapes this - never swap for
                                                // dangerouslySetInnerHTML, it is stranger input.
                                                <p className="job-message">{req.message}</p>
                                            )}

                                            <div className="job-controls">
                                                <div>
                                                    <label htmlFor={`s-${req.public_id}`}>Start</label>
                                                    <input
                                                        id={`s-${req.public_id}`}
                                                        type="date"
                                                        defaultValue={req.scheduled_start ?? ''}
                                                        onChange={(e) => void patch(req, { scheduledStart: e.target.value || null })}
                                                    />
                                                </div>
                                                <div>
                                                    <label htmlFor={`e-${req.public_id}`}>Finish</label>
                                                    <input
                                                        id={`e-${req.public_id}`}
                                                        type="date"
                                                        min={req.scheduled_start ?? undefined}
                                                        defaultValue={req.scheduled_end ?? ''}
                                                        onChange={(e) => void patch(req, { scheduledEnd: e.target.value || null })}
                                                    />
                                                </div>
                                                <div>
                                                    <label htmlFor={`st-${req.public_id}`}>Status</label>
                                                    <select
                                                        id={`st-${req.public_id}`}
                                                        defaultValue={req.status}
                                                        onChange={(e) => void patch(req, { status: e.target.value })}
                                                    >
                                                        {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                                                    </select>
                                                </div>
                                            </div>

                                            <div className="job-actions">
                                                <span className="spacer" />
                                                <button className="danger" onClick={() => void remove(req)}>Delete</button>
                                            </div>

                                            <ThreadPanel request={req} onChanged={reload} />
                                        </div>
                                    )}
                                </article>
                            );
                        })}
                    </div>
                );
            })}

            {data && data.requests.length === 0 && (
                <p className="empty">No work yet. Add a project, or wait for an enquiry.</p>
            )}
        </section>
    );
}
