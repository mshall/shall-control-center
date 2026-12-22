# V6.4 O01 — offline outbox runtime wiring (w123) — handoff

**Worker:** w123-outbox-wire · **Branch:** `swarm/v64-outbox-wire` · **Worktree:** `.worktrees/worker-123-outbox-wire`
**Base:** `bdc0f7bd51c8dedab97e9c0c269a0b8d3a47da0c` · **Date:** 2026-12-22 (Asia/Dubai)
**Status:** BUILT + FIXTURE_TESTED (real Hono routes, temp SQLite, loopback-IdP two accounts, VM UI) — not merged, not pushed, no live Google/browser pass.
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-outbox-wire`

**Scope files (only these changed):**

- `apps/local-runtime/src/app.js` — import, service instantiation, schema ensure, auth-gate pass-through, routes, executor, runtime export
- `apps/local-runtime/src/v3-client.js` — sidebar/footer outbox indicator, reconnect panel, conflict decisions, composer offline fallback
- `apps/local-runtime/src/v3-style.css` — token-only indicator/panel styles
- `apps/local-runtime/test/v64-outbox-runtime.test.js` (NEW) — backend route tests (legacy + configured auth two-account)
- `apps/local-runtime/test/v64-outbox-ui.test.js` (NEW) — VM client test (real `v3-client.js` source, mocked fetch)
- `docs/implementation/workstreams/v64-outbox-wire.md` (this handoff)

No other file is touched: no edit to `offlineOutbox.js`, `packages/shall-product/src/index.js`, migrations,
auth/session code, or queue code. No new dependency. The outbox tables remain the module-owned additive
schema (`CREATE TABLE IF NOT EXISTS` in the `OfflineOutboxService` constructor).

---

## 1. What is wired

### 1.1 Service + schema

`createApp()` constructs, immediately after `migrate(db)`:

```js
const offlineOutbox = new OfflineOutboxService(db, typeof outboxNow === 'function' ? { now: outboxNow } : {});
```

and returns it as **`runtime.offlineOutbox`**. Constructing the service runs its DDL, so the four
`shall_offline_outbox` / `_attachments` / `_events` / `_state` tables exist before any route is hit
(asserted in the first runtime test). `createApp({ outboxNow })` is an optional test clock seam.
`runtime.closeOfflineOutboxes()` closes the lazy per-account store handles; tests call it before cleanup.

### 1.2 Isolation model (important)

The merged `OfflineOutboxService` schema has no owner column (only `scopeType/scopeId`), and its
`flush()/dispatchNext()` walks one store globally. To make an authenticated flush safe without editing the
module, the runtime partitions **stores**:

| Principal | Outbox store |
| --- | --- |
| auth unconfigured (legacy local mode) | main canonical store → `runtime.offlineOutbox` |
| configured auth, **instance owner** | main canonical store → `runtime.offlineOutbox` |
| configured auth, any other account | lazy per-account SQLite file `<dataDir>/outbox-accounts/<sha256(accountId)[:32]>.sqlite`, same `OfflineOutboxService` + schema |

Consequences (deliberate, documented limits):

- A flush with B's session can only see B's queue; it can never dispatch A's pending entry under B's
  identity. Gates/pauses are also per store (per account), so one account pausing does not pause another.
- Every handler additionally re-authorizes the explicit scope or the stored entry against w58 on every
  call: `authzRequire(ctx, {type:'project'|'conversation', id, action:'read'|'write'})`.
  Lists/counts/conflicts/events are filtered to accessible scope ids (`authzAccessibleIds` for project +
  conversation) before returning; a revoked share hides the entry and blocks `resolve`.
- The main-store queue for the instance owner is shared with any pre-auth legacy queue (same principal).
- Per-account queue files are durable across restarts and are not encrypted (see limits).

### 1.3 Auth gate

`authGateAuthorizeRequest()` gets one explicit branch before the instance-owner-only fallthrough:

```js
if (path === '/api/v1/outbox' || path.startsWith('/api/v1/outbox/')) return null;
```

The live-session requirement still runs first (`principalAuthz.resolveSession(token)`) whenever auth is
configured. Unauthenticated requests get **401** before reaching a handler. There is no self-asserted
actor: a body `actor`/`ownerId`/`authorized*` field is rejected as an unknown field, and no handler reads
one. `authVerified` is a body field only in legacy local mode (see resume below).

### 1.4 Routes (all `cache-control: no-store`; JSON)

| Route | Behaviour / statuses |
| --- | --- |
| `GET /api/v1/outbox` | Metadata list. Query: `state`, `scopeType`, `scopeId`, `limit` (1..500 default 100), `offset` (≥0), `order` (`asc` default / `desc`). Response `{entries, counts:{pending,inflight,acked,failed,conflict,total}, total, conflicts, gate, paused, limit, offset, order, limits}`. Entry views omit `payload` (the module view). `counts`/`conflicts` are over accessible rows regardless of `state` filter. Invalid query → 400. |
| `GET /api/v1/outbox/events` | `{events, limit}`; optional `commandId`, `limit` (1..500 default 200). Gate events (commandId null) remain visible; other events filtered to accessible commandIds. Events contain only seq/commandId/from/to/outcome/errorCode/at (no payload/message). |
| `POST /api/v1/outbox` | Body exactly `{commandId, kind, scopeType, scopeId, payload, attachments?, maxAttempts?}` — any other field → 400. `kind` must be **`prompt.create`** (else 400 `outbox/unsupported-kind`). `payload` must be an object with non-empty string `promptText`; `payload.projectId` must be absent or equal the scope project; `payload.commandId` absent or equal `commandId` (both are then derived/injected). Scope: `project` → `scopeId` is a real project; `conversation` → conversation's project is resolved, both conversation and project write are checked. The caller must hold w58 `write` on that scope (legacy owner when auth unconfigured). `attachments` accepts the module metadata shape (validated; see progress route). Secrets: the service's canonical-JSON validation rejects credential-shaped keys/values → 400 `outbox/secret-rejected` with only `details.path` (never the value). Same id+same action → **200** `{entry, duplicate:true}`; new → **201** `{entry, duplicate:false}`; same id+different action → 409 `outbox/command-id-conflict`. Other 400s: invalid-command-id/scope/payload, invalid attachments/maxAttempts. Unknown project/conversation → 404. |
| `POST /api/v1/outbox/flush` | Safe delivery loop, body `{}` or `{limit}` (1..200, default **50**). Uses only the in-process prompt-create executor below. Returns the module `flush` result plus `gate`: `{processed, results, stopped, pauseReason?, counts, gate}`. With a paused gate: `processed:0, stopped:'paused', pauseReason`. No arbitrary HTTP: only `app.request('http://localhost/api/v1/prompts', …)`. |
| `POST /api/v1/outbox/pause` | `{reason?}` ∈ `OUTBOX_PAUSE_REASONS` (default `manual`); 400 otherwise. Returns `{gate}`. First pause wins (module rule). |
| `POST /api/v1/outbox/resume` | `{authVerified?}`. Auth-kind pause (`session_expired` / `revoked` / `auth_required`): **configured auth** ignores the client field and requires the live, DB-resolved first-party session (middleware context + re-resolve of the cookie token); the client's `authVerified:true` alone cannot lift it (no session → 401; wrong account → its own gate). **Legacy unconfigured mode** requires explicit `authVerified:true`, else 403 `outbox/auth-required` (module contract). `offline`/`manual` pauses resume without proof. Returns `{resumed, gate}`. |
| `POST /api/v1/outbox/gate` | `{paused: boolean, reason?}`. `true` = pause (same reasons as pause endpoint); `false` = the same server-verified resume logic. Non-boolean → 400. Returns `{paused:true, gate}` or the resume shape. |
| `POST /api/v1/outbox/:commandId/resolve` | `{action}` ∈ `retry` / `discard` / `accept_remote`. Entry must exist in the caller's store (404) and its scope must still be writable. Calls `OfflineOutboxService.resolve`; returns `{entry, resolved: action}`. Invalid action → 400, already resolved → 409 `outbox/already-resolved`, non-resolvable state → 409 `outbox/not-resolvable`, accept_remote on failed → 400 `outbox/invalid-resolution`. |
| `POST /api/v1/outbox/:commandId/attachments/:attachmentId/progress` | `{uploadedBytes, complete?, checksum?}` → `recordAttachmentProgress`; returns `{attachment, entry}`. Monotonic/checksum/size rules come from the module (400/409 via its codes). Only metadata/progress — no bytes are stored or uploaded here. |

`OutboxError` codes map to HTTP status via `OUTBOX_HTTP_STATUS` (400 input/validation, 404 not-found,
409 conflicts/not-resolvable/already-resolved/regression, 413 payload-too-large, 403 auth-required,
500 internal/store) and always answer `{error, code, details?}` with `details` limited to the module's
JSON-path/ids. Unknown non-`OutboxError` throws keep normal runtime error behaviour.

### 1.5 Prompt executor (only `prompt.create`)

`createOutboxPromptExecutor(c)` builds the executor passed to `flush`:

- **execute(entry)** — guards `entry.kind === 'prompt.create'` (else `failed/unsupported_kind`), then calls
  `app.request('http://localhost/api/v1/prompts', {method:'POST', headers:{content-type, cookie,
  authorization?, x-shall-token?}, body: JSON.stringify({...entry.payload, projectId, commandId:entry.commandId})})`.
  It forwards **the caller's own** cookie / API-token header (never a new identity, never an outbound
  request), so the existing prompt route's validation, permission-mode checks, scope/execute checks,
  same-project `commandId` dedupe (body `commandId` + prompt route logic) and `scheduler.kick()` all apply
  unchanged. Outcomes: 200/201 → `acked` with `{id, position, idempotent, status}`; 409 → `conflict`
  (`command_conflict`, sanitized generic message); 401/423 → `paused/session_expired`; 403 → `paused`
  (`revoked` when the code says revoked/suspended, else `auth_required`); 429/5xx → `retry` (honours
  Retry-After, bounded); other 4xx → `failed`; anything else → `pending`. Error messages/stacks are
  never stored — only a bounded `code` token (`data.code` or `http_<status>`).
- **queryStatus(entry)** — read-only lookup directly in `prompt_runs` by `project_id` +
  `json_extract(metadata_json,'$.commandId')`. Found with the same `prompt_text` → `acked`
  `{id, position, status, idempotent:true}`; found with different text → `conflict/command_conflict`;
  none → `not_found` (the module then re-executes the SAME commandId, relying on the prompt route's
  dedupe). This makes ambiguous/retried sends reconcile without duplicate prompt rows.

Only `prompt.create` is accepted at enqueue, so no other kind can be planted in the store; the executor
still fails closed on any other kind it might encounter.

### 1.6 Client UI (v3-client.js + v3-style.css)

- **Sidebar indicator** `#v3-outbox-indicator` is inserted as its own row directly above
  `#v3-sidebar-footer` (falls back inside the footer when detached). It shows a state dot + label
  (`Offline`, `Paused (reason)`, `Reconnecting`, `Conflicts`, `Failed items`, `Outbox clear`) and the
  counts `N pending · N failed · N conflict`; `data-state` is set for styling; accessible `aria-label` +
  `title`. It opens the outbox panel (modal). Works in the collapsed rail (copy hidden, dot remains).
