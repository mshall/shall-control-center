# V7.1 P0-02 — Mission Control / morning report / actionable approvals extraction (worker-304)

**Status:** **extraction complete for the Mission Control route family** — `GET /api/v1/v7/mission-control`, `GET /api/v1/v7/morning-report`, the pending-approval decoration they overlay, and the actionable approval routes they link to (`GET/POST /api/v1/approvals`, `POST /api/v1/approvals/:id/decide`) moved verbatim out of `app.js` into four explicit modules (SQL repository → use cases → HTTP presenter → route registrations). Characterization tests were added and run green on base `458d0df` **before** the move; the same tests + new static boundary tests are green after it. Full local-runtime and workspace suites + secret scan pass (see §4).
**Branch:** `swarm/v8-p002-mission-extract` · **Base:** `458d0df` · **Task:** SW-304 / P0-02 · **Tree:** `tree-5b69afa374319480`
**Commits:** `97d3428` — characterization tests only (3 behavior tests, green on base); `<extraction-sha>` — extraction modules + app.js wiring + static parity tests + this handoff.
**Governing sources:** V7.1 reassessment §5.3/§6 P0-1 (characterize, then extract; measured line/routes; rollback = revert); previous P0-02 slices `v7-p002-queue-goals-extraction.md`, `v7-p002-queue-repository.md`, `v7-p002-goal-worker-extraction.md`; `v7-mission-control.md` (D1 snapshot/morning report contract); `v7-mission-ui.md` (routes the UI actually calls, including the approvals decide action).
**Scope:** `apps/local-runtime/src/app.js` (minimal wiring only), NEW `missionControlRepository.js`, `missionControlUseCases.js`, `missionControlPresenter.js`, `missionControlRoutes.js`, NEW test `apps/local-runtime/test/v7-p002-mission-extraction.test.js`, this document. No schema/migration, `v3-client.js`, package, flag, client or other route-family change. Existing tests were not edited.

## 1. What moved

| File (new unless noted) | Lines (`wc -l`) | Before | Role |
|---|---:|---:|---|
| `apps/local-runtime/src/app.js` (modified) | **15,821** | 16,277 | Composition root only: imports the modules, constructs the repository/use cases, keeps the one-line auth-gate adapter for approval targets, constructs the presenter, calls the two registration functions at their original registration points. |
| `apps/local-runtime/src/missionControlRepository.js` | 46 | — | **All SQL** for this family: `approval.context` audit rows/writes, exact criterion-target lookup, approval summary/mission/decision row reads, expired/invalidated status transitions. No HTTP, no response shaping, no domain policy. |
| `apps/local-runtime/src/missionControlUseCases.js` | 526 | — | Domain: approval context normalization (`approvalText`, `approvalCostText`, `approvalRequestContext`, `approvalHighImpact`, `recordApprovalContext`), binding/drift/capability (`resolveApprovalCriterionTarget`, `approvalBindingFor`, `approvalStateDrift`, `approvalCapability`), inbox decoration (`decorateApprovalRow`, `v7ApprovalDisplay`, `decorateV7MissionApprovals`, `decorateV7MorningDecisions`), approval-target authz decision, and the 3 approval route use cases (`listApprovals`, `requestApproval`, `decideApproval` → `{ status, body }`). **No SQL, no Hono, no request/response objects, no routes.** |
| `apps/local-runtime/src/missionControlPresenter.js` | 47 | — | HTTP-only helpers moved out of app.js: `v7OrchError` (orchestration error envelope/status), `v7OrchQuery` (the repeated-query-value normalization the Mission Control filters rely on), `v7OrchBody` (JSON object body through `v7JsonBody`), `presentResult`. No SQL, no route registrations. One definition shared with the Night Shift routes left in app.js. |
| `apps/local-runtime/src/missionControlRoutes.js` | 67 | — | The **5 route registrations** moved verbatim: `registerApprovalRoutes` (3 routes, called at the old approvals block) and `registerMissionControlRoutes` (2 routes, called at the old D1 block). Thin transport only: request query/param/body reads → use case → response. No SQL, no Hono import. |
| `apps/local-runtime/test/v7-p002-mission-extraction.test.js` (new) | 855 | — | 3 behavior characterization tests + 4 static/extraction boundary tests (see §3). |
| `docs/implementation/workstreams/v7-p002-mission-extraction.md` | — | — | This record. |

