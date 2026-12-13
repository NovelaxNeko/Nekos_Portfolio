'use client';

import { useEffect, useState } from 'react';
import { api, type Availability } from '@/lib/api';
import { useApiResource } from '@/lib/useApiResource';

type Loaded = Availability & { ok: true };

const STATUS_LABELS: Record<Availability['status'], string> = {
    available: 'Available',
    limited: 'Limited',
    unavailable: 'Not Available',
};

export default function AvailabilityPanel() {
    const { data, error, reload } = useApiResource<Loaded>('/admin/availability');

    const [status, setStatus] = useState<Availability['status']>('available');
    const [accepting, setAccepting] = useState(false);
    const [saved, setSaved] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    // Seed the form once the current values arrive.
    useEffect(() => {
        if (!data) return;
        let cancelled = false;
        queueMicrotask(() => {
            if (cancelled) return;
            setStatus(data.status);
            setAccepting(data.acceptingRequests);
        });
        return () => { cancelled = true; };
    }, [data]);

    async function save(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setBusy(true);
        setSaved(null);

        try {
            await api('/admin/availability', {
                method: 'PUT',
                body: { status, acceptingRequests: accepting },
            });
            setSaved(`Saved. The portfolio badge is now “${STATUS_LABELS[status]}”.`);
            reload();
        } catch {
            setSaved('Could not save.');
        } finally {
            setBusy(false);
        }
    }

    return (
        <section>
            <form className="card" onSubmit={save}>
                <h2>Availability</h2>
                <p className="sub">
                    Controls the badge on the portfolio and whether the contact form accepts new enquiries.
                </p>

                {error && <p className="error">Could not load current settings ({error}).</p>}

                <label htmlFor="av-status">Status</label>
                <select
                    id="av-status"
                    value={status}
                    onChange={(e) => setStatus(e.target.value as Availability['status'])}
                >
                    <option value="available">Available</option>
                    <option value="limited">Limited</option>
                    <option value="unavailable">Not Available</option>
                </select>

                <label className="checkbox">
                    <input
                        type="checkbox"
                        checked={accepting}
                        onChange={(e) => setAccepting(e.target.checked)}
                    />
                    Accept new service requests
                </label>

                <button type="submit" className="primary" disabled={busy}>
                    {busy ? 'Saving…' : 'Save'}
                </button>

                {saved && <p className="ok" role="status">{saved}</p>}
            </form>
        </section>
    );
}
