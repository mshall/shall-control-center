# V6.4 O01 — local-only offline work + durable outbox for reconnect delivery — handoff

**Worker:** w121-offline-outbox · **Branch:** `swarm/v64-offline-outbox` · **Worktree:** `.worktrees/worker-121-offline-outbox`
**Base:** `2a706cd7be0197b504d8431d4e1a8ec0746850e0` · **Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED on the swarm branch (real temp SQLite, deterministic fake clock/executor; **no HTTP/UI/host wiring**). Not merged, not pushed.
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-offline-outbox`

**Scope files (NEW only — the commit contains exactly these three files):**

- `packages/shall-product/src/offlineOutbox.js`
- `packages/shall-product/test/offlineOutbox.test.js`
- `docs/implementation/workstreams/v64-offline-outbox.md` (this handoff)

No existing file was edited: no `app.js`, `src/index.js`, migration, contract or other test/doc.
The module follows the existing *self-provisioned additive schema* precedent (`emergencyControl.js`,
`reality.js`) because the exclusive file scope forbids editing a migration.

---

## 1. What O01 asked for, and where it is implemented

| O01 requirement | Mechanism in `offlineOutbox.js` | Evidence in `offlineOutbox.test.js` |
| --- | --- | --- |
| Local-only offline operation | Every action is a durable SQLite row with its canonical payload; `pending` is dispatchable when offline and survives restarts. `enqueue` never touches the network. | enqueue/persistence/reopen tests |
| Durable outbox entry, client-generated `commandId` | `commandId` 1..160 chars (mirrors the prompt-queue contract), `UNIQUE`, plus a SHA-256 action fingerprint. Same id + same action = replay; same id + different action = `outbox/command-id-conflict`. | “enqueue persists one pending entry…”, “commandId validation…”, “queryStatus not_found…” |
| States `pending/inflight/acked/failed/conflict` | `OUTBOX_STATES` + `OUTBOX_TRANSITIONS` + SQL CHECK constraints; every transition is written to `shall_offline_outbox_events`. `acked` is final. | “state transitions are explicit…”, all dispatch tests |
| Bounded retry / backoff | Per-entry `maxAttempts` (default 5, cap 20), deterministic exponential `baseDelayMs·factor^(attempts−1)` capped by `maxDelayMs`; `retryAfterMs` can only extend and is capped. No timers: caller supplies `now`. | “backoff is deterministic exponential…”, “retryable failures are bounded…” |
| Ordering per conversation/project | Scope = `(scopeType, scopeId)` with `scopeType ∈ project|conversation`; a `seq`-ordered entry is dispatchable only when every earlier entry in the same scope is settled (`acked`, or `failed`/`conflict` with a user resolution). Other scopes continue independently. | “per-scope ordering holds later entries…”, conflict/failed ordering tests |
| Attachment upload incomplete handling | Attachments are separate rows (size, sha256, uploadedBytes, state pending/uploading/complete). The action cannot execute until every attachment is `complete`. Progress is durable, monotonic and resumable from the last acknowledged offset (`executor.uploadAttachment` hook) or host-reported (`recordAttachmentProgress` / `completeAttachment`). | “host-reported attachment progress…”, “executor-driven partial uploads…”, “invalid upload replies…” |
| No duplicate remote effects on reconnect | One local row per `commandId`; the same `commandId` is sent on every retry. Ambiguous outcomes set `needsReconcile=1` and the next dispatch calls `executor.queryStatus` before any re-execution. Lease-token guard discards late results from a recovered sender. | “an inflight entry whose lease expires…”, “ambiguous execute errors…”, “queryStatus not_found… same commandId” |
| Ambiguous outcome reconcile via status query | Triggered by lease expiry, a thrown `execute()`, `status:'pending'`, or a malformed execute response. `queryStatus` may answer `acked`, `pending`, `not_found`, `failed`, `conflict`. With no `queryStatus` the entry parks (never blind re-executes). | ambiguity group (5 tests) |
| Expired session / revocation pause outbox, not silently drop | Persisted gate: 401/session codes → `session_expired`; revoked/suspended code → `revoked`; other 403 → `auth_required`. Dispatch stops; entries stay pending, auth refusals do not consume retry budget. `resume({ authVerified: true })` is required for auth-kind pauses. | “expired session pauses…”, “revocation (403) pauses…”, “explicit offline/manual pause…” |
| User-visible conflict handling | `conflict` row with `{ code, message (redacted, ≤320 chars), resolutionOptions: ['retry','discard','accept_remote'] }`; `conflicts()` lists them; `resolve({commandId, action})` applies retry / accept_remote / discard. Conflicts block their scope until decided. | “conflict is user-visible…”, “conflict retry re-executes…”, “discarding a failed head…” |
| Conceptually integrate with prompt-queue `commandId` semantics, own module/injected executor | Same id limits, replay-vs-conflict identity rule, per-project ordering for `prompt.create`; the host injects `execute` / `queryStatus` / `uploadAttachment`. No prompt-queue code was changed or imported. | “queryStatus not_found… deduping prompt receiver…”, “commandId validation mirrors…” + §6 below |
| Redaction / no secrets | Payload canonical-JSON validation rejects credential-shaped **keys** and high-confidence credential **values** (JWT, Bearer, provider tokens, private keys, credential URL query). Error messages/stacks are not stored (codes only); conflict text is redacted; results are omitted if oversized/sensitive; list views omit payload text by default; events store no payload/message. | “credential-shaped payload keys…”, “executor messages and conflict text never persist secrets…”, “oversized or credential-shaped executor results…”, classification/redaction pure test |

---

## 2. Schema (new tables, created idempotently on construction)

All names are new (`shall_offline_outbox*`); `CREATE TABLE IF NOT EXISTS` runs in the constructor. Nothing
existing is read or altered. `OPEN` = `openStore(...)` / `DatabaseSync` handle.

| Table | Purpose |
| --- | --- |
| `shall_offline_outbox` | One row per action: `seq` (auto, ordering), `command_id` UNIQUE, `kind`, `scope_type`, `scope_id`, `fingerprint`, `payload_json`, `payload_sha256`, `state`, `attempts`, `max_attempts`, `next_attempt_at`, `lease_token`, `lease_expires_at`, `needs_reconcile`, `last_error_code`, `result_json`, `conflict_json`, `resolution`, `resolved_at`, `created_at`, `updated_at`, `acked_at` |
| `shall_offline_outbox_attachments` | `(command_id, attachment_id)` UNIQUE, `size_bytes`, `sha256`, `uploaded_bytes`, `state ∈ pending|uploading|complete`, `last_error_code`, `updated_at` |
| `shall_offline_outbox_events` | Append-only transition audit: `seq`, `command_id`, `from_state`, `to_state`, `outcome`, `error_code`, `at`. Never contains payload, result, conflict message or error message. |
| `shall_offline_outbox_state` | `key='gate'` → `{paused, reason, pausedAt, resumedAt?}`; the pause gate survives restarts. |

`OUTBOX_TABLES` exports the four names. The test “state transitions are explicit…” checks they exist in
`sqlite_master`.

### State machine

```
enqueue ──► pending ──claim──► inflight ──acked────► acked  (terminal)
              ▲  │                ├─retry──────▼ pending  (nextAttemptAt = now + backoff)
              │  │                ├─failed────► failed   (blocks scope, resolution NULL)
              │  │                ├─conflict──► conflict (blocks scope, user-visible)
              │  │                └─paused────► pending  (gate paused; attempts rolled back)
              │  ├─ attempts maxed / reconcile not_found at max ─► failed
              │  ├─ queryStatus acked ─────► acked   (outcome reconciled_acked)
              │  ├─ queryStatus conflict ──► conflict
              │  └─ queryStatus failed ────► failed
              │
   user resolve: conflict/failed ──retry──► pending (attempts=0)
                 conflict ──accept_remote──► acked  (resolution accepted_remote)
                 conflict/failed ──discard─► failed (resolution discarded)
   lease expiry: inflight ──► pending + needsReconcile=1
