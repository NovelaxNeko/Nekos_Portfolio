'use client';

import { useCallback, useEffect, useState } from 'react';
import {
    describePasskeyError,
    hasPlatformAuthenticator,
    listPasskeys,
    registerPasskey,
    removePasskey,
    supportsPasskeys,
    type Passkey,
} from '@/lib/passkeys';

export default function PasskeyPanel() {
    const [keys, setKeys] = useState<Passkey[] | null>(null);
    const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
    const [busy, setBusy] = useState(false);
    const [platformAuth, setPlatformAuth] = useState(false);
    const [supported, setSupported] = useState(false);

    const reload = useCallback(() => {
        listPasskeys()
            .then((res) => setKeys(res.passkeys))
            .catch(() => setKeys([]));
    }, []);

    useEffect(() => {
        queueMicrotask(() => setSupported(supportsPasskeys()));
        void hasPlatformAuthenticator().then(setPlatformAuth);
        queueMicrotask(reload);
    }, [reload]);

    async function add() {
        setMessage(null);
        setBusy(true);
        try {
            const suggested = platformAuth ? 'Windows Hello' : 'Security key';
            const label = prompt('Name this passkey', suggested)?.trim();
            if (label === undefined) return; // cancelled
            await registerPasskey(label || suggested);
            setMessage({ kind: 'ok', text: 'Passkey added. You can now sign in with it.' });
            reload();
        } catch (err) {
            setMessage({ kind: 'error', text: describePasskeyError(err) });
        } finally {
            setBusy(false);
        }
    }

    async function remove(key: Passkey) {
        if (!confirm(`Remove "${key.label}"? You will not be able to sign in with it again.`)) return;
        try {
            await removePasskey(key.id);
            reload();
        } catch (err) {
            setMessage({ kind: 'error', text: describePasskeyError(err) });
        }
    }

    return (
        <div className="card">
            <h2>Passkeys</h2>
            <p className="sub">
                Sign in with Windows Hello, Touch ID or a hardware key instead of typing a password and
                a 2FA code.
            </p>

            {!supported && (
                <p className="error">
                    This browser cannot use passkeys. They need a modern browser on HTTPS (or localhost).
                </p>
            )}

            {keys === null && <p className="sub">Loading…</p>}

            {keys?.length === 0 && (
                <p className="empty">No passkeys yet.</p>
            )}

            {keys && keys.length > 0 && (
                <ul className="passkey-list">
                    {keys.map((k) => (
                        <li key={k.id}>
                            <div>
                                <strong>{k.label}</strong>
                                <span className="sub">
                                    Added {new Date(k.createdAt).toLocaleDateString()}
                                    {k.lastUsedAt
                                        ? ` · last used ${new Date(k.lastUsedAt).toLocaleDateString()}`
                                        : ' · never used'}
                                    {k.backedUp ? ' · synced' : ' · this device only'}
                                </span>
                            </div>
                            <button className="danger" onClick={() => void remove(k)}>Remove</button>
                        </li>
                    ))}
                </ul>
            )}

            {supported && (
                <button className="primary" onClick={() => void add()} disabled={busy}>
                    {busy ? 'Waiting for your device…' : 'Add a passkey'}
                </button>
            )}

            {message && <p className={message.kind}>{message.text}</p>}

            {/* Say this plainly: a passkey-only setup is one lost laptop away
                from being locked out permanently. */}
            <p className="sub note">
                Your password, 2FA code and recovery codes all keep working. Keep them - if a passkey
                is your only way in and you lose the device, nobody can let you back in.
            </p>
        </div>
    );
}
