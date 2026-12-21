# V6.2 — Safe QR mobile pairing bootstrap (approval-gated, dependency-free QR)

> **Status:** BUILT + SCOPED_TESTED (module + tests only; **not wired** into the running relay — `apps/remote-relay/src/server.js`, the `/pair` page script and the runtime UI are outside this workstream's file scope) · **Scope:** new files only — `apps/remote-relay/src/qr-code.js`, `apps/remote-relay/src/qr-pairing.js`, `apps/remote-relay/test/qr-code.test.js`, `apps/remote-relay/test/qr-pairing.test.js`, `apps/remote-relay/test/qr-pairing.routes.test.js`, this doc · **As of:** 2026-12-21 (Asia/Dubai) · **Impact:** Medium (remote access bootstrap)

## 1. Result at a glance

| | In this increment | Remaining / explicitly out of scope |
| --- | --- | --- |
| Approval gate | A scanned QR code creates a **pending request** (`approvals` row, `kind=remote_device_pairing`). Device + session are created **only** after the owner approves that row, and only once. | Not mounted in `server.js`; the `/pair` page still posts to the legacy endpoint. Legacy browser pairing can still bypass approval until it is gated (§6.4). |
| One-time + TTL | Pairing code is consumed **atomically at claim** (`BEGIN IMMEDIATE` + `UPDATE … WHERE used_at IS NULL`, `changes===1`). Pending request TTL = `min(5 min, code expiry)`; tokens/codes are 15-minute single-use (unchanged `DeviceService` semantics). | TTL is not extended by approval: an approved request must still be completed before the request expiry (§7). |
| Credentials | `complete` issues a `remote_sessions` cookie only after verifying the approval: `status='approved'`, unexpired, `decided_by ===` pairing-token owner, payload hash intact, token consumed at the claim instant, profile from the token row. Session token travels only in the `Set-Cookie` header (HttpOnly, SameSite=Strict, Path=/, optional Secure). | No rate limiting at this layer; no HTTPS termination; cookie `Secure` is an explicit option. |
| QR generation | Pure JS byte-mode QR encoder (level M, versions 1–10, ≤213 bytes) + deterministic SVG renderer. No import of any QR library, no Node APIs in `qr-code.js`. Same input ⇒ same matrix/mask/SVG. | Runtime UI still calls `POST /api/v1/remote/qr` (external `qrcode` package) until §6.5 is wired. |
| State | Everything lives in the **shared SQLite store** (`pairing_tokens`, `approvals`, `audit_events`, `devices`, `device_policies`, `remote_sessions`). **No schema migration**, **no in-memory map**, **no scheduler/queue/runtime**. | A richer owner UI for pending requests (`listPending()`) is not exposed over HTTP yet. |
| Tests | 17 scoped tests (`node --test apps/remote-relay/test/*.test.js`), all passing; existing `@shall/shall-remote` (5) and `@shall/shall-device` (6) suites still pass. Encoder cross-checked against `qrcode@1.5.4` during development (0 mismatches, not a dependency). | `apps/remote-relay` has no `test` script in its `package.json` (outside scope), so root `npm test` does not pick these up yet — see §6.1. |

## 2. Current relay inspection — why this shape

### 2.1 The relay is a stateless proxy in front of the single runtime

- `createRelayApp()` (`apps/remote-relay/src/server.js:82`) builds a Hono app, one `DeviceService(db)` and routes; it never calls `createApp()` and owns no queue, scheduler, worker or execution store. `app.all('*')` (`:145`) proxies to the single authoritative runtime (`SHALL_RUNTIME_URL`, loopback/private only).
- `startRelay()` (`:175`) accepts a shared store handle or opens one at the same SQLite path the runtime uses (`resolveRelayDbPath`). State that matters is already in SQLite (`pairing_tokens`, `devices`, `remote_sessions`).
- Existing pairing flow: runtime `POST /api/v1/devices/pairing` → `DeviceService.createPairingToken()` inserts a row in `pairing_tokens` (code: 6–8 uppercase alphanumerics, SHA-256 hash stored, 15-minute TTL, `permission_profile`). Host UI builds `${relay}/pair?code=…` (`apps/local-runtime/src/v3-client.js:1098`) and obtains the QR SVG from runtime `POST /api/v1/remote/qr` (`apps/local-runtime/src/app.js:2756`, `qrcode` npm package). The `/pair` page (`server.js:38-71`) POSTs `{code,name}` to the legacy relay route `POST /api/v1/remote/pair` (`server.js:91-114`), which calls `DeviceService.enroll()` and then `createRemoteSession()` and sets the session cookie immediately.

### 2.2 Inconsistencies / gaps found (and how the new module responds)

| # | Finding in today's code | Response in `qr-pairing.js` |
| --- | --- | --- |
| 1 | **Immediate credential issuance on code possession.** `server.js:91-114` has no owner approval: whoever holds the code gets a session with the token's profile. | Two-phase `claim → owner approval → complete`. Before approval `complete` returns `pending` (HTTP 202) with no cookie/device/session row. |
| 2 | **Check-then-act across several statements.** Relay pre-checks `used_at`/`expires_at` (`:97-101`), then `DeviceService.enroll()` (`packages/shall-device/src/index.js:36-64`) re-reads, opens a **deferred** `BEGIN`, inserts the device and runs `UPDATE pairing_tokens SET used_at = ? WHERE id = ?` (no `used_at IS NULL` guard, no `changes` check). The relay then calls `createRemoteSession()` outside that transaction (`:107`). A failure after `enroll` consumes the code but leaves no session; two connections/processes can race the same code. | Claim is one `BEGIN IMMEDIATE` transaction with `UPDATE … WHERE used_at IS NULL` + `changes===1`; completion is another `BEGIN IMMEDIATE` that re-reads the approval, inserts device + policy + session + an **exchange marker** audit row, and commits all-or-nothing. |
| 3 | **Two consumers of the same token table.** `/api/v1/remote/pair` (browser) and `/api/v1/devices/enroll` (device agents) both consume `pairing_tokens`. | New code is consumed at claim, so both legacy consumers already reject a claimed QR code (`used_at`). Device-agent enrollment is untouched. |
| 4 | **QR rendering depends on an external package** (`qrcode`, root dependency) through a runtime endpoint. | `qr-code.js` is a pure encoder + SVG renderer (no imports); tests pin known-answer matrix SHA-256 values. |
| 5 | **Pairing code lingers in the page URL** (`?code=` read at `server.js:64`; kept in history/referrer). | Not changed here (page is out of scope); the new flow's page wiring should call `history.replaceState` after claim — §6.3. |
| 6 | **In-memory temptation.** A pending-request `Map` in the relay would vanish on restart, be invisible to the runtime's approvals UI, and break with more than one relay instance/connection. | All request state is rows: `approvals` (decision gate + expiry), `audit_events` (hash-bound payload + exchange marker). The poll secret is never stored; IDs are derived from its SHA-256. |

**Not changed / left as-is by design:** the relay still proxies every authenticated request to the single runtime; `startRelay` still opens at most one shared store handle; no duplicate scheduler/runtime is started; `assertPrivateBind`, `resolveRuntimeUrl`, session verification, permission profiles, revocation and `DeviceService` semantics are untouched.

## 3. Design — approval-gated QR bootstrap

```
host:  DeviceService.createPairingToken()               → code (15 min, one-time)
       buildPairingUrl / createPairingPayload / renderPairingQr
                    │  QR encodes  http://<private-relay>/pair?code=<CODE>
                    ▼
phone: POST /api/v1/remote/pair/claim  {code, name}
       → pairing_tokens.used_at = now  (atomic, in BEGIN IMMEDIATE)
       → approvals row  kind=remote_device_pairing  status=pending
       → audit_events 'remote.pairing.requested' (payload JSON, hash-bound)
       → 201 { requestId, pollToken, status:'pending', expiresAt, permissionProfile }
                    │
owner: existing approvals inbox / POST /api/v1/approvals/:id/decide
       (ApprovalService.decide)  ── or ── QrPairingService.decide()
                    │
        pending ── approve ──► approved ── complete ──► device + session + cookie (once)
           │── reject ──────► rejected   (terminal, no credentials)
           └── timeout ─────► expired    (terminal, no credentials)
phone: POST /api/v1/remote/pair/status   {requestId, pollToken} → safe state only
       POST /api/v1/remote/pair/complete {requestId, pollToken}
             pending → 202 + Retry-After: 2   (no cookie, no device, no session)
             paired  → 200 + Set-Cookie       (only after approval)
```

### 3.1 Identifiers and bindings

| Value | Definition | Stored? |
| --- | --- | --- |
| `pollToken` | 32 random bytes, base64url (43 chars), returned once in the `claim` response | **never** (no column, no audit payload, no log in module) |
| `approvalId` | `ap_qpr_` + `sha256(pollToken)` hex `[0,24)` | `approvals.id` (also the key to the payload event `ae_qpr_<same suffix>`) |
| `requestId` | `pr_qpr_` + `sha256(pollToken)` hex `[24,48)` | `approvals.scope_id`, returned to the phone |
| Request audit row | `ae_qpr_<approval suffix>` · action `remote.pairing.requested` · `payload_json` | payload: `v, requestId, approvalId, pairingId, userId, permissionProfile, device{name,os,arch,agentVersion}, requestedAt, expiresAt`; `approvals.payload_hash = sha256(payload_json)` |
| Exchange marker | `ae_qpx_<approval suffix>` · action `remote.pairing.exchanged` | makes `complete` exactly-once (checked inside the completion transaction) |
| Invalidation marker | `ae_qpi_<approval suffix>` · action `remote.pairing.invalidated` | written with `INSERT OR IGNORE` when a hash/owner/token mismatch is detected |

`approvals` row created by `claim`: `kind='remote_device_pairing'`, `scope='remote_pairing'`, `scope_id=requestId`, `payload_hash`, `status='pending'`, `requested_by=<sanitized device name>`, `expires_at=min(claim+requestTtlMs (default 5 min), pairing_tokens.expires_at)`.

**Existing approvals UI already surfaces this row** with no UI change: `/api/v1/inbox` renders approvals as `Approval required: remote device pairing` with `requestedBy` = device name, and the legacy shell approvals view shows kind/scope/scope_id; both call `POST /api/v1/approvals/:id/decide` → `ApprovalService.decide()` (works unmodified; a test drives this exact path). `requiredRemotePermission('POST','/api/v1/approvals/…')` is `owner`, so only an owner-profile remote session (or the local host) can approve.

### 3.2 Endpoint contract — `registerQrPairingRoutes(app, {db, now?, requestTtlMs?, sessionTtlMs?, cookieSecure?})`

All three are **unauthenticated POSTs** returning `Cache-Control: no-store`; bodies are JSON, ≤4096 bytes (`413`), non-object/invalid JSON → `400`, wrong content-type → `415`. Unknown internal errors → `500 {error:'pairing is unavailable'}` (no stack/message leak).

| Route | Success | Errors (status / code) |
| --- | --- | --- |
| `POST /api/v1/remote/pair/claim` `{code,name}` | `201 {requestId, pollToken, status:'pending', expiresAt, permissionProfile}` — **no Set-Cookie** | 400 `INVALID_CODE` (malformed) / `INVALID_NAME`; 401 `INVALID_CODE` (unknown, used, expired — same message, no oracle); 409 `INVALID_PROFILE`; 413; 415 |
| `POST /api/v1/remote/pair/status` `{requestId,pollToken}` | `200 {status:'pending'|'approved'|'rejected'|'expired'|'completed'|'invalidated', expiresAt}` — never credentials | 401 `INVALID_REQUEST` (bad/unknown requestId or pollToken — same message); 409 `REQUEST_INTEGRITY` (payload hash mismatch) |
| `POST /api/v1/remote/pair/complete` same body | `200 {paired:true, deviceId, permissionProfile, expiresAt}` + `Set-Cookie: shall_remote_session=…; Path=/; HttpOnly; SameSite=Strict[; Secure]; Max-Age=…` — token **not** in body. `202 {status:'pending', retryAfterSeconds:2}` + `Retry-After: 2`. | 401 `INVALID_REQUEST`; 403 `{error:'pairing request was rejected'}` / 409 `{error:'pairing request was already completed'}` / 410 `{error:'pairing request expired'}` / 409 `{error:'pairing request was invalidated'}`; 409 `INVALID_APPROVAL` (wrong decider) / `REQUEST_INTEGRITY`; 413; 415 |

`complete` result states are discriminated: `{status:'pending'|'rejected'|'expired'|'completed'|'invalidated'}` carry no secrets; only `{status:'paired', …}` carries `sessionToken` (the route turns it into the cookie and drops it from the JSON).

### 3.3 Security invariants (all covered by tests)

1. **No device / no session / no cookie before approval.** `claim` only consumes the code and creates a pending approval + request payload; `status` never returns credentials; `complete` while pending is 202 with no `Set-Cookie`.
2. **Exactly-once**: code consumed at claim inside `BEGIN IMMEDIATE` with `WHERE used_at IS NULL` + `changes===1`; completion inserts an exchange marker inside its transaction (checked before device insert) → a second `complete` returns `completed` and adds no rows; concurrent claims/completions serialise on SQLite.
3. **Payload tamper detection**: `approvals.payload_hash` is re-verified against the audit `payload_json` on every status/complete/decide; mismatch invalidates the request (`status='invalidated'`) and returns 409.
4. **Owner-only decision**: `complete` requires `approvals.decided_by === payload.userId` (the pairing token's owner) *and* `status='approved'`, unexpired; the module's `decide()` also refuses a non-owner (403). A decision made by `ApprovalService.decide` with any other `decidedBy` is rejected at completion.
5. **Least privilege / no elevation**: `permission_profile` is read from the `pairing_tokens` row at claim, bound into the hashed payload, re-checked against the token row at completion; a tampered profile fails. `viewer/operator/reviewer/owner` only (existing `REMOTE_PERMISSION_PROFILES`).
6. **Host token still proves the claim**: at completion the token row must still have `used_at === payload.requestedAt`, same `user_id`, same profile — a request can't be completed after the token row was altered.
7. **No secret at rest**: `pollToken` never stored; `remote_sessions.token_hash` is a hash; session token only in `Set-Cookie`. Audit payload excludes any secret beyond the already-public request fields. Device names/labels are stripped of control/bidi characters and length-clamped (80).
8. **Credential shape**: paired browser devices get `public_key = NULL` (cookie-session only; no unused device keypair), `state='online'`, a `device_policies` row, and a `remote_sessions` row with the token's permission profile. Revocation (`revokeRemoteSession`, `revokeAllRemoteSessionsForDevice`, device revoke) works unchanged.
9. **Safe inputs/URLs**: pairing code normalised (trim/uppercase) and validated as 6–8 alphanumerics (matches `DeviceService.createPairingToken()` output); relay base must be http(s), no credentials/query/fragment; cleartext `http` limited to loopback/private/link-local/CGNAT/ULA/known private suffixes (`.local`, `.ts.net`, `.internal`, `.lan`, `.home.arpa`, single-label hosts); URL must fit the QR encoder (213 bytes). SVG attributes are `#rrggbb`-only, label XML-escaped, no scripts/links/event handlers.
10. **Route ordering**: handlers must be registered **before** the relay's auth middleware and must not call `next()`; a test registers them before a rejecting wildcard middleware and asserts claim still returns 201 while other paths still hit auth.

## 4. Module API

### `apps/remote-relay/src/qr-code.js` (pure; no imports, browser-safe)

- `encodeQrMatrix(text, {maskPattern?})` → `{version, size, mask, modules[][0|1]}`. Byte mode, EC level **M**, versions 1–10 (max 213 UTF-8 bytes). Automatic mask = lowest ISO 18004 penalty.
- `renderQrSvg(text, {margin=4, scale=8, dark='#111111', light='#ffffff', label=…})` → deterministic `<svg … role="img" aria-label=…>` string with quiet zone, one `<rect>` background and one `<path>` of dark runs.
- `QR_MAX_VERSION`, `QR_MAX_BYTES`.

### `apps/remote-relay/src/qr-pairing.js`

```js
import {
  QrPairingService, registerQrPairingRoutes, PairingError,
  buildPairingUrl, createPairingPayload, renderPairingQr, buildRemoteSessionCookie,
  normalizePairingCode, sanitizeDeviceLabel, isPrivateRelayHost, detectPlatformFromUserAgent,
  QR_PAIRING_KIND, QR_PAIRING_SCOPE, QR_PAIRING_REQUEST_TTL_MS,
  QR_PAIRING_MAX_REQUEST_TTL_MS, QR_PAIRING_MIN_REQUEST_TTL_MS, QR_PAIRING_MAX_URL_LENGTH,
} from './qr-pairing.js';
```

`buildPairingUrl({relayUrl, code})` → `http://<host>:<port>/pair?code=<CODE>` (normalises trailing `/`, a `/pair` suffix, default ports; uppercases the code). `createPairingPayload({relayUrl, code, expiresAt?})` → `{v:1, type:'shall-remote-pairing', url, relayBase, code, expiresAt}`; **`url` is exactly what the QR encodes**. `renderPairingQr({relayUrl, code, expiresAt?, ...svgOpts})` → `{payload, svg}`.

`new QrPairingService(db, {now?, requestTtlMs?, sessionTtlMs?})`:

| Method | Result |
| --- | --- |
| `claim({code, name, os?, arch?, agentVersion?})` | `{requestId, pollToken, status:'pending', expiresAt, permissionProfile}`; throws `PairingError` |
| `status({requestId, pollToken})` | `{status, expiresAt}` (supports `pending/approved/rejected/expired/completed/invalidated`); throws on bad/invalidated request |
| `complete({requestId, pollToken})` | `{status:'pending'|'rejected'|'expired'|'completed'|'invalidated'}` or `{status:'paired', deviceId, sessionId, sessionToken, permissionProfile, expiresAt, maxAgeSeconds}` |
| `decide({approvalId, decision:'approved'|'rejected', decidedBy})` | owner decision helper with the same gate as `ApprovalService.decide` + owner check; returns `{approvalId, requestId, status}` |
| `listPending()` | non-secret summaries for an owner-only UI: `{requestId, approvalId, status, expiresAt, requestedBy, permissionProfile, device, requestedAt, integrity}` |

`PairingError` carries safe `status`, `code`, `message`. `registerQrPairingRoutes(app, opts)` registers the three public routes and returns the service instance (so an owner-only route can reuse it).

### `apps/remote-relay/test/`

- `qr-code.test.js` (5 tests): URL/payload normalisation and unsafe-input refusals; payload model; matrix determinism + pinned SHA-256 known answers; versions 1–10 capacity/overflow; SVG determinism/escaping/quiet-zone/run count.
- `qr-pairing.test.js` (7 tests): full `claim → existing ApprovalService approve → complete` flow incl. hashed-only session storage, single-use, legacy `enroll` refusal, no-pollToken-in-DB assertions; rejection; expiry; payload tamper + wrong-decider invalidation; poll-secret oracle checks; constructor/input validation; cookie string.
- `qr-pairing.routes.test.js` (5 tests): Hono request/response flow (201 → 202 no cookie → approved → 200 Set-Cookie), cookie parsed back through `verifyRemoteSession`; bounded safe errors; 403/409/410 mappings with injected clock; route-order vs auth middleware; `cookieSecure` opt-in.

## 5. Verification (evidence)

```
node --test apps/remote-relay/test/*.test.js
→ tests 17, pass 17, fail 0

npm --workspace @shall/shall-remote test   → tests 5, pass 5 (unchanged existing suite)
npm --workspace @shall/shall-device test   → tests 6, pass 6 (unchanged existing suite)
node --check apps/remote-relay/src/qr-code.js apps/remote-relay/src/qr-pairing.js → ok
```

Ad-hoc encoder cross-check (dev-time only, not committed): compared `encodeQrMatrix` against the already-present root dependency `qrcode@1.5.4` (`QRCode.create([{data, mode:'byte'}], {errorCorrectionLevel:'M', maskPattern})`) for 16 byte-mode inputs covering **versions 1–10** (capacity boundaries 14/26/42/62/84/106/122/152/180/213 bytes plus ASCII and UTF-8 samples) across all 8 masks plus automatic mask selection → **0 cell/version/mask mismatches**. Tests embed two of those SHA-256 known answers and assert every version/capacity boundary so the pure implementation stays pinned without importing a QR library. Dependencies (`npm ci --ignore-scripts --offline` failed for one tarball → `npm ci --ignore-scripts`) were installed into the worktree only; `node_modules/` is git-ignored and not committed.

Not run: full repository `make test` / `npm test` (out of scope for this workstream; note the relay test discovery gap in §6.1).

## 6. Concrete wiring plan (not applied — outside the permitted file scope)

### 6.1 Tests into `npm test`
`apps/remote-relay/package.json` has only `"start"`. Add `"test": "node --test test/*.test.js"` (one-line edit) so root `npm test --workspaces --if-present` runs the new suite. Until then run the command in §5.

### 6.2 Relay (`apps/remote-relay/src/server.js`)

1. Import at the top: `import { registerQrPairingRoutes } from './qr-pairing.js';`
2. In `createRelayApp()` (`:82`) register the public routes **before** the auth middleware, right after the legacy `POST /api/v1/remote/pair` handler ends (before `app.use('*', …)` at `:116`):
   ```js
   const qrPairing = registerQrPairingRoutes(app, { db, cookieSecure });
   ```
   Add a `cookieSecure = false` parameter to `createRelayApp` and pass it from `startRelay()` (`:181`) from an explicit env flag (e.g. `SHALL_RELAY_COOKIE_SECURE === '1'`) only when TLS is terminated in front of the relay. Do not infer Secure from an untrusted forwarded header.
3. Defensive skip lists (exact **method + path**, so other methods on these paths cannot become unauthenticated proxy requests): in the auth middleware (`:116`) and the permission middleware (`:135`) add
   ```js
   const PUBLIC_QR_PAIRING = new Set([
     '/api/v1/remote/pair/claim', '/api/v1/remote/pair/status', '/api/v1/remote/pair/complete',
   ]);
   if (method === 'POST' && PUBLIC_QR_PAIRING.has(path)) return next();
   ```
   (Required only if you also want `OPTIONS`/fallthrough to skip; the handlers themselves return without `next()`, as a route-order test proves.)
4. Nothing else changes: no new store handle (reuse `db`), no scheduler, no second runtime; the catch-all proxy stays authoritative.

### 6.3 `/pair` page script (`PAIR_PAGE`, `server.js:62-71`, also out of scope)
Replace the submit handler's single `POST /api/v1/remote/pair` with:

```js
const claimRes = await fetch('/api/v1/remote/pair/claim', {method:'POST', headers:{'content-type':'application/json'},
  body: JSON.stringify({code: document.getElementById('code').value.trim(), name: document.getElementById('name').value.trim()})});
const claim = await claimRes.json();           // {requestId, pollToken, expiresAt}
if (!claimRes.ok) { /* show claim.error; re-enable */ }
history.replaceState(null, '', location.pathname);   // drop ?code= from URL/history
// keep requestId/pollToken in page memory only (never localStorage)
for (;;) {
  const res = await fetch('/api/v1/remote/pair/complete', {method:'POST', headers:{'content-type':'application/json'},
    body: JSON.stringify({requestId: claim.requestId, pollToken: claim.pollToken})});
  if (res.status === 200) { location.replace('/'); break; }
  if (res.status === 202) { /* "Waiting for approval on your Mac…"; */ await new Promise(r => setTimeout(r, 2000)); continue; }
  const data = await res.json().catch(() => ({}));
  /* 401/403/409/410: show data.error (“create a new code on your Mac”); stop */
}
```
A reload after claim loses `pollToken` (intentional: no bearer secret persisted) → the user must mint a new code; the pending row expires on its own. Show the waiting state (with expiry time) and a Cancel button. Do not call `/api/v1/remote/pair/status` in the tight loop; `complete` itself returns 202 with `Retry-After: 2`.

### 6.4 Close the legacy bypass (required for the approval guarantee)
`POST /api/v1/remote/pair` (`server.js:91-114`) still trades a code for a session without approval. After a QR `claim` the code is already `used_at`, so the legacy route fails — **but before a claim, a code can be posted directly to it.** For an approval-required deployment either (a) make the legacy browser route return `410`/redirect to the `/pair` claim UI (keep `POST /api/v1/devices/enroll` for Node device agents and `/pair` GET), or (b) if legacy browser pairing must keep working, leave it explicitly owner-opted and document that any code it accepts is immediate-credential. Today's token row has no extra column to distinguish flows (label is free text), so route-level gating is the safe, additive option.

### 6.5 Dependency-free QR in the host UI (optional but removes `qrcode`)
- Cleanest: move `qr-code.js` (it has **no imports / no Node APIs**) into `packages/shall-remote/src/qr-code.js` and export it from `@shall/shall-remote`; then in `apps/local-runtime/src/app.js:2756` replace `QRCode.toString(...)` with `renderQrSvg(body.text)` and drop the root `qrcode` dependency. `buildPairingUrl` lives in the relay module (which imports `node:crypto`); either move the small URL builder next to it or build the URL in `v3-client.js` as it does today (`${base}/pair?code=${encodeURIComponent(code)}` — identical output after normalisation).
- Alternative without touching the runtime: add an authenticated owner-only relay route returning `renderPairingQr({relayUrl, code})`, but the host UI currently talks to the runtime origin, so this is the larger UI change.
- Either way, once `renderPairingQr` is available host-side, pass its `payload.expiresAt` alongside the code for the expiry caption.

### 6.6 Owner UI for device details (optional)
The existing inbox shows `Approval required: remote device pairing` + `from <device name>` and approves fine. For a richer card, add an owner-only route (`GET /api/v1/remote/pairing/requests` → `qrPairing.listPending()`) behind `remoteAuth` (or expose it from the runtime) and show `device.name/os`, `permissionProfile`, `expiresAt`, `approvalId` with the existing decide call.

## 7. Limits & residual risks

- **Not wired**: none of §6 is applied (scope was new files only) — the running relay and UI behave exactly as before; the module/routes are currently unreachable from the app.
- **Legacy bypass** (§6.4) remains until gated; the approval guarantee only holds for codes that go through `claim` + `complete`.
- **Legacy `DeviceService.enroll` race** (`deferred BEGIN`, `used_at` update without `IS NULL` guard; relay pre-check outside transaction) is unchanged in `packages/shall-device` / `server.js` — reported, not fixed here. A single Node event loop + synchronous SQLite narrows the window, but the pattern is not atomic across connections.
- **No rate limiting / lockout** in the module (shared-store-only design). Codes are 6–8 chars (~31–48 bits) hashed, 15-minute TTL; add an edge/relay throttle per IP + global claim rate if exposed beyond loopback/tailnet. The host guard for cleartext is name/range-based only (no DNS resolution).
- **Request expiry is fixed at claim**: default 5 min, never beyond the code's 15-minute expiry; approving near expiry leaves little time to complete (the request then expires; mint a new code).
- **Page reload loses the poll token** (by design, in-memory only) → new code needed. No server-side cancellation endpoint (host can reject or wait for expiry; `listPending` is owner data).
- **`requested_by` semantics**: for these rows it carries the self-declared, sanitised device name (so the inbox shows the requester) rather than a user id; `decide`/`complete` still bind decisions to the pairing token's `user_id`.
- **Approval details in existing inbox are generic** (kind + from + scope); the device/profile details are available via `listPending()` only.
- **QR limits**: level M only, versions 1–10, ≤213 UTF-8 bytes, max URL 213 chars. URL guard is syntactic (scheme/credentials/query/private-host heuristic), not a DNS/TLS verification. SVG renderer is deterministic and inert but host-side HTML must still treat the code as a one-time secret (§6.3 strips it from the URL after claim).
- **Passing a code through an OS share/clipboard/screenshot** is outside any server-side control; the 15-minute TTL, single-use consumption and owner approval remain the backstops.