```

`OUTBOX_TRANSITIONS` is the enforced allow-list (self-transition allowed only where the code needs it):

| from | allowed to |
| --- | --- |
| `pending` | `pending`, `inflight`, `acked`, `failed`, `conflict` |
| `inflight` | `pending`, `acked`, `failed`, `conflict` |
| `acked` | — |
| `failed` | `pending`, `failed` |
| `conflict` | `pending`, `acked`, `failed` |

`assertOutboxTransition(from, to)` throws `outbox/invalid-transition` for anything else; `#transition`
performs the UPDATE guarded by `seq` + previous state (and `lease_token` for inflight outcomes) and appends the
event in the same short transaction. `resolve` and `enqueue` are transactional too.

### Attempts / retry accounting (exact semantics)

- `attempts` counts `execute()` calls **plus failed upload attempts**. Successful upload progress,
  `queryStatus` polls and `uploadAttachment` calls that make progress do not consume attempts.
- An auth pause (`401` / revoked / 403, or a `paused` result) rolls the attempt bump back and resets
  `nextAttemptAt = now`: an expired session never burns the retry budget.
- After a failure: `delay = min(maxDelayMs, max(baseDelayMs·factor^(attempts−1), retryAfterMs))`,
  `nextAttemptAt = now + delay`, `needsReconcile = 1` only for ambiguous outcomes.
- When `attempts >= maxAttempts` on a failure → `failed` (`attempts_exhausted` or the last error code).
  A pending entry that already has `attempts >= maxAttempts` (e.g. after lease recovery) also becomes
  `failed` before another claim.
- Policy defaults: `baseDelayMs 1000`, `factor 2`, `maxDelayMs 60000`, `maxAttempts 5`.
  Constructor accepts `retry` overrides; per-entry `maxAttempts` (1..20) is stored on the row.
  Backoff is jitter-free for deterministic simulation; there is no timer — callers pass `now` and call
  `dispatchNext` / `flush`.
- A user `retry` from `failed`/`conflict` sets `attempts = 0` (fresh budget), clears conflict/error state
  and schedules immediately.

### Ordering guarantees and non-guarantees

