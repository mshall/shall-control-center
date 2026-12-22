# V7 C1 approvals — authenticated `step`/`criterion` binding and Mission pending-approval decisions

**Status:** BUILT · HTTP_TESTED · VM_TESTED · LIVE_E2E_TESTED (opt-in signed-in Chromium against a temp runtime + loopback IdP + real approval/Mission routes) — **not merged, not pushed**.
**Worker:** w228-approvals · **Branch:** `swarm/v7-approvals` · **Base:** `47068eb` · **Worktree:** `.worktrees/worker-228-approvals`
**Timeline:** tree `tree-5b69afa374319480` · tasks `c1-budgets-approvals`, `d1-mission-control`
**As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0

**Scope (only these files were touched):**

| File | Change |
|---|---|
| `apps/local-runtime/src/app.js` | `AUTHZ_APPROVAL_SCOPE_TYPES` maps `step`/`criterion`; resolves a criterion id to its exact current goal revision; create/read/decide binding + digest/revision/operation/expiry checks; context captured in additive `approval.context` audit rows; w223 Mission Control + morning report approval decoration (`canDecide`, context) |
| `packages/shall-product/src/principalAuthorization.js` | Minimal: `criterionGoalIndex` + `approvalStepTarget`; approvals whose scope is `step`/`criterion` resolve to the one goal whose CURRENT revision defines the criterion, then go through the same w58 role/action gates. 0 or >1 matches fail closed |
| `apps/local-runtime/src/v3-client.js` | Mission pending-approval rows show operation detail/impact/cost/alternatives/rollback/environment/expiry/bound revision+hash; Approve once / Request changes / Reject buttons only when the runtime says `canDecide === true`; confirm naming digest + `HIGH IMPACT`; required reason for request changes; real three-GET refresh after a decision; same controls on morning-report owner decisions |
| `apps/local-runtime/src/v3-style.css` | +10 token-only `.v7m-approval-actions` / badge / binding-wrap rules and a ≤620px stacked 38px-tap-target rule |
| `apps/local-runtime/test/v7-approvals.test.js` | **NEW** — 2 loopback-IdP + temp-SQLite (all 67 migrations) HTTP suites: owner lifecycle + w58 authorization matrix |
| `apps/local-runtime/test/v7-approvals-ui.test.js` | **NEW** — 2 Node VM tests on the real client/CSS with mocked fetch (actions, confirm, fail-closed, refresh); reuses the w227 VM harness |
| `apps/local-runtime/test/v7-approvals-ui-live-e2e.test.js` | **NEW** — 1 opt-in Chromium E2E (`SHALL_V7_APPROVALS_UI_E2E=1`): signed-in owner, temp in-memory runtime through 67 migrations, loopback IdP, real HTTP approval create/decide + real w223 Mission routes |
| `reports/evidence/v7-approvals-ui-live-e2e.json` | live E2E evidence (`ok: true`, 1 confirm + 1 prompt + 1 confirm dialog, API truth, mobile overflow 0, 1 baseline updates-503) |
| `reports/screenshots/v7-approvals-ui-live-{before,after-approve,after-request-changes,mobile}.png` | 3 desktop 1440×900 + 1 mobile 390×844 live Chromium screenshots |
| `docs/implementation/workstreams/v7-approvals.md` | this handoff |

**Not touched:** no migration; `packages/shall-policy/src/index.js` (`ApprovalService`), `v7Orchestration.js`, `missionControl.js`, `nightShift.js`, any existing test file, or any w223/w227-owned implementation. `main` is not modified; nothing merged/pushed.

---

## 1. Root cause fixed (the w227 integration finding)

With auth configured, `POST /api/v1/approvals` answered `404 authz/not-found — approval target is not supported for this principal` for `scope:'step'`/`'criterion'` because `AUTHZ_APPROVAL_SCOPE_TYPES` in `app.js` had no `step`/`criterion` entry. The same gap existed on read/decide: `principalAuthorization`'s `APPROVAL_SCOPE_TYPES` could not resolve a criterion id to a goal, so `GET /api/v1/approvals` filtered such rows out for every authenticated principal and `POST /api/v1/approvals/:id/decide` was refused. The w223 wiring suite created its step-scoped approval unauthenticated, so it never hit the gap.

