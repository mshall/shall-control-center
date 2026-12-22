# V7 D3 — paired-device mobile transport + installable phone page (`/remote/`)

**Status:** BUILT · FIXTURE_TESTED · LIVE_CHROMIUM_TESTED (opt-in) — a real paired-device HTTP transport and a responsive PWA page over the existing journaled `v7RemoteRuntime` / unchanged pure `remoteControl.js`. **No** relay, push provider, TLS, Tailscale/WireGuard, public-internet exposure, physical phone or off-LAN proof is included or claimed.
**Branch:** `swarm/v7-mobile-transport` · **Base:** `79bef4b` · **Timeline:** `tree-5b69afa374319480` · task `d3-mobile-travel`
**Brief:** V7.0 D3 “Free mobile remote control” wiring follow-up after w218 (pure core), w230 (owner runtime wiring) and w233 (owner Settings UI).

## 1. Scope files (exact)

| File | Change |
|---|---|
| `apps/local-runtime/src/remoteMobile.js` | **NEW** — transport core: phone claim-session pairing, one-time credential pickup, bearer device auth, queue/Goals view snapshot data, token-only delivery state in `workforce_settings` key `v7.remoteMobile.state.v1` (no migration) |
| `apps/local-runtime/src/remote-mobile/index.html` | **NEW** — `/remote/` phone page (pair, awaiting, chat-like prompts, Queue & Goals, approvals, emergency stop, travel, revoked) |
| `apps/local-runtime/src/remote-mobile/app.js` | **NEW** — vanilla page controller (bearer auth via `credentials:'omit'`, sessionStorage credential, offline outbox, status polling) |
| `apps/local-runtime/src/remote-mobile/style.css` | **NEW** — mobile-first styles, light/dark, touch targets ≥ 44px |
| `apps/local-runtime/src/remote-mobile/manifest.webmanifest` | **NEW** — installable manifest, `start_url`/`scope` `/remote/`, existing brand icons |
| `apps/local-runtime/src/remote-mobile/sw.js` | **NEW** — `/remote/` offline shell worker; never caches `/api/` |
| `apps/local-runtime/src/v7RemoteRuntime.js` | additive — `defaultVerifyIdentity` mobile-pairing branch, `credentialIdForSecret(secret)` helper, additive `status.mobileTransport` block (legacy `transport.*` fields untouched) |
| `apps/local-runtime/src/app.js` | additive — imports/static reads, public auth-gate prefixes for `/remote` + `/api/v1/remote-mobile/*`, `SHALL_API_TOKEN` bypass only for `/api/v1/remote-mobile/*`, transport instantiation + combined safe snapshot, phone pickup hook in the existing owner confirm route, 15 mobile API routes, `/remote*` static routes, return `v7RemoteMobile` |
| `apps/local-runtime/test/v7-mobile-transport.test.js` | **NEW** — 5 fixture tests through real `createApp` (temp SQLite × 67 migrations, temp dataDir, loopback IdP) |
| `apps/local-runtime/test/v7-mobile-transport-live-e2e.test.js` | **NEW** — 1 opt-in Chromium E2E at 390×844 against a temp runtime + loopback IdP owner |
| `reports/evidence/v7-mobile-transport-live-e2e.json` | **NEW** — live evidence (`ok:true`, no raw secrets/codes) |
| `reports/screenshots/v7-mobile-transport-01..08-*.png` | **NEW** — 8 phone-viewport screenshots |
| `docs/implementation/workstreams/v7-mobile-transport.md` | this handoff |

**No migration**, **no change to `packages/shall-remote/src/remoteControl.js`**, **no change to `v3-client.js` / `v3-style.css`**, no relay/apps-remote-relay change, no other worker file touched. All new state lives in the existing `workforce_settings` KV table.

---

## 2. What is wired

### 2.1 Phone pairing: challenge → phone claim → desktop confirm → one-time phone pickup