- Scope is exactly `(scopeType, scopeId)`; `scopeType ∈ {'project','conversation'}`. `seq` (global
  AUTOINCREMENT) gives creation order. A candidate is skipped while any earlier row in its scope is
  “blocking”: `pending` (including scheduled for future retry / incomplete attachments), `inflight`,
  `conflict` or `failed` with `resolution IS NULL`. `acked`, `failed`+`discarded` and any resolved row do
  not block. Therefore `dispatchNext` can still process the head of a different scope while one scope waits.
- There is **no global ordering** between scopes. A retrying/failed/conflicted head holds up only its own
  scope (head-of-line blocking is deliberate).
- Same literal id under `project` and under `conversation` are different queues.

### Ambiguous outcome / reconnect reconciliation

1. `recoverInflight({now})` moves every `inflight` row with `lease_expires_at <= now` (or NULL) back to
   `pending`, sets `needs_reconcile=1`, `next_attempt_at=now`, `last_error_code='lease_expired'`. Idempotent;
   an unexpired lease is never touched; attempts unchanged. `dispatchNext` calls this at the start.
2. `execute()` outcomes:
   - `acked` → acked, result stored (`result_json`), `ackedAt=now`.
   - `retry` (explicit remote answer, no effect) → pending + backoff, same commandId, no reconcile flag.
   - `pending` → pending + `needs_reconcile=1`, due now (next dispatch asks status).
   - `failed` → failed immediately (`lastErrorCode` from `error.code`).
   - `conflict` → conflict with normalised `{code, message, resolutionOptions}`.
   - `paused` (or reason) → pause gate + pending, attempts rolled back.
   - thrown error → `classifyOutboxError`: 401/session → pause; revoked → pause; other 403 → pause;
     409 → conflict; 4xx → failed; 429/5xx/transport/unknown → retry **with `needs_reconcile=1`**
     (a thrown request may have reached the receiver).
   - malformed return (not an object, unknown/missing `status`) → retry with `needs_reconcile=1`.
3. On the next dispatch of a `needs_reconcile` row, BEFORE claiming or executing:
   - `queryStatus(entry, ctx)` returns `acked` → acked (result stored, outcome `reconciled_acked`);
     `pending` → stay pending with `needs_reconcile=1` and wait `max(backoff, retryAfterMs)`;
     `not_found` → clear flag and (if attempts remain) claim + execute **the same commandId**;
     `failed` → failed; `conflict` → conflict.
   - A thrown / malformed query schedules a bounded wait (code `invalid_status_response` /
     classified code) and keeps `needs_reconcile=1`; a thrown auth error pauses the gate.
   - `queryStatus` absent → `reconcile_unavailable`: stay pending, `last_error_code='status_query_unavailable'`,
     nextAttemptAt = now + backoff of `max(1, attempts)`; **the entry is never re-executed without a status
     answer**. (This is the deliberate fail-safe; supply `queryStatus` to progress.)
4. Lease token guard: every inflight outcome UPDATE requires `state='inflight' AND lease_token=?`. If the
   lease was recovered meanwhile the late result finds 0 rows, is dropped, and the outcome is reported
   `lease_lost`; the recovered (pending, `needs_reconcile=1`) row is untouched.
5. Concurrency: `UPDATE ... WHERE state='pending' AND needs_reconcile=0` is the claim gate, so only one
   caller can claim a pending row. Two callers racing with different clocks can both await; only the holder
   of the current lease token can persist an outcome.

### Session / authorization gate

- `gate()` → `{paused, reason, pausedAt, resumedAt, updatedAt}` (default not paused).
- `pause(reason, {now})` accepts `session_expired | revoked | auth_required | offline | manual`; first pause
  reason wins until `resume`. It writes only the gate (plus an `outbox_paused` event): no entry is deleted,
  re-stated or retried while paused. `dispatchNext` returns `{dispatched:false, reason:'paused',
  pauseReason}`.
- Auto-pause happens from an executor error classified as pause (`401`, session/expired codes,
  revoked/suspended code, generic 403) or an explicit `{status:'paused', reason}` result. The inflight row
  returns to `pending` with `attempts-1` (bump rolled back), `lastErrorCode = pauseReason`,
  `needsReconcile=0`, due now. Same for upload errors.
- `resume({now, authVerified})`: for the three auth reasons (`OUTBOX_AUTH_PAUSE_REASONS` =
  `session_expired`, `revoked`, `auth_required`) `authVerified === true` is required or
  `outbox/auth-required` is thrown and nothing changes. Pending rows whose `last_error_code` equals the
  pause reason become due at `now`; everything remains delivered in order. `authVerified` is the host's
  explicit assertion that the session was revalidated / access restored; the module cannot verify it.

### Attachments (incomplete upload handling)

- At `enqueue`: `attachments: [{attachmentId, sizeBytes, sha256}]` (1..32 items, ids 1..160 chars unique,
  `sizeBytes` integer 1..10 GiB, sha256 64 hex, normalised lower-case). `attachmentId` is part of the
  fingerprint (sorted by id), so the same `commandId` with different attachments is a conflict.