**`app.js` delta: −456 net lines** (`16,277 → 15,821`; `git diff --numstat`: **42 insertions / 498 deletions**). P0-1 `< 16,500` gate still met with a 679-line margin (was 223). Largest new module is 526 lines (< 1,200). No new file exceeds the 1,200-line ceiling.

### 1.1 Route manifest — exact 5, registered once

| Method | Path | Module |
|---|---|---|
| GET | `/api/v1/approvals` | `missionControlRoutes.js` (`registerApprovalRoutes`) |
| POST | `/api/v1/approvals` | `missionControlRoutes.js` |
| POST | `/api/v1/approvals/:id/decide` | `missionControlRoutes.js` |
| GET | `/api/v1/v7/mission-control` | `missionControlRoutes.js` (`registerMissionControlRoutes`) |
| GET | `/api/v1/v7/morning-report` | `missionControlRoutes.js` |

`app.js` has 0 literal `app.<method>('/api/v1/approvals…')` or `app.<method>('/api/v1/v7/(mission-control|morning-report)')` registrations left. The central auth gate's `path === '/api/v1/approvals'` check is a check, not a registration, and stays. No other runtime module registers these paths; no duplicate registration. There is no dual path and no feature flag.

### 1.2 Module contracts

```js
// missionControlRepository.js
createMissionControlRepository(db) -> {
  approvalContextAuditRows(), insertAuditEvent(id, action, payloadJson),
  criterionTargetRows(), approvalSummaryById(id), approvalMissionById(id),
  approvalById(id), markApprovalExpired(id), markApprovalInvalidated(id),
}

// missionControlUseCases.js
createMissionControlUseCases({
  repository, approvals,
  checkApproval(ctx, approvalId),          // principalAuthz.check(ctx, { type:'approval', id, action:'approve' })
  accessibleApprovalIds(authContext),      // authzAccessibleIds(ctx, 'approval', 'read')
  now, randomUUID,
}) -> { decorateV7MissionApprovals, decorateV7MorningDecisions,
        listApprovals, requestApproval, decideApproval,
        approvalTargetAuthz, approvalCapability, approvalStateDrift, ... }

// missionControlPresenter.js
createMissionControlPresenter({ v7JsonBody }) -> { v7OrchError, v7OrchQuery, v7OrchBody, presentResult }

// missionControlRoutes.js
registerApprovalRoutes(app, { useCases, actorFor })
registerMissionControlRoutes(app, { useCases, presenter, orchestration })
```

### 1.3 app.js composition (minimal)

* Imports the four modules and constructs `missionControlRepository` / `missionControlUseCases` once, next to the existing auth helpers it needs (`principalAuthz`, `authzAccessibleIds`, `authzOrganizationIds`, `authGateDeny`, `authzRequire`), before the auth gate: `now: () => Date.now()`, `randomUUID` from `node:crypto`.
* Keeps ONE thin adapter for the central auth gate:

```js
const authzApprovalTargetRequire = (c, ctx, scope, scopeId, action = 'write') => {
  const decision = missionControlUseCases.approvalTargetAuthz({
    scope, scopeId, action,
    organizationIds: () => authzOrganizationIds(ctx),
    tenantId: ctx?.principal?.tenantId ?? null,
  });
  if (decision.deny) return authGateDeny(c, decision.deny.status, decision.deny.code, decision.deny.message);
  if (decision.check) return authzRequire(c, ctx, decision.check);
  return null;
};
```

  `approvalTargetAuthz` returns `{ deny: { status, code, message } }` (mapped through the existing `authGateDeny`, unchanged messages/statuses/`cache-control: no-store`) or `{ check: { type, id, action } | null }` (mapped through `authzRequire`; `null` covers org/tenant targets already checked in the use case). `organizationIds` stays a lazy thunk, so the original call ordering is unchanged (organization ids are only queried for organization/tenant scopes).
