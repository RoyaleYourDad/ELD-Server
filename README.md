# ELD Tools Hub — Config Server

Optional, self-hosted backend for the **ELD Tools Hub** Chrome extension.

The extension works fully standalone. Run this server when a whole company wants to
share configuration instead of each person maintaining their own: one employee
directory, one Trucks Guard manager list, one set of Copy Info templates, a driver
index built once, and Location Review marks that follow the person rather than the
browser.

Nothing here is required to use the extension, and the developer operates no server.
This is software you run on your own machine or LAN. It is MIT-licensed and the source
is public.

---

## What it does

| Area | Server provides |
| --- | --- |
| Employee directory | Account email → operator ID, shared by every install |
| Trucks Guard | Which accounts are managers (and so keep fleet controls) |
| Copy Info | Templates, dropdown buttons and the main template |
| Driver index | One crawler builds it; every client downloads it |
| Location Review | Per-portal-account check marks, synced across devices; the server also keeps a per-PC history of who was signed in and what they did |
| Operations | Audit log, backups, config history, metrics, guard alerts |

Two things worth stating plainly up front:

- **Every request that touches shared data must come from an approved device.** The
  extension generates a key pair on first run; an admin approves the public key in the
  console. Requests are signed and the server rejects unknown, revoked, replayed or
  stale ones. Source inspection alone does not get you in.
- **Most admin routes require the admin password.** Enrollment approval,
  history and the console are session-gated. Deliberate exceptions: an
  approved device (no password) may import, reset, create/restore/delete
  backups and run jobs, so a fleet PC can recover the config without the
  password. If you want those admin-only, change `requireAdminOrDevice` to
  `requireServerAdminApi` in `src/routes/config.js`, `src/routes/ops.js` and
  the session routes in `src/routes/admin.js`.

See [`docs/device-enrollment.md`](docs/device-enrollment.md) for the protocol.

---

## Quick start

```bash
cd server
npm install
npm start
```

Then:

1. Set the admin password **on the machine running the server** — open
   <http://localhost:8787/> there, or on a headless host run this in a shell on
   that machine (inside the container for Docker):

   ```bash
   curl -sS -X POST http://127.0.0.1:8787/api/admin/setup \
     -H 'Content-Type: application/json' \
     -d '{"password":"at-least-12-characters"}'
   ```

   First-run setup is loopback-only and there is no setup token; it cannot be
   completed from a remote browser. Set the password before exposing the port
   or putting a proxy in front.
2. Install the extension. It sends an enrollment request automatically on first
   run and on every browser start; the hub shows the request code.
3. In the console: **System → Devices**, approve the request — or select several
   and use **Approve selected** for a mass rollout. A PC is never bound to an
   employee: whoever is signed in to Rtelogs/ZMS on that machine is the actor,
   and the **History** page shows, per PC, per signed-in session and per
   application, who did what and when.
4. The extension retries every 30 minutes if the server was unreachable. Revoke a
   device at any time from the same screen.

The extension's shipped default is `http://admin.eld-tools.com:8787`. Point that name
at the server machine in your DNS (or a hosts file), or change the address in the
hub's server settings to the machine's IP. `admin.eld-tools.com` is allowed as a Host
header by default; any other domain must be listed in `ELD_ALLOWED_HOSTS`.

`npm start` runs `scripts/free-port.mjs` first, which stops a previous copy of this
server if it still holds the port. Set `PORT` to use a different one.

### Configuration

