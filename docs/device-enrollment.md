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

1. `POST /api/enroll/start` (no auth)
   body `{ publicKeyJwk, label }`
   -> `201 { requestId, code, expiresAt }`
   `requestId` is 32 random bytes hex, held by the extension only. `code` is 4
   groups of 4 base32 chars, shown to the user, and is what the admin matches.

2. Admin console `GET /api/admin/enroll/pending` (admin session)
   -> `[{ requestId, code, fingerprint, label, userAgent, ip, createdAt, expiresAt }]`
   `fingerprint` is the first 16 hex of sha256 over the JWK thumbprint.

3. Admin console `POST /api/admin/enroll/approve` (admin session)
   body `{ requestId, label?, employeeEmail? }`
   -> `{ deviceId, code }`
   `employeeEmail` binds the device to one employee for Location Review marks.
   Must exist in the employee directory when provided.

4. `GET /api/enroll/status?requestId=...` (no auth, requestId is the secret)
   -> `{ status: "pending" | "approved" | "denied" | "expired", deviceId? }`

5. Admin console `GET /api/admin/devices` -> approved devices with
   `{ deviceId, label, fingerprint, employeeEmail, createdAt, lastSeenAt, ip }`.

6. Admin console `POST /api/admin/devices/revoke` body `{ deviceId }`.

Also `POST /api/admin/enroll/deny` body `{ requestId }`.

Requests expire after 10 minutes. Pending requests are capped at 32; evict the
oldest. Stored in `data/devices.json` (atomic tmp+rename, same as other
stores), which holds only public keys.

## Route policy

`requireDevice` — device signature required, admin session also accepted:

- `GET /api/lr/marks`, `PUT /api/lr/marks` (see marks binding below)
- `GET /api/config`, `/api/employees`, `/api/managers`, `/api/templates`,
  `/api/buttons`
- `GET /api/drivers-index`, `GET /api/rtelogs-index/progress`

`requireDeviceStrict` — device only, no admin session:

- `GET /api/lr/marks/bootstrap` style read paths that the console does not need
  (keep the set minimal)

`requireDevice` on:

- `POST /api/registry/handoff` (plus `ELD_HANDOFF_SECRET` still enforced)
- `POST /api/trucks-guard/alerts` (plus secret/Origin check still enforced)

Admin routes (`/api/admin/*`, import, reset, backups, ops) keep the existing
cookie auth; they must additionally accept a device signature so the extension's
admin features work without a cookie. Implement as `requireAdminOrDevice`.

## Marks binding

`x-lr-email` stops being a credential.

- Device-signed request: the employee is `req.device.employeeEmail`. If that is
  null, respond `403 { code: "NO_EMPLOYEE_BOUND" }`.
- Admin-session request: the caller must pass `?as=<email>` and the email must
  exist in the directory. Admin console already knows which employee it is
  viewing, so it passes `as`.

`PUT` keeps optimistic concurrency on `baseRevision`. A device may only write
its own bound employee's bucket; an admin may write any.

## Body parsing

`express.json` must not run before authentication on protected paths.

- Global parser limit drops to `64kb` and applies only to public routes.
- Protected routes mount their own parser after the auth middleware:
  marks `2mb`, import `5mb`, alerts `16kb`, templates `200kb`.
- Add a global limiter: 300 requests / minute / IP for `/api/*`, using the
  existing rate-limit helper.

## Optional strict mode

`ELD_REQUIRE_DEVICE=1` (default on for production) makes every non-public route
device-or-admin. `ELD_ALLOW_LEGACY_CLIENTS=1` temporarily permits the old
`x-lr-email` marks behaviour and unsigned alerts, with a startup warning, so an
existing deployment can migrate one device at a time. Default off.

## Extension behaviour

- On first use, no keypair: show "Enroll this device" with the code and a
  waiting state. All sensitive features are disabled until approved.
- On `401 ENROLL_REQUIRED`, clear cached state and show the enrollment prompt.
- Every API call goes through one helper that signs; nothing calls `fetch`
  against the server origin directly.
- Store `deviceId` in `chrome.storage.local`; if the keypair is gone (profile
  reset), re-enroll rather than fail silently.

## Console behaviour

- Devices card: pending approvals with code, label, fingerprint, IP, time; and
  an approved list with revoke.
- Show a warning banner when any sensitive endpoint is served unsigned
  because `ELD_ALLOW_LEGACY_CLIENTS=1`.
