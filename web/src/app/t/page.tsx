'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import ThreadPageClient from '@/components/ThreadPageClient';

export default function ThreadFragmentPage() {
    const [token, setToken] = useState<string | null | undefined>(undefined);

    useEffect(() => {
        let cancelled = false;
        queueMicrotask(() => {
            if (cancelled) return;
            const value = new URLSearchParams(window.location.hash.slice(1)).get('token');
            setToken(value && /^[\w-]{20,64}$/.test(value) ? value : null);
        });
        return () => { cancelled = true; };
    }, []);

    if (token === undefined) return <main className="thread-page"><p className="sub">Loading…</p></main>;
    if (token === null) {
        return (
            <main className="thread-page">
                <div className="thread-card">
                    <h1>Request not found</h1>
                    <p className="sub">This link is missing its private access token.</p>
                    <Link className="btn btn-ghost" href="/">Back to the site</Link>
                </div>
            </main>
        );
    }
    return <ThreadPageClient token={token} />;
}