* `registerApprovalRoutes(app, { useCases: missionControlUseCases, actorFor: ownerIdForRequest })` is called **at the old approvals registration point** (after the classification routes, before initiatives). `actorFor` is the pre-existing `ownerIdForRequest` (DB-derived principal user id, bootstrap owner when auth is unconfigured; body actor fields were never read and still are not).
* The presenter is constructed at the old D1 helper position with `{ v7JsonBody }`; `const { v7OrchError, v7OrchQuery, v7OrchBody } = missionControlPresenter;` keeps every Night Shift route in app.js literally unchanged. `registerMissionControlRoutes(app, { useCases, presenter, orchestration: v7Orchestration })` replaces the two old mission route lines in place, so registration order is unchanged (mission-control → morning-report → night-shift/status → …).
* `v7OrchestrationErrorStatus` is no longer imported by app.js (only the presenter uses it now). No other import moved/removed.

## 2. Behavior parity — exact order kept

No HTTP shape, status code, error code/envelope, persisted key/table/transaction, auth check or side effect was intentionally changed. The route bodies were moved verbatim in expression order; only the transport framing is new — `requestApproval` / `decideApproval` return the same `{ status, body }` that the old handlers passed to `c.json(body, status)`, and the route calls `c.json(result.body, result.status)`.

* **Snapshot/morning report routes:** byte-for-byte the same `try/catch` → `v7OrchError` mapping and the same `decorateV7MissionApprovals(v7Orchestration.missionControl(v7OrchQuery(c)), authContext)` / `decorateV7MorningDecisions(v7Orchestration.morningReport(v7OrchQuery(c)), authContext)` call order. `v7OrchQuery` is the same query normalization (single definition now used by both migrated and Night Shift routes). Errors keep `v7OrchestrationErrorStatus` → `{ error, code }` statuses (400 invalid-filter/invalid-input, etc.).
* **Decoration is still additive and fail-open to the base snapshot:** the same `try { … } catch { }` wrappers, the same `runtime.approvals.items` / `ownerDecisions.byUrgency` guards, the same added keys (`impact`, `cost`/`costDetail`, `alternatives`, `rollback`, `environment`, `operationDetail`, `revision`, `criterionHash`, `binding`, `highImpact`, `canDecide`, `decisionBlockedReason`, `contextRecorded`; morning report also `payloadHash`, `scope`, `scopeId`). A missing approval row keeps the original item; a repository/decorator exception returns the original payload/report.
* **Approval inbox:** `approvals.list({ status })` is still called first (its lazy expiry sweep is unchanged); decoration uses the last `approval.context` row per approval id (rowid order → Map.set, same as before); with an auth context the readable-id filter is still `authzAccessibleIds(authContext, 'approval', 'read')`; without auth the system `/api/v1/approvals` contract is unchanged. `?status=pending|approved|invalidated` semantics unchanged.
* **Approval creation:** same required-field 400, same exact-step resolution (`resolveApprovalCriterionTarget`, 400/404/409 codes `approval/invalid-request`, `authz/not-found`, `authz/ambiguous-target`), same `goalId`/`revision`/`criterionHash` binding mismatch codes (409), same 409 `approval/unbound`, same `ttlMs` finite-number 400 (`approval/invalid-request`), same `approvals.request` call and same response object (spread of `r` + `expiresAt` + binding fields only for step/criterion scopes) with status 201. `requestedBy` is still the `ownerIdForRequest(c)` value supplied by the composition root; body `requestedBy`/actor fields are still ignored.
* **Approval decision:** same alias map, same 400 `approval/invalid-decision`, same 400 `approval/reason-required` for `request_changes`, same 404 `approval/not-found`, same terminal 409 (or 400 when expired) `approval/already-decided`, same lazy expiry update/audit/400 `approval/expired`, same digest mismatch → invalidated row + audit + 409 `approval/digest-mismatch`, same recorded-context digest check, same step-binding drift + field mismatch invalidation codes (`approval/goal-mismatch`, `approval/revision-mismatch`, `approval/criterion-mismatch`), same operation/expiry mismatch checks → 409 `approval/operation-mismatch` / `approval/expires-mismatch`, same `approvals.decide` call/`request_changes` → rejected + audit + `decision: 'request_changes'`, same decision-note audit and success body (`{ ...result, decision, reason? }`), same catch mapping (`approval/payload-mismatch`, `approval/expired`, `approval/already-decided`, `approval/invalid`; final → 409 else 400). The only structural change is that the handler no longer calls `c.json` inside those branches; it returns the same body/status pair.
* **Auth gate:** the gate still runs before these handlers (same middleware order). Signature/route literals at the gate (`path === '/api/v1/approvals'`, `approvalDecideMatch`, `authzRequire(..., { type:'approval', id, action:'approve' })`) are unchanged. Signed-out → 401 `auth/not-signed-in`; signed-in non-owner → 403 `authz/route-not-wired` on the two owner-only routes; non-owner approval reads stay 200 filtered by accessible ids; foreign create/decide stay 403/404 `authz/*`.
* **No schema/migration/flag/client change:** 67 migrations, head `0067_v66_schedules` (asserted by the new test); no `v3-client.js`, CSS, package, bootstrap or worker edits.

