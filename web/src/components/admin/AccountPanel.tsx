'use client';

import { useState } from 'react';
import { api, ApiError, setCsrfToken } from '@/lib/api';
import PasskeyPanel from './PasskeyPanel';
import UserManagementPanel from './UserManagementPanel';

export default function AccountPanel({ onSignedOut }: { onSignedOut: () => void }) {
    const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
    const [busy, setBusy] = useState(false);

    async function submit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setMessage(null);
        setBusy(true);

        const data = new FormData(event.currentTarget);

        try {
            await api('/admin/password', {
                method: 'POST',
                body: {
                    currentPassword: String(data.get('current') ?? ''),
                    newPassword: String(data.get('next') ?? ''),
                },
            });

            // The server kills every session on a password change, including
            // this one, so drop local state rather than pretending otherwise.
            setCsrfToken(null);
            setMessage({ kind: 'ok', text: 'Password changed. Signing you out…' });
            setTimeout(onSignedOut, 1200);
        } catch (err) {
            setMessage({ kind: 'error', text: describe(err) });
        } finally {
            setBusy(false);
        }
    }

    return (
        <section className="stack">
            <PasskeyPanel />
            <UserManagementPanel />

            <form className="card" onSubmit={submit} autoComplete="off">
                <h2>Change password</h2>
                <p className="sub">Changing it signs out every device, including this one.</p>

                <label htmlFor="cur-pw">Current password</label>
                <input id="cur-pw" name="current" type="password" autoComplete="current-password" required />

                <label htmlFor="new-pw">
                    New password <span className="hint">(min 12 chars, mixed case + a digit)</span>
                </label>
                <input id="new-pw" name="next" type="password" autoComplete="new-password" required minLength={12} />

                <button type="submit" className="primary" disabled={busy}>
                    {busy ? 'Changing…' : 'Change password'}
                </button>

                {message && (
                    <p className={message.kind} role="alert">{message.text}</p>
                )}
            </form>
        </section>
    );
}

function describe(err: unknown): string {
    if (!(err instanceof ApiError)) return 'Could not change password.';

    if (err.code === 'weak_password' && Array.isArray(err.detail)) {
        return `Password ${(err.detail as string[]).join(', ')}.`;
    }
    if (err.code === 'wrong_password') {
        return 'Current password is incorrect.';
    }

    return 'Could not change password.';
}