- Attachment states: `pending → uploading → complete`; `uploadedBytes` is monotonic and ≤ `sizeBytes`.
- Two host options:
  1. **Executor-driven** (`executor.uploadAttachment(attachment, entry, ctx)`): `dispatchNext` claims the
     entry, then repeatedly calls the hook for the first incomplete attachment until every attachment is
     complete, then calls `execute` in the same claim. `attachment.uploadedBytes` is the resume offset.
     Hook returns `{uploadedBytes, complete?, checksum?, retryAfterMs?}`. `complete:true` requires
     `uploadedBytes === sizeBytes`; if `checksum` is supplied it must equal the registered sha256. A
     regression/oversize/invalid reply becomes a bounded retry with code `invalid_upload_response` /
     `attachment_incomplete` / `attachment_checksum_mismatch` (attempts consumed). A throw is treated as a
     resumable upload error (not ambiguous; progress is durable). Up to `OUTBOX_MAX_UPLOAD_STEPS = 64`
     upload calls per dispatch; if still incomplete the lease is released to pending with progress kept and
     `nextAttemptAt=now` (`outcome:'uploading'`).
  2. **Host-reported** (no `uploadAttachment` hook): `recordAttachmentProgress({commandId, attachmentId,
     uploadedBytes, complete?, checksum?, now})` / `completeAttachment({commandId, attachmentId, checksum?,
     now})` while the entry is `pending`. Same monotonic/size/checksum rules; duplicate reports are
     idempotent; once `complete` no further progress can be recorded. `dispatchNext` returns
     `{dispatched:false, reason:'blocked'}` while any attachment is incomplete.
- A partial upload never calls `execute`; the action only runs when all attachments are `complete`.
  `execute(entry)` receives the final attachment descriptors (`state:'complete'`, `uploadedBytes===
  sizeBytes`, sha256).
- Attachment bytes are NOT stored by the outbox — only metadata/progress. The uploader owns byte transfer,
  local file resolution and idempotent chunk retries.

### Conflicts, failures and user decisions

- `conflict_json = {code, message, resolutionOptions:['retry','discard','accept_remote']}`.
  `message` is the executor's message redacted via `redactOutboxText` and capped at 320 chars; if omitted, a
  generic user-facing message is stored. `code` is a bounded token (`[A-Za-z0-9_.:/-]{1,80}`).
- `conflicts({limit})` returns unresolved `conflict` views; `counts().conflict` counts them; `list({state:
  'conflict'})` same. A conflict blocks later entries in its scope.
- `resolve({commandId, action, now})`:
  - `retry` (conflict or failed) → `pending`, `attempts=0`, conflict cleared, `lastErrorCode=null`,
    due now. Works for both states.
  - `accept_remote` (conflict only) → `acked`, `resolution:'accepted_remote'`, `resolvedAt/ackedAt=now`;
    this is how the user says “keep the server version”. `failed` entries reject it
    (`outbox/invalid-resolution`).
  - `discard` (conflict or failed) → `resolution:'discarded'`, `resolvedAt=now`, `nextAttemptAt=null`;
    a conflict becomes `failed`; a failed row stays failed. Scope unblocks.
  - Resolved rows are final (`outbox/already-resolved`); `pending`/`inflight`/`acked` rows are not resolvable
    (`outbox/not-resolvable`).
- `failed` rows stay in the table with `lastErrorCode`; they block their scope until the user retries or
  discards. Nothing is silently discarded by the module.
- Events record `user_retry`, `accepted_remote`, `discarded` transitions.

### Privacy / no secrets

- `canonicalOutboxJson(value)` = sorted-key, whitespace-free JSON. Rejects non-plain objects (Date, Set…),
  `undefined`, functions, symbols, BigInt, `NaN`/`Infinity`, arrays at top-level payload, nesting > 24,
  forbidden `__proto__`/`constructor`/`prototype` keys, keys > 200 chars or containing control chars,
  and payloads > 64 KiB UTF-8 (checked on the canonical string).
- Secret rejection: key names are normalised (`[^a-z0-9]` stripped) and rejected if they contain
  `password|passwd|passphrase|secret|apikey|privatekey|credential|sessiontoken|accesstoken|refreshtoken|
  idtoken|authtoken|bearertoken|authorization|cookie`, or end with `token` (`token`, `access_token`,
  `csrfToken`…). String values matching high-confidence credential patterns (PEM private key, JWT,
  `Bearer <8+>`, Stripe-style `sk_live_`/`sk-...`, GitHub `ghp_`/`github_pat_`, AWS `AKIA…`,
  Google `AIza…`, Slack `xox…`, credential query params `?access_token=…`) are rejected. Error details carry
  only the JSON path — never the value.
- Executor errors: only a bounded `code` token is stored (`classifyOutboxError` reads `status/statusCode`,
  `code/errorCode`, `name`, `retryAfterMs`; never `message` or `stack`). Unknown shapes become
  `transport_error`. Conflict `message` is the only free-text stored and goes through `redactOutboxText`.
