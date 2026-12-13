/**
 * Prints ready-to-paste values for the three independent required secrets.
 * Run: npm run setup:secrets
 *
 * Deliberately writes to stdout only - it never touches .env itself, so it can
 * not clobber a working config.
 */
import { randomBytes } from 'node:crypto';

const gen = () => randomBytes(32).toString('hex');

console.log(`
Paste these three lines into your .env file:

SESSION_SECRET=${gen()}
HASH_SECRET=${gen()}
DATA_ENCRYPTION_KEY=${gen()}

Notes:
  - These are 32 random bytes each. Do not reuse them anywhere else.
  - Back up HASH_SECRET and DATA_ENCRYPTION_KEY offline. Losing either makes
    hashed lookups or encrypted client data unrecoverable.
  - Changing SESSION_SECRET logs you out everywhere. That is a fine way to
    kill every session if you ever need to.
  - Never commit .env, and never paste these into a chat or an issue.
`);
