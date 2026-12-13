'use client';

import { useCallback, useEffect, useState } from 'react';
import type { AdminThreadResponse, ServiceRequest, ThreadMessage } from '@novelaxneko/contracts';
import { api, ApiError } from '@/lib/api';

const STATUSES = ['new', 'read', 'quoted', 'accepted', 'declined', 'archived'] as const;

export default function ThreadPanel({ request, onChanged }: {
    request: ServiceRequest;
    onChanged: () => void;
}) {
    const [messages, setMessages] = useState<ThreadMessage[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [copied, setCopied] = useState(false);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const response = await api<AdminThreadResponse>(
                `/admin/requests/${encodeURIComponent(request.public_id)}/thread`,
            );
            setMessages(response.messages);
            setError(null);
        } catch (err) {
            setError(err instanceof ApiError ? err.code : 'request_failed');
        } finally {
            setLoading(false);
        }
    }, [request.public_id]);

    useEffect(() => {
        queueMicrotask(() => void load());
    }, [load]);

    async function reply(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        const message = String(data.get('message') ?? '').trim();
        const status = String(data.get('status') ?? '');
        if (!message) return;

        setBusy(true);
        setError(null);
        try {
            await api(`/admin/requests/${encodeURIComponent(request.public_id)}/reply`, {
                method: 'POST',
                body: status ? { message, status } : { message },
            });
            form.reset();
            await load();
            onChanged();
        } catch (err) {
            setError(err instanceof ApiError ? err.code : 'request_failed');
        } finally {
            setBusy(false);
        }
    }

    async function copyLink() {
        if (!request.access_token) return;
        const link = `${window.location.origin}/t#token=${encodeURIComponent(request.access_token)}`;
        try {
            await navigator.clipboard.writeText(link);
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
        } catch {
            window.prompt('Client link:', link);
        }
    }

    return (
        <section className="admin-thread">
            <div className="admin-thread-head">
                <div>
                    <h3>Conversation</h3>
                    <p className="sub">Replies appear on the client&apos;s private page.</p>
                </div>
                {request.access_token && (
                    <button type="button" className="ghost tiny" onClick={() => void copyLink()}>
                        {copied ? 'Copied' : 'Copy client link'}
                    </button>
                )}
            </div>

            {loading && <p className="sub">Loading conversation…</p>}
            {!loading && messages.length === 0 && <p className="sub">No replies yet.</p>}
            {messages.length > 0 && (
                <ul className="admin-thread-list">
                    {messages.map((message, index) => (
                        <li className={`admin-message ${message.author}`} key={`${message.created_at}-${index}`}>
                            <span>{message.author === 'admin' ? 'You' : request.name}</span>
                            <p>{message.body}</p>
                            <time>{new Date(message.created_at).toLocaleString()}</time>
                        </li>
                    ))}
                </ul>
            )}

            <form className="admin-reply" onSubmit={reply}>
                <label htmlFor={`reply-${request.public_id}`}>Reply</label>
                <textarea id={`reply-${request.public_id}`} name="message" rows={4} maxLength={4000} required />
                <div className="admin-reply-actions">
                    <select name="status" defaultValue="">
                        <option value="">Keep current status</option>
                        {STATUSES.map((status) => <option value={status} key={status}>Mark {status}</option>)}
                    </select>
                    <button className="primary" type="submit" disabled={busy}>
                        {busy ? 'Sending…' : 'Send reply'}
                    </button>
                </div>
            </form>
            {error && <p className="error">Could not update conversation ({error}).</p>}
        </section>
    );
}