- Results: `result_json` is canonical JSON only if it is storable (≤ 16 KiB and passes the same secret
  scanner); otherwise `{omitted:true, reason:'result_too_large'|'result_not_storable'}`.
- Views: `get()`/`list()` omit `payload` by default; `includePayload:true` opts in (needed for a retry UI or
  debugging). `result` and `conflict` (already sanitised) are included. `events()` has no payload/message.
- Honest limit: `payload_json` itself is plaintext in the local SQLite file (this module does not encrypt at
  rest; that is the store's/OS's job). Pattern scanning is not an exhaustive DLP — an unrecognised secret
  format in a payload/conflict message can still pass, so hosts should still avoid putting credentials into
  action payloads.

---

## 3. Public API

### Pure exports

`OfflineOutboxService` (also default export), `OutboxError` (`code`, `message`, `details`),
`canonicalOutboxJson(value)`, `redactOutboxText(value, max=320)`, `outboxBackoffDelay(attemptNumber,
policy?)`, `assertOutboxTransition(from,to)`, `classifyOutboxError(error)`, `looksLikeSecretKey(key)`,
`OUTBOX_SCHEMA_SQL`.

Constants: `OUTBOX_STATES`, `OUTBOX_SCOPE_TYPES`, `OUTBOX_RESOLUTION_ACTIONS`, `OUTBOX_RESOLUTIONS`,
`OUTBOX_PAUSE_REASONS`, `OUTBOX_AUTH_PAUSE_REASONS`, `OUTBOX_ATTACHMENT_STATES`, `OUTBOX_TRANSITIONS`,
`OUTBOX_TABLES`, `OUTBOX_RETRY_DEFAULTS = {baseDelayMs:1000, factor:2, maxDelayMs:60000}`,
`OUTBOX_MAX_COMMAND_ID_LENGTH = 160`, `OUTBOX_MAX_PAYLOAD_BYTES = 65536`, `OUTBOX_MAX_ATTACHMENTS = 32`,
`OUTBOX_MAX_ATTACHMENT_BYTES = 10 GiB`, `OUTBOX_DEFAULT_MAX_ATTEMPTS = 5`, `OUTBOX_MAX_ATTEMPTS_LIMIT = 20`,
`OUTBOX_DEFAULT_LEASE_MS = 30000`, `OUTBOX_MAX_RESULT_BYTES = 16384`, `OUTBOX_MAX_UPLOAD_STEPS = 64`,
`OUTBOX_MAX_LIST_LIMIT = 500`.

### `new OfflineOutboxService(db, { now?, executor?, retry?, leaseMs? })`

| Option | Meaning |
| --- | --- |
| `db` | SQLite handle with `prepare`/`exec` (`node:sqlite` `DatabaseSync` or `@shall/shall-store openStore`). DDL runs in the constructor. |
| `now` | Injectable clock `() => Date | epochMs | ISO string` (default `() => new Date()`). Every state transition accepts an explicit `now` argument too. |
| `executor` | Optional default executor; `dispatchNext({executor})`/`flush({executor})` override it per call. Requires an `execute` function. |
| `retry` | Defaults for new entries: `{maxAttempts?, baseDelayMs?, factor?, maxDelayMs?}` |
| `leaseMs` | Inflight claim ownership window, integer 1..3 600 000 ms, default 30 000. Set it above your executor timeout. |

### Methods (all synchronous unless marked `async`)

| Call | Returns / behaviour |
| --- | --- |
| `enqueue({commandId, kind, scopeType, scopeId, payload, attachments?, maxAttempts?, includePayload?, now?})` | `{entry, duplicate}`. `kind` = 1..80 char token, `scopeId` 1..200 chars, payload JSON object ≤ 64 KiB. Does not dispatch. |
| `get(commandId, {includePayload=false})` | entry view or `null` |
| `list({state?, scopeType?, scopeId?, limit?=100 (≤500), offset?=0, order?='asc'|'desc', includePayload?})` | array of entry views |
| `counts()` | `{pending, inflight, acked, failed, conflict, total}` |
| `conflicts({limit=100})` | unresolved `conflict` views (with `conflict` object) |
| `events({commandId?, limit?=200})` | `[{seq, commandId, fromState, toState, outcome, errorCode, at}]` |
| `gate()` | `{paused, reason, pausedAt, resumedAt, updatedAt}` |
| `pause(reason, {now?})` | persists gate; valid reasons above; first pause wins; no entries touched |
| `resume({now?, authVerified?=false})` | `{resumed, gate}`; throws `outbox/auth-required` for auth reasons without `authVerified:true` |
| `recordAttachmentProgress({commandId, attachmentId, uploadedBytes, complete?=false, checksum?, now?})` | attachment view; host-driven upload path only while pending; monotonic, complete requires full size (+ optional matching checksum) |
| `completeAttachment({commandId, attachmentId, checksum?, now?})` | convenience for `recordAttachmentProgress(..., complete:true, uploadedBytes:sizeBytes)` |
| `recoverInflight({now?})` | `{recovered, commandIds}` — expired inflight claims → pending + `needsReconcile=1` |
| `resolve({commandId, action:'retry'|'discard'|'accept_remote', now?})` | updated entry view |
| `async dispatchNext({now?, executor?})` | `{dispatched:true, outcome, commandId, entry}` or `{dispatched:false, reason:'paused'|'executor_missing'|'blocked'|'idle', pauseReason?}`. Processes at most one dispatchable scope head. |
| `async flush({now?, executor?, limit?=500})` | `{processed, results, stopped, pauseReason?, counts}` — loops `dispatchNext` at the fixed `now` until blocked/idle/paused/limit. |

