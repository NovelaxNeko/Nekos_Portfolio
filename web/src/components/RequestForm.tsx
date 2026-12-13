'use client';

import { useEffect, useRef, useState } from 'react';
import Script from 'next/script';
import { ApiError, getPublicConfig, PROJECT_TYPES, submitRequest } from '@/lib/api';
import { remember } from '@/lib/myRequests';

type Status = { kind: 'ok' | 'error'; text: string } | null;

interface TurnstileApi {
    render(container: HTMLElement, options: Record<string, unknown>): string;
    reset(widgetId: string): void;
    remove(widgetId: string): void;
}

declare global {
    interface Window { turnstile?: TurnstileApi }
}

export default function RequestForm() {
    // When the form was first rendered. A submit under 2s is almost certainly
    // automated - the server checks this too, this just reports it honestly.
    const openedAt = useRef<number>(0);
    const [status, setStatus] = useState<Status>(null);
    const [busy, setBusy] = useState(false);
    const [threadPath, setThreadPath] = useState<string | null>(null);
    const [turnstileSiteKey, setTurnstileSiteKey] = useState<string | null>(null);
    const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
    const [configLoading, setConfigLoading] = useState(true);
    const [scriptReady, setScriptReady] = useState(false);
    const turnstileContainer = useRef<HTMLDivElement>(null);
    const turnstileWidget = useRef<string | null>(null);

    /**
     * This form only works via JS - it POSTs JSON to a cross-origin API, and
     * there is no server-side action to fall back to. Between the HTML
     * arriving and React hydrating, a click would trigger the browser's own
     * submit and navigate to `?name=...&email=...`, spilling the visitor's
     * enquiry into the URL bar, their history and any proxy log.
     *
     * So the button stays disabled until this effect runs, which is the point
     * at which onSubmit is actually attached.
     */
    const [hydrated, setHydrated] = useState(false);
    useEffect(() => {
        let cancelled = false;
        queueMicrotask(() => {
            if (cancelled) return;
            openedAt.current = Date.now();
            setHydrated(true);
            void getPublicConfig()
                .then((config) => {
                    if (!cancelled) setTurnstileSiteKey(config.turnstileSiteKey);
                })
                .catch(() => {
                    if (!cancelled) setTurnstileSiteKey(null);
                })
                .finally(() => {
                    if (!cancelled) setConfigLoading(false);
                });
        });
        return () => { cancelled = true; };
    }, []);

    useEffect(() => {
        const container = turnstileContainer.current;
        if (!turnstileSiteKey || !scriptReady || !container || !window.turnstile) return;
        if (turnstileWidget.current) return;

        turnstileWidget.current = window.turnstile.render(container, {
            sitekey: turnstileSiteKey,
            action: 'contact',
            callback: (token: string) => setTurnstileToken(token),
            'expired-callback': () => setTurnstileToken(null),
            'error-callback': () => {
                setTurnstileToken(null);
                setStatus({ kind: 'error', text: 'Bot protection could not load. Please retry it.' });
            },
        });

        return () => {
            if (turnstileWidget.current && window.turnstile) {
                window.turnstile.remove(turnstileWidget.current);
            }
            turnstileWidget.current = null;
        };
    }, [scriptReady, turnstileSiteKey]);

    async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = event.currentTarget;

        if (!form.checkValidity()) {
            form.reportValidity();
            return;
        }

        if (turnstileSiteKey && !turnstileToken) {
            setStatus({ kind: 'error', text: 'Complete the bot protection check first.' });
            return;
        }

        setBusy(true);
        setStatus(null);

        const data = new FormData(form);
        const text = (key: string) => String(data.get(key) ?? '').trim();

        const payload: Record<string, unknown> = {
            name: text('name'),
            email: text('email'),
            projectType: text('projectType') || 'other',
            message: text('message'),
            website: String(data.get('website') ?? ''), // honeypot
            elapsedMs: Date.now() - openedAt.current,
        };
        if (turnstileToken) payload.turnstileToken = turnstileToken;
        // Only send optional fields when filled - the API rejects empty strings.
        if (text('budget')) payload.budget = text('budget');
        if (text('deadline')) payload.deadline = text('deadline');

        try {
            const res = await submitRequest(payload);
            form.reset();
            openedAt.current = Date.now();
            // The thread link is the only route back to this conversation -
            // nothing is emailed - so it replaces the form rather than being
            // tucked into a one-line confirmation they will scroll past.
            if (res.threadPath) {
                // Remember it before showing the handover: if they close the
                // tab immediately, the browser still knows where the thread is.
                remember(res.token, payload.name as string);
                setThreadPath(res.threadPath);
            }
            else setStatus({ kind: 'ok', text: 'Thanks - your request is in.' });
        } catch (err) {
            setStatus({ kind: 'error', text: describe(err) });
        } finally {
            setBusy(false);
            if (turnstileWidget.current && window.turnstile) {
                window.turnstile.reset(turnstileWidget.current);
                setTurnstileToken(null);
            }
        }
    }

    if (threadPath) return <ThreadHandover path={threadPath} />;

    return (
        <form className="request-form" onSubmit={onSubmit} noValidate>
            {turnstileSiteKey && (
                <Script
                    src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
                    strategy="afterInteractive"
                    onReady={() => setScriptReady(true)}
                />
            )}
            <div className="field-row">
                <div className="field">
                    <label htmlFor="rf-name">Your name</label>
                    <input id="rf-name" name="name" type="text" maxLength={80} required autoComplete="name" />
                </div>
                <div className="field">
                    <label htmlFor="rf-email">Email</label>
                    <input id="rf-email" name="email" type="email" maxLength={200} required autoComplete="email" />
                </div>
            </div>

            <div className="field-row">
                <div className="field">
                    <label htmlFor="rf-type">What do you need?</label>
                    <select id="rf-type" name="projectType" required defaultValue="gta-v-mlo">
                        {PROJECT_TYPES.map((t) => (
                            <option key={t.value} value={t.value}>{t.label}</option>
                        ))}
                    </select>
                </div>
                <div className="field">
                    <label htmlFor="rf-budget">Budget <span className="opt">(optional)</span></label>
                    <input id="rf-budget" name="budget" type="text" maxLength={60} placeholder="e.g. 500 - 1500 USD" />
                </div>
            </div>

            <div className="field">
                <label htmlFor="rf-deadline">Deadline <span className="opt">(optional)</span></label>
                {/*
                  type="date" gives the browser's native calendar picker, and
                  submits a stable ISO yyyy-mm-dd regardless of the visitor's
                  locale - so "03/04" is never ambiguous between March and April.
                  min stops a deadline being set in the past.
                */}
                <input
                    id="rf-deadline"
                    name="deadline"
                    type="date"
                    min={todayIso()}
                    max={maxIso()}
                />
            </div>

            <div className="field">
                <label htmlFor="rf-message">Tell me about the project</label>
                <textarea id="rf-message" name="message" rows={5} maxLength={4000} required />
            </div>

            {/* Honeypot. Hidden from people, irresistible to bots. */}
            <div className="hp" aria-hidden="true">
                <label htmlFor="rf-website">Leave this empty</label>
                <input id="rf-website" name="website" type="text" tabIndex={-1} autoComplete="off" />
            </div>

            {turnstileSiteKey && (
                <div className="turnstile-invisible" ref={turnstileContainer} aria-hidden="true" />
            )}

            <button
                type="submit"
                className="btn btn-primary"
                disabled={busy || !hydrated || configLoading || (!!turnstileSiteKey && !turnstileToken)}
            >
                {busy ? 'Sending...' : 'Send request'}
            </button>

            {status && (
                <p className={`form-status ${status.kind}`} role="status">{status.text}</p>
            )}
        </form>
    );
}

