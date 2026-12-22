# V7 D3 — Free mobile remote control: pure deterministic core + Travel Mode readiness

**Status:** BUILT · FIXTURE_TESTED — in-memory pure module with deterministic clock/id/byte tests. **No app.js, relay route, relay server, DB migration, scheduler, push provider, `index.js` re-export or UI wiring** (Lead follow-up wiring required; see §8).
**Branch:** `swarm/v7-mobile-replay` · **Base:** `4d4ecc7` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0
**Timeline:** `tree-5b69afa374319480` · task `d3-mobile-travel`
**Brief:** V7.0 D3 “Free mobile remote control” (master prompt §D3, lines 154–161).

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `packages/shall-remote/src/remoteControl.js` | NEW — pure deterministic V7 D3 mobile remote-control core + D3 Travel Mode readiness evaluator |
| `packages/shall-remote/test/remoteControl.test.js` | NEW — 26 fake-clock tests covering pairing, scopes, revocation, dedupe, replay/gaps, offline honesty, emergency stop, approvals, redaction and travel readiness |
| `docs/implementation/workstreams/v7-mobile-replay.md` | This handoff |

No shared files were changed. `packages/shall-remote/src/index.js` (the existing signature/session auth), `app.js`, migrations, the relay (`packages/remote-relay`), scheduler/outbox, `packages/shall-product/src/travelMode.js`, and the w215/w216/w217 workstreams are untouched.

> **Note:** Until the Lead adds a re-export, import directly:
> `import { RemoteControlService, MobileRemoteClient, evaluateTravelReadiness } from '@shall/shall-remote/src/remoteControl.js';`
> The existing `packages/shall-remote/src/index.js` keeps working unchanged; this module does not alter its permission profiles (`viewer/operator/reviewer/owner`) or session cookies. The D3 scopes below are the new, narrower mobile-control vocabulary.

---

## 2. What is implemented (D3 mapping)

### 2.1 Pairing — short-lived, single-use, two proofs, no permanent secret in QR

`beginPairing({ desktopUserId, desktopActorId, scopes?, label? })`

- Creates a challenge valid for `pairingTtlMs` (default **5 min**, configurable 30 s–15 min).
- Returns a QR payload `shall-remote://pair?host=<hostId>&pairing=<pairingId>&token=<ephemeralToken>` and an **accessible manual fallback** (`XXXX-XXXX`, 32-character unambiguous alphabet, same expiry).
- QR contains only the **short-lived, single-use challenge token** and non-secret host/pairing identifiers. It never contains a device credential, identity token, manual code or Full Admin capability (`ephemeral.containsPermanentSecret = false`).
- Only SHA-256 hashes of the QR token, manual code and device credential are kept in service state. Raw values are returned once at creation/confirmation and never appear in pairing views, device lists, events, audit or stats.
- `claimPairing({ qrPayload | manualCode, identity, device, clientKey, pairingId? })` requires exactly one proof. A challenge can be claimed once (QR or manual); a used/expired/cancelled/locked challenge fails closed with a specific `RemoteControlError.code`.
- Manual codes are case/dash/space-insensitive input. Wrong manual codes are rate-limited per `clientKey`; if the caller also supplies the `pairingId` hint, per-challenge `manualMaxAttempts` (default 5) locks the challenge.
- `verifyIdentity` is an injected port: `({ identity, pairingId, hostId, clientKey }) => ({ verified: true, subject, provider? })`. Missing verifier → `identity_verifier_missing`; not verified → `identity_unverified` (challenge remains claimable).
- `device` requires `name` + `platform` (optional `appVersion`, `model`, `publicKey`). A deterministic SHA-256 `deviceFingerprint` binds the claimed details.

`confirmPairing({ pairingId, desktopActorId, deviceFingerprint, identitySubject, scopes?, approvalScopeIds?, label? })`