Entry view fields: `commandId, kind, scopeType, scopeId, state, attempts, maxAttempts, nextAttemptAt,
needsReconcile, lastErrorCode, resolution, resolvedAt, createdAt, updatedAt, ackedAt, payloadDigest,
fingerprint, attachments[] ({attachmentId,sizeBytes,sha256,uploadedBytes,state,lastErrorCode,updatedAt}),
result, conflict, hasPayload, payload? (opt-in)`.

`dispatchNext`/`flush` outcome strings observed in tests: `acked`, `pending`, `retry`, `failed`,
`conflict`, `paused`, `reconcile_pending`, `reconciled_acked`, `reconcile_unavailable`, `uploading`,
`lease_lost`.

### Injected executor contract

```js
executor.execute(entry, { attempt, now })         -> { status: 'acked'|'pending'|'retry'|'failed'|'conflict'|'paused',
                                                        result?, error?:{code}, conflict?:{code,message?}, reason?,
                                                        retryAfterMs? }
executor.queryStatus(entry, { attempt, now })     -> { status: 'acked'|'pending'|'not_found'|'failed'|'conflict',
                                                        result?, conflict?, error?:{code}, code?, retryAfterMs? }
executor.uploadAttachment(attachment, entry, ctx) -> { uploadedBytes, complete?, checksum?, retryAfterMs? }
```

- `entry` = `{commandId, kind, scopeType, scopeId, payload, attachments[], attempts, maxAttempts}` — the
  parsed payload and attachment descriptors; it never contains the lease token. `ctx = {attempt, now}`;
  `attempt` is the 1-based call ordinal.
- Methods may be `async` or return plain values. `execute` is required; `queryStatus` is required to make
  ambiguous outcomes progress; `uploadAttachment` is optional (host-driven attachment reporting is the
  alternative).
- Errors thrown by the executor are classified by `classifyOutboxError` (status/code/name only).
- Return shapes are defensive: malformed values become `invalid_executor_response` /
  `invalid_status_response` / `invalid_upload_response` retries (bounded); never an exception out of
  `dispatchNext`.

### Error codes (all `OutboxError`)

`outbox/invalid-input`, `outbox/invalid-command-id`, `outbox/invalid-scope`, `outbox/invalid-payload`,
`outbox/payload-too-large`, `outbox/secret-rejected`, `outbox/invalid-attachments`,
`outbox/command-id-conflict`, `outbox/invalid-transition`, `outbox/not-found`, `outbox/not-resolvable`,
`outbox/already-resolved`, `outbox/invalid-resolution`, `outbox/invalid-pause-reason`,
`outbox/invalid-time`, `outbox/invalid-upload-progress`, `outbox/attachment-not-found`,
`outbox/attachment-already-complete`, `outbox/attachment-progress-regression`,
`outbox/attachment-incomplete`, `outbox/attachment-checksum-mismatch`, `outbox/entry-not-pending`,
`outbox/auth-required`, `outbox/invalid-retry-policy`, `outbox/invalid-options`, `outbox/invalid-store`,
`outbox/invalid-clock`, `outbox/invalid-executor`, `outbox/corrupt-gate`, `outbox/internal-error`.

---

## 4. Integration with the existing prompt queue `commandId` semantics (conceptual — not wired)

Existing server behaviour (read, not modified; `apps/local-runtime/src/app.js` at base `2a706cd`):

- `POST /api/v1/prompts` accepts `body.commandId ?? Idempotency-Key`; it must be a non-empty trimmed string of
  at most 160 chars (~L4673, ~L4831). The same `projectId` + `commandId` lookup is
  `prompt_runs ... json_extract(metadata_json,'$.commandId') = ?` (~L4835). Identical `prompt_text` →
  HTTP 200 with the existing run + `idempotent:true`; different prompt text → HTTP 409 (~L4836-4840).
  New rows store metadata `{commandId}`; the UNIQUE-constraint race path returns the same existing row
  (~L4996-5002).
- Inline queue commands (priority/cancel/etc.) use the `v65q:<commandId>` ledger in `workforce_settings`
  with a SHA-256 fingerprint over `{kind, promptId, projectId, payload}`; a replay with a different request
  is HTTP 409 `queue/command-conflict` (~L4656-4696).
- `GET /api/v1/prompts?projectId=…` returns rows with `metadata_json` (the commandId lives there),
  `id`, `status`, `position`, `queuePosition`, etc. (~L5042+). There is no dedicated “status by commandId”
  endpoint.

How a host would wire this outbox (the outbox does not import or call the runtime):