1. **Owner creates** the existing short-lived single-use challenge through the existing owner route `POST /api/v1/remote-control/pairings` (`qrPayload`, `manualCode`, 5 min expiry). The QR payload contains only the ephemeral token — no permanent secret.
2. **Phone claims** with `POST /api/v1/remote-mobile/pairings/claim` `{ qrPayload | manualCode, pairingId?, device:{name,platform,...} }` (no cookie).
   - The transport builds the identity **server-side** — `{ bridge: 'mobile-pairing-challenge' }` — and calls `runtime.withAuthContext({ kind: 'mobile-pairing', mobilePairing: true }, …)` then the pure `claimPairing`. The pure core validates the single-use proof before the identity port runs; the runtime accepts only this explicit context kind and derives `subject = pairing:<pairingId>`, `provider = 'mobile-pairing-challenge'`.
   - Any client-supplied `identity`/`actorId` in the body is ignored. This is proof-of-possession of the ephemeral challenge, **not** a real mobile IdP/passkey.
   - Success returns the sanitised claim view + a **short-lived claim-session token** (32 random bytes, default 15 min; only its SHA-256 and non-secret metadata persisted in `v7.remoteMobile.state.v1`).
3. **Phone waits** with `POST /api/v1/remote-mobile/pairings/collect` (Bearer = claim-session token): 200 `{status:'awaiting_desktop_confirmation'}` until confirmed (no credential yet).
4. **Desktop owner confirms** with the **existing** owner route `POST /api/v1/remote-control/pairings/:pairingId/confirm`.
   - If the challenge was claimed by a real phone (a live claim session exists), the raw one-time credential is deposited into the claim session's **in-memory** envelope and the desktop response **omits `credential`** (`credentialId`, `credentialDeliveredTo:'claiming_phone_once'`, `mobileDelivery:{mobileClaim:true,pickup:'pending_phone_collection'}`). The w233 Settings UI only reads `credentialId`, so its existing Confirm button works for a phone-claimed pairing unchanged.
   - If the challenge was claimed through the old owner-bridged desktop claim route (no phone claim session), the response is **byte-for-byte the previous contract** (raw credential returned once to the desktop). All w230/w233 tests keep passing.
   - If the mobile sidecar state is unreadable the route fails closed (503) **before** confirming, so a credential cannot be issued into limbo. If deposit itself throws after the irreversible confirm, the credential is returned to the owner response (never lost) with `mobileDelivery.deliveryFailed:true`.
5. **Phone collects once** → 200 with `{credential, credentialId, deviceId, scopes, approvalScopeIds, credentialExpiresAt, credentialShownOnce:true}`; session becomes `collected`. A second collect returns **410 `pairing_session_used`**. `GET /api/v1/remote-mobile/pairings/session` exposes only state (`awaiting_desktop_confirmation | credential_ready | collected | expired | delivery_lost`), never the credential. `DELETE …/pairings/session` abandons an awaiting session.

**Restart semantics (honest limits).** The claim-session metadata (hashed token, coupling to `pairingId`, device fingerprint, identity subject) survives a host restart, and the runtime journal replay re-derives the claimed pairing so an *awaiting* phone can still be confirmed and collect after a restart (tested). The raw credential pickup envelope is deliberately **memory-only** (never written to disk, even encrypted): a host restart **after** desktop confirm but **before** phone pickup loses that one-time delivery — the next collect answers **410 `pairing_delivery_lost`** and the owner must revoke + pair again. Never re-issued silently.
Claim sessions expire after 15 min (`pairing_session_expired`); unknown tokens → 404 `pairing_session_not_found`.

### 2.2 Device credential & session (bearer only; cookies are never read)

- All device routes require `Authorization: Bearer <device credential>` extracted only from the header. `remoteMobile.js` has no cookie access at all. The page uses `fetch(..., {credentials:'omit'})`.
- `runtime.credentialIdForSecret(secret)` (additive, rebuilt on journal replay) resolves the raw bearer to the public credential id; the pure `getCredentialView` supplies state + scopes. Invalid secret → 401 `credential_invalid`.
- `POST /session` calls `connect()` (or resumes an owned `connectionId` → `getConnection`). Connections are device-bound: a credential addressing another device's connection id gets **404 `connection_not_found`**, indistinguishable from unknown (tested).
- `GET /session` is the **revoke check**: a known but revoked/expired credential gets 200 `{authenticated:true, active:false, state:'revoked'|'expired'}` so the page can show the revoked screen; every data route fails 403 `credential_revoked` / `credential_expired`.
- `DELETE /session` → pure `disconnect(...,'phone_logout')`.