/** Local date as yyyy-mm-dd. toISOString() would shift across the UTC boundary. */
function todayIso(): string {
    const d = new Date();
    const local = new Date(d.getTime() - d.getTimezoneOffset() * 60_000);
    return local.toISOString().slice(0, 10);
}

/** Two years out - enough for any real brief, and stops silly typos like 2299. */
function maxIso(): string {
    const d = new Date();
    d.setFullYear(d.getFullYear() + 2);
    const local = new Date(d.getTime() - d.getTimezoneOffset() * 60_000);
    return local.toISOString().slice(0, 10);
}


/**
 * Shown after a successful submit.
 *
 * This link is the client's *only* way back to their conversation, because
 * nothing is emailed. That makes losing it unrecoverable, so it gets the whole
 * screen and a copy button rather than a line of small print.
 */
function ThreadHandover({ path }: { path: string }) {
    const [copied, setCopied] = useState(false);
    const url = typeof window !== 'undefined' ? new URL(path, window.location.origin).toString() : path;

    async function copy() {
        try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 2500);
        } catch {
            // Clipboard needs permission in some browsers. The link is on
            // screen and selectable either way, so this is not worth an error.
        }
    }

    /**
     * A .txt they can drop in a folder. Some people will not use a bookmark or
     * a password manager, and a file on disk survives a cleared browser.
     */
    function download() {
        const body = [
            'Your request to novelaxneko.com',
            '',
            'Open this link to check progress and reply:',
            url,
            '',
            'There is no email on this system - this link is the only way back in.',
        ].join('\n');

        const blob = new Blob([body], { type: 'text/plain' });
        const href = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = href;
        a.download = 'novelaxneko-request-link.txt';
        a.click();
        // Revoke on the next tick, or Safari cancels the download.
        setTimeout(() => URL.revokeObjectURL(href), 1000);
    }

    return (
        <div className="handover">
            <h3>Request sent</h3>
            <p>
                Save this link. It is how you check progress and reply to me -
                <strong> there is no email, so if you lose it you cannot get back in.</strong>
            </p>

            <div className="handover-link">
                <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
                <button type="button" className="btn btn-primary" onClick={() => void copy()}>
                    {copied ? 'Copied' : 'Copy'}
                </button>
                <button type="button" className="btn btn-ghost" onClick={download}>
                    Save as file
                </button>
            </div>

            <a className="btn btn-ghost" href={path}>Open my request</a>
        </div>
    );
}

function describe(err: unknown): string {
    if (!(err instanceof ApiError)) {
        return 'Something went wrong. Please email me instead.';
    }

    switch (err.status) {
        case 0:
            return 'Could not reach the server. Please email me instead.';
        case 429:
            return 'Too many requests from your connection. Try again later, or just email me.';
        case 503:
            return 'I am not taking new requests right now. Feel free to email me anyway.';
        default:
            return 'Something in the form was rejected. Check your email address and try again.';
    }
}
