# V7 D3 — owner-managed remote-control runtime wiring (desktop API + durable state)

**Status:** BUILT · FIXTURE_TESTED — real `createApp` routes over the existing auth gate
and SQLite store; pure `MobileRemoteClient` fixture for the phone side.
**Branch:** `swarm/v7-remote-wiring` · **Base:** `46332c9` · **Timeline:** `tree-5b69afa374319480` · task `d3-mobile-travel`
**Brief:** wire `packages/shall-remote/src/remoteControl.js` (V7 D3 pure core, w218) into the real
owner-authenticated runtime without changing that module.

## 1. Scope (exact files)

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | owner-auth gate branch for `/api/v1/remote-control/*`; construct `v7RemoteRuntime`; 22 owner routes; `createApp` seams `v7RemoteConfig`, `v7RemoteVerifyIdentity`, `v7RemoteVerifyStrongConfirmation`, `v7RemoteSafeSnapshot`, `v7RemoteDispatchEmergencyStops`; return `v7RemoteRuntime` |
| `apps/local-runtime/src/v7RemoteRuntime.js` | NEW — durable journal/replay adapter around the unchanged pure core, verification ports, confirmation tickets, host emergency dispatch, safe travel snapshot |
| `apps/local-runtime/test/v7-remote-wiring.test.js` | NEW — 8 tests (temp SQLite × 67 migrations, loopback IdP, temp dataDir, restart replay, cross-account, dedupe/replay, revoke, emergency scope, redaction, travel honesty) |
| `docs/implementation/workstreams/v7-remote-wiring.md` | this handoff |

No migrations, no v3-client/style change, no modification to `remoteControl.js`, its index, the
relay (`apps/remote-relay`), the device service, or `packages/shall-remote/src/index.js`.

## 2. What is wired

### 2.1 Durable state without changing the pure core

`remoteControl.js` is explicitly an in-memory state machine with no export/import API. The runtime
adapter makes it durable through the existing `workforce_settings` KV seam (NO new migration):

- **`v7.remoteControl.state.v1`** — one JSON row: `schema`, `version`, `hostId`, `createdAt`,
  `updatedAt`, `journal[]`, `verdicts[]`.
- Every state-changing call to `RemoteControlService` is appended to `journal` as
  `{ n, method, at, args, ok, errorCode?, meta? }` and persisted with a synchronous SQLite
  upsert. Read-only calls are not journaled.
- The service's `idFactory` and `randomBytes` are deterministic HMAC-SHA256 derivations of a
  per-profile **32-byte replay seed** stored in a `0600` local file under the profile dataDir
  (`v7-remote-control.replay-seed`, never in `workforce_settings`, logs, API responses or audit).
  On boot the same journal replayed through a fresh `RemoteControlService` reproduces the exact
  in-memory state: pending/confirmed/expired pairing challenges, credentials (same id, same
  hashed secret), device list, connections, event sequence/buffer, snapshot revision, commands,
  audit, rate-limit windows.
- **Raw secrets never enter the journal.** QR payloads / manual codes are re-derived during
  replay by matching their journaled SHA-256 hashes against regenerated challenge values;
  `connect` records a credential reference (not the secret); strong-confirmation proofs are
  replaced with `[redacted-proof]` and the verifier verdict is replayed from `verdicts[]`.
  Command payloads / events / labels / receipts are stored through `redactSecretsDeep`; device
  `name`/`model` are redacted exactly as the pure module's `normalizeDevice` does (keeping
  `publicKey` byte-identical so the device fingerprint replays).
- A durable per-device fingerprint map (`meta` on journal entries + in-memory map) preserves
  per-device `clientCommandId` dedupe and conflict semantics after replay (the replayed payload
  is redacted, so its pure-core fingerprint could otherwise differ from a raw resubmission).
- Corrupt/unreadable state, a missing seed while replay is needed, or a replay drift sets a
  fail-closed 503 (`remote_state_unreadable` / `remote_replay_seed_missing` /
  `remote_replay_failed`) instead of resetting state.