1. **Client action**: `enqueue({commandId: crypto.randomUUID(), kind:'prompt.create', scopeType:'project',
   scopeId: projectId, payload: { promptText, title?, mode?, … }, attachments?})`. The same `commandId`
   is the prompt queue's `commandId` / `Idempotency-Key`. Outbox local replay/conflict mirrors the server's
   same-id-same-request rule; a mismatch is rejected locally before any request is sent (`outbox/command-id-
   conflict`, analog of server 409).
2. **`executor.execute(entry)`**: `POST /api/v1/prompts` with the payload plus `commandId` in the body and
   `Idempotency-Key` header. Map HTTP 200 → `{status:'acked', result:{id, position, idempotent}}`; HTTP 409
   → `{status:'conflict', conflict:{code:'command_conflict', message}}`; HTTP 401 → throw
   `{status:401, code:'session_expired'}` (or return `{status:'paused', reason:'session_expired'}`);
   HTTP 403 → throw with status 403; 5xx/429/network error → throw or return `retry` (with
   `retryAfterMs` if provided). Never mint a new `commandId` on retry.
3. **`executor.queryStatus(entry)`**: locate the run by `project_id + metadata_json.commandId` (direct SQL or
   `GET /api/v1/prompts?projectId=…&order=desc&limit=…` scanning `metadata_json`). Found accepted →
   `{status:'acked', result:{id, position}}`; found queued/waiting/running → `{status:'pending'}`; no such
   commandId → `{status:'not_found'}`; run failed → `{status:'failed', error:{code}}`; same commandId with
   different promptText → `{status:'conflict', conflict:{code:'command_conflict'}}`. (Do not report
   `acked` just because a unrelated run exists.)
4. **Other queue commands** (cancel/priority/…): use the same outbox entry pattern; `kind` e.g.
   `'prompt.priority'`, `payload` = the request body, and the executor passes the same `commandId` so the
   existing `v65q:` ledger dedupes. Scope the entry to the project/conversation the server keys on.
