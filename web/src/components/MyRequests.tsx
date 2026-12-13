'use client';

import { useEffect, useState } from 'react';
import { forget, listRemembered, type SavedRequest } from '@/lib/myRequests';

/**
 * "You already have a request open" prompt above the contact form.
 *
 * Without email, someone who sent an enquiry last week has no way to check on
 * it except the link they were given. This catches the common case - same
 * person, same browser - so they find their thread instead of submitting a
 * duplicate or assuming they were ignored.
 */
export default function MyRequests() {
    const [saved, setSaved] = useState<SavedRequest[]>([]);

    // localStorage is only readable after mount, so this cannot be rendered on
    // the server without a hydration mismatch.
    useEffect(() => {
        let cancelled = false;
        queueMicrotask(() => {
            if (!cancelled) setSaved(listRemembered());
        });
        return () => { cancelled = true; };
    }, []);

    if (saved.length === 0) return null;

    return (
        <div className="my-requests">
            <p className="my-requests-head">
                {saved.length === 1
                    ? 'You already have a request open'
                    : `You have ${saved.length} requests open`}
            </p>

            <ul>
                {saved.map((entry) => (
                    <li key={entry.token}>
                        <a href={`/t#token=${encodeURIComponent(entry.token)}`}>
                            <strong>{entry.label || 'Your request'}</strong>
                            <span>sent {new Date(entry.savedAt).toLocaleDateString()}</span>
                        </a>
                        <button
                            type="button"
                            aria-label="Remove from this list"
                            onClick={() => { forget(entry.token); setSaved(listRemembered()); }}
                        >
                            ×
                        </button>
                    </li>
                ))}
            </ul>

            {/* Say what this is, so nobody treats it as a guarantee. */}
            <p className="my-requests-note">
                Remembered by this browser only - not a login. On another device you need the link.
            </p>
        </div>
    );
}
