# Device enrollment and signed requests

Goal: sensitive endpoints are reachable only by an extension install that an
admin has explicitly approved. An attacker who knows the server IP and has the
full source code must not be able to read or mutate anything sensitive.

Honest scope: there is no key that can be baked into the extension, because the
extension is readable. Instead the extension generates a keypair locally and an
admin approves the public key. Approval is the only trust anchor, and it sits
behind the admin password. An approved device holds a private key that never
leaves that browser profile.

## Crypto

- ECDSA P-256, SHA-256.
- Private key: `CryptoKey` with `extractable: false`, stored in IndexedDB.
- Public key: JWK, sent once at enrollment.
- Device id: `dev_` + 16 hex chars, assigned by the server at approval.

## Canonical string to sign

UTF-8, newline separated, no trailing newline:

```
v1
<METHOD uppercase>
<path with query string, no origin>
<hex sha256 of raw request body; empty string when there is no body>
<unix milliseconds>
<nonce: 16 random bytes hex>
```

Signature: `ECDSA`/`SHA-256` over those bytes, base64url (no padding).

## Request headers

```
X-Eld-Device: dev_1a2b3c4d5e6f7788
X-Eld-Ts: 1765632000000
X-Eld-Nonce: 9f2c...  (32 hex chars)
X-Eld-Sig: base64url
```

Server rejects when: device unknown or revoked, |now - ts| > 120000, nonce
already seen for that device (keep a per-device LRU of 256, plus a TTL sweep),
bad base64, wrong key, bad signature. Rejections return `401` with
`{ error, code: "ENROLL_REQUIRED" | "BAD_SIGNATURE" | "REPLAYED_NONCE" | "STALE_TIMESTAMP" | "DEVICE_REVOKED" }`.

Nonces are per-device, kept in memory with a 10 minute TTL; a server restart
loses them, which is acceptable because timestamps still bound replay.

## Enrollment flow

The extension sends the request **automatically** on install, on browser
startup and from a 30-minute alarm. Nothing is shown to the user except the
request code; no click is required. A manual `Request approval now` button in
the hub covers the case where the server was unreachable at install time.

1. `POST /api/enroll/start` (no auth)
   body `{ publicKeyJwk, label }`
   -> `201 { requestId, code, expiresAt }`
   `requestId` is 32 random bytes hex, held by the extension only. `code` is 4
   groups of 4 base32 chars, shown to the user, and is what the admin matches.
   The same public key re-posting while a request is live returns the existing
   request (`reused: true`), so retries do not create duplicate rows. If the key
   is already approved, the response is
   `{ alreadyApproved: true, deviceId }` and the extension recovers the
   device id without a new approval.

2. Admin console `GET /api/admin/enroll/pending` (admin session)
   -> `[{ requestId, code, fingerprint, label, userAgent, ip, createdAt, expiresAt }]`
   `fingerprint` is the first 16 hex of sha256 over the JWK thumbprint.

3. Admin console `POST /api/admin/enroll/approve` (admin session)
   body `{ requestId, label? }`
   -> `{ deviceId, code }`
   No employee binding: who uses the PC is tracked per portal sign-in (see
   "Identity and activity" below).

   `POST /api/admin/enroll/approve-bulk` body `{ requestIds: [...] }`
   -> `{ ok: true, approved: [{ requestId, deviceId }], failed: [{ requestId, code }] }`
   Approves up to 500 pending requests in one call.

4. `GET /api/enroll/status?requestId=...` (no auth, requestId is the secret)
   -> `{ status: "pending" | "approved" | "denied" | "expired", deviceId? }`

5. Admin console `GET /api/admin/devices` -> approved devices with
   `{ deviceId, label, fingerprint, identities, createdAt, lastSeenAt, ip }`
   where `identities` is the last reported portal sign-in per product.

6. Admin console `POST /api/admin/devices/revoke` body `{ deviceId }`.

Also `POST /api/admin/enroll/deny` body `{ requestId }`.

Also `GET /api/admin/devices/:deviceId/activity?limit=` (admin session) ->
`{ ok, entries }`: the per-PC sign-in timeline and activity, newest first.

Requests expire after 24 hours by default (`ELD_ENROLL_TTL_MINUTES`, 1 minute
to 7 days) so a machine can be imaged on Friday and approved on Monday.
Pending requests are capped at 256 (`ELD_ENROLL_MAX_PENDING`, 8 to 2048); the
oldest is evicted. Stored in `data/devices.json` (atomic tmp+rename, same as
other stores), which holds only public keys.

## Route policy

`requireDevice` — device signature required, admin session also accepted:

- `GET /api/lr/marks`, `PUT /api/lr/marks` (identity: signed-in portal account)
- `GET /api/config`, `/api/employees`, `/api/templates`,
  `/api/buttons`
- `GET /api/drivers-index`, `GET /api/rtelogs-index/progress`

`requireDeviceStrict` — device only, no admin session:

- `GET /api/lr/marks/bootstrap` style read paths that the console does not need
  (keep the set minimal)