### 2.3 Mobile API surface (`/api/v1/remote-mobile`, all `cache-control: no-store`)

| Method + path | Auth | Purpose |
|---|---|---|
| `GET /status` | public | transport honesty, scopes, command kinds, emergency mapping (no host stats, no secrets; claim-session count/TTL only) |
| `POST /pairings/claim` | single-use proof | phone claim → claim view + claim-session token |
| `GET /pairings/session` | claim token | await/pickup state without credential |
| `POST /pairings/collect` | claim token | awaiting 200 → paired 200 credential **once**; 410 expired/used/delivery_lost |
| `DELETE /pairings/session` | claim token | abandon an awaiting claim |
| `POST /session` | device bearer | connect, or resume an owned connection |
| `GET /session` | device bearer | credential state/revoke check + owned connection view |
| `DELETE /session` | device bearer | disconnect (log out on this phone) |
| `POST /sync` | device bearer | `reconnect` = contiguous replay from `lastAckSeq`; gap → `resyncRequired` + fresh snapshot; `viewAvailable:false` for non-view credentials (no data leak) |
| `GET /snapshot?connectionId=&refresh=1` | device bearer + `view` | read snapshot; `refresh=1` runs `refreshSafeSnapshot` (journaled `setSnapshot`) then returns it |
| `POST /events/ack` | device bearer + `view` | monotonic `acknowledgeEvents` |
| `POST /commands` | device bearer | submit `submit_prompt` or `approve_scoped` only (`emergency_stop` is refused here → use dedicated route) |
| `GET /commands?connectionId=&clientCommandId=` | device bearer | this device's command records + pure `getCommandView` status / host receipt |
| `POST /emergency-stop` | device bearer + `emergency_stop` | scoped `emergency_stop` through the w230 host bridge; always returns honesty |
| `GET /travel-readiness?connectionId=` | device bearer + `view` | `runtime.travelReadiness()` report + mobile transport honesty |

Static shell (public, own auth): `GET /remote` (302 → `/remote/`), `/remote/`, `/remote/app.js`, `/remote/style.css`, `/remote/manifest.webmanifest`, `/remote/sw.js`.
Auth-gate change is exact-prefix only: `/remote`, `/remote/*`, `/api/v1/remote-mobile`, `/api/v1/remote-mobile/*` skip the owner-session gate; the existing host / origin / cross-site / self-asserted-identity fences still apply to them. The optional static `SHALL_API_TOKEN` fence is bypassed **only** for `/api/v1/remote-mobile/*` because those routes have their own per-device credential.

### 2.4 Commands, dedupe, receipts, replay, rate limits

- **Acceptance ≠ execution.** New commands are `pending`, `executed:false`. `decorateCommand` derives `executed` only from `getCommandView.executed === true` **and** `record.status === 'executed'` **and** a non-null receipt.
- Dedupe/idempotency is the unchanged pure core + w230 runtime adapter, keyed per `(deviceId, clientCommandId)`: same id + same payload → same record with `duplicate:true`, no second record; changed payload → 409 `client_command_id_conflict`; invalid id → 400. Dedupe is checked before the rate limiter (a retry is never rate-limited). The device id is resolved server-side from the authenticated connection, never from the body.
- Only the existing owner-authenticated route `POST /api/v1/remote-control/commands/:clientCommandId/ack` with a non-empty `receipt` can settle `executed`; `receipt_required` without one (tested). The phone can only read the resulting status/receipt (via `GET /commands` poll or `command.settled` replay).
- `POST /sync` = pure `reconnect`: ascending/contiguous `seq > lastAckSeq`; retention gap → `gap:true, resyncRequired:true, replayed:[]` plus the fresh snapshot (missed events are never skipped); the snapshot is always refreshed on reconnect for view credentials. `lastAckSeq > latestSeq` → 400 `sequence_invalid`. `POST /events/ack` advances monotonically.
- Rate limits come from the pure core: commands (60/min default), approvals, pairing claims per client key. 429 includes the existing `details.retryAfterMs` + `Retry-After` header. Emergency stop is exempt from the ordinary command/approval limiter by design.
- `POST /emergency-stop` reuses the **same** `runtime.service.submitCommand` so the w230 host bridge maps `task|project|workspace|account` → existing `emergencyControl` (`stop_current_task`, `stop_all_managed_execution`, `pause_workspace`, `pause_all_authorized_jobs`), mints a 30 s owner session via the existing authorization core, persists the stop + freeze scope, and publishes the receipt. Unauthorized scope → `rejected` with no stop row. The response always carries the honesty block (`remoteWakeSupported:false`, `offlineEmergencyStopGuaranteed:false`, the reachable-awake-host statement). A device without `emergency_stop` gets 403 and writes no stop row (tested).
- `approve_scoped` is enforced exactly by the core: explicit `approvalScopeIds` on the credential; out-of-scope → 403 `approval_out_of_scope`; high-impact approvals require a fresh stronger-confirmation proof, which **this phone page cannot mint** (the ticket route is owner-only) → the core refuses fail-closed with `strong_confirmation_required` (tested).