## 3. Tests added (`test/v7-p002-mission-extraction.test.js`, 7 tests / 0 fail)

Added first, on the untouched base (`97d3428`) — 3 behavior tests, green before any source edit:

1. **Mission Control snapshot shape, filters, draft state, evidence, decorated approvals** (temp SQLite, all 67 migrations): two goals — an escalated `verifying` goal (weights 2/1, one verified with evidence, one rejected with its own non-proof evidence) and an untouched `draft` goal. Asserts schema `shall.missionControl.v1`, viewerId, rows/summary/draft bucket, weighted 66.67% progress, row evidence drill-down, pendingDecisionCount / needsAction / `Owner decision:` nextAction; decorated `runtime.approvals.items` capability+context fields; `GET /api/v1/approvals?status=pending` decorated row (`canDecide:true`, `contextRecorded`, impact/cost/alternatives/rollback/environment/operationDetail/highImpact/revision/criterionHash/binding); `?status=approved` empty; filters `state=draft`, repeated `state=` values merged, `priority=high`, `needsMyAction=true`; invalid filter 400 `missionControl/invalid-filter`; `POST /api/v1/approvals` 201 binding (goalId/stepId/revision 1/criterionHash/criterionWeight 2).
2. **Morning report sections + evidence honesty + decision decoration + decision outcomes:** schema `shall.missionControl.morningReport.v1`, finished criterion evidenceStatus `recorded` + evidenceIds, evidence list excludes failed-criterion evidence, failed item reason/link, in-window vs old-window (windowed sections drop; owner decisions stay; summary stays full-scope), invalid `since`/`windowMs` → 400 `missionControl/invalid-input`; decorated owner-decision fields (`canDecide`, `decisionBlockedReason`, `costDetail`, `revision`, `criterionHash`, `payloadHash`, `scope`, `scopeId`, `highImpact`); decision-route errors/outcomes: invalid decision 400, request_changes without reason 400, missing id 404, digest mismatch 409 + invalidated row no longer actionable (`runtime.approvals.pendingCount` 0), already-decided 400/409, valid approval 200 `{status:'approved', decision:'approved', reason}` + `?status=approved`; only pending approvals actionable afterward.
3. **Auth owner/non-owner** (gated loopback test IdP, second org account linked): signed-out 401 `auth/not-signed-in` on all five routes (GET mission-control/morning-report/approvals, POST approvals, POST decide); non-owner (foreign org) gets 403 `authz/route-not-wired` on Mission Control + morning report, a filtered 200 approvals list without the owner's row, 403/404 `authz/*` on create/decide (row stays pending); owner gets 200, decorated `canDecide:true` in the inbox + snapshot + morning report, decides with the exact digest → 200 approved, then `pendingCount:0`/`pendingDecisionCount:0`.

Appended in the extraction commit (same file; only the import block was extended, the 3 behavior tests are textually unchanged) — 4 static/boundary tests:

4. **Route manifest / composition / line budget:** route module registers exactly the 5 expected `METHOD path` literals with no duplicates; `app.js` registers none of them and no other runtime module does; app.js composes each factory/adapter exactly once; `app.js < 16,277` (base) and `< 16,500` (P0-1 gate); every new module `< 1,200` lines.
5. **SQL/HTTP separation:** repository contains the moved SQL (7 exact statements) and no Hono/context/route patterns; use cases contain no SQL/HTTP/fetch/route patterns and import only `node:crypto` + `@shall/shall-product`; presenter has no SQL/route registration; routes have no SQL/Hono import; no new module imports app.js (no cycle).
6. **Single ownership / no duplicate:** 15 moved helper definitions live in useCases and are absent from app.js; constants absent from app.js; old inline error strings absent from app.js; the single auth-gate seam stays in app.js and calls `missionControlUseCases.approvalTargetAuthz`; `v7OrchError`/`v7OrchQuery`/`v7OrchBody` are defined once in the presenter and destructured in app.js with Night Shift status route still in app.js; repository port names absent from app.js; the approval SQL is absent from app.js.
7. **Pure helper formatting contract:** `approvalText` (trim, ellipsis at max, null, JSON), `approvalCostText` (number/string/estimated/recorded object), `approvalRequestContext` (impact/cost/alternatives join/rollback/environment/workspaceId/operationDetail), `approvalHighImpact` (kind regex, impact word, non-zero cost), scope-type map, aliases.

## 4. Verification (run 2026-12-23, branch worktree, Node v24.15.0)

From `apps/local-runtime`:
```bash
node --test test/v7-p002-mission-extraction.test.js
# baseline (97d3428): 3 tests / 3 pass / 0 fail
# after extraction:    7 tests / 7 pass / 0 fail (+ 3 unchanged behavior tests)
node --test test/v7-p002-mission-extraction.test.js test/v7-approvals.test.js \
  test/v7-orchestration-wiring.test.js test/v7-mission-ui.test.js \
  test/v7-approvals-ui.test.js test/v64-spec-approval.test.js \
  test/v7-p002-queue-goals-characterization.test.js \
  test/v7-p002-queue-goals-extraction.test.js test/v7-p002-goal-worker-extraction.test.js
# 48 tests / 48 pass / 0 fail
```

From the worktree root:
```bash
npm test --workspace @shall/local-runtime --silent
npm test --silent
npm run secret-scan --silent
```

| Check | Result |
|---|---|
| Characterization tests on base (`97d3428`) | **3 tests / 3 pass / 0 fail** (before any source edit) |
| New test file after extraction | **7 tests / 7 pass / 0 fail** |
| Related mission/approval/queue/Goal suites | **48 tests / 48 pass / 0 fail** |
| local-runtime full | **1,372 tests — 1,327 pass, 45 skipped, 0 fail, exit 0** (base 1,365 / 1,320 / 45) |
| Full workspace `npm test` | **exit 0 — 2,877 tests / 2,830 pass / 47 skipped / 0 fail** (this slice adds 7 tests; before it the suite is 2,870 = 2,823 pass + 47 skipped) |
| Secret scan | passed — 1,448 tracked text files, 0 findings (current tree only, after staging the new modules/doc) |
| Schema | unchanged: 67 migrations, head `0067_v66_schedules` |
| app.js line count | 16,277 → **15,821** (−456 net; 42+/498−) |
| New module max lines | 526 (`missionControlUseCases.js`) < 1,200 |
| Existing tests edited | none (new test file only) |

> One generated evidence side effect (`reports/evidence/v64-app-bundle-updater-2026-12-22.json`, timestamp churn from an existing test) was rewritten by the full suite and restored from HEAD; it is **not** part of the commits.

## 5. Honest limits / remaining P0-02 work