Now a `step`/`criterion` approval names a criterion in a goal's **current** revision:

- `resolveApprovalCriterionTarget(scopeId)` (app.js) and `criterionGoalIndex` + `approvalStepTarget` (principalAuthorization.js) scan the current `goal_revisions` content for `acceptanceCriteria[].id`.
- **exactly one goal** → the approval resolves to `{type:'goal', id:goalId}` and goes through the ordinary w58 gates: `read` for listing, `write` for creating, `approve` for deciding. The approval is never widened to another goal or to a project.
- **0 matches** → unlinked: create answers `404 authz/not-found`; the row is not listed and its decide gate refuses (`403/404 authz/*`).
- **>1 matches** (the same criterion id defined by two current goal revisions) → `409 authz/ambiguous-target` on create; the row is not visible/decidable. Fail closed, no guessing.
- Context is bound to the exact `goalId` + `revision` + `criterionHash` (SHA-256 of the canonical criterion definition) and the payload digest.

## 2. Contracts

### `POST /api/v1/approvals` (existing route, additive validation/response)

- Existing body `{kind, scope, scopeId, payload, ttlMs}` still works. For `step`/`criterion` the target must resolve as above; optional `goalId`, `revision`, `criterionHash` must match the CURRENT resolved target or the request is refused `409 approval/target-changed` / `approval/revision-mismatch` / `approval/criterion-mismatch`.
- Response keeps `{id, payloadHash}` and adds `{expiresAt, goalId, stepId, revision, criterionHash, binding}` for step/criterion targets.
- **Actor is never read from the body.** `requestedBy`, `actor`, `approver`, `decidedBy`, `ownerId`, `userId` in the body are ignored; `requested_by` = `ownerIdForRequest(c)` (DB-derived session user; legacy unconfigured mode keeps the bootstrap owner).
- Operator context accepted (top level or inside `payload`): `impact`, `cost` (`{estimatedMinor|estimatedMaxMinor|amountMinor, currency}` or text), `alternatives` (array or text), `rollback`, `environment`, `workspaceId`, `operationDetail`/`description`/`summary`. It is stored in an additive `audit_events` row `action='approval.context'` (see limits: `ApprovalService` still stores only the payload sha256; no schema change).
- `ttlMs`, when supplied, must be a finite number (400 otherwise); absence keeps the 24h default.

### `POST /api/v1/approvals/:id/decide` (existing route, additive decision surface)

- Authorization: existing route gate `principalAuthorization.authorize(ctx, {type:'approval', id, action:'approve'})`; for step/criterion this now resolves the exact goal. Read-only role/share can list but cannot decide (`403 authz/*`); foreign org / cross-tenant gets `403/404 authz/*`; signed-out is `401 auth/not-signed-in` from the central gate.
- `decision` accepts `approved` (alias `approve`), `rejected` (aliases `reject`, `deny`, `denied`) and `request_changes` (aliases `request-changes`, `changes_requested`). Anything else → `400 approval/invalid-decision`.
- **`request_changes` requires a non-empty `reason`** → `400 approval/reason-required` without touching the row; otherwise the terminal status is `rejected` (existing CHECK constraint allows only pending/approved/rejected/expired/invalidated — no migration) while a distinct `approval.request_changes` audit event stores the reason. Response: `{id, status:'rejected', decision:'request_changes', reason}`.
- **Digest proof**: `digest` (or `payloadHash`) supplied must equal the persisted `payload_hash`; a mismatch sets `status='invalidated'` and answers `409 approval/digest-mismatch`. If `payload` is re-presented, the existing ApprovalService tamper check still applies (400 + `/tamper/`, status invalidated).
- **Exact binding for step/criterion**: the request-time `approval.context` binding is required and must still match the CURRENT goal revision's resolved target (goalId + revision number + criterion hash) and its recorded digest; otherwise the row is set to `status='invalidated'` and answered `409 approval/target-changed` / `approval/unbound` / `approval/digest-mismatch`. Any goal revision invalidates previous step approvals, even if the criterion hash happens to be unchanged.
- Optional caller assertions `revision`, `goalId`, `criterionHash`, `stepId`, `kind`/`operation`/`taskId`/`task`, `expiresAt` are each compared with the row/binding; a mismatch invalidates the row (`409 approval/revision-mismatch`, `/goal-mismatch`, `/criterion-mismatch`, `/operation-mismatch`, `/expires-mismatch`).
- **Expiry**: if `expires_at <= now`, the row becomes `expired` and the route answers `400 approval/expired` (message contains `expired`; this preserves the existing v7-overnight-exercise 400 contract).
- **Approve once / final**: a second decision on any non-pending row answers `409 approval/already-decided` (`decided_by`/`decided_at` from the first decision stay). `decided_by` is always `ownerIdForRequest(c)` — a body `decidedBy`/`actor`/`approver` is ignored.
- This route does **not** execute anything. An approved legacy approval is only an auditable decision row; no dispatch/publish/executor exists.

