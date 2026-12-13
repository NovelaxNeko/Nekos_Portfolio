'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { ThreadMessage, ThreadRequest, ThreadResponse } from '@novelaxneko/contracts';
import { api, ApiError, PROJECT_TYPES } from '@/lib/api';
import { remember } from '@/lib/myRequests';

const TYPE_LABEL: Record<string, string> = Object.fromEntries(
    PROJECT_TYPES.map((type) => [type.value, type.label]),
);

const STATUS_TEXT: Record<string, string> = {
    new: 'Received - not looked at yet',
    read: 'Read',
    quoted: 'Quoted - waiting on you',
    accepted: 'Accepted and scheduled',
    declined: 'Declined',
    archived: 'Closed',
};

export default function ThreadPageClient({ token }: { token: string }) {
    const [request, setRequest] = useState<ThreadRequest | null>(null);
    const [messages, setMessages] = useState<ThreadMessage[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [sendError, setSendError] = useState<string | null>(null);
    const boxRef = useRef<HTMLTextAreaElement>(null);

    const load = useCallback(async () => {
        try {
            const response = await api<ThreadResponse>('/api/thread', {
                anonymous: true,
                threadToken: token,
            });
            setRequest(response.request);
            remember(token, response.request.name);
            setMessages(response.messages);
            setError(null);
        } catch (err) {
            setError(
                err instanceof ApiError && err.status === 404
                    ? 'This link is not valid. Check you copied all of it.'
                    : 'Could not load your request.',
            );
        }
    }, [token]);

    useEffect(() => {
        queueMicrotask(() => void load());
    }, [load]);

    async function send(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const body = boxRef.current?.value.trim() ?? '';
        if (body === '') return;

        setBusy(true);
        setSendError(null);
        try {
            await api('/api/thread/reply', {
                method: 'POST',
                anonymous: true,
                threadToken: token,
                body: { message: body },
            });
            if (boxRef.current) boxRef.current.value = '';
            await load();
        } catch (err) {
            setSendError(
                err instanceof ApiError && err.code === 'thread_closed'
                    ? 'This request is closed, so replies are turned off.'
                    : err instanceof ApiError && err.status === 429
                      ? 'Too many messages just now. Try again shortly.'
                      : 'Could not send that. Try again.',
            );
        } finally {
            setBusy(false);
        }
    }

    if (error) {
        return (
            <main className="thread-page">
                <div className="thread-card">
                    <h1>Request not found</h1>
                    <p className="sub">{error}</p>
                    <Link className="btn btn-ghost" href="/">Back to the site</Link>
                </div>
            </main>
        );
    }

    if (!request) return <main className="thread-page"><p className="sub">Loading…</p></main>;
    const closed = request.status === 'archived' || request.status === 'declined';

    return (
        <main className="thread-page">
            <div className="thread-card">
                <h1>Your request</h1>
                <p className="sub">
                    {TYPE_LABEL[request.projectType] ?? request.projectType}
                    {' · '}sent {new Date(request.createdAt).toLocaleDateString()}
                </p>
                <p className={`thread-status s-${request.status}`}>
                    {STATUS_TEXT[request.status] ?? request.status}
                </p>
                <div className="thread-brief">
                    <p>{request.message}</p>
                    <div className="thread-brief-meta">
                        {request.budget && <span>Budget: {request.budget}</span>}
                        {request.deadline && <span>Wanted by: {request.deadline}</span>}
                        <span className="ref">ref {request.reference}</span>
                    </div>
                </div>

                <h2>Messages</h2>
                {messages.length === 0 ? (
                    <p className="sub">Nothing yet. Chris will reply here.</p>
                ) : (
                    <ul className="thread-list">
                        {messages.map((message, index) => (
                            <li key={`${message.created_at}-${index}`} className={`msg ${message.author}`}>
                                <span className="who">{message.author === 'admin' ? 'Chris' : 'You'}</span>
                                <p>{message.body}</p>
                                <time>{new Date(message.created_at).toLocaleString()}</time>
                            </li>
                        ))}
                    </ul>
                )}

                {closed ? (
                    <p className="sub">This request is closed.</p>
                ) : (
                    <form onSubmit={send} className="thread-reply">
                        <label htmlFor="reply">Reply</label>
                        <textarea id="reply" ref={boxRef} rows={4} maxLength={4000} required />
                        <button type="submit" className="btn btn-primary" disabled={busy}>
                            {busy ? 'Sending…' : 'Send'}
                        </button>
                        {sendError && <p className="form-status error">{sendError}</p>}
                    </form>
                )}

                <p className="thread-keep">
                    Keep this page bookmarked - it is the only way back to this conversation.
                </p>
            </div>
        </main>
    );
}
