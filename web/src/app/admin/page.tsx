'use client';

import { useCallback, useEffect, useState } from 'react';
import { logout as apiLogout, me, setCsrfToken } from '@/lib/api';
import LoginForm from '@/components/admin/LoginForm';
import AvailabilityPanel from '@/components/admin/AvailabilityPanel';
import AccountPanel from '@/components/admin/AccountPanel';
import AuditPanel from '@/components/admin/AuditPanel';
import WorkPanel from '@/components/admin/WorkPanel';

type Tab = 'work' | 'availability' | 'account' | 'audit';

const ICONS: Record<Tab, React.ReactNode> = {
    work: <><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M3 9h18M8 2v4M16 2v4" /></>,
    availability: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    account: <><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6" /></>,
    audit: <><path d="M4 4h16v16H4z" /><path d="M8 9h8M8 13h8M8 17h5" /></>,
};

const TABS: Array<{ id: Tab; label: string }> = [
    { id: 'work', label: 'Work' },
    { id: 'availability', label: 'Availability' },
    { id: 'account', label: 'Account' },
    { id: 'audit', label: 'Activity' },
];

export default function AdminPage() {
    const [ready, setReady] = useState(false);
    const [username, setUsername] = useState<string | null>(null);
    const [tab, setTab] = useState<Tab>('work');
    const [navOpen, setNavOpen] = useState(false);

    // The opaque session token lives in an httpOnly cookie we cannot read, so the only way to
    // know whether we are signed in is to ask the server.
    useEffect(() => {
        me()
            .then((res) => {
                setCsrfToken(res.csrfToken);
                setUsername(res.username ?? 'admin');
            })
            .catch(() => setUsername(null))
            .finally(() => setReady(true));
    }, []);

    const onSignedIn = useCallback((name: string, csrf: string) => {
        setCsrfToken(csrf);
        setUsername(name);
    }, []);

    const signOut = useCallback(async () => {
        try {
            await apiLogout();
        } catch {
            // Cookie is gone or the server is unreachable - drop local state
            // either way rather than pretending we are still signed in.
        }
        setCsrfToken(null);
        setUsername(null);
    }, []);

    if (!ready) return <div className="admin-shell"><div className="boot">Loading…</div></div>;
    if (username === null) return <LoginForm onSignedIn={onSignedIn} />;

    const current = TABS.find((t) => t.id === tab);

    return (
        <div className="admin-shell app">
            <aside className={`side${navOpen ? ' open' : ''}`}>
                <div className="side-brand">
                    <span className="mark">N</span>
                    <span>NovelaxNeko</span>
                </div>

                <nav>
                    {TABS.map((t) => (
                        <button
                            key={t.id}
                            className={`side-link${tab === t.id ? ' active' : ''}`}
                            onClick={() => { setTab(t.id); setNavOpen(false); }}
                        >
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
                                 strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                {ICONS[t.id]}
                            </svg>
                            {t.label}
                        </button>
                    ))}
                </nav>

                <div className="side-foot">
                    <div className="side-user">
                        <span className="mark sm">{username.slice(0, 1).toUpperCase()}</span>
                        <span className="side-user-name">{username}</span>
                    </div>
                    <button className="ghost side-out" onClick={signOut}>Sign out</button>
                </div>
            </aside>

            {/* Tapping the dimmer closes the drawer on small screens. */}
            {navOpen && <div className="side-scrim" onClick={() => setNavOpen(false)} />}

            <div className="app-main">
                <header className="app-bar">
                    <button className="ghost nav-toggle" onClick={() => setNavOpen((v) => !v)} aria-label="Menu">
                        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
                             strokeWidth="2" strokeLinecap="round"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
                    </button>
                    <h1>{current?.label}</h1>
                </header>

                <main>
                    {tab === 'work' && <WorkPanel />}
                    {tab === 'availability' && <AvailabilityPanel />}
                    {tab === 'account' && <AccountPanel onSignedOut={() => setUsername(null)} />}
                    {tab === 'audit' && <AuditPanel />}
                </main>
            </div>
        </div>
    );
}
