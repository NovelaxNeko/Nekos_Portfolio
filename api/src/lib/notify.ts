/**
 * Outbound notifications.
 *
 * Nothing is emailed in this system, which means the panel is the only place a
 * new enquiry appears - and you only see it if you happen to look. That is how
 * a job gets lost. A webhook closes that hole without adding a mail provider.
 *
 * Three rules this file follows:
 *   1. Never block or fail a request. A dead webhook must not cost you an
 *      enquiry, so every call is fire-and-forget with a timeout.
 *   2. Never send the access token. That token *is* the client's session for
 *      their thread; posting it into a chat channel would hand the conversation
 *      to everyone who can read that channel, and to whoever runs it.
 *   3. Send enough to decide whether to act, not the whole enquiry. The content
 *      stays in the panel behind your login.
 */
import { env } from '../env.js';

const WEBHOOK = (process.env.DISCORD_WEBHOOK_URL ?? '').trim();

export const notificationsEnabled = WEBHOOK.startsWith('https://');

async function post(payload: unknown): Promise<void> {
    if (!notificationsEnabled) return;

    try {
        await fetch(WEBHOOK, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
            // A slow webhook must not hold a visitor's form submission open.
            signal: AbortSignal.timeout(4000),
        });
    } catch {
        // Deliberately swallowed. A notification is a convenience; the enquiry
        // is already safely in the database by the time this runs.
    }
}

/** Fire without awaiting, so the HTTP response is not delayed. */
function fireAndForget(payload: unknown): void {
    void post(payload);
}

export function notifyNewRequest(input: {
    name: string;
    projectType: string;
    budget: string | null;
    deadline: string | null;
    message: string;
    publicId: string;
}): void {
    fireAndForget({
        username: 'novelaxneko.com',
        embeds: [{
            title: 'New portfolio enquiry',
            // No access token here, ever - see the note at the top of this file.
            description: `Open the panel to reply: ${env.ALLOWED_ORIGIN[0]}/admin`,
            color: 0xb79cff,
            footer: { text: `ref ${input.publicId}` },
            timestamp: new Date().toISOString(),
        }],
    });
}

export function notifyClientReply(input: {
    name: string;
    body: string;
    publicId: string;
}): void {
    fireAndForget({
        username: 'novelaxneko.com',
        embeds: [{
            title: 'A client replied',
            description: `Open the panel to read it: ${env.ALLOWED_ORIGIN[0]}/admin`,
            color: 0xff9ecd,
            footer: { text: `ref ${input.publicId}` },
            timestamp: new Date().toISOString(),
        }],
    });
}