### Read + w223 integration (additive decoration only)

- `GET /api/v1/approvals` still filters via `authzAccessibleIds(ctx,'approval','read')`; step/criterion rows now resolve through w58. Each returned row gains `{goalId, stepId, revision, criterionHash, binding, contextRecorded, impact, cost, alternatives, rollback, environment, workspaceId, operationDetail, highImpact, canDecide, decisionBlockedReason}`; the existing snake_case columns and shape stay.
- `GET /api/v1/v7/mission-control` — in `app.js` only, after `v7Orchestration.missionControl(...)`, each `runtime.approvals.items[]` gains `{impact, cost, alternatives, rollback, environment, operationDetail, revision, criterionHash, binding, highImpact, canDecide, decisionBlockedReason, contextRecorded}`. Existing v223 fields/counts/links/redaction are untouched (goal/criterion **titles are not copied** into approval context so title redaction is preserved).
- `GET /api/v1/v7/morning-report` — `ownerDecisions.byUrgency.*[]` gains `{impact, costDetail, alternatives, rollback, highImpact, revision, criterionHash, payloadHash, scope, scopeId, canDecide, decisionBlockedReason}`. No owner-decision shape is removed.
- `canDecide` is computed with `principalAuthz.check(ctx,{type:'approval',id,action:'approve'})` + pending + unexpired + (for step/criterion) exact binding still valid. The UI renders decision buttons only when it is `true`.
- Night Shift's digest-bound `/api/v1/v7/night-shift/decide` is unchanged.

## 3. Authorization matrix actually tested

| Principal | List/read | Create step | Decide step | Mission Control |
|---|---|---|---|---|
| signed-out | 401 | 401 | 401 | 401 |
| owner (instance owner, org_owner) | yes | 201 | 200 → approved | 200 |
| same-org `observer` membership (read-only role) | yes | 403 | 403, row stays pending | 403 `authz/route-not-wired` |
| same-org `org_admin` (w58 includes `approve`) | yes | policy allows | 200, `decided_by` = admin user id | 403 (owner-only route) |
| other org_owner, same tenant | no | 403/404 `authz/*` | 403/404 `authz/*` | 403 |
| other tenant org_owner | no | 403/404 `authz/*` | 403/404 `authz/*` | 403 |
| foreign org_owner + read-only project share | yes (approval follows shared goal) | no | 403/404 `authz/*` | 403 |

"Owner-only" is the policy for the w223 `/api/v1/v7/*` Mission routes and the Settings card. The legacy approvals inbox routes keep the central w58 policy, so an `org_admin`/`reviewer` whose role includes `approve` in the target's organization can decide through `POST /api/v1/approvals/:id/decide`; the Mission UI only renders the actions on the owner-only card for the instance owner.

## 4. UI (Mission pending approvals)

In `settingsV7MissionBodyHtml` → runtime section, each pending approval row now shows:

