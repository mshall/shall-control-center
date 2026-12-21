# V6.2 — Relay wiring: approval-gated QR pairing is live

> **Status:** BUILT + VERIFIED_TEST · **Scope:** `apps/remote-relay/src/server.js`, new `apps/remote-relay/test/v62-relay-wiring.test.js`, `apps/local-runtime/test/v3-remote-relay.test.js` (lead-authorized test migration), this doc · **Base:** `80a4003` · **As of:** 2026-12-21 22:17 (Asia/Dubai) · **Impact:** High (remote access bootstrap boundary)

## 1. Result at a glance

| Area | Delivered | Evidence |
| --- | --- | --- |
| Real relay wiring | `registerQrPairingRoutes(app, { db, cookieSecure, now })` runs inside `createRelayApp()` **before** the auth middleware, using the shared `db`. The three public POSTs (`/api/v1/remote/pair/claim`, `/status`, `/complete`) answer without a session and never reach the proxy. | `v62-relay-wiring.test.js` tests 1–3; no upstream fetch call on any bootstrap request. |
| Legacy bypass closed | Browser `POST /api/v1/remote/pair` is retired by default: `410 {"error":"Browser pairing now requires approval on your Mac. Reload this page and use the new pairing flow.","code":"LEGACY_PAIRING_REMOVED","migrateTo":"/pair"}`, `Cache-Control: no-store`, no `Set-Cookie`, no DB read/write, no proxy, and the code is **not** consumed. There is no opt-in bypass. | `v62-relay-wiring.test.js` test 2; `v3-remote-relay.test.js` first + third test. |
| `/pair` page | Claim → `history.replaceState(null,'',location.pathname)` (drops `?code=`) → poll `complete`: `202` waits 2 s, `200` calls `location.replace('/')`, terminal errors show the server message and re-enable the form. Waiting state shows the expiry time; Cancel stops the poll. `requestId`/`pollToken` live only in page-memory variables (no storage, no URL). | `v62-relay-wiring.test.js` tests 6–9 execute the served inline script in a `node:vm` DOM/fetch harness. |
| Auth boundary | New paths are skipped only for exact **POST + path** in both the auth and permission middleware. Other methods, trailing slashes and extra path segments still return `401` without proxying. The catch-all proxy fails closed (`500 {"error":"pairing is unavailable"}`) if a public bootstrap POST ever falls through. | `v62-relay-wiring.test.js` test 3. |
| Cookie `Secure` | `createRelayApp({ cookieSecure })` (default `false`) is threaded into `registerQrPairingRoutes`. `startRelay()` derives it from `resolveRelayCookieSecure(env)` = `SHALL_RELAY_COOKIE_SECURE === '1'`. Never inferred from `X-Forwarded-Proto`. | `v62-relay-wiring.test.js` tests 4–5 (incl. real ephemeral-port `startRelay`). |
| Node device agents / old PWAs | `POST /api/v1/devices/enroll` remains an unauthenticated proxy to the runtime (tested end-to-end with real enrollment and code consumption). Already-paired browser sessions are untouched. Old cached pages posting to the retired route receive the 410 JSON above; the old page script displays `data.error` and re-enables its button. | `v3-remote-relay.test.js` first + third tests; `v62-relay-wiring.test.js` test 3. |
| One runtime / one scheduler | Relay is still a stateless proxy: no `createApp()`, no scheduler/queue/runtime, no new store handle. The legacy handler's `DeviceService`, `createRemoteSession` and `createHash` imports were removed. | Diff + test 3 (`one request → one fetchImpl call`, `x-shall-runtime: authoritative-proxy`, `x-shall-auth: session`). |

## 2. Files changed

- **`apps/remote-relay/src/server.js`**
  - imports `registerQrPairingRoutes`; drops the legacy code that enrolled + issued a cookie immediately.
  - legacy `POST /api/v1/remote/pair` now returns the 410 migration response above.
  - `createRelayApp({ db, runtimeUrl, fetchImpl, cookieSecure = false, now })` registers the QR routes before auth. `now` is an optional test seam passed to the module; production leaves it at the module default.
  - `PUBLIC_QR_PAIRING_PATHS` exact-method skip in auth + permission middleware, plus the fail-closed proxy guard.
  - `PAIR_PAGE` claim/poll flow with status line and Cancel button; brand/markup preserved.
  - `resolveRelayCookieSecure(env)`; `startRelay()` passes `cookieSecure` to `createRelayApp()`.