### 2.5 View snapshot (Queue + Goals progress)

`v7RemoteSafeSnapshotCombined` merges the existing `v7RemoteSafeSnapshot` seam (if supplied) with `mobileView` built by `buildSnapshotData()`:

- `queue`: status counts from `prompt_runs`, latest 12 rows with **secret-redacted, whitespace-normalised, 140-char** prompt preview, priority, status, timestamps, `steps:{total,completed}` when present;
- `goals`: owner-scoped `goals.list` top 8 — `title` (redacted), `state`, `priority`, real `progress.percent`, `criteriaVerified/criteriaTotal`, `updatedAt`;
- `{readOnly:true, generatedAt, note}`. No full prompt text, no new tables, no mutation. The pure travel evaluator ignores the extra key (all w230 travel tests still pass).

`refresh=1` journals one `setSnapshot` per explicit pull (page load / Refresh button); the page never polls `/sync`, so the w230 5000-entry journal cap is not burned by idle phones (polling `GET /commands` is read-only).

### 2.6 Phone page + PWA (`/remote/`)

- **Pair view**: manual code input, optional pairing id, expandable QR-payload-text paste, device name, platform; explains single-use expiry and that no owner cookie is sent.
- **Awaiting view**: polls `collect` every 1.5 s; check-now, cancel; shows expiry.
- **Paired main** at 390×844 (tested; zero horizontal overflow on pair/paired/revoked):
  - device label, granted scope chips, credential expiry, last-sync meta (`Synced … seq N · replayed N · gap → snapshot resync`), **Refresh** (`/sync` + `/snapshot?refresh=1`) and **Log out** (disconnect + clear tab);
  - **Queue & Goals**: counts, queue preview list, Goals list with `<progress>` and criteria ratio;
  - **chat-like prompt composer**: textarea (20 000 max), Send; message history with honest chips — `Sending…`, `Queued on this device — not sent`, `Waiting for connection — not sent`, `Received by host — awaiting receipt`, `Not confirmed — connection lost`, `Executed — host receipt` (only with receipt), failed/rejected/cancelled; host receipt summary shown;
  - **Scoped approvals** (shown only when `approve_scoped` is granted): approval id + select from granted `approvalScopeIds`, note that high-impact needs owner-issued stronger confirmation; 
  - **Emergency stop** (shown only when `emergency_stop` granted): type selector + scope id (disabled for account), native confirm naming the target, honesty copy always visible, host receipt rendered;
  - **Travel readiness** button: report status + checklist + "Remote wake: not supported · Offline emergency-stop delivery: not guaranteed · Off-LAN: not verified";