- Only the desktop actor who created the challenge can confirm (`desktop_actor_mismatch`).
- Must echo the claimed `identitySubject` and `deviceFingerprint` (`identity_mismatch`, `device_mismatch`).
- Scopes may only **shrink** from the request (`scope_not_requested`); `full_admin` is never grantable (`scope_not_grantable`). The credential's scope list is the only authority for later requests.
- `approve_scoped` requires explicit `approvalScopeIds` (`approval_scope_required`); `approvalScopeIds` without that scope are rejected (`approval_scope_without_permission`).
- Issued credential: `{ credentialId, deviceId, credential, scopes, approvalScopeIds, device, identity, deviceFingerprint, issuedAt, expiresAt, fullAdminGranted: false, credentialShownOnce: true }`. Credential TTL default 30 days (configurable 1 min–90 days); only its hash is stored.
- `cancelPairing`, `getPairing` (sanitised), `listPendingPairings`, `sweepExpired` support the desktop UI.

### 2.2 Four distinct scopes — no implicit inheritance

| Scope token | Allows | Does NOT allow |
|---|---|---|
| `view` | `getSnapshot`, `reconnect` event replay, `acknowledgeEvents` | submit, approve, stop |
| `submit_prompts` | `submit_prompt` command only | view, approve, stop |
| `approve_scoped` | `approve_scoped` only inside the credential's `approvalScopeIds` | view, submit, stop |
| `emergency_stop` | `emergency_stop` only (for task/project/workspace/account) | view, submit, approve |

- `REMOTE_SCOPE_LIST` contains exactly these four; `FULL_ADMIN_SCOPE = 'full_admin'` is exported only so callers/tests can assert it is never included. `beginPairing([`full_admin`])` throws `scope_not_grantable`.
- A credential lacking `view` can still connect and submit its own scoped commands. `reconnect` succeeds for it but returns `viewAvailable: false`, no events and no snapshot (no data leak).
- Denied actions throw `scope_denied` with `{ requiredScope, grantedScopes }` and record nothing.
- A device credential is device-bound. Scopes are immutable after issue; to change them, revoke and pair again.

### 2.3 Credential lifecycle, revoke-now, paired-device view

- `connect({ credential })` → `{ connectionId, deviceId, scopes, approvalScopeIds, state, connectedAt, credentialExpiresAt }`. Only an active, unexpired credential authenticates.
- `listDevices({ includeRevoked? })` / `getCredentialView(credentialId)` show: device details, identity, label, scopes, approval scopes, pairedAt/issuedAt, expiresAt, **lastSeenAt**, state (`active | revoked | expired`), revokedAt/by/reason, `fullAdminGranted: false`. Never the raw credential or hash.
- `revokeCredential({ credentialId, by?, reason? })` and `revokeDevice({ deviceId, by?, reason? })`:
  - set `revokedAt` immediately and close **every open connection** (`state: 'disconnected'`, `reason: 'credential_revoked'`);
  - every subsequent `getSnapshot`, command, `reconnect` or new `connect` on that credential fails with `credential_revoked`;
  - repeated revoke is idempotent (`alreadyRevoked: true`).
- Credential expiry is enforced lazily on every use (`credential_expired`).
- `disconnect(connectionId, reason)` models a network drop while the credential stays valid; `getConnection` exposes `state/connected/reason/lastSeenAt/lastAckSeq`.

### 2.4 Sequenced events, replay, gaps and stale views

- Host: `publishEvent({ type, payload })` appends `{ seq (monotonic from 1), type, payload (secret-redacted), publishedAt }` to a bounded buffer (`eventBufferSize`, default 500). `setSnapshot(data)` replaces the redacted view snapshot and bumps `revision`.
- `reconnect({ connectionId, lastAckSeq? })`:
  - revalidates the credential (revoked/expired fail) and reopens a disconnected connection;
  - requires `lastAckSeq ≤ latestSeq` (`sequence_invalid`);
  - returns `replayed` events with `seq > lastAckSeq` in **strict ascending, contiguous order**, `fromSeq`, `toSeq`, `latestSeq`, `replayedCount`;
  - **always** refreshes the view: returns `snapshot` (`{ sequence: latestSeq, revision, generatedAt, refreshedAt, data, stale: false }`) and `viewRefreshed: true` (when `view` is granted);
  - **gap detection:** if the next expected sequence is no longer retained (buffer overflow) or the slice is not contiguous, `gap: true`, `resyncRequired: true`, `replayed: []`, and the current snapshot is supplied. Missed events are never silently skipped.