- **`apps/remote-relay/test/v62-relay-wiring.test.js`** (new, 9 tests): wired claim → 202 → `ApprovalService.decide` → 200 cookie flow and exactly-once replay; legacy 410 gate and unconsumed code; exact public routing vs variants + Node enroll proxy + authenticated proxy stamping; Secure opt-in + ignored forwarded header; `startRelay` env→cookie on an ephemeral port; four PAIR_PAGE script scenarios (201→replaceState→202→200→`/`; claim error; terminal complete errors/network loss; cancel).
- **`apps/local-runtime/test/v3-remote-relay.test.js`** (lead-authorized migration): existing relay tests now pair via `claim → runtime POST /api/v1/approvals/:id/decide → complete` through the real runtime; the old persistence/session/game/godot/prompt/viewer/revocation/offline assertions are preserved. Adds an end-to-end Node device-agent enrollment test and explicit legacy-gate assertions.
- **This doc.**

## 3. Verification (evidence)

```
node --test apps/remote-relay/test/*.test.js
ℹ tests 26 · pass 26 · fail 0        (17 existing + 9 new)

node --test apps/local-runtime/test/v3-remote-relay.test.js
ℹ tests 3 · pass 3 · fail 0          (2 migrated + 1 new)

npm test   # root, all workspaces, Node v24.15.0
aggregated ℹ tests 880 · pass 879 · fail 0 · skipped 1 · exit 0
```

`node --check` passed for `apps/remote-relay/src/server.js` and the modified test file. The root run includes the 9 new wiring tests and all 3 local-runtime relay tests (confirmed in the run output).

Not run / not claimed: a real iPhone, cellular network, or browser-engine (Playwright/Safari) execution of `PAIR_PAGE`. The page script was executed with stubbed DOM/fetch/timers in `node:vm`; the relay was exercised through in-process Hono requests and one loopback HTTP server on a dynamic port.

## 4. Rollout notes

- The relay serves `/pair` itself, so page + route ship atomically with this commit. An already-open/cached old page submitting to `POST /api/v1/remote/pair` gets `410` and shows the migration error; reload loads the new page. Old sessions cookies are unaffected.
- Set **`SHALL_RELAY_COOKIE_SECURE=1`** only when TLS is terminated in front of the relay; the default is `false` because the relay normally serves private-network HTTP. Only the literal `'1'` opts in.
- No legacy-browser opt-in exists. Reverting this change re-enables an immediate-credential bypass, so do not treat revert as a safe rollback.

## 5. Limits / remaining follow-ups

- **No physical-device verification** (iPhone/cellular/real browser/PWA). Coverage is automated:
  - module/route tests plus in-process relay + loopback HTTP;
  - PAIR_PAGE behavior via VM-simulated DOM/fetch.
- **No relay-level rate limiting/lockout** for `claim`/`complete`; no HTTPS termination or DNS/TLS proof (existing module limits).
- **Page reload after claim loses `pollToken`** by design → mint a new code. There is no server-side cancel; Cancel is local and the pending approval expires on its own.
- **Legacy `DeviceService.enroll` race** (deferred transaction / non-atomic `used_at` update in `packages/shall-device`) is unchanged; Node enroll remains the old immediate-credential path for device agents by requirement.
- **Runtime host QR/UI untouched**: host `POST /api/v1/remote/qr` still uses the external `qrcode` package; no rich pending-request owner UI was added (the existing approvals inbox surfaces the `remote_device_pairing` row and its decide endpoint is the tested approval path).
- **Stale docs outside this scope** still describe the legacy route: `docs/guides/PRIVATE_REMOTE_ACCESS.md` §"Architecture" line about `/api/v1/remote/pair` and `docs/implementation/workstreams/v62-qr-pairing.md` §1/§7 "not wired"/"bypass remains". A docs owner should follow up; no runtime/packaging/migration files were changed here.