`requireDevice` on:

- `POST /api/registry/handoff` (plus `ELD_HANDOFF_SECRET` still enforced)

Admin routes (`/api/admin/*`, import, reset, backups, ops) keep the existing
cookie auth; they must additionally accept a device signature so the extension's
admin features work without a cookie. Implement as `requireAdminOrDevice`.

## Identity and activity (no employee binding)

A PC is NEVER bound to an employee. The actor for everything a device does is
whoever is signed in to the portal on that machine at that moment:

- The extension reads the signed-in account from the portal page (Rtelogs or
  ZMS) and sends it per marks request as `x-lr-email` (+ `x-lr-source`), and
  separately to `POST /api/device/identity` (device-signed) on identity change
  and as an hourly heartbeat.
- The server keeps the latest identity per portal on the device record
  (`identities.rtelogs` / `identities.zms`: email, name, at) and appends every
  report and every action to `data/device-activity.jsonl`
  (`{ at, deviceId, kind, portal, email, name, detail }`).
- `kind` is `identity` (sign-in seen), `marks` (Location Review push, with
  mark count) or `handoff` (Rtelogs token for the driver index).
- Marks buckets stay keyed by portal account (`<email>` / `zms:<email>`), so
  marks follow the signed-in person, not the machine. Any account an approved
  device reports gets a bucket, directory-linked or not; the directory only
  adds the display name (unlinked buckets show as orphans in the console's
  People page).
- **Scoping:** a device may only read and write the account it has actually
  reported for that portal. A marks request whose `x-lr-email` differs from
  the device's reported identity for `x-lr-source` is refused with
  `403 IDENTITY_MISMATCH` (and a handoff for a different Rtelogs account than
  the one the device reported is refused the same way). This stops the
  accident class — a stale tab or copied profile touching someone else's
  marks — not impersonation: a compromised device can vouch for any account
  it is actually signed in as. The extension vouches before every marks fetch
  and re-vouches with force once if the server answers `IDENTITY_MISMATCH`.
- The email is read from the portal page, so it is identity-by-page, NOT a
  credential: the device signature is what authenticates the request, and the
  activity log is what makes misuse attributable afterwards.

Console: **History** is a first-class page in the left navigation. It lists
every PC (revoked ones included, badged), filters by PC / application / user,
and renders each PC as:

    PC (label, id, ip, last activity, currently signed in per portal)
      └─ session: [Rtelogs|ZMS] User Name (email) · Dec 14 · 12:30 PM – 2:05 PM · 1 h 35 min · 2 mark saves
           └─ every recorded action with its timestamp

The **Devices** screen keeps a compact History shortcut with the same data.

## Body parsing

`express.json` must not run before authentication on protected paths.

- Global parser limit drops to `64kb` and applies only to public routes.
- Protected routes mount their own parser after the auth middleware:
  marks `2mb`, import `5mb`, templates `200kb`.
- Add a global limiter: 300 requests / minute / IP for `/api/*`, using the
  existing rate-limit helper.

## Optional strict mode

`ELD_REQUIRE_DEVICE=1` (default on for production) makes every non-public route
device-or-admin. `ELD_ALLOW_LEGACY_CLIENTS=1` temporarily permits the old
`x-lr-email` marks behaviour, with a startup warning, so an
existing deployment can migrate one device at a time. Default off.

## Extension behaviour

- On install/startup the background worker calls `autoEnroll()`: it generates
  the keypair, posts `/api/enroll/start` and shows the code in the hub, with no
  click. It retries on a 30-minute alarm and stops permanently for an admin
  denial or a revocation until the user explicitly re-enrolls. While a request
  is pending it polls `/api/enroll/status` every 30 seconds so approval is
  detected immediately and triggers marks/registry sync.
- If no server origin has been saved, `autoEnroll()` first probes
  `GET /api/health` on the built-in default and only enrolls when a config
  server answers. An install with no server never posts its public key to a
  random host.
- The hub's Config server card has a **Use server** toggle. When it is off, all
  automatic server contact stops: every server alarm (enrollment retry, pending
  approval poll, config refresh, driver index, registry handoff, marks sync) is
  cleared and the background sync functions return `skipped: server-disabled`
  without fetching. Turning it back on immediately probes, enrolls and syncs.
- The hub displays the pending code and a waiting state. All sensitive features
  are disabled until approved.
- On `401 ENROLL_REQUIRED`, clear cached state and show the enrollment prompt.
- Every API call goes through one helper that signs; nothing calls `fetch`
  against the server origin directly.
- Store `deviceId` in `chrome.storage.local`; if the keypair is gone (profile
  reset), re-enroll rather than fail silently. If only `deviceId` was lost, the
  server returns the existing `deviceId` for the same public key.

## Console behaviour

- Devices card: pending approvals with code, label, fingerprint, IP, time; and
  an approved list with revoke.
- Show a warning banner when any sensitive endpoint is served unsigned
  because `ELD_ALLOW_LEGACY_CLIENTS=1`.
