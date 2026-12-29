# ELD Tools Hub - Config Server

Self-hosted backend for the **ELD Tools Hub** Chrome extension vessel.

The extension ships no tool code. It is a generic vessel that downloads the tool
catalog, content scripts, popups and bundled background scripts from this server at
runtime. The server also stores shared configuration, builds the driver index and
keeps Location Review marks that follow the person rather than the browser.

This is software you run on your own machine or LAN. It is MIT-licensed and the source
is public.

---

## What it does

| Area | Server provides |
| --- | --- |
| Tools | Tool catalog + source files, popup hosting, on-demand background bundles, admin Tools editor |
| Employee directory | Account email -> operator ID, shared by every install |
| Copy Info | Templates, dropdown buttons and the main template |
| Driver index | One crawler builds it; every client downloads it |
| Location Review | Per-portal-account check marks, synced across installs |
| Operations | Audit log, backups, config history, metrics |

Access model:

- **Reads are public unless `ELD_ACCESS_KEY` is set.** Set it on any server reachable
  from the internet, then enter the same key in the extension (hub -> Config server ->
  Access key). Without a key, the extension vessel fetches `/api/tools`, `/tool-files/*`,
  `/api/config`, `/api/employees`, `/api/drivers-index` and marks without an account
  or device certificate. There is no device enrollment.
- **Every write is admin-gated.** Creating, editing, importing or deleting tools,
  changing config, restoring backups and rebuilding the index require the admin
  password (session cookie or admin token). `/api/registry/handoff` is the one
  public POST and can optionally require `ELD_HANDOFF_SECRET`.
- **Admin console** at `/ui/` is session-gated.

---

## Quick start

```bash
cd server
npm install
npm start
```

Then:

1. Open the console from any browser - localhost, another PC on the LAN, or a custom
   DNS name such as `https://ext.start-team.uz` - and set the admin password:

   ```bash
   curl -sS -X POST http://127.0.0.1:8787/api/admin/setup \
     -H 'Content-Type: application/json' \
     -d '{"password":"at-least-12-characters"}'
   ```

   Set the password immediately after the server becomes reachable. Anyone who can
   reach a fresh server before you do can claim it.
2. Install the extension and point it at this server (hub -> Config server). The
   vessel downloads `/api/tools` and registers the remote content scripts.
3. In the console open **Tools** to edit tool source files, manifests, popups and
   DNR rules, create new tools or import/export the catalog. Changes are picked up by
   the extension on its next refresh (or immediately from the hub's **Refresh tools**
   button).
4. Content scripts run as Chrome user scripts. On `chrome://extensions` enable
   Developer mode (or the **Allow User Scripts** toggle on newer Chrome versions) for
   the extension; otherwise the hub reports that content scripts are unavailable.

The extension's shipped default is `https://ext.start-team.uz`. Point that name at the
server machine in your DNS (or a hosts file), or change the address in the hub's server
settings to any origin: a custom `.uz` domain, a LAN IP, or a reverse proxy URL. The
server accepts any Host header. Include the port only when the server itself listens on
that port; behind a TLS proxy on 443 the URL has no port.

`npm start` runs `scripts/free-port.mjs` first, which stops a previous copy of this
server if it still holds the port. Set `PORT` to use a different one.

### Configuration

