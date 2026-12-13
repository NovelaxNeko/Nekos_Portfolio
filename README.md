# novelaxneko.com

Portfolio and service-request site for NovelaxNeko.

- `web/` Next.js front end (`node server.mjs`), proxies `/backend/*` to the API
- `api/` Fastify API (service requests, admin, passkeys), MariaDB/MySQL
- `contracts/` shared TypeScript types

## Legacy Hosting Panel

One application with two processes, installed and built from the repository root:

| | |
|---|---|
| Install | `npm ci` |
| Build | `npm run build` |
| Process `web` (web, primary, public, route `/`) | working directory `web`, `npm start` |
| Process `api` (api, not public) | working directory `api`, `npm start`, env `HOST=127.0.0.1` |

The web process needs `API_INTERNAL_BASE=http://127.0.0.1:<api port>` and
`SITE_ORIGIN=https://novelaxneko.com`.

API environment: `SESSION_SECRET`, `HASH_SECRET`, `DATA_ENCRYPTION_KEY`,
`ALLOWED_ORIGIN`, `PUBLIC_URL`, `RP_ID`, `DATABASE_*`, `TRUST_PROXY=1`,
`ADMIN_ALLOWED_IPS`, `DISCORD_WEBHOOK_URL`. For DigitalOcean managed MySQL set
`DATABASE_SSL=1` and `DATABASE_SSL_CA` (PEM or base64 PEM).