5. **Scope mapping**: prompt creation is server-deduped per project → use `scopeType:'project'` with the
   project id. Conversation-bound actions may use `scopeType:'conversation'`. The outbox's `commandId` is
   globally unique locally (stricter than the server's per-project uniqueness) — deliberately so a reused
   id can never alias across scopes.
6. **Host hooks**: on a session-expiry response the module auto-pauses; on successful re-auth call
   `resume({authVerified:true})` then `flush()`. Call `flush()` opportunistically after enqueue, on
   reconnect, after re-auth, and optionally on a host timer (the module has no timer). Render
   `conflicts()`/`list()`/`counts()` in the UI for user-visible state.

Not done in this workstream: no edits to `app.js`, `src/index.js`, auth/session code, UI, migrations, or
any queue code; no HTTP route calls this service; no scheduler/timer; no real network/auth test.

---

## 5. Tests and verification

Scoped suite (new test file, temp SQLite file via `@shall/shall-store openStore`, injected clock + fake
executor; no network/timers/mocks of the store):

```
node --test packages/shall-product/test/offlineOutbox.test.js
# tests 29 | pass 29 | fail 0 | duration ≈ 0.19s
```

29 tests cover, in order:

1. **Enqueue / serialization / validation (5):** idempotent replay + fingerprint conflict; 160-char
   commandId contract; non-JSON/circular/non-object/oversized payloads; credential key/value rejection
   without echoing secrets; scope/kind/attachment/limit validation.
2. **State machine, ack, ordering, conflict, backoff (8):** transition allow-list; single acks + no-op
   repeats + result; per-scope head-of-line blocking with other scopes proceeding; user-visible conflict
   + accept_remote; conflict retry/discard; maxAttempts + user retry reset; failed discard unblocks;
   deterministic capped backoff + retryAfterMs extension.
3. **Ambiguity / reconciliation (6):** lease expiry → late result dropped → status query acks with one
   execute/effect; thrown ambiguous error → pending poll → acked without re-execute; queryStatus
   not_found → same-commandId retry + receiver-side dedupe (one prompt row); missing `queryStatus` parks
   (no blind execute); explicit `pending` result reconciles without re-execute; queryStatus conflict /
   failed resolve the entry without re-executing.
4. **Attachments (3):** host-reported progress gating (monotonic, checksum, idempotent, incomplete
   rejected); executor-driven partial upload failure → durable offset → resume → execute once; invalid
   upload replies never mark complete and respect maxAttempts.
5. **Session / authorization gate (3):** 401 session expiry pauses, keeps entries, rolls back attempts,
   requires `authVerified`; 403 revocation + generic 403 pause and stay pending; explicit offline/manual
   pause + unauthenticated-proof resume.
6. **Pure helpers / durability / privacy (4):** classify/redact bounds; reopen DB retains entries, gate,
   attachment progress and needsReconcile (reconciles without re-execute after reopen); executor error
   messages/conflict text never persist secrets, list omits payload; oversized/credential-shaped results
   omitted.

Regression / broader checks on the same base + branch:

```
npm test --workspace=@shall/shall-product
# tests 434 | pass 434 | fail 0  (includes the 29 new tests; ~5.3s)
node --test apps/local-runtime/test/v62-prompt-queue.test.js
# tests 5 | pass 5 | fail 0  (queue pagination/order regression; no queue code changed)
```

No existing file was modified (`git diff --name-only 2a706cd..HEAD` shows only the three new scope files).
`npm run secret-scan` → passed: 1001 tracked text files, 0 findings (synthetic credential fixtures in the
test are assembled at runtime, so no literal token-shaped string is committed).
The full multi-workspace `npm test` / runtime E2E suites were not run by this worker (out of scope; no
existing runtime code touched). No new dependencies were added.

---

## 6. Limits, follow-ups and honest gaps

- **Not wired.** No runtime route, auth/session middleware, UI, or scheduler calls `OfflineOutboxService`.
  The executor is injected by tests only. Integrator still needs the host adapter described in §4 and
  (optionally) `export * from './offlineOutbox.js'` in `packages/shall-product/src/index.js` (out of scope).
- **No migration file.** Tables `shall_offline_outbox*` are created idempotently in the constructor
  (`CREATE TABLE IF NOT EXISTS`), following the module-owned-schema precedent. If the project requires all
  schema through migrations, add an additive migration later; nothing existing is altered today.
- **Exactly-once is conditional.** The outbox has one durable row per `commandId`, always resends the same
  id, and status-first reconciliation prevents duplicate re-sends in the tested cases. If the receiver is
  not idempotent (e.g. a `queryStatus` wrongly answers `not_found` after applying) a duplicate remote
  effect is still possible. The prompt queue's current dedupe keys on project + commandId + `prompt_text`
  and only covers prompt creation; other actions depend on the `v65q:` ledger. The outbox cannot supply a
  distributed transaction or a signed exactly-once guarantee.
- **No automatic retry loop/timer.** Callers must call `dispatchNext`/`flush` with a `now` (a host timer or
  reconnect event). `flush` uses one fixed `now`; time-based retries only become due when the caller passes
  a later clock. Default backoff is jitter-free (deterministic).
- **Lease semantics.** Claims use `leaseMs` default 30 s (max 1 h). If an executor call runs longer than the
  lease and a concurrent caller passes a later `now`, the entry can be recovered and re-queried/re-executed
  (same commandId); the stale sender's late result is dropped. Set executor request timeout below `leaseMs`.
  Two simultaneous dispatchers are safe by the conditional claim UPDATE, but this is single-process design
  (SQLite handle per process; no cross-device coordination).
- **Ordering trade-off.** Only per `(scopeType, scopeId)` ordering; no cross-scope ordering. Head-of-line
  blocking is deliberate: a failed/conflicted/retrying/incomplete head holds up all later entries in its
  scope until resolved. `flush`/`dispatchNext` still proceeds with other scopes.
- **Missing `queryStatus`.** An ambiguous entry parks forever (bounded re-check backoff) with
  `lastErrorCode='status_query_unavailable'` and `needsReconcile=true`; there is no “force re-execute”
  escape hatch and `resolve()` does not apply to pending entries. That is fail-safe by design; supply
  `queryStatus`, or pause/cancel outside this module. Status polling itself is unbounded in count (read-only,
  capped backoff), by design.
- **Attachments.** Only metadata/progress is tracked; bytes/local files are the uploader's responsibility
  (not stored, not encrypted). The uploader must be idempotent on `(attachmentId, offset)`; the outbox
  validates reported byte counts, completion and optional sha256. Max 32 attachments × 10 GiB each.
  One dispatch performs at most 64 upload-hook steps; more progress is continued on the next dispatch.
- **Payload privacy.** Payload/result/conflict text lives plaintext in the local SQLite DB; this module does
  not encrypt at rest. Secret scanning is pattern/key based (high-confidence only), not a full DLP; do not
  put credentials in payloads. `includePayload:true` returns raw payload by explicit opt-in.
- **Retention.** No deletion/compaction API; acked/event rows accumulate (bounded per-row sizes). A host
  retention job or a later migration-owned cleanup can prune old rows outside this scope.
- **No live auth or network verification.** 401/403/revocation and disconnects are simulated through fake
  executors; no Google/session system, real relay, or HTTP route was exercised. `authVerified` is a host
  assertion, not proof; the module doesn't authenticate anything.
- **Prompt queue integration is conceptual.** The outbox never imports the runtime; a real `executor` and
  `queryStatus` adapter for `POST/GET /api/v1/prompts` remains to be written and tested end-to-end by the
  integrator.

---

## 7. Verification commands used

```
git rev-parse --show-toplevel          # .worktrees/worker-121-offline-outbox
git branch --show-current              # swarm/v64-offline-outbox
git rev-parse HEAD                     # 2a706cd7be0197b504d8431d4e1a8ec0746850e0 (base)
node --check packages/shall-product/src/offlineOutbox.js
node --test packages/shall-product/test/offlineOutbox.test.js
npm test --workspace=@shall/shall-product
node --test apps/local-runtime/test/v62-prompt-queue.test.js
npm run secret-scan                    # passed: 1001 tracked text files, 0 findings
git status --short                     # only the three new path entries before commit
```