- `acknowledgeEvents({ connectionId, seq })` advances a monotonic per-connection ack (`advanced: false` on a lower value) and reports `remaining`.
- `getSnapshot({ connectionId })` returns the same fresh snapshot shape; requires `view`.

### 2.5 Commands, client-generated IDs, dedupe, rate limits

`COMMAND_KINDS`: `submit_prompt`, `approve_scoped`, `emergency_stop` → required scopes in `COMMAND_SCOPE`.

`submitCommand({ connectionId, clientCommandId, kind, payload, confirmation? })`

- `clientCommandId` must match `[A-Za-z0-9][A-Za-z0-9._:-]*`, length ≤ 160 (`command_id_invalid`).
- Dedupe key is **per device** `(deviceId, clientCommandId)`:
  - same id + same kind/payload → the existing record is returned with `duplicate: true`, no second record/action;
  - same id + different kind or payload → `client_command_id_conflict`;
  - a different device may use the same client id independently.
  - Dedupe is checked before the rate limiter, so a retry of an accepted command is never blocked by the limit.
- Rate limits (sliding window, injected clock): pairing claims per `clientKey` (default 20 / 10 min); commands per device (60 / 60 s); approvals per device (10 / 60 s). `rate_limited` details include `{ bucket, limit, windowMs, retryAfterMs }`. **Emergency stop is exempt from the ordinary command limiter** and approval limits by design.
- Payload validation by kind:
  - `submit_prompt`: non-empty `payload.prompt` ≤ 20 000 chars (`invalid_prompt`, `prompt_too_long`).
  - `approve_scoped`: non-empty `approvalId` (`approval_invalid`), `scopeId` must be in the credential's `approvalScopeIds` (`approval_out_of_scope`).
  - `emergency_stop`: `scope.type ∈ {task, project, workspace, account}`; an `id` is required for task/project/workspace and normalised to `null` for account (`emergency_scope_invalid`).
- Stored payloads are secret-redacted. The record's `payloadFingerprint` is a SHA-256 of the original payload used only for conflict detection.
- **Acceptance is not execution.** A new command is `status: 'pending'`, `executed: false`. Only `acknowledgeCommand` can move it to `executed`, and the `executed` outcome requires a non-empty `receipt` (`receipt_required`). Other outcomes: `failed | rejected | cancelled`. Repeating the same outcome is idempotent; changing a settled outcome is `command_already_settled`.
- `acknowledgeCommand({ deviceId, clientCommandId, outcome?, receipt?, detail? })` is the host-side execution path. It publishes a `command.settled` event (payload `{ deviceId, clientCommandId, outcome, executed, receipt }`) so reconnecting clients learn the result by replay.
- `getCommandView({ connectionId, clientCommandId })` is the client-facing status:

| Host record | Connected | Disconnected |
|---|---|---|
| `pending` | `displayStatus: 'pending_host_receipt'`, `executed: false` | `displayStatus: 'not_confirmed'`, `executed: false` |
| `executed` + receipt | `executed: true` | `executed: true` (host-confirmed receipt survives disconnect) |
| never received | `displayStatus: 'not_sent'` | `displayStatus: 'not_sent'`, `executed: false` |

  `executed` is derived only from `status === 'executed' && receipt !== null`. An unconfirmed command on a dropped connection is never displayed as executed.

### 2.6 High-impact approvals — scoped + fresh stronger confirmation

- `approve_scoped` always requires `payload.approvalId` and a granted `payload.scopeId`.
- High-impact when `payload.highImpact === true`, `risk`/`riskLevel ∈ {high, critical}`, or `actionKind ∈ HIGH_IMPACT_ACTION_KINDS` (`deploy_production`, `publish`, `send_external`, `delete_project`, `spend_money`, `change_permissions`, `rotate_credentials`).
- High-impact approvals require `confirmation = { method, proof, confirmedAt }` where `method ∈ STRONG_CONFIRMATION_METHODS` (`passkey | reauthentication | typed_phrase | biometric`), `confirmedAt` is within `strongConfirmationMaxAgeMs` (default 2 min) and not in the future beyond `futureSkewMs`.
- `verifyStrongConfirmation` is an injected port: `({ confirmation: { method, proof, confirmedAt }, deviceId, credentialId, payload }) => boolean | { verified: true }`. Missing port or a negative verdict fails closed (`strong_confirmation_verifier_missing`, `strong_confirmation_invalid`, `strong_confirmation_required`, `strong_confirmation_stale`).
- Only `{ method, confirmedAt, verified: true }` is stored on the command; the raw `proof` is never stored, returned or audited. Low-impact approvals do not call the port and store `confirmation: null`.

