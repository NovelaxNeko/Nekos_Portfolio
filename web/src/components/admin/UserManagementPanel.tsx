'use client';

import { useCallback, useEffect, useState } from 'react';
import {
    ApiError,
    createAdminUser,
    getAdminUsers,
    type AdminUserSummary,
} from '@/lib/api';

export default function UserManagementPanel() {
    const [users, setUsers] = useState<AdminUserSummary[] | null>(null);
    const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
    const [busy, setBusy] = useState(false);

    const reload = useCallback(() => {
        getAdminUsers()
            .then((result) => setUsers(result.users))
            .catch(() => setMessage({ kind: 'error', text: 'Could not load administrators.' }));
    }, []);

    useEffect(() => { queueMicrotask(reload); }, [reload]);

    async function submit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setMessage(null);
        const form = event.currentTarget;
        const data = new FormData(form);
        const password = String(data.get('password') ?? '');
        if (password !== String(data.get('confirm') ?? '')) {
            setMessage({ kind: 'error', text: 'The two passwords do not match.' });
            return;
        }

        setBusy(true);
        try {
            const result = await createAdminUser(String(data.get('username') ?? '').trim(), password);
            setMessage({
                kind: 'ok',
                text: `Administrator ${result.user.username} was created. They will set up 2FA at first sign-in.`,
            });
            form.reset();
            reload();
        } catch (err) {
            setMessage({ kind: 'error', text: describe(err) });
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="card">
            <h2>Administrators</h2>
            <p className="sub">
                Only a signed-in administrator can create another administrator. The new user sets up their own
                2FA and recovery codes after entering the correct password for the first time.
            </p>

            {users === null && <p className="sub user-loading">Loading…</p>}
            {users && (
                <ul className="passkey-list user-list">
                    {users.map((user) => (
                        <li key={user.id}>
                            <div>
                                <strong>{user.username}</strong>
                                <span className="sub">
                                    Added {new Date(user.createdAt).toLocaleDateString()} · {user.passkeyCount}{' '}
                                    {user.passkeyCount === 1 ? 'passkey' : 'passkeys'}
                                </span>
                            </div>
                        </li>
                    ))}
                </ul>
            )}

            <form className="user-create" onSubmit={submit} autoComplete="off">
                <h2>Create administrator</h2>
                <label htmlFor="new-user">Username</label>
                <input
                    id="new-user"
                    name="username"
                    type="text"
                    autoComplete="off"
                    minLength={3}
                    maxLength={64}
                    pattern="[A-Za-z0-9_.-]+"
                    required
                />

                <div className="form-columns">
                    <div>
                        <label htmlFor="new-user-password">
                            Initial password <span className="hint">(min 12 chars, mixed case + a digit)</span>
                        </label>
                        <input
                            id="new-user-password"
                            name="password"
                            type="password"
                            autoComplete="new-password"
                            minLength={12}
                            required
                        />
                    </div>
                    <div>
                        <label htmlFor="new-user-confirm">Confirm password</label>
                        <input
                            id="new-user-confirm"
                            name="confirm"
                            type="password"
                            autoComplete="new-password"
                            minLength={12}
                            required
                        />
                    </div>
                </div>

                <button type="submit" className="primary" disabled={busy}>
                    {busy ? 'Creating…' : 'Create administrator'}
                </button>
            </form>

            {message && <p className={message.kind} role="alert">{message.text}</p>}

        </div>
    );
}

function describe(err: unknown): string {
    if (!(err instanceof ApiError)) return 'Could not create administrator.';
    if (err.code === 'username_taken') return 'That username already exists.';
    if (err.code === 'weak_password' && Array.isArray(err.detail)) {
        return `Password ${(err.detail as string[]).join(', ')}.`;
    }
    if (err.code === 'network_error') return 'Could not reach the server.';
    return 'Could not create administrator.';
}
