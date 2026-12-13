/**
 * Client for NN-API.
 *
 * The session is an opaque token in an httpOnly cookie set by NN-API, so it is never
 * readable from JavaScript and never touches localStorage or sessionStorage.
 * Every call sets `credentials: 'include'` so the browser attaches it.
 *
 * Because cookies ride along automatically, writes need CSRF protection. The
 * CSRF token is returned in the login response body and held in memory only -
 * losing it on refresh is fine, `/auth/me` hands back a fresh one.
 */

import type {
    Availability,
    AdminUserSummary,
    CreateRequestResponse,
    CreateAdminUserResponse,
    LoginResponse,
    MeResponse,
    PasswordLoginResponse,
    PublicConfig,
    SecondFactorEnrollmentResponse,
} from '@novelaxneko/contracts';

export type { AdminUserSummary, Availability, PublicConfig, ServiceRequest } from '@novelaxneko/contracts';

// Browser requests stay on the portfolio origin. The Next route forwards them
// to the API over loopback, avoiding a proxy layer that drops Origin headers.
export const API_BASE = '/backend';

let csrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
    csrfToken = token;
}

export function getCsrfToken(): string | null {
    return csrfToken;
}

export class ApiError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
        readonly detail?: unknown,
    ) {
        super(code);
        this.name = 'ApiError';
    }
}

interface RequestOptions {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    body?: unknown;
    /** Skip cookies for genuinely public reads. */
    anonymous?: boolean;
    /** Capability for one customer thread. Sent in a log-redacted header. */
    threadToken?: string;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const { method = 'GET', body, anonymous = false, threadToken } = options;
    const headers: Record<string, string> = {};

    if (body !== undefined) {
        headers['content-type'] = 'application/json';
    }
    if (!anonymous && csrfToken && method !== 'GET') {
        headers['x-csrf-token'] = csrfToken;
    }
    if (threadToken) headers['x-thread-token'] = threadToken;

    let res: Response;
    try {
        res = await fetch(`${API_BASE}${path}`, {
            method,
            headers,
            credentials: anonymous ? 'omit' : 'include',
            body: body === undefined ? undefined : JSON.stringify(body),
            cache: 'no-store',
        });
    } catch {
        throw new ApiError(0, 'network_error');
    }

    let payload: unknown = null;
    try {
        payload = await res.json();
    } catch {
        // Some responses legitimately have no body.
    }

    if (!res.ok) {
        const data = (payload ?? {}) as { error?: string; detail?: unknown };
        throw new ApiError(res.status, data.error ?? 'request_failed', data.detail);
    }

    return payload as T;
}

/* ------------------------------------------------------------------ types -- */

export const PROJECT_TYPES = [
    { value: 'gta-v-mlo', label: 'GTA V MLO interior' },
    { value: 'hard-surface-prop', label: 'Hard-surface prop' },
    { value: 'environment', label: 'Environment' },
    { value: 'game-ready-asset', label: 'Game-ready asset' },
    { value: 'other', label: 'Something else' },
] as const;

/* -------------------------------------------------------------- endpoints -- */

export const getAvailability = () =>
    api<Availability>('/api/availability', { anonymous: true });

export const submitRequest = (payload: Record<string, unknown>) =>
    api<CreateRequestResponse>('/api/requests', {
        method: 'POST',
        body: payload,
        anonymous: true,
    });

export const beginLogin = (username: string, password: string) =>
    api<PasswordLoginResponse>('/auth/login/password', {
        method: 'POST',
        body: { username, password },
    });

export const completeLogin = (code: string) =>
    api<LoginResponse>('/auth/login/2fa', { method: 'POST', body: { code } });

export const completeSecondFactorEnrollment = (code: string) =>
    api<SecondFactorEnrollmentResponse>('/auth/login/2fa/enroll', {
        method: 'POST',
        body: { code },
    });

export const logout = () => api<{ ok: true }>('/auth/logout', { method: 'POST' });

export const me = () =>
    api<MeResponse>('/auth/me');

export interface RatesPayload {
    base: string;
    rates: Record<string, number>;
}

export const getRates = () => api<{ ok: true } & RatesPayload>('/admin/rates');

export const putRates = (payload: RatesPayload) =>
    api<{ ok: true }>('/admin/rates', { method: 'PUT', body: payload });

export const getPublicConfig = () =>
    api<PublicConfig>('/api/config', { anonymous: true });

export const getAdminUsers = () =>
    api<{ ok: true; users: AdminUserSummary[] }>('/admin/users');

export const createAdminUser = (username: string, password: string) =>
    api<CreateAdminUserResponse>('/admin/users', {
        method: 'POST',
        body: { username, password },
    });