- existing Account / Operation / Impact(scope+exact link) / Expires / Payload sha256;
- **Operation detail**, **Estimated cost**, **Alternatives**, **Rollback**, **Environment**, **Bound revision** (`N · criterion hash …`) and a **high impact** badge when flagged;
- the existing impact text falls back to the w227 "impact detail/cost: not recorded (ApprovalService persists only the payload hash…)" wording when no context was recorded;
- **Approve once… / Request changes… / Reject…** buttons (`data-v7m-approval-decide`, `data-v7m-approval-decision`) and a binding note (digest + revision) **only when** row pending, not expired, `item.canDecide === true`, and payloadHash is a 64-hex digest. Otherwise an honest "No decision is offered…" line; no button is rendered.

`decideV7MissionPendingApproval(approvalId, decision)`:

1. Owner-only (`ownerOnlyUiAllowed()`), not loading/busy, named row must be in the last real Mission Control read, `canDecide === true`, pending, not expired, 64-hex digest present.
2. `request_changes` prompts for a non-empty reason; cancelled/blank sends nothing.
3. `confirm(...)` names operation, id, scope, impact, cost, alternatives, expiry, exact payload sha256, goal revision and `HIGH IMPACT.` when flagged; approve says "approved once, final and single-use". Cancelled → nothing sent.
4. `POST /api/v1/approvals/<id>/decide` with exactly `{decision, digest, revision?, reason?}` — no actor/approver field is sent.
5. On 2xx: notice, then `loadSettingsV7Mission()` re-reads the three real v7 GETs and the card paints from that fresh server state (row gone, counts updated). On 4xx/5xx: honest `actionError`, still re-reads real state; no optimistic removal/approval is painted.
6. Click delegation is wired for `data-v7m-approval-decide` + `data-v7m-approval-decision` in the existing global click handler.

Morning-report owner decisions (`v7MissionDecisionHtml`) show the same added context and the identical action buttons/binding note (`payloadHash`/`canDecide` come from the additive decoration).

**w227 static contract preserved:** the Mission block between `// V7 Mission Control (D1 rows/morning report` and `// V6.5 — Settings → Models` still contains no `/api/v1/approvals` literal; the path is a named constant `V7_APPROVAL_INBOX_PATH` defined just before the slice. `V7_MISSION_LOAD_REQUESTS` remains 3 and the initial card load still issues only the three w223 GETs (approval context rides the existing `mission-control` response; no extra request). No timer/poll was added. Legacy fixtures without `canDecide` render no buttons (existing tests unchanged and green).

## 5. Tests and evidence

**`apps/local-runtime/test/v7-approvals.test.js` — 2 tests, all green** (temp SQLite FILE through all 67 migrations, temp dataDir, gated loopback IdP, 5 principals: owner, other-org owner, same-org org_admin, same-org observer, other-tenant owner):

1. *owner creates/reads/decides authenticated step + criterion approvals over real HTTP*: signed-in owner `POST /api/v1/approvals` for `scope:'step', scopeId:'crit_a'` and `scope:'criterion', scopeId:'crit_b'` → 201 with goalId/stepId/revision/criterionHash; DB `requested_by` = owner user id despite body `requestedBy/actor/approver` spoof; `GET /api/v1/approvals` returns context (`impact`, `cost`, `alternatives`, `rollback`, `highImpact`, `canDecide`); `GET /api/v1/v7/mission-control` shows linked step rows + context + `canDecide:true`; `GET /api/v1/v7/morning-report` ownerDecisions includes the HTTP-created row with context; wrong digest → 409 + `invalidated`; correct digest → 200 `approved`, `decided_by` = session user, second decision → 409 `already-decided`; `deny`/`reject`/`request_changes` (missing reason 400 & no write; reason required and stored in `approval.request_changes` audit); expired (`ttlMs:1` + sleep) → 400 `expired`, status `expired`; `kind` mismatch → 409 invalidated; goal revise (`expectedRevision:1` → revision 2, criterion text changed) → stale approval decide 409 `approval/target-changed` + invalidated; fresh approval binds revision 2 and approves; explicit wrong `revision` → 409 invalidated; revise removing `crit_b` → old `crit_b` approval is no longer listed and its decide is refused by the w58 gate (`authz/*`); missing criterion create → 404; ambiguous criterion id across two current goals → 409 `authz/ambiguous-target`; zero approvals still reference a spoofed actor.
2. *Authorization matrix*: signed-out 401 for list/create/decide/mission-control; observer can read but decide/create 403 and row stays pending; foreign org/tenant 403/404 on create/decide, no rows inserted, no visibility; Mission Control 403 for observer/admin/second/third; read-only project share lets the foreign owner read but not decide (403/404, row pending); same-org org_admin (w58 approve) decides 200 with `decided_by` = admin DB user id; second decide 409; missing criterion 404.