- **Panel** (reuses `openModal`): status badge + pending/failed/conflict/delivered counts, pause reason +
  timestamp, error/notice lines, actions **Retry delivery now** (flush), **Pause outbox** / **Resume
  outbox**, **Refresh**, **Close**. Conflicts and failed entries are listed under “Needs a decision” with
  state-appropriate buttons (conflict: Retry / Accept server version / Discard; failed: Retry / Discard;
  pending: none). Other entries are listed under “Recent actions” (max 50 shown). It never displays
  payload text, tokens or credentials; conflict messages are the module-redacted string, HTML-escaped.
- **Offline / online**: `window` `online` → refresh, resume **only** an `offline` gate, then flush;
  `offline` → indicator turns Offline immediately and a best-effort `pause {reason:'offline'}` is sent
  (the local runtime may still be reachable while the browser is offline; failure is fine). A `manual`
  or auth pause is never auto-resumed. A 20 s poll only refreshes metadata.
- **Composer fallback (normal path unchanged)**: `sendPrompt()` keeps its existing
  `post('/api/v1/prompts', payload)` flow. Only when that call throws a **network** error
  (`isOutboxNetworkError`: no HTTP status and `navigator.onLine === false` or a fetch `TypeError`) and the
  payload + commandId were fully built does it `POST /api/v1/outbox` with `kind:'prompt.create'`,
  `scopeType:'project'`, `scopeId: payload.projectId`, the **same payload and commandId**, and only then
  clears the composer/draft. If enqueue also fails, text + `state.pendingCommand` stay so the next retry
  reuses the same commandId (the outbox enqueue is idempotent; no duplicate enqueue). A real HTTP 4xx/5xx
  from the prompt route is **not** queued — it toasts exactly as before. A network failure during the
  attachment upload loop (before a payload exists) is reported honestly and is not queued.
