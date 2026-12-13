import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
    title: 'Privacy - NovelaxNeko',
    description: 'How NovelaxNeko handles contact requests and security data.',
};

export default function PrivacyPage() {
    return (
        <main className="section wrap">
            <div className="section-head">
                <p className="eyebrow">Privacy</p>
                <h1 className="section-title">How your information is handled</h1>
                <p className="section-sub">Last updated 26 August 2026</p>
            </div>

            <div className="prose">
                <p>
                    Chris Dahl (NovelaxNeko) is responsible for information submitted through this site.
                    You can make a privacy request through the contact form and identify it as a privacy request.
                </p>

                <h2>Information and purpose</h2>
                <p>
                    The project form collects your name, email address, project details and later messages so I
                    can evaluate, answer and carry out your request. The server stores a keyed, irreversible form
                    of the network address for abuse prevention; it does not store the raw address in the
                    application database. Essential security and request-link data may be stored in your browser.
                </p>

                <h2>Security and storage</h2>
                <p>
                    Customer content is encrypted before it is written to MariaDB. Passwords and recovery codes
                    are stored only as one-way hashes. Operational metadata such as status and timestamps remains
                    readable so the service can work. Encryption keys are kept separately from the database.
                </p>

                <h2>Cloudflare Turnstile</h2>
                <p>
                    This site uses Cloudflare Turnstile in invisible mode to distinguish people from automated
                    abuse. With pre-clearance enabled, Cloudflare may set the essential <code>cf_clearance</code>
                    cookie. Cloudflare processes browser and network signals for this security purpose, not the
                    contents of the form. See Cloudflare&apos;s{' '}
                    <a href="https://www.cloudflare.com/turnstile-privacy-policy/" target="_blank" rel="noopener noreferrer">
                        Turnstile Privacy Addendum
                    </a>.
                </p>

                <h2>Retention and your choices</h2>
                <p>
                    Requests are retained while they are being assessed or delivered, and afterwards only as long
                    as needed for documentation or legal obligations. You may ask for access, correction or
                    deletion through the contact form. You may also complain to the Norwegian Data Protection
                    Authority (Datatilsynet).
                </p>

                <p><Link className="btn btn-ghost" href="/">Back to the portfolio</Link></p>
            </div>
        </main>
    );
}