### 2.7 Emergency stop — scope, honesty, never shown executed without host receipt

- Any of the four request scopes is accepted with an `emergency_stop` credential: `{ scope: { type: 'task' | 'project' | 'workspace', id } }` or `{ scope: { type: 'account' } }`.
- Response record always carries:
  ```
  emergency: {
    scope, receivedByHost: true, pendingHostReceipt: true, executed: false,
    remoteWakeSupported: false, offlineEmergencyStopGuaranteed: false,
    statement: EMERGENCY_STOP_HONESTY.statement
  }
  ```
  The statement says the stop requires a reachable, awake desktop host; a sleeping, powered-off, fully quit or offline host cannot receive it; remote wake is not supported and offline delivery is not guaranteed; treat it as not delivered until the host confirms execution. `acknowledgeCommand(..., outcome:'executed', receipt)` flips `executed: true` / `pendingHostReceipt: false` only with a receipt.
- Duplicate client IDs dedupe exactly like other commands; `client_command_id_conflict` protects against changed payloads.
- Offline mobile queue returns `{ queuedOffline: true, delivered: false, executed: false, emergency: { receivedByHost: false, queuedOnDevice: true, pendingHostReceipt: false, executed: false, remoteWakeSupported: false, offlineEmergencyStopGuaranteed: false, statement: 'Queued on this device only. …' } }`.

### 2.8 Mobile client helper — outbox, reconnect flush, replay application

`MobileRemoteClient({ service, now?, idFactory? })` is a thin deterministic coordinator (in `remoteControl.js`) for the phone-side flows the w215 app will drive:

- `attach(credential)` → `connect`, loads a fresh snapshot when `view` is granted and acks up to its sequence; resets local state.
- `suspend(reason)` → disconnects the server connection and marks views stale; `online: false`.
- `submit({ clientCommandId, kind, payload, confirmation })`:
  - online → host `submitCommand`; not executed;
  - offline → local outbox entry `status: 'pending_offline'`; `queuedOffline: true`, `delivered: false`, `executed: false`; nothing reaches the host; duplicate local id is idempotent;
  - a command ID reused with a different kind/payload → `client_command_id_conflict` locally;
  - a dropped connection during submit → command is queued (same id) and never reported executed;
  - credential revoked/expired → offline state, local record blocked, error rethrown.
- `reconnect({ lastAckSeq? })` → host `reconnect`, applies the snapshot (so `viewStale` becomes false and a gap forces the snapshot resync), applies replayed `command.settled` events **only when a receipt is present** for executed, acks up to `toSeq`, then flushes the outbox **in insertion order with the original clientCommandIds** so host dedupe holds. Returns `{ ...hostReconnect, appliedSnapshot, lastAckSeq, viewStale, snapshotSequence, snapshotRevision, flushed, flushErrors, commandEvents, commands }`.
- `viewCommands()` → local decorations: `displayStatus ∈ {waiting_for_connection, pending_host_receipt, not_confirmed, executed, failed, rejected, cancelled}` with `executed` true only for `executed && receipt`; a suspended connection never turns pending into executed. Once a host receipt arrives, the executed state survives a later disconnect.
- `refreshCommands()` pulls `getCommandView` for pending commands while online; `viewSnapshot()` returns `{ data, sequence, revision, stale, resyncRequired }`.
- `newCommandId(prefix)` uses the injected `idFactory` (or deterministic local UUID-based generator) so tests can pin ids.

### 2.9 Redaction — logs, audit, events, stored payloads, push

Exports (no dependencies):

