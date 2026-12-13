'use client';

import {
    browserSupportsWebAuthn,
    platformAuthenticatorIsAvailable,
    startAuthentication,
    startRegistration,
} from '@simplewebauthn/browser';
import { api, ApiError, setCsrfToken } from './api';

/**
 * Passkeys (Windows Hello, Touch ID, hardware keys).
 *
 * WebAuthn only runs in a secure context - HTTPS, or localhost, which the spec
 * treats as secure. On a plain-HTTP LAN address the browser API is simply
 * absent, so every entry point here checks support first rather than throwing
 * something cryptic at the user.
 */

export interface Passkey {
    id: string;
    label: string;
    deviceType: string;
    backedUp: boolean;
    createdAt: string;
    lastUsedAt: string | null;
}

export function supportsPasskeys(): boolean {
    return browserSupportsWebAuthn();
}

/** True when the device itself can authenticate - Windows Hello, Touch ID. */
export async function hasPlatformAuthenticator(): Promise<boolean> {
    if (!browserSupportsWebAuthn()) return false;
    try {
        return await platformAuthenticatorIsAvailable();
    } catch {
        return false;
    }
}

/* --------------------------------------------------------------- sign in -- */

export async function signInWithPasskey(): Promise<{ username: string; csrfToken: string }> {
    const options = await api<Record<string, unknown>>('/auth/webauthn/options', {
        method: 'POST',
    });

    // Opens the OS prompt. Throws if the user cancels or it times out.
    const response = await startAuthentication({ optionsJSON: options as never });

    const result = await api<{ ok: true; csrfToken: string; username: string }>(
        '/auth/webauthn/verify',
        // Keep credentials enabled even though this is a public auth route.
        // Fetch otherwise ignores the session Set-Cookie returned on success.
        { method: 'POST', body: { response } },
    );

    setCsrfToken(result.csrfToken);
    return { username: result.username, csrfToken: result.csrfToken };
}

/* -------------------------------------------------------------- register -- */

export async function registerPasskey(label: string): Promise<void> {
    const options = await api<Record<string, unknown>>('/admin/passkeys/options', {
        method: 'POST',
    });

    const response = await startRegistration({ optionsJSON: options as never });

    await api('/admin/passkeys/verify', {
        method: 'POST',
        body: { response, label },
    });
}

export const listPasskeys = () => api<{ passkeys: Passkey[] }>('/admin/passkeys');

export const removePasskey = (id: string) =>
    api(`/admin/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE' });

/* ----------------------------------------------------------------- errors -- */

/**
 * Turns the browser's WebAuthn exceptions into something a person can act on.
 * These arrive as DOMException, not ApiError, and the default messages are
 * unhelpfully generic.
 */
export function describePasskeyError(err: unknown): string {
    if (err instanceof ApiError) {
        switch (err.code) {
            case 'challenge_expired':
                return 'That took too long. Try again.';
            case 'invalid_credentials':
                return 'That passkey is not registered here.';
            case 'account_locked':
                return 'Account is temporarily locked after failed sign-ins.';
            case 'rate_limited':
                return 'Too many attempts. Wait a few minutes.';
            case 'network_error':
                return 'Could not reach the server.';
            default:
                return 'Passkey sign-in failed.';
        }
    }

    if (err instanceof Error) {
        // NotAllowedError covers both an explicit cancel and a timeout; the
        // spec deliberately does not distinguish them, to avoid leaking
        // whether a credential existed.
        if (err.name === 'NotAllowedError') return 'Cancelled, or no matching passkey on this device.';
        if (err.name === 'InvalidStateError') return 'This device already has a passkey registered.';
        if (err.name === 'SecurityError') return 'Passkeys need HTTPS (or localhost).';
        if (err.name === 'AbortError') return 'Cancelled.';
    }

    return 'Something went wrong with the passkey.';
}
