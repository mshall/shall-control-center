# V7 D3 follow-up — owner Command Inbox for mobile `submit_prompt` commands

**Status:** BUILT · FIXTURE_TESTED · LIVE_CHROMIUM_TESTED (opt-in) — the mobile command acceptance → owner execution gap is closed: an owner-authenticated inbox lists pending mobile commands, **Execute once** creates one real durable prompt through the existing owner `POST /api/v1/prompts` route semantics, then records the host receipt the phone sees; **Reject with reason** settles rejected with no prompt.
**Branch:** `swarm/v7-mobile-commands` · **Base:** `7b667a0` · **Timeline:** `tree-5b69afa374319480` · task `d3-mobile-travel`
**Brief:** w230/w243 accepted mobile `submit_prompt` commands as `pending` only and required an owner to settle them with a receipt. A generic owner ack could mark one executed without creating anything. This slice adds the missing safe, exactly-once owner execution/rejection path and its Settings UI.

## 1. Scope files (exact)

| File | Change |
|---|---|
| `apps/local-runtime/src/v7RemoteRuntime.js` | additive — command-inbox constants, stable prompt idempotency-key helper, derived read-only inbox view/policy (`listCommandInbox`, `commandInboxEntry`), additive `status.commands.inbox` policy block. Pure `remoteControl.js` is untouched. |
| `apps/local-runtime/src/app.js` | additive — owner routes `GET /api/v1/remote-control/command-inbox`, `POST …/command-inbox/:deviceId/:clientCommandId/execute`, `POST …/command-inbox/:deviceId/:clientCommandId/reject`; additive `inbox` on `GET /api/v1/remote-control/commands`; in-flight lock that also blocks a racing ack / device revoke / credential revoke; in-process prompt creation through the existing `POST /api/v1/prompts` route; receipt settlement through `service.acknowledgeCommand`. |
| `apps/local-runtime/src/v3-client.js` | additive — Settings → Remote Control **Command inbox — pending owner action** section: pending rows with device/scope/redacted prompt/commandId/expiry, owned-project select, reject-reason input, **Execute once…** confirm and **Reject with reason…** confirm, dedicated-flow rows read-only, full re-read after action. Existing read-only Commands history list stays unchanged. |
| `apps/local-runtime/src/v3-style.css` | additive — `.v7r-inbox-*` theme-token styles + mobile collapse/38px tap targets. |
| `apps/local-runtime/test/v7-mobile-commands.test.js` | **NEW** — 5 tests: temp SQLite × 67 migrations, loopback IdP owner/non-owner, temp dataDir, real mobile pairing/transport, race/failure/ack-recovery, oversize post-redaction prompt, static UI contract. |
| `apps/local-runtime/test/v7-mobile-commands-live-e2e.test.js` | **NEW** — 1 opt-in Chromium E2E (1440×900 → 390×844): owner Settings → Remote Control → Command inbox, select project → Execute once dialog → prompt + receipt, Reject with reason → rejected/no prompt, re-read. |
| `reports/evidence/v7-mobile-commands-live-e2e.json` | **NEW** — live evidence (`ok:true`, synthetic only, no raw device credential). |
| `reports/screenshots/v7-mobile-commands-01..04-*.png` | **NEW** — 4 screenshots (pending inbox, after execute, after reject, empty mobile width). |
| `docs/implementation/workstreams/v7-mobile-commands.md` | this handoff. |

**No migration.** No change to `packages/shall-remote/src/remoteControl.js`, `remoteMobile.js`, `/remote/` page, relay, or any unrelated Settings card. Only additive fields/routes; the legacy w230/w233 contracts remain.

---

## 2. API — owner-authenticated command inbox

All three routes sit behind the existing `/api/v1/remote-control/*` owner-only branch of the central auth gate: signed-out → **401 `auth/not-signed-in`**, another signed-in account → **403 `authz/forbidden`**, a paired-device bearer is **not** an owner credential (401). Every response is `cache-control: no-store`. No body actor/owner/tenant is trusted.

### 2.1 `GET /api/v1/remote-control/command-inbox`

Returns the derived inbox:

```
{ schema: 'shall.v7RemoteCommandInbox.v1', generatedAt, ttlMs: 86400000,
  limits: { maxPromptChars: 20000 },
  executableKinds: ['submit_prompt'],
  dedicatedFlowKinds: ['approve_scoped', 'emergency_stop'],
  projects: [{ id, name, workspaceId, workspaceName }],
  commands: [ { clientCommandId, commandId, deviceId,
                device: { deviceId, label, name, platform, state, scopes },
                kind, scope, status, acceptedAt, expiresAt, expired, ttlMs,
                promptText, promptLength, promptRedacted: true,
                projectId, projectHintOnly, executable, blocker,
                readOnly, requiresExplicitConfirmation } ],
  count, total, note }
```