- `redactSecrets(text)` — deterministic patterns for private-key blocks, `Bearer …`, JWTs, GitHub tokens (`ghp_…`, `github_pat_…`), AWS access keys, `sk-…`, Google OAuth tokens, and labelled secret assignments (`password=`, `token:`, `Authorization: …`, `pairing_code=`, etc.).
- `redactSecretsDeep(value)` — recursive redaction by string shape and by secret-looking key names (`authorization`, `cookie`, `*token`, `*secret`, `password`, `credential`, `private_key`, `public_key`, `signature`, `pairing_code`, `manual_code`, `qr_payload`, `credential_hash`, …); cycle-safe.
- `redactForLog(value, { maxStringLength?, maxArrayLength?, maxDepth? })` — redaction + bounded truncation; cycle-safe.
- `redactPushNotification({ title, body, data, ... }, { lockScreen? })` — redacts secrets everywhere, caps title 120/body 240 chars; `lockScreen: true` replaces the body with a generic “Open Shall Control Center…” preview. Data keys such as `accessToken` are redacted; `credentialId` may remain.
- `publishEvent` redacts payload before storage; stored command payloads and receipts are redacted; `getAuditLog()` contains only redacted, length-bounded action metadata (never credentials, pairing codes, QR tokens, identity proofs or strong-confirmation proofs). `stats().secretStorage` documents that state keeps only SHA-256 hashes of credentials/QR tokens/manual codes and returns the raw credential once.

### 2.10 D3 Travel Mode readiness evaluation

`evaluateTravelReadiness(snapshot = {}, options = { now, thresholds? })` is pure and separate from the existing V6.2 `packages/shall-product/src/travelMode.js` (which it does not modify). It checks six D3 dimensions from caller-supplied observations:

| check key | Ready requires |
|---|---|
| `power` | fresh observation, `power.onAc === true` |
| `sleep` | fresh observation, `sleep.idleSleepPrevented === true`; a closed lid that sleeps is Needs attention |
| `connectivity` | fresh observation, `mode ∈ {tailscale, wireguard}`, `active: true`, `publicExposure !== true`, and a passed **external** test (`scope: 'external'`, not loopback/LAN target, ≤ 24 h old) |
| `runtime` | fresh observation, `runtime.running === true && runtime.healthy === true` |
| `pairedDevices` | ≥ 1 active paired device with **both** `view` and `emergency_stop` scope, last seen within 24 h |
| `keepAwake` | `active: true`, `explicit: true`, `approvedRunId` non-empty, `startedAt ≤ now < expiresAt`, and window length ≤ 240 min (default) |

- Missing/stale/future-dated/loopback evidence is **Untested**, never Ready. `overall.status` is `Needs attention` if any check needs attention, else `Untested` if any is untested, else `Ready`.
- `keepAwake` summary reports `expiresAt`, `remainingMs`, `maxDurationMs`, `autoExtend: false`, `expiresAutomatically: true` and a no-auto-extension statement. At the expiry boundary it becomes `keep-awake-expired` and is not extended.
- `guarantees` always returns `remoteWakeSupported: false`, `offlineEmergencyStopGuaranteed: false`, `sleepingHostMayBeUnavailable: true`, `deliveryRequiresReachableAwakeHost: true` plus the honesty statement. `limitations[]` covers sleeping/powered-off/quit host, offline emergency stop, time-limited keep-awake, private-network dependency, closed lid, revoked devices, OS override. `policy.desktopHostIsExecutionAuthority = true`.
- `serializeTravelReadinessReport(report)` / `assertTravelReadinessReport(report)` validate structure (and reject any report promising remote wake or offline-stop delivery).
- Input snapshot is never mutated.
- Thresholds override via `options.thresholds` (unknown keys fail `travel_invalid_input`): `{ maxObservationAgeMs: 300000, maxExternalTestAgeMs: 86400000, maxPairedDeviceAgeMs: 86400000, maxKeepAwakeMs: 14400000, futureSkewMs: 120000 }`.

Ready snapshot fixture used by tests (all in `remoteControl.test.js`):

