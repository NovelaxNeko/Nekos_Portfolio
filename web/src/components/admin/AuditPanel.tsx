'use client';

import { useApiResource } from '@/lib/useApiResource';

interface Entry {
    at: string;
    action: string;
    actor: string | null;
    detail: string | null;
}

export default function AuditPanel() {
    const { data, error, loading } = useApiResource<{ entries: Entry[] }>('/admin/audit');

    return (
        <section>
            <h2>Recent activity</h2>
            <p className="sub">Logins, failures and every admin action.</p>

            {error && <p className="error">Could not load the audit log ({error}).</p>}
            {loading && !data && <p className="empty">Loading…</p>}
            {data && data.entries.length === 0 && <p className="empty">Nothing logged yet.</p>}

            <div className="audit">
                {data?.entries.map((entry, i) => (
                    <div className="audit-row" key={`${entry.at}-${i}`}>
                        <time>{new Date(entry.at).toLocaleString()}</time>
                        <code>{entry.action}</code>
                        {entry.actor && <span>{entry.actor}</span>}
                        {entry.detail && <span>{entry.detail}</span>}
                    </div>
                ))}
            </div>
        </section>
    );
}
