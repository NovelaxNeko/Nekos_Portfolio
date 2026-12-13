'use client';

import { useState } from 'react';
import { api, ApiError, PROJECT_TYPES } from '@/lib/api';

/**
 * Add a project by hand.
 *
 * Only a name and a type are required - work you already know about often has
 * no client, no email and no budget yet, and demanding them would just make
 * you type placeholders.
 */
export default function AddProjectForm({
    onDone,
    onCancel,
}: {
    onDone: () => void;
    onCancel: () => void;
}) {
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    async function submit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setError(null);

        const form = event.currentTarget;
        if (!form.checkValidity()) {
            form.reportValidity();
            return;
        }

        const data = new FormData(form);
        const text = (k: string) => String(data.get(k) ?? '').trim();

        const body: Record<string, unknown> = {
            name: text('name'),
            projectType: text('projectType'),
            status: text('status'),
        };
        // Send only what was filled - the API rejects empty strings for dates.
        for (const [field, key] of [
            ['email', 'email'], ['budget', 'budget'], ['message', 'message'],
        ] as const) {
            if (text(field)) body[key] = text(field);
        }
        for (const [field, key] of [
            ['deadline', 'deadline'], ['start', 'scheduledStart'], ['end', 'scheduledEnd'],
        ] as const) {
            if (text(field)) body[key] = text(field);
        }

        setBusy(true);
        try {
            await api('/admin/requests', { method: 'POST', body });
            onDone();
        } catch (err) {
            setError(
                err instanceof ApiError && Array.isArray(err.detail)
                    ? (err.detail as string[]).join(', ')
                    : 'Could not add the project.',
            );
        } finally {
            setBusy(false);
        }
    }

    return (
        <form className="card add-form" onSubmit={submit}>
            <h2>New project</h2>
            <p className="sub">Only the name and type are needed. Everything else can wait.</p>

            <div className="add-grid">
                <div className="wide">
                    <label htmlFor="ap-name">Project or client name</label>
                    <input id="ap-name" name="name" type="text" maxLength={80} required autoFocus />
                </div>

                <div>
                    <label htmlFor="ap-type">Type</label>
                    <select id="ap-type" name="projectType" defaultValue="gta-v-mlo">
                        {PROJECT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                    </select>
                </div>

                <div>
                    <label htmlFor="ap-status">Status</label>
                    <select id="ap-status" name="status" defaultValue="accepted">
                        {['new', 'read', 'quoted', 'accepted'].map((s) => (
                            <option key={s} value={s}>{s}</option>
                        ))}
                    </select>
                </div>

                <div>
                    <label htmlFor="ap-start">Start <span className="hint">(optional)</span></label>
                    <input id="ap-start" name="start" type="date" />
                </div>

                <div>
                    <label htmlFor="ap-end">Finish <span className="hint">(optional)</span></label>
                    <input id="ap-end" name="end" type="date" />
                </div>

                <div>
                    <label htmlFor="ap-deadline">Their deadline <span className="hint">(optional)</span></label>
                    <input id="ap-deadline" name="deadline" type="date" />
                </div>

                <div>
                    <label htmlFor="ap-budget">Budget <span className="hint">(optional)</span></label>
                    <input id="ap-budget" name="budget" type="text" maxLength={60} placeholder="e.g. 1200 EUR" />
                </div>

                <div className="wide">
                    <label htmlFor="ap-email">Email <span className="hint">(optional)</span></label>
                    <input id="ap-email" name="email" type="email" maxLength={200} />
                </div>

                <div className="wide">
                    <label htmlFor="ap-message">Notes <span className="hint">(optional)</span></label>
                    <textarea id="ap-message" name="message" rows={3} maxLength={4000} />
                </div>
            </div>

            <div className="add-actions">
                <button type="button" className="ghost" onClick={onCancel}>Cancel</button>
                <button type="submit" className="primary" disabled={busy}>
                    {busy ? 'Adding…' : 'Add project'}
                </button>
            </div>

            {error && <p className="error">{error}</p>}
        </form>
    );
}