- **Account switch / lock / sign-out**: `resetWorkspaceMemory()` clears outbox entries/counts/gate and
  re-renders the indicator, so the previous account's queue metadata never flashes.
- CSS is appended under `/* V6.4 O01 — offline outbox ... */`, token-only (`var(--line)`, `var(--surface)`,
  …; no fixed hex colours, no `url(` / `@import`), no `data-settings-section` (canonical 15 Settings
  sections untouched). No existing CSS rule was changed (the account-UI test's exact side-foot rules
  remain).

---

## 2. Tests / evidence

New files:

```
node --test apps/local-runtime/test/v64-outbox-runtime.test.js   # 8 tests
node --test apps/local-runtime/test/v64-outbox-ui.test.js        # 5 tests
```

Runtime suite (real routes, temp SQLite files, loopback IdP, no mocks of the store/auth service):

1. **legacy schema** — `runtime.offlineOutbox instanceof OfflineOutboxService`; all four tables present
   before any route; readiness still 200; empty list/counts metadata; no-store.
2. **legacy validation/idempotency** — unknown body field (actor spoof) 400; only `prompt.create`;
   missing prompt/mismatch project/unknown project/bad JSON/oversized commandId/maxAttempts → 400/404;
   secret key → 400 `outbox/secret-rejected` with only `details.path` and no value echo; same body replay
   → 200 duplicate; same id different body → 409; list/counts; invalid state query → 400.