- **Offline behaviour**: `offline`/`online` events + fetch-failure detection → Offline badge + banner. Prompt / approval / emergency-stop submissions made offline go to a `sessionStorage` outbox and show `pending_offline` ("Queued on this device — not sent") with the emergency honesty statement; they are **never** shown executed. On reconnect the page runs `/sync` then flushes the outbox **in order, with the original clientCommandId**, so host dedupe holds; on acceptance the status becomes `pending_host_receipt` until the host receipt. A lost connection mid-submit queues with the same id; nothing is optimistically executed.
- **Revoked**: any 403 `credential_revoked` / `credential_expired` or `GET /session active:false` → revoked screen ("This device was revoked…"), timers stopped and credential removed from `sessionStorage`.
- **Storage**: credential, connectionId, ack seq, claim token, chat history and outbox are `sessionStorage` **only** (never `localStorage`, never the URL). Closing the tab/PWA process therefore requires re-pairing; there is no OS secure-storage claim.
- **PWA**: manifest (`start_url`/`scope` `/remote/`, `display:standalone`, existing `/assets/brand/*` icons), service worker registering for scope `/remote/`, **network-first** shell cache, **`/api/` requests are never intercepted/cached** (no stale "executed" receipts), offline fallback returns the cached shell or a plain 503. CSP on the page: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`. Page JS uses `textContent` only (no `innerHTML`/`eval`), no inline scripts.
- **Polling**: `GET /commands` every 4 s while visible+online+paired (read-only, updates receipts); `/sync` on load, reconnect, visibility change, manual Refresh only. No SSE/WebSocket/push.

### 2.7 Security boundary (tested)

- **Owner cookie is never accepted for paired routes**: `GET /api/v1/remote-mobile/session` with only the owner cookie → 401 `mobile_credential_required`; owner cookie + invalid bearer → 401 `credential_invalid` (the cookie cannot rescue); valid bearer works with or without a same-origin cookie (only the bearer is consulted).
- **Paired credential is rejected by owner routes** (auth-gate-configured mode): `GET /api/v1/remote-control/{status,devices,commands,travel-readiness}` and `POST …/pairings` with `Authorization: Bearer <device credential>` → 401 `auth/not-signed-in`; the device credential used as `shall_web_session` cookie → 401; the claim-session token is not an owner credential either.
- **Legacy single-owner mode** (auth unconfigured) has no owner authentication at all by pre-existing design — owner routes are open to loopback; “paired credential rejected owner routes” is asserted in auth-gate mode. No new bypass was added.
- Full Admin is never grantable (`full_admin` request/confirm → 403 `scope_not_grantable`); scopes are exact and independent; approval scopes explicit.
- Raw device credential / claim token / manual code / QR token are absent from every `workforce_settings` row, audit entry, API response (after the single delivery) and evidence file; tests scan the DB dump, audit and snapshot.
- Transport never logs request bodies, credentials or tokens; no push notifications exist in this slice (so nothing to leak there). Prompt previews in the snapshot are redacted + truncated; command payloads/events/audit/receipts are redacted by the pure core (`redactSecretsDeep`).
- Cross-device connection ids are rejected with 404 on every connection-scoped route.

---

## 3. Tests + evidence

### 3.1 Fixture suite — `apps/local-runtime/test/v7-mobile-transport.test.js`

```bash
node --test apps/local-runtime/test/v7-mobile-transport.test.js
# tests 5 · pass 5 · fail 0
```

1. **Loopback-IdP auth boundary + full flow** (real auth gate, temp SQLite file + temp dataDir, linked loopback IdP owner): public `/remote/` shell + CSP + manifest + SW; public status honesty; owner route 401 signed-out; owner creates pairing; phone claims (identity subject `pairing:<id>`, provider `mobile-pairing-challenge`, single-use second claim 409); owner cookie alone on device route 401; collect awaiting before confirm; owner confirm omits `credential` and reports `mobileClaim`; collect returns credential once, second → 410; DB/audit never contain credential / claim token / manual code; device bearer rejected by 5 owner routes and as a session cookie; owner cookie can't rescue an invalid bearer; safe snapshot carries redacted queue + Goals progress; prompt submit `pending_host_receipt` / `executed:false`; duplicate idempotent, changed payload 409 conflict, invalid id/prompt rejected; owner ack requires receipt then moves executed; phone `GET /commands` shows executed + receipt; `/sync` replays `command.settled`, ack monotonic, second sync replayedCount 0; pending command stays pending; owner revoke closes the live connection; after revoke `GET /session` says `active:false,state:'revoked'` and every data route is 403 `credential_revoked`; revoke idempotent; pending command never executed; audit/dump clean.
2. **Exact scopes + approvals + emergency stop** (legacy mode): view-only snapshot OK / submit 403 `scope_denied:submit_prompts` / stop 403; submit-only sync `viewAvailable:false`, snapshot null, snapshot route 403, prompt accepted pending; `approve_scoped` granted scope accepted (`appr-scope-w243`), wrong scope 403 `approval_out_of_scope`, missing id 400 `approval_invalid`, high-impact 403 `strong_confirmation_required`; emergency stop via dedicated route executes through the existing `emergencyControl` (`pause_workspace`, receipt source `existing_emergency_control`, `persistedBeforeSignals:true`, `noProcessKill:true`, `emergency.executed:true`, honesty false), `emergency_stops` row persisted; invalid scope 400; credential without scope 403 and writes no stop row; kind on `/commands` refused; `full_admin` 403.
3. **Rate limit + dedupe exemption + gap + isolation + restart/expiry**: 2 commands/window → third 429 `rate_limited` with `Retry-After`; duplicate still 200 `duplicate:true`; emergency stop exempt; event buffer 2 with 3 published → gap/resync snapshot (no replay), ack then next seq replays contiguously; secret event payload redacted; `lastAckSeq > latestSeq` 400; cross-device connection ids 404 on sync/snapshot/commands/ack/emergency; missing connectionId 400; restart replay preserves devices + awaiting claim session (`collect` awaiting → owner confirm → collect works after restart); confirm-then-restart-before-pickup → 410 `pairing_delivery_lost`; claim-session expiry → 410 `pairing_session_expired`; unknown token 404; missing claim token 401.
4. **Manual lock/rate + static contract + redaction**: hinted manual code locks after 2 wrong attempts (`pairing_code_invalid` 400 then `pairing_locked` 423) and even the correct QR then fails; HTML has no inline script + CSP + required inputs; page JS contains `credentials:'omit'`, no `localStorage` API, no `innerHTML`/`eval`, uses `sessionStorage`; manifest fields; SW never caches `/api/`; prompt secrets (`ghp_…`, Bearer, `password=…`) absent from response, `workforce_settings` dump, audit and snapshot; snapshot queue preview redacted.
5. **Pairing-claim rate limit**: 1 claim/window → second phone claim 429 `rate_limited`, bucket `pairing`, limit 1.

### 3.2 Live Chromium E2E (opt-in, 390×844)

```bash
SHALL_V7_MOBILE_E2E=1 \
SHALL_V7_MOBILE_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V7_MOBILE_E2E_EVIDENCE=reports/evidence/v7-mobile-transport-live-e2e.json \
node --test --test-reporter=spec apps/local-runtime/test/v7-mobile-transport-live-e2e.test.js
# tests 1 · pass 1 · fail 0 · ok:true
```

Real temp runtime (in-memory SQLite × 67 migrations, fresh dataDir, dynamic loopback port, `autoStartScheduler:false`), loopback IdP owner sign-in via an authenticated `APIRequestContext` (owner only), separate phone `BrowserContext` 390×844 `isMobile/hasTouch/deviceScaleFactor:2` with **no owner cookie**, real `/remote/` page.

Exercised end-to-end: phone page public load → manual code + pairing id → claim (awaiting screen, no credential in storage) → owner fetch of claimed detail → real owner confirm (no credential in desktop response, `mobileClaim:true`) → phone auto-pickup → paired view shows scopes (`view`,`submit_prompts`,`approve_scoped`,`emergency_stop`), 1 queued prompt and 1 active Goal with progress bar, snapshot rev 1, `serviceWorker:true`, `localStorage.length===0`, credential only in `sessionStorage`, no credential in URL, horizontal overflow 0 → prompt submitted via UI → `pending_host_receipt` (no executed label) → owner receipt ack → UI polls to `Executed — host receipt` with receipt text → offline (`setOffline(true)`): Offline banner, prompt shows `pending_offline` "Queued on this device — not sent" and not executed → back online: flush with the same commandId (one message, no duplicate) → `pending_host_receipt` → owner ack → `executed` → Refresh (`Synced … seq 1 · replayed 1`) → emergency stop account scope via UI + confirm dialog → executes with existing host receipt (`pause_all_authorized_jobs`, honesty statement shown) → travel readiness shows "Remote wake: not supported / Offline emergency-stop delivery: not guaranteed / Off-LAN: not verified" → owner revoke credential closes connection → phone shows **revoked** screen and `sessionStorage` credential is cleared; only expected error is the one 403 poll that drives the revoked screen; no page errors, no unexpected console errors, no unexpected HTTP errors, no owner API errors.

Evidence: `reports/evidence/v7-mobile-transport-live-e2e.json` — `ok:true`, `checks` (ownerSignIn, pairScreen 390×844 overflowX 0, claim, confirm, paired, promptReceipt, offline, offlineFlush, refresh, emergencyStop, travelReadiness, revoked), no raw credential/claim token/manual code stored. 8 screenshots (`reports/screenshots/v7-mobile-transport-01-pair.png` … `-08-revoked.png`).

### 3.3 Regression suites run

```bash
node --test apps/local-runtime/test/v7-mobile-transport.test.js \
  apps/local-runtime/test/v7-remote-wiring.test.js \
  apps/local-runtime/test/v7-remote-ui.test.js