```js
{
  power: { onAc: true, batteryPercent: 90, observedAt: NOW },
  sleep: { idleSleepPrevented: true, lidClosed: false, lidCloseSleeps: true, observedAt: NOW },
  connectivity: { mode: 'tailscale', active: true, publicExposure: false, observedAt: NOW,
    externalTest: { result: 'passed', scope: 'external', testedAt: minutesAgo(10), target: 'https://host.tailnet.ts.net' } },
  runtime: { running: true, healthy: true, observedAt: NOW },
  pairedDevices: [{ deviceId: 'device-1', state: 'active', scopes: ['view','emergency_stop'], lastSeenAt: minutesAgo(5) }],
  keepAwake: { active: true, explicit: true, approvedRunId: 'run-1', startedAt: minutesAgo(10), expiresAt: minutesFromNow(60) }
}
```

---

## 3. Public API quick reference (`remoteControl.js`)

Constants: `REMOTE_SCOPES`, `REMOTE_SCOPE_LIST`, `FULL_ADMIN_SCOPE`, `REMOTE_SCOPE_DESCRIPTIONS`, `COMMAND_KINDS`, `COMMAND_KIND_LIST`, `COMMAND_SCOPE`, `PAIRING_STATUS`, `COMMAND_STATUS`, `COMMAND_DISPLAY_STATUS`, `EMERGENCY_STOP_SCOPE_TYPES`, `STRONG_CONFIRMATION_METHODS`, `HIGH_IMPACT_ACTION_KINDS`, `EMERGENCY_STOP_HONESTY`, `REMOTE_CONTROL_DEFAULTS`, `REMOTE_CONTROL_LIMITS`.

Helpers: `redactSecrets`, `redactSecretsDeep`, `redactForLog`, `redactPushNotification`, `isSecretKey`, `parsePairingQr`, `createRemoteControlService`.

`RemoteControlService` (constructor options: `{ now, idFactory, randomBytes, hostId, verifyIdentity, verifyStrongConfirmation, config }`):

| Area | Methods |
|---|---|
| Pairing | `beginPairing`, `claimPairing`, `confirmPairing`, `cancelPairing`, `getPairing`, `listPendingPairings`, `sweepExpired` |
| Devices | `listDevices`, `getCredentialView`, `revokeCredential`, `revokeDevice` |
| Connections | `connect`, `disconnect`, `getConnection`, `reconnect`, `acknowledgeEvents` |
| Events/view | `publishEvent`, `setSnapshot`, `getSnapshot` |
| Commands | `submitCommand`, `acknowledgeCommand`, `getCommandView`, `listCommands` |
| Diagnostics | `getAuditLog`, `stats` |

`MobileRemoteClient`: `attach`, `suspend`, `submit`, `reconnect`, `refreshCommands`, `viewCommands`, `viewSnapshot`, `newCommandId`; getters `connectionId`, `online`, `lastAckSeq`, `viewStale`, `resyncRequired`.

Travel: `evaluateTravelReadiness`, `assertTravelReadinessReport`, `serializeTravelReadinessReport`, `TRAVEL_READINESS_STATUS`, `TRAVEL_READINESS_CHECKS`, `TRAVEL_READINESS_CHECK_KEYS`, `TRAVEL_READINESS_DEFAULTS`, `TRAVEL_READINESS_LIMITATIONS`, `TRAVEL_READINESS_POLICY`, `TRAVEL_READINESS_FORMAT`, `TRAVEL_READINESS_VERSION`.

Errors: every failure is `RemoteControlError` with `.code` and optional `.details`. Representative codes: `pairing_expired`, `pairing_already_claimed`, `pairing_already_confirmed`, `pairing_cancelled`, `pairing_locked`, `pairing_not_found`, `pairing_code_invalid`, `pairing_token_invalid`, `pairing_host_mismatch`, `qr_invalid`, `identity_verifier_missing`, `identity_unverified`, `desktop_actor_mismatch`, `device_mismatch`, `identity_mismatch`, `scope_not_grantable`, `scope_not_requested`, `scope_denied`, `approval_scope_required`, `approval_scope_without_permission`, `approval_out_of_scope`, `approval_invalid`, `strong_confirmation_required`, `strong_confirmation_stale`, `strong_confirmation_invalid`, `strong_confirmation_verifier_missing`, `credential_invalid`, `credential_revoked`, `credential_expired`, `credential_not_found`, `device_not_found`, `connection_not_found`, `connection_disconnected`, `command_id_invalid`, `command_kind_invalid`, `client_command_id_conflict`, `command_not_found`, `command_already_settled`, `receipt_required`, `invalid_prompt`, `prompt_too_long`, `emergency_scope_invalid`, `rate_limited`, `sequence_invalid`, `invalid_input`, `travel_invalid_input`, `travel_invalid_report`.