3. **legacy delivery** — flush → 1 acked, exactly one `prompt_runs` row, same `commandId` in
   `metadata_json`; second flush no-op; deleting the outbox row and re-enqueueing the same id+text reaches
   the prompt route and returns `idempotent:true` with still one prompt row; events have only the audit
   fields and no prompt text; resolve on acked → 409 not-resolvable; bad action 400; unknown id 404.
4. **conflicts/failures** — pre-existing server row with same commandId/different text → flush `conflict`
   with 3 resolution options; blocks later same-scope entry; `retry` → pending (attempts 0) → conflict
   again; `discard` → failed+discarded, unblocks next entry which acks; `accept_remote` → acked+
   accepted_remote without a prompt row; unknown model failure → failed `model/not-found`;
   accept_remote→400 invalid-resolution; retry→pending; flush→failed; discard→discarded; retry→409
   already-resolved.
5. **pause/gate/resume + attachments** — manual pause blocks flush and keeps the entry, resume flushes;
   gate toggle; invalid gate/reason 400; legacy `session_expired` pause refuses resume without
   `authVerified:true` (403, gate still paused), accepts with it; attachment metadata blocks flush;
   progress 2 bytes → uploading; regression → 409; complete with checksum → complete; flush acks.
6. **auth two-account isolation** — anon/forged cookie → 401; owner A enqueues A project; second org owner
   B enqueues B project, is denied A's project (`authz/*`, 403/404, no row); each list/counts only its
   own; B resolve A's id → 404; B events exclude A's commandId; B flush processes only B (B prompt row
   created, A project prompts 0); owner flush only A; `runtime.offlineOutbox` holds A but not B; a
   per-account `.sqlite` file exists under `<dataDir>/outbox-accounts`.
7. **auth resume** — pause `session_expired` as owner; resume with `{authVerified:true}` and no cookie →
   401; same claim from B cannot lift A's gate (per-account gate, `resumed:false`); owner's live session
   with `{authVerified:false}` → 200 resumed; paused gate blocks flush; `revoked` pause; resume;
   flush acks; `/gate {paused:false}` also uses the server session.
8. **share scope** — owner grants B project read+write share via `/api/v1/shares`; B can enqueue for the
   shared project through its own queue; revoke → list/counts hide it and resolve is denied.

VM UI suite (real client source sliced at the init boundary, real route/sidebar/discover/update/logo
modules, DOM shim, mocked fetch; no browser):

1. static wiring contract + token-only CSS + no payload display;
2. indicator states/counts, one online/offline listener pair, panel contents (conflict buttons, pause,
   flush) after an outbox refresh;
3. conflict row buttons; failed row has no accept_remote; pending row no resolution; HTML escaping of
   conflict message and commandId; paused panel shows Resume;
4. composer network error → single outbox POST carrying the **same commandId** as the failed prompt POST,
   composer cleared only after durable enqueue; two failed attempts then success reuse one commandId;
   HTTP 400 is not queued and leaves the text;
5. offline pauses (`reason:'offline'`), online resumes an offline gate then flushes (resume before
   flush), manual gate is not auto-resumed, gate/resolve/encode paths.

Also run (same branch): existing client UI suites (account, shares, sidebar, queue-goals, settings
registry, repair UI) → 74 pass / 0 fail; full `apps/local-runtime` suite and `secret-scan` results are
included in the commit report (see final summary). `packages/shall-product` offline outbox tests
(29) were run unchanged.

**Final verification on the committed tree (2026-12-22, after the last edit):**