- `commands` is only `status === 'pending'` pure command records, newest first (up to 200 returned; `total` is the full pending count). `projects` is the owner-tenant project list (the explicit target choices).
- `expiresAt = acceptedAt + 24h` is derived policy — the pure core command record is **not** mutated and no journal entry is added. An expired command remains `pending` in the core but `expired:true, executable:false, blocker:'command_expired'`.
- `device` is the active credential view when one exists; after revoke/expiry it shows the state (`revoked`/`expired`) and `executable:false, blocker:'device_inactive'`. Scopes are display-only; execution re-checks for an **active** credential carrying `submit_prompts`.
- `promptText` is the **stored, secret-redacted** command payload from the pure core (`redactSecretsDeep` at submission). The owner view never reveals or re-derives unredacted input. `projectId` is only a phone-supplied hint (the current phone page sends only `prompt`; the UI preselects a valid hint but execution always uses the owner's explicit choice).
- `blocker`: `null` (executable) · `command_expired` · `device_inactive` · `scope_denied` · `prompt_too_long` · `prompt_invalid` · `dedicated_flow_required` · `command_already_settled` (the last only in the single-entry helper).

`GET /api/v1/remote-control/commands` keeps `commands / count / total` unchanged and adds **`inbox`** = the same object. The Settings UI reads the inbox from this response, so its existing 7-GET load and zero-timer/no-polling behaviour are unchanged; the dedicated GET is the standalone API (and what tests exercise).

`GET /api/v1/remote-control/status` adds an additive `commands.inbox` policy block `{ ttlMs, maxPromptChars, executableKinds, dedicatedFlowKinds, ownerExecutionRequiresExplicitConfirmation }`.

### 2.2 `POST /api/v1/remote-control/command-inbox/:deviceId/:clientCommandId/execute`

Body: `{ confirm: true, projectId, workspaceId? }`.

1. **Explicit owner confirmation** is required (`confirm === true`, else 400 `command_confirmation_required`). `projectId` is required (400 `command_project_required`); an optional `workspaceId` must equal the project workspace (409 `command_project_workspace_mismatch`).
2. **Command gate (all re-read at execute time):**
   - command exists for exactly that `(deviceId, clientCommandId)` → else 404 `command_not_found` (so another device's id is indistinguishable from unknown);
   - `kind === 'submit_prompt'` → else 409 `command_not_executable` (`approve_scoped`/`emergency_stop` never execute here);
   - `status === 'pending'` → else 409 `command_already_settled`;
   - within 24h expiry → else 409 `command_expired`;
   - stored prompt non-empty and `<= maxPromptChars` (default 20,000) → else 400 `command_prompt_invalid` / `command_prompt_too_long`;
   - the device still has an **active** credential carrying `submit_prompts` → else 409 `command_device_inactive` / 403 `command_scope_denied` (revoke device/credential, expiry);
   - no other owner execution for this command is in flight → else 409 `command_execution_in_progress`.
3. **Project validation (owner tenant only):** the chosen project must exist via
   `projects → workspaces → organizations → users(tenant)` joined to the requesting owner's `userId`; unknown or other-tenant → 404 `command_project_not_found`. No owner-tenant project id is ever taken from the phone payload for execution.
4. **Exactly-once prompt creation:** inside a per-command in-flight lock, a stable prompt-route idempotency key
   `mobile:<sha256(deviceId \0 clientCommandId).slice(0,48)>` is computed. Before creating, the handler looks up any `prompt_runs` row with that `metadata_json.commandId` **across all projects**:
   - none → it calls the existing owner prompt route **in-process**:
     `POST http://localhost/api/v1/prompts` with the caller's forwarded `cookie` / `authorization` / `x-shall-token` and a body containing **only** `{ promptText: <stored prompt>, projectId, commandId: <stable key> }`. The owner route re-derives the actor server-side and performs the same validation, atomic transaction (conversation ensure, `prompt_runs` insert, execution context, goal/attachment handling, initial steps), `metadata_json.commandId` write, and `scheduler.kick()` as a desktop prompt submit. The raw mobile payload is never spread into the body — a phone cannot inject mode/goal/attachments/policy fields.
   - found (recovery retry after a crash or after the prompt committed but `acknowledgeCommand` failed) → it settles that existing prompt, **even if the retry requested a different project**; it does not create another prompt. Different stored prompt text under the same key → 409 `command_prompt_conflict`.
   - prompt-route failure → the route's 4xx is forwarded (5xx becomes 502), `command` stays `pending`, `receipt:null`, `executed:false`, no receipt is written. `promptCreated:false` / `settled:false` is returned. The owner can retry.
5. **After the prompt transaction commits**, `service.acknowledgeCommand({deviceId, clientCommandId, outcome:'executed', receipt})` is called. The receipt is:
   `{ kind:'prompt_created', summary, status, promptId, projectId, workspaceId, conversationId, promptCommandId, queuePosition, source:'owner_command_inbox', executedBy:<server-derived owner actor>, executedAt }`.
   `executedBy` comes from `v7RemoteOwner(c).actorId` (`acct:<accountId>` in auth-configured mode, `bootstrap-owner` in legacy local mode); any body `executedBy` / `actorId` / `owner` is ignored.
   The response is `{ command: <settled executed record>, receipt, prompt: {id, projectId, workspaceId, conversationId, status, queuePosition}, idempotent }`.
6. **Only that ack** moves the mobile command to `executed:true` with a non-null receipt. The phone's `GET /api/v1/remote-mobile/commands` poll, `/sync` replay (`command.settled`) and refreshed snapshot queue then reflect the executed command / created prompt. A duplicate Execute after settlement is 409 `command_already_settled`; no second prompt is created (tested sequentially and as a concurrent double click).

**Concurrency / revoke race:** a single in-memory, per-app set holds one lock per `(deviceId, clientCommandId)` from before prompt creation until settlement. While it is held, a concurrent execute gets 409 (`command_execution_in_progress` / `command_already_settled`), the legacy owner ack route gets 409, and **device/credential revoke gets 409** (`command_execution_in_progress`, retry after execution settles) so a revoke cannot be acknowledged while a prompt is created after it. If revoke wins first, execute sees `command_device_inactive` and creates nothing. Both race orders are tested: at most one prompt and a consistent command state every time.

### 2.3 `POST /api/v1/remote-control/command-inbox/:deviceId/:clientCommandId/reject`

Body: `{ reason }` (required, trimmed, 1–400 chars; else 400 `command_reject_reason_required` / `command_reject_reason_too_long`).

- Only `pending` `submit_prompt` commands are rejectable here; other kinds need their dedicated flow (409 `command_not_executable`), already settled → 409 `command_already_settled`.
- **Allowed after device revoke and after expiry** (the owner can still dismiss a pending command safely); an in-flight execution cannot be rejected concurrently (409 `command_execution_in_progress`).
- Calls `service.acknowledgeCommand({ outcome:'rejected', receipt, detail: reason })` with
  `{ kind:'command_rejected', summary:'Rejected by owner: <reason>', status:'rejected', outcome:'rejected', executed:false, reason, rejectedBy:<server-derived owner actor>, rejectedAt }`.
  No prompt row, conversation or provider call is created. `executed` stays `false`. A second reject is 409 (our pre-check refuses a re-settle even though the pure core would call the same outcome a duplicate).
- The phone poll sees `status:'rejected'`, `executed:false` and the reason receipt; replay publishes `command.settled` with `outcome:'rejected', executed:false`.

### 2.4 Read-only dedicated-flow kinds

Pending `approve_scoped` and `emergency_stop` commands are listed in the inbox with `executable:false, blocker:'dedicated_flow_required', readOnly:true, promptText:null`. Both the execute and reject inbox routes return 409 `command_not_executable`; their existing paths are unchanged (scoped approval decisions; `/api/v1/remote-mobile/emergency-stop` → existing `emergencyControl` bridge). The UI renders them as **read-only — Needs its dedicated flow** with no Execute/Reject controls.

---

## 3. UI — Settings → Remote Control → Command inbox

- New `data-remote-section="command-inbox"` section placed before the legacy read-only **Commands — read only** history list. The history heading and contents stay unchanged (old pinned UI/live tests still pass: no per-history-row buttons, no `data-remote-command-ack`, no timer/storage).
- Each pending `submit_prompt` row (`data-remote-inbox-row`, `data-remote-inbox-device`, `data-remote-inbox-kind`, `data-remote-inbox-executable`) shows: command id, kind/status badge, device label/name/platform/id/state, required scope, accepted/expires (with expired mark), the server-redacted prompt text (`<pre class="v7r-inbox-prompt">`, length shown), optional phone project hint, an owned-project `<select data-remote-inbox-project>`, a reason `<input data-remote-inbox-reason maxlength=400>`, **Execute once…** (`data-remote-inbox-execute`) and **Reject with reason…** (`data-remote-inbox-reject`) buttons. Non-executable rows show the blocker and disable Execute; dedicated-flow rows show read-only badges/text with no controls.
- **Execute** requires a chosen target project and prompts a native confirm dialog naming command, device, target project name/id and prompt preview; it sends `{ confirm:true, projectId }` to the execute route. **Reject** requires a non-empty reason, confirms, and sends `{ reason }`. Both call `v7RemoteAfterMutation()` → `loadSettingsRemote()` (the existing 7 owner GETs, including `GET /commands` carrying the additive inbox) and repaint from the real response. No optimistic executed state; a failed action keeps the error and re-reads.
- The inbox payload is shape-validated in `v7RemoteCommandsValid` (optional absent for older runtimes → section omitted, never fabricated); malformed rows invalidate the whole card. `ui.inboxProjects` / `ui.inboxReasons` are transient page state only (no localStorage/sessionStorage).
- CSS: `.v7r-inbox-row`, `.v7r-inbox-prompt` (pre-wrap, wrap-anywhere, max-height 260px scroll), `.v7r-inbox-form` (auto-fit grid → one column ≤620px), `.v7r-inbox-actions` (wraps, ≥38px buttons on phones). Theme tokens only; no external assets.

---

## 4. Tests + evidence

### 4.1 Fixture suite — `apps/local-runtime/test/v7-mobile-commands.test.js` (5/5)

```bash
node --test apps/local-runtime/test/v7-mobile-commands.test.js
# tests 5 · pass 5 · fail 0
```

1. **Loopback-IdP owner boundary + end-to-end execute + restart replay.** Signed-out 401 and other signed-in account 403 on list/execute/reject; device bearer 401. Owner inbox lists pending command with device/scope/redacted prompt/expiry/projects. Execute needs `confirm:true` and an owned `projectId`; bad project/body actor ignored. Success creates exactly one real `prompt_runs` row + conversation with `metadata_json.commandId`, project link and receipt (server-derived `executedBy`). Inbox empties, history shows executed+receipt. Mobile poll sees `executed:true` only with receipt; `/sync` replays `command.settled` with receipt; refreshed snapshot queue contains the created prompt. Duplicate execute and reject after execution → 409. Restart replays state: executed receipt intact, inbox empty, mobile still sees executed, one prompt row.
2. **Reject flow.** Missing/over-long reason 400 (still pending, no receipt). Reject with reason returns `rejected`, `executed:false`, receipt with server-derived `rejectedBy`, reason and `outcome:'rejected'`; body actor spoof is ignored; **0 prompts** created. Inbox empties; history/mobile/sync replay show rejected with reason. Second reject and execute are 409; still 0 prompts.
3. **Scopes / expiry / revoke / dedicated kinds / cross-device.** Two submit_prompts devices reuse the same `clientCommandId`; inbox lists both separately, executing one creates one prompt for that device only, the other stays pending; wrong device path → 404. View-only can't submit. `approve_scoped` and `emergency_stop` (dispatch disabled to stay pending) appear read-only/dedicated_flow_required — execute/reject 409, no prompt. After clock +24h+1ms: `expired:true`, `executable:false`, execute 409 `command_expired`, no prompt; expired row can still be rejected. Device revoke: pending row stays listed, `blocker:'device_inactive'`, execute 409, no prompt; reject still works; mobile bearer is 403 `credential_revoked`.
4. **Project/workspace validation, races, failure/recovery, oversize.** Foreign-tenant project → 404; mismatched `workspaceId` → 409; both leave pending/no prompt. Concurrent double click → exactly `[200,409]`, one prompt; later retry 409 with one prompt still. Simulated prompt-route 500 → 502, command pending, receipt null, `executed:false`, 0 prompts; retry succeeds once. Simulated `acknowledgeCommand` failure after prompt commit → 500, one prompt exists but command still pending with no receipt and mobile `executed:false`; retry (even with a different project) returns 200 `idempotent:true`, settles the **original** prompt and still has exactly one prompt. Execution-time size re-validation: a 20,000-char prompt ending ` password=a` passes submit, redaction expands the stored text to >20,000 chars → row `prompt_too_long`, execute 400 `command_prompt_too_long`, no prompt; 20,001 raw chars is refused by the core at submit and creates no command. Concurrent execute vs reject → exactly one settlement with consistent prompt count; concurrent execute vs revoke → either execute 200 with revoke 409 (retry revoke succeeds) or revoke 200 with execute 409; at most one prompt.
5. **Static UI contract.** Source ships the inbox selectors/routes/confirm copy/read-only dedicated-flow row; still no `/ack` route, no timers/intervals, no localStorage/sessionStorage, no external fetch, no strong-confirmations/snapshot-refresh/events controls; history keeps its read-only heading and `data-remote-command-executed`; CSS classes present.

### 4.2 Live Chromium E2E — opt-in, 1440×900 → 390×844

```bash
SHALL_V7_MOBILE_COMMANDS_E2E=1 \
SHALL_V7_MOBILE_COMMANDS_E2E_SCREENSHOT_DIR=reports/screenshots \
SHALL_V7_MOBILE_COMMANDS_E2E_EVIDENCE=reports/evidence/v7-mobile-commands-live-e2e.json \
node --test --test-reporter=spec apps/local-runtime/test/v7-mobile-commands-live-e2e.test.js
# tests 1 · pass 1 · fail 0 · ok:true
```

Real temp runtime (in-memory SQLite × 67 migrations, temp dataDir, dynamic loopback port, `autoStartScheduler:false`, loopback IdP owner, real sign-in). Owner session cookie is added to a Chromium context; the browser opens `/v3` → Settings → Remote Control; the phone side (pairing + two pending `submit_prompt` commands, synthetic) is driven through the real `/api/v1/remote-mobile` routes from Node.

Asserted: 2 pending inbox rows visible with prompt/scope/device/expiry; owned project in the select; legacy history rows have zero buttons; click **Execute once** → dialog names command + target project + "ONE real prompt", POST `/execute` 200 → one `prompt_runs` row linked to project and `metadata_json.commandId`, receipt has promptId, mobile command `executed:true` with receipt, inbox row gone, history row `executed`; fill reason + click **Reject with reason** → dialog says no prompt, POST `/reject` 200 → row `rejected`, `executed:false`, 0 reject prompts (total prompt count still 1), mobile status rejected with reason; inbox empty; switch to 390×844 → no horizontal document/view overflow; only baseline console/server error is the pre-existing `/api/v1/updates/status` 503 (filtered assertion); zero page errors/failed requests. Evidence: `reports/evidence/v7-mobile-commands-live-e2e.json` `ok:true`; screenshots 01–04.

### 4.3 Regression suites (run before full suite)

```bash
node --test apps/local-runtime/test/v7-remote-wiring.test.js apps/local-runtime/test/v7-mobile-transport.test.js \
  apps/local-runtime/test/v7-remote-ui.test.js apps/local-runtime/test/v7-mobile-commands.test.js
# 8 + 5 + 7 + 5 = 25 pass, 0 fail
SHALL_V7_REMOTE_UI_E2E=1 ... node --test apps/local-runtime/test/v7-remote-ui-live-e2e.test.js
# 1 pass (w233 owner UI live flow still passes against the additive inbox response)
```

### 4.4 Full suite

```
npm test   # Node v24.15.0
# FULL_SUITE_EXIT=0
# 26 workspace summaries aggregated: tests 2420 · pass 2376 · fail 0 · skipped 44 · cancelled 0
# includes the 5 new fixture tests (pass) and the new opt-in live E2E as skipped by default.
```

The full run rewrote the timestamp-only `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; it was restored with `git checkout --` so the commit contains only this slice's files. No existing test was edited or skipped.

---

## 5. Honest limits / what is NOT verified

- **Single-process lock only.** The in-flight set is in-memory per `createApp` instance (same single-process ownership assumption as the journaled runtime). A process crash between prompt commit and receipt is recovered by the stable prompt-route commandId lookup on retry (tested via simulated ack failure), but two processes sharing one DB are not locked against each other. No distributed lock / queue.
- **Expiry is policy, not a state transition.** 24h from `acceptedAt` is computed on read; the pure core record stays `pending` after expiry (history shows pending; inbox shows expired and never executes it). There is no background sweep for expired commands, no persistence of a "command expired" state/event, and TTL is not user-configurable through `createApp` (runtime option `commandInboxTtlMs` exists; this slice uses 24h). Up to 200 newest pending rows are returned in the list (`total` reports the full count).
- **Prompt text is the stored redacted payload.** Secret-shaped substrings are irreversibly redacted by the pure core at command acceptance, so execution enqueues the redacted prompt text, not the phone's original. Redaction can lengthen text: a stored prompt over `maxPromptChars` is refused at execute (the owner must reject it); there is no automatic truncation.
- **Dedicated flows untouched:** `approve_scoped` and `emergency_stop` are never executed or rejected from this inbox; their existing behavior (including owner strong-confirmation tickets and emergency mapping) is unchanged. An `approve_scoped` pending command can currently only be settled via the existing owner ack/manual route/flow — this slice intentionally does not add a new approval execution path.
- **Legacy owner ack route remains.** `POST /api/v1/remote-control/commands/:clientCommandId/ack` is unchanged except that it is blocked while an inbox execution lock is held. An owner could still manually ack-prompt without a real prompt outside the inbox (pre-existing behavior; the inbox is the only route that creates prompts). No change to the pure command semantics.
- **No new transport/relay/TLS/push/real phone test.** The live E2E emulates desktop 1440×900 and 390×844 Chromium viewports; it does not exercise the `/remote/` phone page UI, a physical phone, iOS Safari/WKWebView, screen reader, offline, or off-LAN. Prompt/phonepage polling was verified via the real mobile HTTP routes from Node, not a second browser.
- **Project ownership is owner-tenant scoped** (`projects → workspaces → organizations → users(tenant)` for the requesting owner `userId`). It is not a new project RBAC system; a project in the same tenant's other org is considered owner-tenant project (consistent with the existing instance-owner project reads). Foreign-tenant projects are refused. Workspace is validated only through the project's workspace (plus optional `workspaceId` equality); archived/soft-deleted state is not separately re-checked beyond rows that still exist in those tables.
- **Prompt-route default fields.** The in-process call sends only `promptText`, `projectId` and the stable `commandId`; it does not carry phone-supplied goal/attachment/mode/priority fields (the phone payload has none). So the prompt uses the owner route defaults (`mode: ask`, `priority: medium`, no goal/attachments), exactly as a minimal desktop submit would. `title` is derived by the route.
- **Phone project hint is untrusted.** A phone payload may contain `projectId`; it is only returned as a display hint (`projectHintOnly:true`) and the UI preselects it only when it is in the owner's project list. Execution always validates the owner-chosen `projectId` again.
- **UI can still be triggered via browser devtools/console** (same as all owner-only APIs); server-side revalidation is the boundary. No optimistic execution state is shown; success/failure always triggers a real re-read. The inbox uses the additive `inbox` inside `GET /commands` (no extra GET; legacy 7-read initial load and no-timer invariants remain). Older runtimes without the additive block render no inbox section and offer no actions.
- **No HTML sanitization issue added:** prompt/device/error text is rendered through the existing `esc()`; prompt is placed in `<pre>` text, not evaluated. No `innerHTML` of untrusted server strings without `esc()`.

---

## 6. How to try it locally

1. Start the runtime as usual and open Settings → Remote Control; pair a phone (or use `/remote/`).
2. On the phone page submit a prompt (the mobile transport accepts it as pending with `executed:false`).
3. Back in Settings → Remote Control, the **Command inbox — pending owner action** section shows the pending command. Pick the target project, click **Execute once…**, confirm. The prompt appears in that project's queue/conversation; the history list shows `executed` + `prompt_created` receipt (promptId/projectId/conversationId); the phone poll shows `Executed — host receipt`.
4. Or enter a reason and click **Reject with reason…**: no prompt is created; the phone sees `rejected` with the reason receipt.
5. Optional API: `GET /api/v1/remote-control/command-inbox`; `POST …/command-inbox/<deviceId>/<clientCommandId>/execute` with `{ "confirm": true, "projectId": "p_…" }`; `POST …/reject` with `{ "reason": "…" }`.

---

## 7. Follow-ups

- Add a durable/db-level lock or single-writer queue if multi-process runtimes ever share one DB; optionally configurable inbox TTL and an explicit expired-command sweep/event.
- Add an owner-facing dedicated-flow entry point for pending `approve_scoped` commands (with existing strong-confirmation semantics) and for any pending `emergency_stop` rows; this inbox intentionally leaves them read-only.
- If the phone payload later carries goal/attachment/mode fields, whitelist and validate them explicitly before passing to the owner prompt route; today only stored prompt text is forwarded.
- Consider adding an audit entry / receipt-link lookup for inbox executions beyond the pure core's `command_settled` audit and the prompt_runs metadata commandId.