- Journal capacity is `5000` entries by default; at the cap further mutations fail closed with
  `remote_journal_full` (503). This is the honest scaling limit of replay-based persistence.

### 2.2 Owner-authenticated desktop routes (`/api/v1/remote-control`)

All routes sit behind the existing central auth gate. A new explicit branch grants only the DB
instance owner (`authIsInstanceOwner`): signed-out → **401 `auth/not-signed-in`**, another
signed-in account → **403 `authz/forbidden`**. Every response is `cache-control: no-store`.
Legacy auth-unconfigured local mode keeps the single-owner contract.

| Method + path | Purpose |
|---|---|
| `GET /status` | host id, counts, journal/persistence info, transport honesty, scope + command facts |
| `GET /scopes` | four grantable scopes, full_admin never grantable, emergency mapping |
| `POST /pairings` | `beginPairing` (body: `scopes`, `label`); returns one-time QR payload + manual code + expiry |
| `GET /pairings` | pending/claimed challenges for this owner (`listPendingPairings`) — sanitised views only |
| `GET /pairings/:pairingId` | sanitised pairing view (owner actor only), triggers expiry sweep |
| `POST /pairings/:pairingId/cancel` | cancel |
| `POST /pairings/:pairingId/claim` | owner-bridged mobile claim: body `qrPayload` **or** `manualCode` + `device`; identity = `{bridge:'desktop-owner-session', accountId}` derived server-side from the session, never from the body |
| `POST /pairings/:pairingId/confirm` | desktop confirm (echo `deviceFingerprint`, `identitySubject`; optional shrink-only `scopes`, `approvalScopeIds`, `label`); raw credential shown once, `fullAdminGranted:false` |
| `GET /devices`, `GET /devices/:deviceId` | paired-device views (`includeRevoked=0` to filter); never credential/hash |
| `POST /devices/:deviceId/revoke` | revoke device (all its credentials + closes open connections) |
| `GET /credentials/:credentialId` | credential view |
| `POST /credentials/:credentialId/revoke` | revoke now, returns `connectionsClosed[]` |
| `GET /commands?deviceId=&limit=` | host-side command list (payload already secret-redacted) |
| `POST /commands/:clientCommandId/ack` | host receipt: `acknowledgeCommand({deviceId, outcome, receipt, detail})`; executed requires non-empty receipt |
| `POST /strong-confirmations` | owner-session strong-confirmation ticket (`{method, credentialId}`) |
| `GET /audit?limit=` | redacted audit log |
| `POST /events` | sequenced host event (`publishEvent`, payload secret-redacted) |
| `POST /snapshot/refresh` | `setSnapshot(safeSnapshot)` → revision bump |
| `POST /sweep` | expiry sweep |
| `GET /travel-readiness` | `evaluateTravelReadiness(safeSnapshot())` report + honesty block |

### 2.3 Scopes and credentials (pure-core rules preserved)

- Four independent scopes remain exact: `view`, `submit_prompts`, `approve_scoped`,
  `emergency_stop`; no implicit inheritance, no `full_admin`, no mapping to legacy
  `viewer/operator/reviewer/owner` profiles.
- Pairing challenge single-use + short-lived (default 5 min; configurable 30 s–15 min), manual
  brute-force lock, scope-shrink-only confirmation, credential TTL default 30 days.
- Per-device `clientCommandId` dedupe: same id+payload → `duplicate:true` existing record; changed
  payload → `client_command_id_conflict`; another device may reuse the id. Dedupe checked before
  the rate limiter.
- Rate limits from the pure core (pairing claims per clientKey; commands/approvals per device;
  `rate_limited` → HTTP **429** with `details.retryAfterMs` + `Retry-After`). Emergency stop is
  exempt from the ordinary command/approval limiters by design.

### 2.4 Commands, receipts and no silent execution