`server/.env` is loaded automatically at startup, before any other module reads the
environment. Copy `.env.example` to `.env` and edit it, or set variables in the real
environment - real environment variables take precedence over `.env`. Restart the
server after editing it. To load a different file, set `ELD_ENV_FILE` in the real
environment.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8787` | Listen port |
| `HOST` | `0.0.0.0` | Bind address; `0.0.0.0` is reachable from the LAN |
| `ELD_DATA_DIR` | `./data` | Where state is written (point this at a volume) |
| `ELD_TLS_CERT`, `ELD_TLS_KEY` | - | Set both to serve HTTPS directly, no proxy needed |
| `ELD_TRUST_PROXY` | off | Express `trust proxy` value; set it when behind a reverse proxy |
| `ELD_ACCESS_KEY` | - | Shared key (16+ characters) required for all reads, marks and token handoff; only `/api/health` and admin sign-in stay open |
| `ELD_HANDOFF_SECRET` | - | Optional shared secret for the portal token handoff |
| `ELD_HANDOFF_TRUST` | off | `1` skips probing a handed-off token before storing it |
| `ELD_MARKS_OPEN` | off | `1` disables the marks `x-lr-token` binding for one migration release; turn it off when every install has synced |
| `ELD_CAPTURE_LOG_ROWS` | off | `1` writes raw crawler rows into `data/` for debugging (contains personal data) |
| `ELD_ENV_FILE` | `./.env` | Env file to load instead of the default; must be set in the real environment |

---

## Security model

| Surface | Access |
| --- | --- |
| `/api/tools`, `/api/tools/:id`, `/api/tools/:id/source`, `/api/tools/:id/background-bundle`, `/tool-files/*` | Public read |
| `/api/config`, `/api/employees`, `/api/templates`, `/api/buttons`, `/api/drivers-index` | Public read |
| `/api/lr/marks` (GET/PUT) | Public, but bound to the handed-off identity: `x-lr-email` + `x-lr-source` and `x-lr-token` matching the registry token for that email. `?as=` with an admin session bypasses the binding. `ELD_MARKS_OPEN=1` disables the token check for migration |
| `/api/registry/handoff` | Public, plus the configured `ELD_HANDOFF_SECRET` when set; rejected handoffs are audited |
| `GET /api/source/tree`, `GET /api/source/file` | Admin session or admin token; read-only allowlist (`src/`, `public/`, `scripts/`, seed, root docs), 1 MB per file, traversal rejected with 404 |
| `POST/PUT/DELETE /api/tools*`, `PUT/POST /api/tools/:id/source`, config writes, imports, backups, restore, index rebuild | Admin session or admin token |
| Admin console (`/ui/`) | Admin session |

With `ELD_ACCESS_KEY` set, every "Public" row above also needs the `x-access-key` header
or an admin session. ZMS tokens cannot be verified, so ZMS marks need a
listed ZMS email plus that person's own Rtelogs sign-in (`x-rtelogs-token`) or the access key.

Known limitations, stated rather than hidden:

- **Portal tokens do not name their owner.** The server rejects a token already
  registered to another email, but it cannot prove who owns a token it has never seen.
  Use `ELD_ACCESS_KEY` so only your own team can hand off tokens.
- **One process per data directory.** There is no locking between processes.
- **Plain HTTP by default.** Set `ELD_TLS_CERT`/`ELD_TLS_KEY`, or terminate TLS at a
  proxy and set `ELD_TRUST_PROXY`. Do not expose plain HTTP to the internet.
- **First-run setup is reachable from anywhere.** Set the admin password immediately
  after the server is reachable. There is no loopback-only guard and no setup token.
- **Admin session tokens are hashed at rest** (`sha256` hex in `admin.json`; legacy
  plaintext tokens are migrated on load). The cookie still carries the plaintext token.
  Session cookies are `Secure` when TLS is on, or when `ELD_TRUST_PROXY` is set and
  `req.secure` is true, so terminate TLS at the proxy and forward `X-Forwarded-Proto`.
- **Server-side portal tokens are stored unencrypted** (they are needed to crawl the
  API). Protect the data directory and keep the server on your own network.
- **Body limits and memory.** Most JSON routes cap bodies at 5-8 MB. `POST
  /api/backups/import` accepts up to 64 MB because a real backup can carry full tool
  sources, marks buckets and history; `POST /api/tools/import` accepts up to 32 MB.
  A large import is parsed in memory in one process - do not run huge imports
  alongside other heavy work.
- **Recoveries are surfaced.** If a data file is unreadable, the server renames it
  aside, reseeds, and reports the event in `/api/health` (`recoveries`) and as a
  banner in the console.
- **Tool code is trusted.** The server is the source of truth for code that runs in
  the extension vessel; anyone with the admin password can change what the extension
  executes.

---

## Data and backups

Everything lives in `data/` as JSON or JSONL. Writes are atomic: the file is written to
a temp path and renamed, so a kill mid-write cannot corrupt config. `data/` is
gitignored and must never be committed.

- **Backups** - System -> Backups -> *Create backup*. Bundles config, marks, index
  metadata and tool definitions. **Tokens are excluded** so a backup never carries
  credentials.
- **Config history** - the last 25 revisions are snapshotted; restore any of them.
- **Retention** - 10 backup files, 25 snapshots. Older ones are pruned.

Losing `data/` means re-entering the directory, templates and tool sources. Copy it
somewhere safe, or point `ELD_DATA_DIR` at a backed-up volume.

---

## Architecture

```
server.js              HTTP app, middleware, console serving
src/core/              Domain modules
  store.js             Atomic JSON config store (temp file + rename)
  validate.js          All input validation
  admin-store.js       Admin password, sessions, lockout
  tools-store.js       Tool catalog + source file store
  tools-seed.js        Loads seed/tools.json on first run
  tool-bundle.js       esbuild virtual-FS bundler for tool background scripts
  registry-store.js    Handed-off bearer tokens, masked on read
  marks-store.js       Location Review marks per portal account
  index-crawler.js     Builds the driver index from the ELD API
  audit-store.js       Append-only audit trail
  config-history.js    Revision snapshots + restore
  backup.js            Full backup / restore
  events.js            Server-sent events bus
  metrics.js           Request + rate-limit counters
  jobs.js              Interval scheduler
  search.js            Cross-entity search
  write-helpers.js     Shared write path: save + snapshot + audit + emit
src/middleware/        Access helpers (jsonBody / textBody)
src/routes/            Express routers mounted by server.js
public/                Admin console + tool-runtime/bridge.js
seed/tools.json        Initial tool catalog with source files
scripts/               Port cleanup, employee seeding
```

The console in `public/` is plain HTML/CSS/JS served statically - no framework and no
bundler for pages. The only build step is the Code Studio editor: `npm run build:ui`
bundles the vendored CodeMirror 6 packages into `public/vendor/editor.bundle.js`
(gitignored; `prestart`/`predev` run it automatically). Open `/ui/kit.html` for a live
component reference. `GET /api/source/tree` and `GET /api/source/file` back the
read-only Server source explorer in Code Studio.

### How the extension loads tools

- `GET /api/tools` returns the full catalog (metadata + source files) so the vessel
  can register content scripts and apply DNR rules.
- `GET /api/tools/:id/background-bundle` (and `/tool-files/:id/_bundle/background.js`)
  bundles the tool's ESM background scripts with esbuild into one classic IIFE.
- `GET /tool-files/:id/<path>` serves popup pages and their assets. HTML files get
  `/tool-files/_runtime/bridge.js` injected so popups can use `chrome.*` APIs through
  the hub.
- `GET /api/tools/:id/source` pulls one tool with all of its source files (public).
- `PUT /api/tools/:id/source` (or `POST`) pushes source files from a terminal.
  Send `{ "files": { ... } }` to replace only the files of an existing tool, or
  include metadata fields (`name`, `sites`, `contentScripts`, ...) to update the
  whole tool or create a new one. Needs the `x-admin-token` header. Get a token
  with `POST /api/admin/extension-token` and the admin password.

See [TOOLS-GUIDE.md](TOOLS-GUIDE.md) for step-by-step examples: edit an existing
file, replace a whole file, or add a new tool with the console or with `curl`.

---

## Scripts

| Command | Does |
| --- | --- |
| `npm start` | Free the port, build the editor bundle, check encoding (warn), then start |
| `npm run dev` | Same as start with `node --watch` |
| `npm run build:ui` | Build `public/vendor/editor.bundle.js` (CodeMirror 6, esbuild) |
| `npm run check:encoding` | Fail on BOMs or mojibake in source files |
| `npm run free-port` | Only stop a previous instance (refuses in `NODE_ENV=production` without `--force`) |
| `npm run seed` | Seed a starter employee directory (dry run by default) |

Scripts load `.env` as well, so `npm run free-port` and `npm run seed` see the same
`PORT` and credentials as the server.

`npm run seed` reads `random.txt` in the project root and needs `--replace` (or
`ELD_SEED_CONFIRM=1`) to write. `--replace` replaces the whole employee directory.

---

## License

MIT - see [LICENSE](LICENSE).