```
node --test apps/local-runtime/test/v64-outbox-runtime.test.js apps/local-runtime/test/v64-outbox-ui.test.js
# tests 13 | pass 13 | fail 0
npm test --workspace=@shall/local-runtime
# tests 805 | pass 790 | fail 0 | skipped 15 (the usual live-browser/live-model skips)
npm test            # all workspaces
# tests 1754 | pass 1737 | fail 0 | skipped 17
npm test --workspace=@shall/shall-product
# tests 434 | pass 434 | fail 0 (includes the unchanged 29 offlineOutbox tests)
npm run secret-scan
# passed: 1008 tracked text files, 0 findings
```

---

## 3. Limits / honest gaps

- **Per-account storage is an app.js-level partition, not a schema change.** Non-owner accounts use
  `<dataDir>/outbox-accounts/<hash>.sqlite`; the instance owner/legacy uses the canonical store. The
  outbox module itself is unmodified. If a later migration adds an owner column, this partition can be
  collapsed. The files are plaintext local SQLite like the main store (no encryption at rest).
- **Only `prompt.create`.** Queue cancel/priority/etc. are not queueable here; `kind` is restricted at
  enqueue and guarded in the executor. No arbitrary URL/method execution exists.
- **Attachments: metadata only.** The progress route records byte counts/complete/checksum; byte upload
  and file resolution are the caller's job (existing `/api/v1/attachments` upload route). The composer
  does **not** queue local files offline — a network failure before any prompt payload exists is reported
  honestly and the files stay attached in the composer. Attachments already uploaded before the prompt
  POST failed are carried via `payload.attachmentIds` (their metadata is not re-registered).
- **No server timer / background loop.** Flush runs only when a client calls it (UI: online event,
  button). The 20 s poll only refreshes metadata (does not auto-flush). Backoff scheduling is the
  module's deterministic clock; `outboxNow` is a test seam.
- **Flush limit** default 50 / max 200 per HTTP call (`limit` body); list limit 500; events limit 500;
  the UI requests the latest 100. Visibility filtering for non-owner pages through up to 100 000 rows
  (defensive bound) before applying pagination.
- **Auth verification is session liveness, not re-consent.** In configured-auth mode, resuming an
  auth-kind pause requires a live DB-resolved first-party session (cookie). A `revoked` pause caused by
  a 403 on a resource can be resumed while the session is still valid; a re-attempt will simply 403
  again and re-pause. The client `authVerified` boolean is ignored in that mode. Legacy local mode still
  accepts the explicit local assertion (there is no auth to verify). No live Google OAuth/real account
  was exercised — only the multi-signal loopback test IdP.
- **Gate pauses are per store/account**, not global across accounts; there is no cross-device queue
  coordination (single-process SQLite design of the module).
- **Conflict/executor error text** is limited to the module's sanitized message / bounded code; the
  executor never stores a server error message or stack. Payloads remain plaintext in the local SQLite
  file; the module's key/value pattern scan is not a full DLP. The UI never lists payload text or
  credentials.
- **`resolve retry` does not itself flush.** The entry returns to pending; the UI tells the user to
  press “Retry delivery now” (or the next online/flush call dispatches it). Retry resets attempts per the
  module.
- **Not done:** no live Chromium pass for the new panel (VM only for the client; existing Playwright
  suites may be run by the integrator), no physical-device/offline-network test, no migration file, no
  push/merge (integrator only), no edits to the O01 module/index/migration/auth code.
- **Timeline tools were not available in this worker runtime** (no timeline_tree/timeline_tasks tool in
  the registry): tree `tree-4f4d64d567ae884a` / task `v64-outbox-wire` status is reported here; the lead
  owns the timeline update.

---

## 4. Commands

```bash
cd .worktrees/worker-123-outbox-wire
node --check apps/local-runtime/src/app.js
node --check apps/local-runtime/src/v3-client.js
node --test apps/local-runtime/test/v64-outbox-runtime.test.js
node --test apps/local-runtime/test/v64-outbox-ui.test.js
node --test apps/local-runtime/test/v64-account-ui.test.js apps/local-runtime/test/v64-shares-ui.test.js \
  apps/local-runtime/test/v65-sidebar-ui.test.js apps/local-runtime/test/v65-queue-goals-ui.test.js \
  apps/local-runtime/test/v65-settings-registry.test.js apps/local-runtime/test/v64-repair-ui.test.js
npm test --workspace=@shall/local-runtime
npm test --workspace=@shall/shall-product
npm run secret-scan
git diff --stat bdc0f7b..HEAD
```