- A new command is `status:'pending'`, `executed:false`. Only `acknowledgeCommand` with a
  non-empty host `receipt` can make it `executed`; a disconnected pending command reads
  `not_confirmed` (never executed). Reconnect replay is ascending/contiguous with gap → snapshot
  resync and an always-refreshed snapshot.
- `submit_prompt` and `approve_scoped` commands are only accepted (+ validated/scoped) and stay
  **pending**; this slice does NOT execute them (no prompt, approval, provider or external write
  is performed from a submitted command). An owner may settle them explicitly through the ack
  route with a receipt.
- `approve_scoped` high-impact approvals require `confirmation` and a fresh, single-use owner
  ticket from `POST /strong-confirmations`; the raw proof is never stored on the command, in the
  audit or in state. The ticket stands in for a real passkey/re-auth proof — no WebAuthn/OIDC is
  claimed. Missing/forged/reused/expired/wrong-credential tickets fail closed.
- **Emergency stop is the one command with a host execution bridge.** After the pure core accepts
  an `emergency_stop` command (credential must hold `emergency_stop`), the adapter maps the
  mobile scope to an existing `EmergencyControlService` control and runs it through the existing
  DB-derived authorization core:

  | mobile scope | existing control |
  |---|---|
  | `task` | `stop_current_task` |
  | `project` | `stop_all_managed_execution` |
  | `workspace` | `pause_workspace` |
  | `account` | `pause_all_authorized_jobs` |

  The adapter mints a 30 s, never-exposed first-party session for the paired desktop owner,
  resolves a DB-derived context and calls `emergencyControl.requestStop(...)` (which writes the
  stop row + freeze scope **before** any effect inside one transaction), then revokes the session
  in `finally`. Success publishes the host receipt (`stopId`, control, status, scope,
  `persistedBeforeSignals:true`, `noProcessKill:true`) via `acknowledgeCommand`; insufficient
  owner authorization → command settled `rejected` with no stop row. No process kill exists in
  this code path beyond the existing emergency service's own controls.
- Travel readiness consumes a **safe snapshot only**: `runtime:{running,healthy,observedAt}` from
  the live runtime + active `pairedDevices` (`deviceId,state,scopes,lastSeenAt`). Unknown power /
  sleep / connectivity / keep-awake stay missing → `Untested`. The report always carries
  `remoteWakeSupported:false`, `offlineEmergencyStopGuaranteed:false`, the limitations list and
  `desktopHostIsExecutionAuthority:true`; no real off-LAN test is claimed.

## 3. Deliberately NOT wired (honest limits)

- **No mobile network transport, relay, WebSocket/SSE, push provider, PWA/phone UI or QR
  renderer.** The phone side in tests is the pure `MobileRemoteClient` fixture operating on the
  in-process journaled service — it never uses the owner cookie.
- **The existing `shall_remote_session` channel was not reused.** `verifyRemoteSession` is a
  different permission model (`viewer/operator/reviewer/owner`, up to `owner`); mapping it onto
  the four D3 scopes would risk granting broader rights, so it is intentionally separate and
  untouched. The paired `remoteControl` credential is **not** accepted as an owner session cookie
  or bearer token (tested: 401 both ways).
- **No real identity/strong-confirmation crypto.** Default `verifyIdentity` is the
  owner-authenticated desktop session bridge (`{bridge:'desktop-owner-session', accountId}`
  must match the live session principal; auth-configured mode requires `ctx.session`; unconfigured
  legacy mode is the explicit `legacy-owner` context, mirroring the existing emergency routes).
  Missing/mismatched context fails closed. Custom injected verifiers can reject too. The
  strong-confirmation ticket is an owner-authenticated POST, not a passkey.
- **No real off-LAN/Tailscale/WireGuard/TURN setup or test; no real phone; no encryption
  transport.** Travel readiness reports what the safe snapshot knows and otherwise says Untested.
- **No real execution of submitted external writes**: no prompt creation, approval decision,
  provider call, send, deploy or money movement from a mobile command. Only the emergency stop
  bridge above calls an existing host service.