---

## 4. Security / honesty invariants (what the tests pin)

- QR/manual challenge is single-use and expiring; QR never contains a permanent secret; credential appears only in the one-time confirmation result.
- Identity must be verified by the injected port; desktop actor + device fingerprint + identity subject must match; scope escalation and `full_admin` are rejected.
- Each scope is independently enforced; no credential inherits Full Admin.
- Revocation immediately disconnects open connections and blocks reads, writes and reconnects.
- Same-device client command ids dedupe once; changed payload conflicts; dedupe is device-scoped.
- Replay is ascending and contiguous; a retention gap forces a snapshot resync; the snapshot is always refreshed on reconnect.
- Pending commands are never executed by submission, disconnection or reconnect; only a host `acknowledgeCommand` with a receipt sets `executed: true`; `getCommandView` shows `not_confirmed` when disconnected.
- Offline outbox entries stay local (`pending_offline`, `waiting_for_connection`, `delivered: false`, `executed: false`); flush reuses ids so the host dedupes; offline emergency stops carry explicit “not guaranteed / no remote wake / queued locally only” honesty.
- High-impact approvals require a fresh stronger confirmation; proofs are never stored; approval scopes are explicit and enforced.
- Secrets are redacted in audit, events, stored command payloads, logs and push (with optional lock-screen content hiding).
- Travel readiness never returns Ready for missing/stale/loopback evidence; keep-awake is explicit, time-limited, non-extending; no remote wake or offline emergency-stop delivery is promised.

---

## 5. Tests + evidence

Commands run from the worktree root (`/Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-218-mobile-replay`):

```bash
npm test --workspace @shall/shall-remote
# ℹ tests 31 · pass 31 · fail 0 · skipped 0 (26 new remoteControl tests + 5 existing shall-remote tests)

npm test
# FULL_SUITE_EXIT=0
# aggregated node:test summaries across workspaces: tests 2229, pass 2197, skipped 32, fail 0
```

Full-suite evidence log captured to `/tmp/w218-full-test.log` during the run; a test run rewrote `reports/evidence/v64-app-bundle-updater-2026-12-22.json` as a side-effect timestamp, which was restored with `git checkout -- <file>` so the commit contains exactly the three scope files.

New tests cover: pairing expiry (before claim and before confirm), single-use QR/manual claims, host/token/code/actor/device/identity mismatches, missing identity verifier, manual brute-force lock, scope enforcement for each of the four scopes, Full Admin rejection/escalation, revocation while connected, device-wide revocation, dedupe + conflict + invalid ids, rate limits (claims/commands/approvals) and emergency-stop exemption, ordered replay + monotonic acks, retention-gap snapshot resync, offline pending/not-confirmed/never-executed, host receipt publication and replay, MobileRemoteClient outbox flush + duplicate idempotency, retention gap on the client, emergency stop scope types + honesty fields, offline emergency-stop queueing, approval scope validation, high-impact confirmation (missing/stale/invalid/future/bad method/success/proof-not-stored/missing verifier), redaction (strings/deep/logs/push/lock screen/service events/payloads/audit), travel readiness (empty, ready, every check breaker, keep-awake expiry boundary, no input mutation), and deterministic injected clock/id/byte reproducibility.

---

## 6. Limits / what is deliberately NOT verified