1. **Extraction, not a behavior fix.** No new route, flag, feature, schema or auth decision; all statuses/errors/strings preserved. The P0-02 execution-boundary facade work (`v7-boundary-*`, policy/egress/spending authority) is a separate track and is not claimed here.
2. **What "Mission Control route family" covers in this slice.** The two Mission Control routes complete this family, plus the three legacy actionable approvals routes the Mission Control UI links to (inbox list/create/decide) and the approval context/binding/capability helpers they share. **Not moved:** Night Shift routes (`/api/v1/v7/night-shift/*` — a separate family) remain in app.js and only consume the shared presenter helpers; `v7Orchestration.js`/`missionControl.js` snapshot building was already modular and is untouched; the `v3-client.js` Mission UI is untouched; policy/egress/spending approvals and permission-proposals are different domains and untouched.
3. **Domain services still own their own SQL by design.** `ApprovalService` (approvals table writes / audit of requested/decided rows) and `PrincipalAuthorizationService` (authz/share reads) are existing domain services injected into the use cases; they were not refactored. All SQL newly touched by this extraction (approval.context rows, criterion-target join, approval summary/mission/decision rows, expired/invalidated transitions) lives only in `missionControlRepository.js`. `v7Orchestration.js` keeps its own read-only snapshot queries (unchanged).
4. **A thin auth-gate seam stays in app.js.** `authzApprovalTargetRequire` (a 13-line adapter) must stay where the `authGateDeny`/`authzRequire` closures live; it holds no policy itself and delegates the decision to `missionControlUseCases.approvalTargetAuthz` (same messages/statuses, lazy organization ids).
5. **Presenter also owns the shared v7 orchestration HTTP helpers** (`v7OrchQuery`/`v7OrchError`/`v7OrchBody`) because app.js's Night Shift routes still need them. Keeping one definition (instead of duplicating) means the presenter is slightly broader than the two Mission Control GET routes; the helpers are generic HTTP-only code (query normalization, error envelope, JSON body check) and are destructured under their original names.
6. **Decision orchestration moved as a use case returning `{ status, body }`** rather than as a pure domain state machine: it still calls the injected `ApprovalService.decide` and the shared `approvalContextMap/stateDrift/capability` helpers inside the same transaction-free sequence. It is an HTTP-free, SQL-free module, but not a new pure decision engine — no behavior was redesigned.
7. **app.js is still 15,821 lines.** It remains the composition root and still contains scheduler, auth gate, worker and other large domains. This slice removes 456 net lines and meets the `< 16,500` P0-1 gate with margin, but the broader monolith reduction needs the remaining route-family extractions.
8. **Full-workspace suite / secret-scan result:** recorded in §4 and the final worker report; any pre-existing generated evidence file rewritten by the suite was restored from HEAD and is not committed. No worker/server/watcher was left running; no port was opened.

## 6. Verification notes for integrator

```bash
# from the worktree root
git show 458d0df:apps/local-runtime/src/app.js | wc -l     # 16277 (base)
wc -l apps/local-runtime/src/app.js                         # 15821
wc -l apps/local-runtime/src/missionControl*.js             # 526 / 47 / 46 / 67
grep -nE "app\.(get|post)\(['\"]/api/v1/(approvals|v7/(mission-control|morning-report))" apps/local-runtime/src/app.js  # expect none
grep -n "registerApprovalRoutes\|registerMissionControlRoutes" apps/local-runtime/src/app.js  # one call each
grep -nE "\bdb\.(prepare|exec)\b|\.prepare\s*\(|new Hono|\bc\.req\b|\bc\.json\b|fetch\s*\(" apps/local-runtime/src/missionControlUseCases.js  # expect none
grep -nE "\bdb\.(prepare|exec)\b|\.prepare\s*\(|new Hono|\bc\.req\b|\bc\.json\b" apps/local-runtime/src/missionControlRepository.js  # expect none (SQL only in db.prepare calls; no request/response)
```

* **Re-run:** `node --test test/v7-p002-mission-extraction.test.js` from `apps/local-runtime`, then `npm test --workspace @shall/local-runtime --silent`, `npm test --silent`, `npm run secret-scan --silent` from the worktree root. Restore `reports/evidence/v64-app-bundle-updater-2026-12-22.json` from HEAD after the full suite if the existing test rewrites it.
* **Rollback:** pure refactor with unchanged SQLite schema and HTTP contract. `git revert <extraction-sha>` restores the inline app.js helpers/routes (the characterization commit `97d3428` is test-only and can stay or be reverted separately). No data migration, flag or dual code path is involved.
* **Files changed (extraction commit):** `M apps/local-runtime/src/app.js`, `A apps/local-runtime/src/missionControlRepository.js`, `A apps/local-runtime/src/missionControlUseCases.js`, `A apps/local-runtime/src/missionControlPresenter.js`, `A apps/local-runtime/src/missionControlRoutes.js`, `M apps/local-runtime/test/v7-p002-mission-extraction.test.js` (append static tests), `A docs/implementation/workstreams/v7-p002-mission-extraction.md`. The 3 characterization behavior tests are textually unchanged after `97d3428` (only the import block was extended and 4 static tests appended).