- **Persistence is replay-based**: the journal grows with state-changing calls and is capped at
  5000 entries (503 `remote_journal_full`); there is no snapshot-compaction API in the unmodified
  pure module. One live runtime process owns the state row (no multi-process lock). The 0600
  replay seed is local key material: losing it while state has journal entries fails closed
  (`remote_replay_seed_missing`) rather than silently losing paired devices.
- Reads that internally sweep expired challenges (e.g. `getPairing`) are not journaled; expiry
  status is recomputed lazily after a restart and the historical `expiredAt` may differ.

## 4. Verification

```bash
node --test apps/local-runtime/test/v7-remote-wiring.test.js
# tests 8 · pass 8 · fail 0
```

The 8 tests cover (all through real `createApp`, real auth gate, temp SQLite through 67
migrations, temp dataDir, loopback IdP for auth cases):

1. Pairing lifecycle over HTTP: ephemeral QR+manual, single-use, hashed state, manual attempt
   lock, cancel, expiry, scope shrink, approval-scope requirements, full_admin refusal, device
   list sanitisation, 0600 seed file, redacted audit.
2. Loopback-IdP auth: 401 signed-out, 403 other account, owner allowed, pairing/claim/confirm via
   owner session identity, device credential is not a session cookie / bearer token, cross-account
   revoke fails and leaves the owner device active.
3. Restart persistence: close + re-open same DB/dataDir → devices, commands, event sequence
   continue, credential re-authenticates, dedupe/conflict survive, pending→executed only via host
   receipt, `receipt_required`, per-device dedupe, command rate limit (2/window) with emergency
   exemption.
4. Replay/reconnect: ascending contiguous replay, monotonic ack, retention gap → snapshot resync,
   revoke while connected closes the connection immediately and blocks getSnapshot/reconnect/new
   attach, idempotent + device-wide revoke.
5. Four scopes distinct; submit-only gets no view data; per-device dedupe allowed across devices;
   approve_scoped approval-scope binding; strong-confirmation required/invalid/stale/reused/
   wrong-credential; proof never stored; Full Admin never inherited.
6. Emergency stop mapped to existing `emergencyControl` for all 4 scope types; stop + freeze rows
   persist; receipt is the only executed basis; missing emergency scope denied with no stop row;
   owner-unauthorized cross-account scope → rejected with no stop row; further executed-ack cannot
   resurrect it.
7. Redaction: secret-shaped label/device/payload/event/receipt never in responses, audit, command
   list or any `workforce_settings` row; raw credential/manual code/QR token/confirmation proof
   never in state. Injected negative `verifyIdentity` → 401, challenge still claimable; negative
   `verifyStrongConfirmation` → `strong_confirmation_invalid`.
8. Travel readiness: safe snapshot → `Untested` overall (connectivity never Ready without an
   external test); guarantees always false for remote wake/offline stop; injected complete
   snapshot reaches `Ready` only via the pure evaluator while guarantees stay honest.

Related existing suites re-run after the change: `app.test.js`, `v7-runtime-wiring.test.js`,
`v7-orchestration-wiring.test.js`, `v64-emergency-api.test.js` — 43/43 pass.

**Full suite:** `npm test` → `FULL_SUITE_EXIT=0`; aggregated across the 26 workspace suites: tests **2352** · pass **2314** · fail **0** · skipped **38** · cancelled **0**. The full run has a timestamp side effect on `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --` so the commit contains only the four scope files.

## 5. Wiring notes for follow-up (mobile transport / relay)

If the Lead later mounts a paired-phone transport, it must call the **same journaled
`v7RemoteRuntime.service`** (never a second `RemoteControlService` instance), authenticate the
device credential from a bearer/secure-storage channel — NOT `shall_web_session` — and enforce
the pure core's scope checks. The handshake today (`claimPairing` route) is owner-bridged because
no mobile IdP exists; a real relay should verify the mobile identity in its own authenticated
callback and then call `claimPairing` with the verified identity (and a trustworthy clientKey).
All state changes must stay on the runtime facade so the journal/replay stays consistent.