- **No wiring:** no HTTP relay routes, WebSocket/SSE transport, cookie/session integration, `app.js` settings UI, app installer/PWA, QR renderer, push provider, secure storage or database persistence. The Lead/w215 integration must call this core from the authenticated relay and persist/rehydrate state (the module is in-memory; there is no schema/migration here by assignment).
- **No real network proof:** no Tailscale/WireGuard install, account, cost verification, or actual off-LAN test was performed; `evaluateTravelReadiness` only evaluates caller-supplied evidence and marks missing/loopback/LAN evidence Untested or Needs attention. Real off-LAN use remains **pending**.
- **No real identity/strong-confirmation crypto:** `verifyIdentity` / `verifyStrongConfirmation` are injected verification ports; this module enforces their verdict, freshness and matching, but does not implement OIDC/passkey/WebAuthn. Without a port, those flows fail closed.
- **No real host execution / OS keep-awake:** this is a pure control plane. The existing desktop emergency control / runtime is still the execution authority; keep-awake effects and actual persistence of the stop flag must be performed by the host integration.
- **Event visibility is host-wide:** a `view` credential receives the host's event stream and snapshot as supplied; per-audience filtering for multiple principals on one host is an integration concern not represented here.
- **Rate-limit buckets key on caller-supplied `clientKey` / deviceId**; the relay must supply a trustworthy client key (address/network identity) and may need a distributed limiter in a multi-process deployment. When the bucket map is full it is cleared (pure in-memory bound) — a production relay should use a durable/pruned limiter.
- **Manual attempt lock per challenge only applies when `pairingId` is supplied with the wrong code**; without it, the per-client-key limiter still bounds guessing.
- **No QR rendering/scanning**, no voice transcription, no push delivery and no actual schedule/queue actions beyond `submit_prompt` are in this slice.
- Performance, accessibility, RTL, visual mobile UI, real-device screenshots and package/build verification are out of scope for this pure core and remain pending for wiring/qualification.

## 7. Config defaults (all overridable via constructor `config`, validated)

| Key | Default |
|---|---|
| `pairingTtlMs` | 300 000 (5 min; min 30 s, max 15 min) |
| `manualCodeLength` | 8 (6–16) |
| `manualMaxAttempts` | 5 (≤ 20) |
| `pairingClaimsPerWindow` / `pairingClaimWindowMs` | 20 / 600 000 |
| `commandsPerWindow` / `commandWindowMs` | 60 / 60 000 |
| `approvalsPerWindow` / `approvalWindowMs` | 10 / 60 000 |
| `credentialTtlMs` | 2 592 000 000 (30 days; 1 min–90 days) |
| `strongConfirmationMaxAgeMs` | 120 000 (2 min) |
| `futureSkewMs` | 60 000 |
| `maxClientCommandIdLength` | 160 |
| `maxPromptChars` | 20 000 |
| `eventBufferSize` | 500 |
| `auditBufferSize` | 1 000 |
| `maxApprovalScopes` | 200 |
| `maxRateBuckets` | 5 000 |

## 8. Integration notes for the Lead / w215

- Re-export needed (Lead-owned file): add `remoteControl.js` exports via `packages/shall-remote/src/index.js` or have the relay import the file directly. Do **not** map these scopes onto existing `viewer/operator/reviewer/owner` profiles: `owner` is broader and must not become the mobile default. A paired mobile device is never granted `owner`/Full Admin implicitly.
- Relay: call `claimPairing` from the authenticated mobile identity callback (pass the verified identity to `verifyIdentity`), surface `listPendingPairings` to the desktop for confirmation, then `confirmPairing` and deliver the one-time credential over the encrypted channel only.
- On each mobile request: authenticate the credential via `connect` (or persist connection/credential state and revalidate), then enforce `submitCommand`'s scope checks. Do not trust a client-supplied `executed` flag; use `acknowledgeCommand` with the host's real receipt and let clients read `getCommandView`.
- Persist/replay: the module's event buffer/snapshot are in-memory only. The wire layer can serialize `publishEvent`/`setSnapshot` results and replay `reconnect` responses; a durable adapter must preserve sequence monotonicity and the same gap → resync rule.
- Mobile UI can use the exact `displayStatus` values from `COMMAND_DISPLAY_STATUS` and the honesty strings from `EMERGENCY_STOP_HONESTY` / travel `guarantees`; do not replace them with optimistic “sent/executed” wording when offline.
- Travel Mode UI can call `evaluateTravelReadiness` with host observations; it must keep showing the `limitations` and never claim remote wake, offline emergency-stop delivery, or verified off-LAN access until a real external-network test is recorded.
