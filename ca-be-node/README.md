# ca-be-node

Standalone Node.js/Express port of the `CA-App-Be` Azure Function app, backed by
PostgreSQL. Fully independent copy — no shared code or imports with the parent
repo's `src/` (which is still the Azure Functions + MongoDB version).
See [MIGRATION_NOTES.md](MIGRATION_NOTES.md) for what was deliberately
preserved as-is (including known bugs) versus what changed because of the
runtime and database swaps.

## Run it

Requires PostgreSQL 15+ (`UNIQUE NULLS NOT DISTINCT`).

```bash
brew install postgresql@17 && brew services start postgresql@17
npm install
cp .env.example .env    # then fill in DATABASE_URL, JWT_SECRET, etc.
npm run db:migrate      # applies db/migrations/*.sql
npm start               # or `npm run dev` for nodemon
```

Listens on `PORT` (default `3000`). Routes are served under `/api/v1/...`,
matching the real prefix the original Azure Functions host serves today
(confirmed by running it directly — not the `/v1` the code/`host.json`
otherwise suggest).

## Deployment

Served at `https://ca-app.ocvrs.in/api/v1` ([API reference](API.md)) from a Mac,
through a Cloudflare Tunnel: the `ca-app.ocvrs.in` DNS record is a proxied CNAME
to the `ca-app` tunnel. Set up once with `ops/setup-server.sh`, after
`cloudflared tunnel login`.

Pushing to `main` deploys: every minute `ops/auto-deploy.sh` checks `origin/main`,
and for new `ca-be-node/` or `test/` changes it runs the test suite, then releases
to `~/srv/ca-app/releases/` and restarts. A failed test or health check leaves the
previous version running. It polls because the repo is public, and a self-hosted
GitHub Actions runner would let pull requests from forks run code on this machine.

Production secrets are in `~/srv/ca-app/shared/.env`. Email goes out as
`EMAIL_USER` through the Gmail API over HTTPS, using `GMAIL_CLIENT_ID`,
`GMAIL_CLIENT_SECRET` and `GMAIL_REFRESH_TOKEN` (get the token once with
`node scripts/gmail-refresh-token.js`; the script's header lists the Google Cloud
setup). Gmail SMTP with an App Password in `EMAIL_PASSWORD` is used when the
`GMAIL_*` values are unset. Gmail allows about 500 recipients a day, and
`/emailLogs` reads the `email_logs` table. Setting `EMAIL_SERVICE_URL` and
`EMAIL_SERVICE_BASE_URL` switches back to the external email service.

WhatsApp messages go through the WhatsApp backend at `WHATSAPP_API_BASE_URL`,
which sends them with WapBlaster and keeps the chat history the app shows.
For template messages (`/messages/sendTemplate`, `/messages/sendBulkTemplate`),
each send's delivery status is then read from WapBlaster with
`WAPBLASTER_API_BASE_URL` and `WAPBLASTER_API_TOKEN` (WapBlaster vendor console,
Settings > API Access; generating a new token there also breaks the WhatsApp
backend, which uses the same one). WapBlaster answers some sends it does deliver
with a 500 "Server Error"; those are reported as `unconfirmed`, not failed.
WapBlaster's webhook endpoint (same settings page) is
`https://ca-app.ocvrs.in/api/v1/whatsapp/webhook/<WHATSAPP_WEBHOOK_SECRET>`. Each
event is passed on unchanged to the WhatsApp backend, which stores the replies
in the chat, and each new incoming message is pushed to the phones the app
registered through `/devices/register`, with Firebase Cloud Messaging as the
service account in `FIREBASE_SERVICE_ACCOUNT_FILE`. The WhatsApp backend sends
no push notifications itself.

```bash
launchctl kickstart -k gui/$(id -u)/com.ocavior.ca-app-be     # restart the API
launchctl bootout gui/$(id -u)/com.ocavior.ca-app-deploy      # pause auto-deploy
tail -f ~/Library/Logs/ca-app-be/deploy.log                   # deploy history
tail -f ~/Library/Logs/ca-app-be/server.log                   # API logs
tail -f ~/Library/Logs/ca-app-be/tunnel.log                   # tunnel logs
```

### Render fallback

[`../render.yaml`](../render.yaml) is a Blueprint for running the same app on
Render's free plan, used while the Mac was down in November 2026. Its service
`ca-app-be` is suspended. To fail over: resume it (or sync the Blueprint, which
also creates a new database if `ca-app-db` is gone, since free databases are
deleted 30 days after creation), copy the data with `pg_dump`/`pg_restore`, add
`ca-app.ocvrs.in` as its custom domain, and point the DNS record at
`<service>.onrender.com`. To come back, copy the data the other way, remove the
custom domain on Render, and run
`cloudflared tunnel route dns --overwrite-dns ca-app ca-app.ocvrs.in`. Render's
free plan blocks outbound SMTP, so email there needs the `GMAIL_*` values.

## Importing data from MongoDB

`npm run db:import -- --replace` copies the four CA collections from
`SOURCE_MONGODB_URI` (in the gitignored `.env.migration`) into `DATABASE_URL`,
then compares every field of every document on both sides. It only reads from
the source. `--replace` discards what is in the local tables, including anything
written through this server since the last import. It only writes to localhost
unless given `--target-host=<host>` naming the remote host, e.g. Render's external
database host (add `?sslmode=require` to its URL).

## Backups

```bash
pg_dump "$DATABASE_URL" -Fc -f ca_app_$(date +%F).dump   # back up
pg_restore --clean -d "$DATABASE_URL" ca_app_YYYY-MM-DD.dump   # restore
```

## Verifying against the original

The parent repo's `test/` suite runs against this server and a dedicated test
database — see `../test/README.md`. Never point it at the real database: it
creates and deletes records through the API.
