'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError } from '@/lib/api';

interface Enrolment {
    secret: string;
    otpauthUri: string;
    recoveryCodes: string[];
}

export default function SetupPage() {
    const router = useRouter();
    const [token, setToken] = useState('');
    const [warning, setWarning] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
    const [acknowledged, setAcknowledged] = useState(false);

    // The token arrives in the URL fragment, not the query string: fragments
    // are never sent to the server, so it cannot leak via a Referer header,
    // an access log or a proxy log.
    useEffect(() => {
        let cancelled = false;
        queueMicrotask(() => {
            if (cancelled) return;
            const fromHash = new URLSearchParams(window.location.hash.slice(1)).get('token');
            if (!fromHash) {
                setWarning('No setup token in this link. Copy the full one-time URL from the API startup log.');
                return;
            }

            setToken(fromHash);

            // Tell the user the link is stale before they type a password into it.
            void api<{ valid: boolean }>('/setup/status', {
                method: 'POST',
                anonymous: true,
                body: { token: fromHash },
            }).then((res) => {
                if (!cancelled && !res.valid) {
                    setWarning('This setup link is expired or already used. Restart the API for a fresh one.');
                }
            }).catch(() => {
                // A 404 means setup is already done; the form will fail loudly.
            });
        });
        return () => { cancelled = true; };
    }, []);

    async function submit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setError(null);

        const data = new FormData(event.currentTarget);
        const password = String(data.get('password') ?? '');

        if (password !== String(data.get('password2') ?? '')) {
            setError('The two passwords do not match.');
            return;
        }

        setBusy(true);

        try {
            const res = await api<{ ok: true } & Enrolment>('/setup/complete', {
                method: 'POST',
                anonymous: true,
                body: { token, username: String(data.get('username') ?? '').trim(), password },
            });
            setEnrolment({
                secret: res.secret,
                otpauthUri: res.otpauthUri,
                recoveryCodes: res.recoveryCodes,
            });
        } catch (err) {
            setError(describe(err));
        } finally {
            setBusy(false);
        }
    }

    if (enrolment) {
        return (
            <div className="admin-shell centered">
                <div className="card auth-card wide">
                    <h1>Scan this now</h1>
                    <p className="sub">
                        Open your authenticator app (Aegis, 1Password, Google Authenticator) and add this
                        account. You cannot sign in without it.
                    </p>

                    <p className="sub">Enter this key manually:</p>
                    <p><code className="secret">{enrolment.secret}</code></p>

                    <p className="sub">Or paste this URI into the app:</p>
                    <p><code className="secret">{enrolment.otpauthUri}</code></p>

                    <h2>Recovery codes</h2>
                    <p className="sub">
                        Save these somewhere safe. Each works once, instead of a 2FA code, if you lose your
                        phone. <strong>They are shown only on this screen.</strong>
                    </p>
                    <ul className="recovery">
                        {enrolment.recoveryCodes.map((code) => <li key={code}>{code}</li>)}
                    </ul>

                    <label className="checkbox">
                        <input
                            type="checkbox"
                            checked={acknowledged}
                            onChange={(e) => setAcknowledged(e.target.checked)}
                        />
                        I have added the account and saved my recovery codes
                    </label>

                    <button
                        className="primary"
                        disabled={!acknowledged}
                        onClick={() => router.push('/admin')}
                    >
                        Go to sign in
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="admin-shell centered">
            <form className="card" onSubmit={submit} autoComplete="off">
                <h1>First-time setup</h1>
                <p className="sub">
                    Create the admin account for novelaxneko.com. This page stops working the moment it
                    succeeds.
                </p>

                {warning && <p className="error">{warning}</p>}

                <label htmlFor="username">Username</label>
                <input id="username" name="username" type="text" required minLength={3} maxLength={64} autoFocus />

                <label htmlFor="password">
                    Password <span className="hint">(min 12 chars, mixed case + a digit)</span>
                </label>
                <input id="password" name="password" type="password" required minLength={12} autoComplete="new-password" />

                <label htmlFor="password2">Confirm password</label>
                <input id="password2" name="password2" type="password" required minLength={12} autoComplete="new-password" />

                <button type="submit" className="primary" disabled={busy || !token}>
                    {busy ? 'Creating…' : 'Create account'}
                </button>

                {error && <p className="error" role="alert">{error}</p>}
            </form>
        </div>
    );
}

function describe(err: unknown): string {
    if (!(err instanceof ApiError)) return 'Could not create the account.';

    if (err.code === 'weak_password' && Array.isArray(err.detail)) {
        return `Password ${(err.detail as string[]).join(', ')}.`;
    }
    if (err.code === 'invalid_or_expired_token') {
        return 'This setup link is expired or already used. Generate a fresh one.';
    }
    if (err.status === 404) {
        return 'Setup is already complete. Go to /admin to sign in.';
    }

    return 'Could not create the account.';
}