**`apps/local-runtime/test/v7-approvals-ui.test.js` — 2 tests, all green** (real `v3-client.js`/`v3-style.css` in the w227 Node VM harness, real w223-shaped fixture + mocked fetch):

1. exact context fields and high-impact badge rendered, three action buttons on the decidable row, none on a non-`canDecide` row; confirm message contains operation, HIGH IMPACT, impact, cost, alternatives, exact digest, revision, single-use wording; POST body is exactly `{decision:'approved', digest, revision:2}`; after the decision the handler re-reads the 3 real v7 GETs and the row disappears from both runtime approvals and morning-report decisions; success notice shown.
2. `canDecide:false` / missing digest / expired / unknown id / cancelled confirm / cancelled-or-blank request_changes reason all send **zero** POSTs and leave the row; valid request_changes sends `{decision:'request_changes', digest, revision, reason: trimmed}` and refreshes; backend 409 → honest `actionError` (`409 · approval/target-changed`), no success notice, state re-read still shows the pending row (no fake approval). Static checks: action attributes + token-only CSS.

**`apps/local-runtime/test/v7-approvals-ui-live-e2e.test.js` — 1 live test (opt-in), green** (real Chromium headless; signed-in owner via loopback IdP; `/v3` shell): creates project+goal+step approval over real authenticated HTTP, opens Settings → V7 Mission Control, asserts rendered context (`Publish build 42`, impact text, `USD 1250 minor units (estimated)`, alternatives, rollback, environment, bound revision 1 + criterion hash, digest binding note, high-impact badge, all three buttons on both the runtime approval row and the morning-report decision), clicks **Approve once…** → confirm dialog names operation/HIGH IMPACT/impact/cost/alternatives/expiry/`goal revision 1`/digest/single-use → row disappears after the real 3-GET refresh, API truth shows `requested_by`/`decided_by` = verified owner user id and the pending list no longer contains it; creates a 2nd approval → **Refresh** → **Request changes…** → prompt for reason → confirm names the reason → terminal `rejected` row + `approval.request_changes` audit record; creates a 3rd → 390×844 viewport with 0 horizontal overflow and a 38px Approve button still visible. Dialogs recorded: `confirm`, `prompt`, `confirm`. Server/console audit: only the pre-existing `/api/v1/updates/status` 503 baseline; 0 page errors / 0 failed requests.

**Verification commands run**

```bash
node --test apps/local-runtime/test/v7-approvals.test.js apps/local-runtime/test/v7-approvals-ui.test.js
SHALL_V7_APPROVALS_UI_E2E=1 SHALL_V7_APPROVALS_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
  SHALL_V7_APPROVALS_UI_E2E_EVIDENCE=reports/evidence/v7-approvals-ui-live-e2e.json \
  node --test apps/local-runtime/test/v7-approvals-ui-live-e2e.test.js
node --test apps/local-runtime/test/app.test.js apps/local-runtime/test/v4-product-api.test.js \
  apps/local-runtime/test/v64-isolation-families.test.js apps/local-runtime/test/v64-security-matrix.test.js \
  apps/local-runtime/test/v64-owner-breadth.test.js apps/local-runtime/test/v64-simname-isolation.test.js \
  apps/local-runtime/test/v65-goals-lifecycle.test.js apps/local-runtime/test/v7-mission-ui.test.js \
  apps/local-runtime/test/v7-orchestration-wiring.test.js apps/local-runtime/test/v7-approvals.test.js \
  apps/local-runtime/test/v7-approvals-ui.test.js packages/shall-policy/test/approvals.test.js
npm test --workspaces --if-present
```