# tests 19 · pass 19 · fail 0
```

Full suite: see §6 (filled from the actual run).

---

## 4. Honest limits / what is NOT verified

- **Same-origin loopback/LAN HTTP only** — no TLS, no relay, no push provider, no Tailscale/WireGuard, no public internet exposure, no off-LAN test. The existing host allowlist still applies: a LAN phone needs `SHALL_ALLOWED_HOSTS` (host/origin/cross-site fences unchanged). Treat this as a local network fixture.
- **PWA install over plain-HTTP LAN is expected to be unavailable** — service workers/install prompts require a secure context; the live E2E's `serviceWorker:true` is on `127.0.0.1` (loopback is a secure context). A real phone on `http://192.168.x.x` needs HTTPS (not provided) for the SW/PWA install; the page itself still works over HTTP.
- **No physical phone / iOS Safari / Android Chrome / WKWebView / screen-reader / RTL test** — headless Chromium 390×844 viewport emulation only. No real-device screenshots.
- **Credential storage is sessionStorage only** — no OS keychain / WebCrypto-bound storage. Closing the tab/PWA process loses the credential (re-pair); no claim of secure storage at rest on the phone. Not in localStorage/URL.
- **One-time credential delivery is memory-only** — host restart between desktop confirm and phone pickup → `pairing_delivery_lost`; the owner revokes and pairs again. Awaiting claim sessions do survive a restart (tested).
- **Pairing identity is challenge possession** (`pairing:<id>`), not OIDC/passkey mobile IdP; a custom `v7RemoteVerifyIdentity` seam would override the default mobile branch (fail-closed if it rejects). Strong confirmation for high-impact approvals is owner-issued only (desktop ticket); the phone cannot mint one, so high-impact approvals are refused by the core.
- **No host execution of prompts/approvals from the phone** — `submit_prompt` / `approve_scoped` are only accepted as pending commands; the owner must ack them with a receipt. Only `emergency_stop` reaches the existing emergencyControl bridge (same w230 mapping).
- **No SSE/WebSocket/push** — a phone sees new host events only on `/sync` (page load, visibility change, reconnect, Refresh); command receipts update within ~4 s via the read-only `GET /commands` poll. No background delivery.
- **Owner Settings UI copy is not updated** — `v3-client.js` is out of scope, so its Remote Control card still says "not_wired_in_this_slice" / "No mobile network transport" (the legacy `runtime.status().transport.*` fields are kept verbatim because the w230 unit test pins them; the v233 live E2E also asserts them). New truth is exposed at `GET /api/v1/remote-mobile/status` and an additive `runtime.status().mobileTransport` block. Follow-up: update the card copy and add a `/remote/` link (small v3-client change).
- **Claim-session durable state is a small sidecar row** (`v7.remoteMobile.state.v1`) — a second process/multi-runtime writer is not supported (same single-process assumption as w230). Expired claim sessions are pruned lazily on claim/status; collected tombstones remain until expiry.
- **Rate-limit clientKey is the socket address** (`ip:<remoteAddress>`; `app.request()` tests use `ip:loopback`); every loopback request shares one bucket. No distributed limiter. Manual-attempt lock only applies when the pairing id hint is sent (page sends it; UI optional field).
- **Journal growth** — every `/sync` (reconnect + events ack) and `/snapshot?refresh=1` is journaled by w230's runtime; the 5000-entry cap still applies. The page only syncs on load/reconnect/manual refresh and never polls `/sync`; `GET /commands` polling is read-only.
- **Snapshot audience** — view-scoped devices see the host-wide safe snapshot (including paired-device ids from the existing safe snapshot and queue/Goals previews). No per-principal filtering (same as w230's design). Snapshot only refreshes on explicit pull, so queue/Goals can be stale until Refresh.
- **No QR renderer** was added — the page accepts pasted QR payload text or the manual code; the w233 desktop UI already shows the copyable payload text.
- **No request logging / notifications were added** — nothing to redact beyond the pure core's redaction; `redactPushNotification` is not used because no push provider exists.

---

## 5. How to try it locally

```bash
# from the worktree root
node apps/local-runtime/src/server.js   # or npm run dev
# open the existing owner UI → Settings → Remote Control → Add device (choose scopes)
# on a phone-sized browser at the same origin: http://<host>:<port>/remote/
#   paste the manual code (+ pairing id) and claim; back on the desktop press Confirm
# the phone receives the credential once and enters the paired screen
```

Fixture + live runs as in §3. The full suite run may rewrite the timestamp-only `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; restore it with `git checkout -- reports/evidence/v64-app-bundle-updater-2026-12-22.json` if the diff shows only a timestamp change.

---

## 6. Full-suite evidence

```bash
npm test   # from the worktree root, Node v24.15.0
# FULL_SUITE_EXIT=0
# 26 workspace summaries aggregated: tests 2408 · pass 2365 · fail 0 · skipped 43 · cancelled 0
# includes the 5 new fixture tests (pass) and the new opt-in live E2E as skipped by default.
```

The full run rewrote the timestamp-only `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --` so the commit contains only the scope files listed in §1.

Live E2E rerun after the final backend/page tweaks: `tests 1 · pass 1 · fail 0` (~14.6 s), evidence `ok:true`, 8 screenshots regenerated.

Known baseline/regression notes:
- The w230 unit tests that pin `runtime.status().transport.mobileNetworkTransport === 'not_wired_in_this_slice'` and `travelReadiness.honesty.transport === 'owner_managed_desktop_api_only'` still pass because those legacy fields were left verbatim; the new truth is additive (`runtime.status().mobileTransport`, `/api/v1/remote-mobile/status`).
- The w233 owner UI VM tests (6) and the w230 remote-wiring tests (8) still pass unchanged.
- The w233 owner-UI live E2E was re-run after the change with its outputs redirected to `/tmp` (so its repo screenshots/evidence were not overwritten): `tests 1 · pass 1 · fail 0` (~7.4 s) — its legacy `transport.mobileNetworkTransport === 'not_wired_in_this_slice'` assertion and the whole owner Remote Control flow still pass alongside the new additive `mobileTransport` block.
- No existing test was edited or skipped; only the new opt-in E2E is skipped by default (`SHALL_V7_MOBILE_E2E=1` enables it).

---

## 7. Follow-ups

- Update the w233 Settings Remote Control card copy + add a link to `/remote/` using `runtime.status().mobileTransport`.
- TLS/LAN reverse proxy & real phone/off-LAN/Tailscale/WireGuard qualification; HTTPS for LAN PWA install.
- OS secure credential storage + optional persistent pairing, and a restart-safe (but never raw-at-rest) one-time delivery design.
- Mobile IdP/passkey identity and an owner-approved high-impact confirmation handoff; SSE/WebSocket + push provider; server-throttled snapshot refresh and per-audience view filtering.
