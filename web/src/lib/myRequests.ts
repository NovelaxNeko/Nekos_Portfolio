'use client';

/**
 * Remembers a visitor's own thread links in their browser.
 *
 * Context: nothing is emailed, so the link handed over after submitting is the
 * only route back into a conversation. Losing it is unrecoverable. This covers
 * the case that actually happens - same person, same browser, comes back a
 * week later wondering if they ever got a reply.
 *
 * It does NOT cover a different device or a cleared browser. That limitation is
 * stated on screen rather than hidden, because a recovery feature people
 * wrongly trust is worse than none.
 *
 * On storing a token here: this is the visitor's own capability for their own
 * enquiry, not an admin session. The admin JWT stays in an httpOnly cookie and
 * is never reachable from JavaScript. The blast radius of this one leaking is
 * one project enquiry that the same XSS could already read off the page.
 */

const KEY = 'nn.myRequests.v1';
const MAX = 10;

export interface SavedRequest {
    token: string;
    /** What they called the project, for the "open request" prompt. */
    label: string;
    savedAt: string;
}

function read(): SavedRequest[] {
    if (typeof window === 'undefined') return [];

    try {
        const raw = window.localStorage.getItem(KEY);
        if (!raw) return [];

        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];

        // Validate every field: this came from storage a user (or another
        // script) could have edited, so it is untrusted input like any other.
        return parsed
            .filter((entry): entry is SavedRequest =>
                !!entry
                && typeof entry === 'object'
                && typeof (entry as SavedRequest).token === 'string'
                && /^[\w-]{20,64}$/.test((entry as SavedRequest).token)
                && typeof (entry as SavedRequest).label === 'string')
            .slice(0, MAX);
    } catch {
        // Storage disabled, quota exceeded, or corrupt JSON - behave as if
        // nothing was remembered rather than breaking the page.
        return [];
    }
}

function write(entries: SavedRequest[]): void {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.setItem(KEY, JSON.stringify(entries.slice(0, MAX)));
    } catch {
        // Private mode or a full quota. Remembering is a convenience; failing
        // to remember must never break submitting.
    }
}

export function remember(token: string, label: string): void {
    const existing = read().filter((e) => e.token !== token);
    write([{ token, label: label.slice(0, 80), savedAt: new Date().toISOString() }, ...existing]);
}

export function listRemembered(): SavedRequest[] {
    return read();
}

export function forget(token: string): void {
    write(read().filter((e) => e.token !== token));
}

export function forgetAll(): void {
    if (typeof window === 'undefined') return;
    try {
        window.localStorage.removeItem(KEY);
    } catch {
        // Nothing useful to do.
    }
}