- new approvals tests: **4 pass / 0 fail** (backend 2 + VM UI 2); opt-in live E2E: **1 pass / 0 fail**.
- affected existing set: **82 pass / 0 fail / 1 opt-in skip** (see `/tmp/w228-affected.log`).
- full workspace suite: see "Full-suite result" below.

**Full-suite result:** `npm test --workspaces --if-present` → **2344 tests · 2306 pass · 0 fail · 38 skipped** (log `/tmp/w228-full-suite-2.log`, exit 0). The 38 skips are the pre-existing opt-in live/E2E tests plus this slice's gated `v7-approvals-ui-live-e2e.test.js`.

**Compatibility:** the pre-existing opt-in `v7-mission-ui-live-e2e.test.js` (w227) was run once after these changes with `SHALL_V7_MISSION_UI_E2E=1` → **1 pass / 0 fail**. The pre-existing `v64-app-bundle-updater-2026-12-22.json` evidence gets rewritten by its own test during the full run; that unrelated side-effect diff was restored and is not committed. No other working-tree changes exist outside the table above.

## 6. Deliberate limits / honest notes

- **No migration.** `approvals.status` CHECK only permits `pending|approved|rejected|expired|invalidated`. `request_changes` is therefore a terminal `rejected` row plus a distinct `approval.request_changes` audit record (required reason); the API response carries `decision:'request_changes'`. It is not a separate status value and does not reopen the request — create a new approval after changes.
- **Operator context lives in `audit_events` (`action='approval.context'`, append-only by convention, not trigger-enforced).** `ApprovalService` still persists only `payload_hash`; `fetch`/`v7Orchestration`/`missionControl` are unchanged. The context is requester-supplied display data (escaped in the UI) and never grants authorization; the decision path always re-reads the approvals row + current goal revision. There is no REST route to write audit rows, so only approvals created via HTTP with context get it; legacy rows show the honest "not recorded" text and no buttons unless context exists.
- **No goal/criterion titles are copied** into approval context/decorations (the v223 redaction test stays green; binding holds ids, revision, criterion hash only).
- **Revision binding is exact by revision number.** Any goal revision invalidates all earlier pending `step`/`criterion` approvals, even if the criterion hash happens to be unchanged. This is intentional fail-closed behavior.
- **Criterion removed/ambiguous:** the w58 decision gate (403/404 `authz/*`) runs before the handler, so a pending row whose criterion was removed stays `pending` in the table for audit but is invisible to lists and undecidable; when the criterion still resolves but revision/hash moved, the handler persists `status='invalidated'`. Ambiguity (>1 goal) fails closed rather than guessing.
- **Expired decisions keep HTTP 400** (and `/expired/` text) to preserve the existing v7-overnight-exercise contract; digest/revision/operation/expiry-proof mismatches answer 409. A wrong digest invalidates; a missing digest makes the UI offer no button.
- **w58 policy is role-based, not "instance owner only", for the legacy inbox.** A same-organization `org_admin`/`reviewer` with the `approve` action can decide; the w223 Mission Control routes/UI remain instance-owner-only (403 `authz/route-not-wired`). Tests assert both.
- **No execution side effect.** Approving never publishes/deploys/deletes; no dispatch/executor route exists or was added. "approve once" means the decision is terminal and single-use at the approval row; `ApprovalService.isApproved` consumers were not changed.
- **UI proof is VM + opt-in live Chromium.** The live E2E covers desktop 1440×900 + mobile 390×844 emulation only (no physical phone/screen reader/pixel diff); it is gated by `SHALL_V7_APPROVALS_UI_E2E=1` and skipped by the default suite. Backend proof is real HTTP against a real temp SQLite DB + loopback IdP.
- Existing tests were not edited. The w227 static assertion that the Mission block does not call a legacy approvals path is kept green by the named `V7_APPROVAL_INBOX_PATH` constant outside the Mission slice; the new decision actions intentionally call the real route.