`server/.env` is loaded automatically at startup, before any other module reads the
environment. Copy `.env.example` to `.env` and edit it, or set variables in the real
environment — real environment variables take precedence over `.env`. Restart the
server after editing it. To load a different file, set `ELD_ENV_FILE` in the real
environment.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8787` | Listen port |
| `HOST` | `0.0.0.0` | Bind address; `0.0.0.0` is reachable from the LAN |
| `ELD_DATA_DIR` | `./data` | Where state is written (point this at a volume) |
| `ELD_TLS_CERT`, `ELD_TLS_KEY` | — | Set both to serve HTTPS directly, no proxy needed |
| `ELD_ALLOWED_HOSTS` | — | Comma-separated extra Host names, needed behind a domain proxy |
| `ELD_TRUST_PROXY` | off | Express `trust proxy` value; set it when behind a reverse proxy |
| `ELD_HANDOFF_SECRET` | — | Shared secret the extension must present when handing off a portal token |
| `ELD_ALERT_SECRET` | — | Shared secret for Trucks Guard alert posts |
| `ELD_REQUIRE_DEVICE` | `1` | `0` disables device enforcement in development only (`NODE_ENV !== production`) |
| `ELD_ALLOW_LEGACY_CLIENTS` | off | Temporarily accept unsigned legacy clients during migration |
| `ELD_ENROLL_TTL_MINUTES` | `1440` | How long a pending request stays approvable (1 minute–7 days) |
| `ELD_ENROLL_MAX_PENDING` | `256` | Pending requests kept before the oldest is evicted (8–2048) |
| `ELD_CAPTURE_LOG_ROWS` | off | `1` writes raw crawler rows into `data/` for debugging (contains personal data) |
| `ELD_ENV_FILE` | `./.env` | Env file to load instead of the default; must be set in the real environment |

`ELD_HANDOFF_TRUST=1` skips probing a handed-off token before storing it — only use it
with a token you control.

---

## Security model

| Surface | Access |
| --- | --- |
| `/api/enroll/start`, `/api/enroll/status` | Public, rate limited; the extension holds the `requestId` |
| `/api/config`, `/api/employees`, `/api/managers`, `/api/templates`, `/api/buttons`, `/api/drivers-index` | Approved device signature, or admin session |
| `/api/lr/marks` (GET/PUT) | Approved device signature + the signed-in portal account (`x-lr-email`, `x-lr-source`), and the account must be the one the device reported for that portal (`403 IDENTITY_MISMATCH` otherwise); `?as=` for the admin console |
| `/api/device/identity` | Approved device signature; reports which portal account is signed in on that PC |
| `/api/admin/device-history`, `/api/admin/device-history/:id` | Admin session; per-PC sign-in sessions and activity for the History page |
| `/api/admin/devices/:id/activity` | Admin session; raw per-PC activity entries (also used by the Devices screen) |
| `/api/registry/handoff`, `/api/trucks-guard/alerts` | Approved device, plus the configured secret |
| Config writes, imports, backups, restore, index rebuild | Admin session, or an approved device |
| Admin console (`/ui/`) | Admin session |

Known limitations, stated rather than hidden:

- **One process per data directory.** There is no locking between processes.
- **Plain HTTP by default.** Set `ELD_TLS_CERT`/`ELD_TLS_KEY`, or terminate TLS at a
  proxy and set `ELD_TRUST_PROXY`. Do not expose plain HTTP to the internet.
- **First-run setup is loopback-only.** Complete it on the server machine (or from a
  local shell / `docker exec`). A same-host reverse proxy makes remote requests appear
  to come from loopback, so set the password before putting a proxy in front.
- **Server-side portal tokens are stored unencrypted** (they are needed to crawl the
  API). Protect the data directory and keep the server on your own network.
- **Legacy mode weakens everything.** `ELD_ALLOW_LEGACY_CLIENTS=1` exists only to
  migrate an existing deployment; turn it off when every install is enrolled.

---

## Data and backups

Everything lives in `data/` as JSON or JSONL. Writes are atomic: the file is written to
a temp path and renamed, so a kill mid-write cannot corrupt config. `data/` is
gitignored and must never be committed.

- **Backups** — System → Backups → *Create backup*. Bundles config, marks, index
  metadata and history. **Tokens are excluded** so a backup never carries credentials.
- **Config history** — the last 25 revisions are snapshotted; restore any of them.
- **Retention** — 10 backup files, 25 snapshots. Older ones are pruned.

Losing `data/` means re-entering the directory, templates and device approvals. Copy it
somewhere safe, or point `ELD_DATA_DIR` at a backed-up volume.

---

## Architecture

```
server.js              HTTP app, middleware, console serving
src/core/              Domain modules
  store.js             Atomic JSON config store (temp file + rename)
  validate.js          All input validation
  admin-store.js       Admin password, sessions, lockout
  device-store.js      Enrollment requests + approved device public keys
  device-activity.js   Per-PC sign-in timeline and activity log
  request-signature.js Canonical string, ECDSA verify, nonce cache
  registry-store.js    Handed-off bearer tokens, masked on read
  marks-store.js       Location Review marks per portal account
  index-crawler.js     Builds the driver index from the ELD API
  alerts-store.js      Trucks Guard alert log
  audit-store.js       Append-only audit trail
  config-history.js    Revision snapshots + restore
  backup.js            Full backup / restore
  events.js            Server-sent events bus
  metrics.js           Request + rate-limit counters
  jobs.js              Interval scheduler
  search.js            Cross-entity search
  write-helpers.js     Shared write path: save + snapshot + audit + emit
src/middleware/        Device request gates (requireDevice etc.)
src/routes/            Express routers mounted by server.js
public/                Admin console (vanilla ES modules, no build step)
scripts/               Port cleanup, employee seeding
```

The console in `public/` is plain HTML/CSS/JS served statically — there is no build
step and no framework. Open `/ui/kit.html` for a live component reference.

---

## Scripts

| Command | Does |
| --- | --- |
| `npm start` | Free the port, then start |
| `npm run dev` | Start with `node --watch` |
| `npm run free-port` | Only stop a previous instance |
| `npm run seed` | Seed a starter employee directory (dry run by default) |

Scripts load `.env` as well, so `npm run free-port` and `npm run seed` see the same
`PORT` and credentials as the server.

`npm run seed` reads `random.txt` in the project root and needs `--replace` (or
`ELD_SEED_CONFIRM=1`) to write. `--replace` replaces the whole employee directory.

---

## License

MIT — see [LICENSE](LICENSE).
