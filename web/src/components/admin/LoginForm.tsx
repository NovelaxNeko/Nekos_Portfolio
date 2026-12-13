'use client';

import { useEffect, useState } from 'react';
import {
    ApiError,
    beginLogin,
    completeLogin,
    completeSecondFactorEnrollment,
    getPublicConfig,
} from '@/lib/api';
import {
    describePasskeyError,
    hasPlatformAuthenticator,
    signInWithPasskey,
    supportsPasskeys,
} from '@/lib/passkeys';

type Stage = 'password' | 'second-factor' | 'enroll-second-factor' | 'recovery-codes';

interface Enrollment {
    username: string;
    secret: string;
    otpauthUri: string;
    qrDataUri: string;
}

interface CompletedEnrollment {
    username: string;
    csrfToken: string;
    recoveryCodes: string[];
}

export default function LoginForm({
    onSignedIn,
}: {
    onSignedIn: (username: string, csrf: string) => void;
}) {
    const [stage, setStage] = useState<Stage>('password');
    const [pendingUsername, setPendingUsername] = useState('');
    const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
    const [completedEnrollment, setCompletedEnrollment] = useState<CompletedEnrollment | null>(null);
    const [recoveryAcknowledged, setRecoveryAcknowledged] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [passkeyBusy, setPasskeyBusy] = useState(false);
    const [hydrated, setHydrated] = useState(false);
    const [platformAuth, setPlatformAuth] = useState(false);
    const [passkeysSupported, setPasskeysSupported] = useState(false);
    const [devSkip, setDevSkip] = useState(false);

    useEffect(() => {
        queueMicrotask(() => {
            setHydrated(true);
            setPasskeysSupported(supportsPasskeys());
        });
        void hasPlatformAuthenticator().then(setPlatformAuth);
        void getPublicConfig()
            .then((cfg) => setDevSkip(cfg.devSkip2fa === true))
            .catch(() => { /* assume production rules if config is unreachable */ });
    }, []);

    async function submitPassword(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setError(null);
        setBusy(true);
        const data = new FormData(event.currentTarget);
        const username = String(data.get('username') ?? '').trim();

        try {
            const result = await beginLogin(username, String(data.get('password') ?? ''));
            setPendingUsername(result.username);
            if (result.next === 'authenticated') {
                onSignedIn(result.username, result.csrfToken);
            } else if (result.next === 'enroll-second-factor') {
                setEnrollment({
                    username: result.username,
                    secret: result.secret,
                    otpauthUri: result.otpauthUri,
                    qrDataUri: result.qrDataUri,
                });
                setStage('enroll-second-factor');
            } else {
                setStage('second-factor');
            }
        } catch (err) {
            setError(describe(err, 'password'));
        } finally {
            setBusy(false);
        }
    }

    async function submitSecondFactor(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setError(null);
        setBusy(true);
        const data = new FormData(event.currentTarget);

        try {
            const result = await completeLogin(String(data.get('code') ?? '').trim());
            onSignedIn(result.username || pendingUsername, result.csrfToken);
        } catch (err) {
            setError(describe(err, 'second-factor'));
            if (err instanceof ApiError && err.code === 'login_challenge_expired') {
                setStage('password');
            }
        } finally {
            setBusy(false);
        }
    }

    async function submitEnrollment(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setError(null);
        setBusy(true);
        const data = new FormData(event.currentTarget);

        try {
            const result = await completeSecondFactorEnrollment(String(data.get('code') ?? '').trim());
            setCompletedEnrollment({
                username: result.username,
                csrfToken: result.csrfToken,
                recoveryCodes: result.recoveryCodes,
            });
            setStage('recovery-codes');
        } catch (err) {
            setError(describe(err, 'enrollment'));
            if (err instanceof ApiError && err.code === 'login_challenge_expired') {
                setEnrollment(null);
                setStage('password');
            }
        } finally {
            setBusy(false);
        }
    }

    async function onPasskey() {
        setError(null);
        setPasskeyBusy(true);
        try {
            const result = await signInWithPasskey();
            onSignedIn(result.username, result.csrfToken);
        } catch (err) {
            setError(describePasskeyError(err));
        } finally {
            setPasskeyBusy(false);
        }
    }

    if (stage === 'recovery-codes' && completedEnrollment) {
        return (
            <div className="admin-shell centered">
                <div className="card auth-card wide">
                    <h1>Save your recovery codes</h1>
                    <p className="sub">
                        Each code works once if you lose access to your authenticator. They cannot be shown again.
                    </p>
                    <ul className="recovery">
                        {completedEnrollment.recoveryCodes.map((code) => <li key={code}>{code}</li>)}
                    </ul>
                    <label className="checkbox">
                        <input
                            type="checkbox"
                            checked={recoveryAcknowledged}
                            onChange={(event) => setRecoveryAcknowledged(event.target.checked)}
                        />
                        I have saved my recovery codes
                    </label>
                    <button
                        type="button"
                        className="primary full"
                        disabled={!recoveryAcknowledged}
                        onClick={() => onSignedIn(completedEnrollment.username, completedEnrollment.csrfToken)}
                    >
                        Continue to admin
                    </button>
                </div>
            </div>
        );
    }

    if (stage === 'enroll-second-factor' && enrollment) {
        return (
            <div className="admin-shell centered">
                <form className="card auth-card wide" onSubmit={submitEnrollment} autoComplete="on">
                    <div className="head">
                        <h1>Set up two-factor authentication</h1>
                        <p className="sub">
                            This is the first sign-in for {enrollment.username}. Scan the QR code with your own
                            authenticator, then enter the six-digit code to activate the account.
                        </p>
                    </div>
                    <div className="enrolment-grid">
                        {/* Generated by our API and allowed by the admin CSP as a data URI. */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                            src={enrollment.qrDataUri}
                            alt={`2FA QR code for ${enrollment.username}`}
                            width="240"
                            height="240"
                        />
                        <div>
                            <p className="sub">Manual key</p>
                            <code className="secret">{enrollment.secret}</code>
                            <p className="sub">Authenticator URI</p>
                            <code className="secret">{enrollment.otpauthUri}</code>
                        </div>
                    </div>
                    <label htmlFor="enrollment-code">Six-digit code</label>
                    <input
                        id="enrollment-code"
                        name="code"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        pattern="[0-9]{6}"
                        autoFocus
                        required
                    />
                    <button type="submit" className="primary full" disabled={busy || !hydrated}>
                        {busy ? 'Activating…' : 'Activate 2FA'}
                    </button>
                    <button
                        type="button"
                        className="ghost full"
                        disabled={busy}
                        onClick={() => { setEnrollment(null); setStage('password'); setError(null); }}
                    >
                        Back
                    </button>
                    {error && <p className="error" role="alert">{error}</p>}
                </form>
            </div>
        );
    }

    if (stage === 'second-factor') {
        return (
            <div className="admin-shell centered">
                <form className="card auth-card" onSubmit={submitSecondFactor} autoComplete="on">
                    <div className="head">
                        <h1>Two-factor authentication</h1>
                        <p className="sub">Password accepted for {pendingUsername}.</p>
                    </div>
                    <label htmlFor="code">
                        2FA code <span className="hint">(or a recovery code)</span>
                    </label>
                    <input
                        id="code"
                        name="code"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        pattern="[0-9]{6}|[0-9]{5}-[0-9]{5}"
                        autoFocus
                        required
                    />
                    <button type="submit" className="primary full" disabled={busy || !hydrated}>
                        {busy ? 'Verifying…' : 'Continue'}
                    </button>
                    <button
                        type="button"
                        className="ghost full"
                        disabled={busy}
                        onClick={() => { setStage('password'); setError(null); }}
                    >
                        Back
                    </button>
                    {error && <p className="error" role="alert">{error}</p>}
                </form>
            </div>
        );
    }

    return (
        <div className="admin-shell centered">
            <form className="card auth-card" onSubmit={submitPassword} autoComplete="on">
                <div className="head">
                    <h1>Sign in</h1>
                    <p className="sub">novelaxneko.com admin</p>
                </div>
                {passkeysSupported && (
                    <>
                        <button
                            type="button"
                            className="primary passkey-btn"
                            onClick={() => void onPasskey()}
                            disabled={passkeyBusy || !hydrated}
                        >
                            <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true">
                                <path d="M12 1a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2h-1V6a5 5 0 0 0-5-5Zm-3 5a3 3 0 0 1 6 0v3H9V6Zm3 8a2 2 0 0 1 1 3.73V19a1 1 0 0 1-2 0v-1.27A2 2 0 0 1 12 14Z" />
                            </svg>
                            {passkeyBusy
                                ? 'Waiting for your device…'
                                : platformAuth ? 'Sign in with Windows Hello' : 'Sign in with a passkey'}
                        </button>
                        <div className="or"><span>or use your password</span></div>
                    </>
                )}
                <label htmlFor="username">Username</label>
                <input id="username" name="username" type="text" autoComplete="username" required />
                <label htmlFor="password">Password</label>
                <input id="password" name="password" type="password" autoComplete="current-password" required />
                {devSkip && (
                    <p className="dev-note">
                        DEV_SKIP_2FA is on - password only. The API refuses to start this way in production.
                    </p>
                )}
                <button type="submit" className="ghost full" disabled={busy || !hydrated}>
                    {busy ? 'Checking…' : devSkip ? 'Sign in' : 'Continue'}
                </button>
                {error && <p className="error" role="alert">{error}</p>}
            </form>
        </div>
    );
}

function describe(err: unknown, stage: 'password' | 'second-factor' | 'enrollment'): string {
    if (!(err instanceof ApiError)) return 'Could not sign in.';
    if (err.code === 'account_locked') {
        const secs = (err.detail as { retryAfterSec?: number } | undefined)?.retryAfterSec ?? 60;
        return `Too many attempts. Try again in ${secs}s.`;
    }
    if (err.code === 'rate_limited') return 'Too many attempts. Wait a few minutes.';
    if (err.code === 'network_error') return 'Could not reach the server.';
    if (err.code === 'login_challenge_expired') return 'The login attempt expired. Enter your password again.';
    if (stage === 'password') return 'Incorrect username or password.';
    if (stage === 'enrollment') return 'That code is incorrect. Check your authenticator and try again.';
    return 'Incorrect 2FA or recovery code.';
}
