# V7.1 P0-04 re-baseline — ONE effective spending authority when unified is ON

**Status:** BUILT · FIXTURE_TESTED / VERIFIED_TEST — the legacy `/api/v1/v7/budget/*`
config/read routes now read/write the **one** `SpendingAuthority`
(`v7.spending.state.v1`) while `SHALL_V7_UNIFIED_SPENDING=1`; no legacy cap can be
stored and then silently bypassed by the prompt / Night Shift gate. Flag **OFF** is the
pre-existing legacy behaviour, unchanged.
**Branch:** `swarm/v7-budget-authority` · **Base:** `d75fbe4` · **Worktree:**
`.worktrees/worker-286-budget-authority` · **Timeline:** tree
`tree-5b69afa374319480` · tasks `v71-p0-04` / `v71-rebase-fix`
**As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0, macOS arm64

**Directive read:** `docs/implementation/V7_1_ARCHITECTURE_REASSESSMENT.md` §risks 2 (parallel
budget authorities) / §6 P0-2, `v7-p004-spending-runtime.md`, `v7-p004-spending-authority.md`,
`v7-budget-ledger.md`; `app.js` legacy budget routes, `v7Runtime.js` budget API /
`promptBudgetScope` / `applicableBudgetLimits`, `spendingRuntime.js`, `spendingAuthority.js`.

## 1. Root cause (from the reassessment)

Two stateful budget roots existed while unified was ON:

- `v7.runtime.state.v1` → legacy `BudgetLedger`: `POST /api/v1/v7/budget/limits` etc.
- `v7.spending.state.v1` → `SpendingAuthority`: the only gate the prompt worker
  (`goalAwarePromptWorker`) and Night Shift use while `v7UnifiedSpendingOn`.

A cap configured through the legacy route was stored in the legacy ledger and the unified
prompt gate never consulted it → the owner saw a configured cap that was not enforced.
`v7Runtime.budget.enforcementStatus` also under-reported the effective budget gate.

## 2. Scope files (only these were touched)

| File | Change |
|---|---|
| `apps/local-runtime/src/spendingRuntime.js` | unified legacy-budget bridge: flat legacy limit → unified hierarchy node translation (account/workspace/project), legacy-shaped projections of unified state (limits/state/outstanding), id/scope mapping, headroom + effective min reporting |
| `apps/local-runtime/src/app.js` | unified flag branch on every legacy `/api/v1/v7/budget/*` route (config translate, reads from unified, hold-model mutations refused with actionable 409), unmigrated-legacy-limit fail-closed guard at claim/promotion, readiness budget observation reads unified only, `/api/v1/v7/status` budget block reports unified |
| `apps/local-runtime/test/v7-p004-single-authority.test.js` | **NEW** — 13 deterministic tests (see §9) |
| `docs/implementation/workstreams/v7-p004-single-authority.md` | this handoff (NEW) |

No `v7Runtime.js` change was needed (its legacy ledger is untouched and is the authority only
when the flag is OFF). No migration (67 unchanged), no `packages/*`, dependency, lockfile,
`nightShiftExecutor.js`, UI or v3-client change. No server/port left running.

## 3. Flag OFF — unchanged

When `SHALL_V7_UNIFIED_SPENDING` is not `1` (createApp `v7UnifiedSpending:false`) every legacy
route executes the exact pre-existing legacy code path: limits live in
`v7.runtime.state.v1`, `GET /budget*` report the legacy ledger, the legacy
`SHALL_V7_BUDGET_ENFORCEMENT=1` hold marker `metadata.v7BudgetHold` is still used, and no
`v7.spending.state.v1` row is written. Tested by the two `flag OFF` tests and by the existing
`v7-runtime-enforcement` / `v7-overnight-exercise` suites.

## 4. Flag ON — translation rules (the one authority)

While `v7UnifiedSpendingOn === true`:

### 4.1 Legacy limit → unified budget node (`POST /api/v1/v7/budget/limits`)

The legacy flat `{scope, scopeId}` is mapped to the strict hierarchy path the authority
requires (account → workspace → project → team → provider → task → overnight_session):

| Legacy scope | Unified `path` | Notes |
|---|---|---|
| `account` | `{accountId: scopeId}` | same id semantics as legacy; prompt scope uses the instance owner id |
| `workspace` | `{accountId: ownerUserId, workspaceId: scopeId}` | workspace existence (and tenant, via the preserved legacy scope validator) checked |
| `project` | `{accountId: ownerUserId, workspaceId: <project.workspace_id>, projectId: scopeId}` | project existence checked |
| `team`, `provider`, `task`, `overnight_session` | **refused** `400 v7/budget-legacy-scope-unsupported` | no deterministic strict-hierarchy parent (would require inventing team/provider/task); message points at `POST /api/v1/v7/spending/budgets` with a full path; nothing is stored in either ledger |

- The unified budget node keeps the **same id** as the legacy limit id (or gets the
  authority's generated id when omitted), so a later legacy `POST` with `id` updates that
  same node (`SpendingAuthority.setBudget` upsert).
- Every legacy limit metric is forwarded verbatim: `dailyMinor`, `monthlyMinor`,
  `dailyTokens`, `monthlyTokens`, `dailyTimeMs`, `monthlyTimeMs`, `maxChargeMinor`,
  `reservedHeadroom*`, `resetTimezone`, `softWarnRatio`, `label`, `currency`. Identity
  claim fields (`ownerId`, `actorId`, …) are still stripped; unknown fields are rejected
  `400 v7/budget-legacy-invalid-limit`; at least one metric is required.
- **Effective min is computed by the pure authority (`computeEffective`)**: a child request
  above its parent's effective value is clamped and reported in `clampedMetrics`; a child
  can never widen its parent. `effective.dailyMinor` is min(ancestors, own) − headroom.
- Result: `201 {limit, authority:'unified'}`. `limit` is the legacy-shaped limit record
  whose flat `dailyMinor`/`monthlyMinor`/... fields are the **enforced effective value**
  (clamped, headroom applied), with the node's own request under `requested` and the pure
  effective view under `effective`/`effectiveMaxChargeMinor`; plus `authority:'unified'`,
  `budgetId`, `budgetPath`, `clamped`, `clampedMetrics`, `parentId`, and `windows`
  (ledger facts, when present).
  > **Note:** because flat fields carry the effective (clamped/headroom-adjusted) number,
  > do not round-trip a clamped legacy limit blindly; use `/api/v1/v7/spending/budgets`
  > with the `budgetPath` and the `requested` values for precise edits.

The legacy `v7.runtime.state.v1` ledger is **not written** by this route — `POST
/budget/limits` under unified ON never calls `v7Runtime.budget.setLimit`. Tested:
`runtime.v7Runtime.budget.limits().limits.length === 0` after a legacy `201`.

### 4.2 Reads — projected from the unified authority

| Legacy route (ON) | Unified source | Shape |
|---|---|---|
| `GET /api/v1/v7/budget` | `authority.snapshot()` (unified) | legacy state keys (`revision`, `currency`, `timezone`, `reservationTtlMs`, `at`, `atIso`, `snapshot` incl. `totals.byLabel`/`scopes`, `limits`, `outstanding`, `profiles`, `billingPermissions`, `recentScopeSnapshots`) plus `authority:'unified'`, `mode:'unified-spending'`. Snapshot scope-limit facts are re-keyed from the embedded `ledgerLimitId` to the unified budget id so legacy UI lookups still match. `snapshot.totals` / `byLabel` / `scopes` come from the unified ledger (estimated/measured/included/unpriced/unknown, null-safe). |
| `GET /api/v1/v7/budget/limits` | `authority.listBudgets()` projected | `{limits:[legacy-shaped effective limits], currency, timezone, authority:'unified', mode:'unified-spending'}` |
| `GET /api/v1/v7/budget/outstanding` + `/budget/reservations/outstanding` | unified ledger reservations `status='reserved'` | `{outstanding:[...], at, authority:'unified', mode:'unified-spending'}` |
| `GET /api/v1/v7/status` | `v7Spending.status()` | `budget` block: `{authority:'unified', revision, currency, timezone, limitCount (<budgets.length), outstandingCount (outstandingCalls.length), outstandingMinor, complete}` — legacy ledger counters no longer shown while ON |
| `GET /api/v1/v7/budget` when legacy limits remain | plus `budget.unmigratedLegacyLimits` | `{count, limits[], code:'legacy_budget_limit_unmigrated'}` (see §5) |

`GET /api/v1/v7/budget/limits` also carries `unmigratedLegacyLimits` when §5 applies, and
`legacyBudgetStateError` if the legacy state row itself cannot be read.

### 4.3 Refused legacy hold-model mutations (explicit, actionable, no silent acceptance)

While unified is ON these routes answer **`409`**
`{code:'v7/budget-authority-unified', authority:'unified', route, use, error}` and mutate
**nothing** (no legacy ledger write, no unified write): the unified authority is the only
hold model and these legacy routes would otherwise create a second, unenforced hold.

| Legacy route (ON) | `use` pointer in the response |
|---|---|
| `POST /api/v1/v7/budget/preflight` | `GET /api/v1/v7/spending/status` (unified admission is computed atomically at claim time) |
| `POST /api/v1/v7/budget/reservations` | none — unified reservations are created only by the prompt dispatch gate |
| `POST /api/v1/v7/budget/reservations/:id/reconcile` | `GET /api/v1/v7/spending/receipts` (auto-settled from prompt outcome) |
| `POST /api/v1/v7/budget/reservations/:id/release` | `GET /api/v1/v7/spending/receipts` (auto-released on non-completion) |
| `POST /api/v1/v7/budget/quarantine` | `POST /api/v1/v7/spending/quarantine` |
| `POST /api/v1/v7/budget/unknown/:usageId/resolve` | `POST /api/v1/v7/spending/unknown/:usageId/resolve` |
| `POST /api/v1/v7/budget/unattended-profiles` | `POST /api/v1/v7/spending/unattended-profiles` |
| `POST /api/v1/v7/budget/billing-permissions` | `POST /api/v1/v7/spending/billing-permissions` (unified scope is a full hierarchy path, not a flat legacy scope) |
| `POST /api/v1/v7/budget/billing-permissions/:id/revoke` | `POST /api/v1/v7/spending/billing-permissions/:id/revoke` |

### 4.4 Removal

`DELETE /api/v1/v7/budget/limits/:id` and `POST /api/v1/v7/budget/limits/:id/remove`:

- id is a **unified budget** → `409 v7/budget-legacy-remove-unsupported` (the pure
  `SpendingAuthority` has no `removeBudget` operation; the message points at
  `POST /api/v1/v7/spending/budgets` to lower/update the caps; nothing is changed).
- id is **not** a unified budget but is a **pre-existing legacy ledger limit** → allowed
  (see §5); returns `200 {removed:true, id, authority:'legacy', note}` after
  `v7Runtime.budget.removeLimit` + legacy persist; it removes a legacy cap only and never
  creates one.
- otherwise `404 v7/not-found`.

### 4.5 Pre-existing legacy limits are NOT silently bypassed (fail closed)

A legacy ledger limit that existed before the flag was turned ON was never imported into the
unified authority (`no migration` by design). Such a cap must not be silently ignored:

- `v7LegacyBudgetGuard()` runs before the unified reservation at prompt claim (and in the
  held-prompt promotion preflight). If `v7Runtime.budget.limits().limits.length > 0`, the
  attempt is held in `waiting` with
  `metadata.v7SpendingHold.code = 'legacy_budget_limit_unmigrated'` and **no worker
  dispatch / no reservation**; the reason names the count and the remediation. Night Shift
  prompts go through the same worker claim and are held too.
- The prompt processor never reaches `reservePromptDispatch` while a legacy limit remains,
  so a legacy cap can never be bypassed. If the legacy budget state itself cannot be read the
  claim is held with `legacy_budget_state_unreadable` (fail closed).
- Visibility: `GET /api/v1/v7/budget/limits` returns `unmigratedLegacyLimits:[...]`;
  `GET /api/v1/v7/budget` returns `budget.unmigratedLegacyLimits:{count, limits[], code}`.
- Remediation: re-create the caps via `POST /api/v1/v7/budget/limits` (translates to
  unified) or `POST /api/v1/v7/spending/budgets`, then remove each legacy id with
  `DELETE /api/v1/v7/budget/limits/:id` (removal-only, §4.4). Removing the last legacy
  limit calls `v7SpendingMutated()` and promotes the held prompts.

## 5. Prompt / Night Shift / readiness / double-hold behaviour

- **One gate, never two holds.** `v7BudgetEnforcementOn = v7BudgetEnforcement === true &&
  v7UnifiedSpendingOn !== true` (pre-existing) is unchanged; the legacy gate is never called
  while unified is ON. Tested with **both flags ON**: the held prompt has only
  `v7SpendingHold` (no `v7BudgetHold`), the legacy ledger holds no limit / reservation /
  usage, `v7Runtime.enforcementStatus().budget.promptReservationCount === 0`, and the
  successful attempt has exactly **one** unified reservation (`operations.callCount 1`).
- **Lowering the cap blocks queued and retry work.** A `POST /api/v1/v7/budget/limits` with
  an existing `id` updates the same unified node (via the hierarchy min). A queued prompt is
  denied at the next claim (`budget_exceeded`, waiting, worker never runs); a retry attempt
  (attempts 2) after a failed/released attempt 1 is likewise denied with no new reservation.
  A later raise through the legacy route calls `v7SpendingMutated()` and promotes the held
  prompt (retry after raise was not asserted; promotion after raise is tested for the
  queued/effective-min cases).
- **Night Shift shares the same cap.** A legacy-configured account cap becomes the unified
  parent budget node; the Night Shift `overnight_session` node is created under it and its
  effective cap is clamped by the parent's min. NS prompt reserves through the same
  authority (channel `night_shift`, 1 call / 1 receipt); a normal prompt competes for the
  same cap; raising the legacy-configured parent restores the session's own requested cap
  and promotes the held normal prompt.
- **Readiness budget observation** (`GET /api/v1/v7/readiness`, leases observation): while
  unified is ON the collector reads **only** the unified `SpendingAuthority`
  `outstandingCalls` as `spending_reservation` leases (kind/id `spending:<reservationId>`)
  and no longer reads legacy `v7Runtime.budget.outstanding()` as `budget_reservation`
  (possibly stale) rows; the `leases` source basis says "outstanding unified SpendingAuthority
  reservations". The `SHALL_V7_BUDGET_ENFORCEMENT` readiness flag provenance already
  reported the unified gate from w274 (unchanged).
- **Persistence / restart:** the translated budget is persisted inside the existing
  tamper-evident `v7.spending.state.v1` envelope (`persist()` after `authority.setBudget`).
  After a restart the unified budgets + usage are restored; the legacy ledger holds no
  cap. Tested: cap 100 set via the legacy route in runtime A → runtime B (same SQLite file)
  restores the same limit id from the unified state, the first prompt (60) completes and
  the second (60) is held `budget_exceeded` (60 + 60 > 100).
- **Tamper:** any tampered `v7.spending.state.v1` (even one amount changed with the old
  sha256 digest kept) makes the legacy GET routes and the legacy limit write return
  **`503 v7/spending-state-unreadable`**, `GET /api/v1/v7/status` returns 503, and the
  prompt gate holds with the same code and never dispatches; the row is left as found.
- **Concurrency:** unchanged from w272 — a single SQLite connection, synchronous
  `setBudget` + `persist` in one JS turn, one atomic `SpendingAuthority.reserve` at claim;
  no cross-process lock (a second process sharing the DB is not serialized by this adapter).

## 6. Response codes (unified ON, legacy routes)

| Code | HTTP | Where |
|---|---|---|
| `v7/budget-authority-unified` | 409 | legacy hold-model mutation routes refused (§4.3); body has `authority`, `route`, `use`, `error` |
| `v7/budget-legacy-remove-unsupported` | 409 | DELETE/remove of a unified budget id (no delete in the pure authority) |
| `v7/budget-legacy-scope-unsupported` | 400 | legacy flat scope cannot map to a strict hierarchy path (team/provider/task/overnight_session) |
| `v7/budget-legacy-invalid-limit` | 400 | invalid legacy limit body (unknown field, missing metric, bad scopeId) |
| `v7/invalid-scope` | 400 | preserved legacy scope validation (nonexistent workspace/project/provider/task, wrong tenant) |
| `v7/invalid-body` | 400 | body is not a JSON object |
| `v7/spending-state-unreadable` | 503 | tampered/unreadable unified state on legacy GET/write + prompt hold |
| `spending/...` authority errors | 400/404/409 | e.g. `spending/currency-mismatch` (400), `spending/budget-id-mismatch` / `budget-path-mismatch` / `spending/scope-id-conflict` (409) — same mapping as `/api/v1/v7/spending/*` |
| `v7/not-found` | 404 | delete of an id in neither authority |
| held prompt metadata | — | `metadata.v7SpendingHold.code`: `budget_exceeded`, `legacy_budget_limit_unmigrated`, `legacy_budget_state_unreadable`, `v7/spending-state-unreadable`, … (claim returns `waiting`, no worker dispatch) |

## 7. Explicit limits / honestly not done

- **No automatic migration / import of pre-existing legacy limits.** They fail closed
  (`legacy_budget_limit_unmigrated`) until the owner removes them (§4.5). Turning the flag
  ON therefore never mutates `v7.runtime.state.v1`; deleting a legacy limit is removal-only.
- **No delete for unified budgets.** The pure `SpendingAuthority` has no `removeBudget`;
  legacy DELETE is refused for unified ids and points at updating caps via
  `/api/v1/v7/spending/budgets`. To "remove" a cap, lower it (0 blocks all positive spend) —
  the owner decision is explicit, not a silent widening.
- **Only account/workspace/project legacy limits translate.** Deeper flat scopes
  (`team`/`provider`/`task`/`overnight_session`) are refused `400` because the strict
  hierarchy requires concrete intermediate parents; create them through
  `/api/v1/v7/spending/budgets` with the full path.
- **Legacy flat limit fields report the effective value** (clamped min, headroom applied),
  so the legacy UI shows the enforced cap; the requested node config is under `requested`.
  Do not re-post the flat effective value with headroom again.
- **Legacy billing permissions / unattended profiles are not translated** — those legacy
  routes are refused with a pointer to the unified routes; the unified authority requires a
  full hierarchy path and its own profiles. A legacy profile/permission left in legacy state
  is ignored by the unified gate (fail-closed: the unified gate requires its own permission
  / profile; it never treats an unmapped legacy permission as consent).
- **Legacy ledger keeps its old data when ON** (except an explicitly removed pre-existing
  limit). It is not consulted while ON. Turning the flag OFF returns to the legacy ledger
  exactly as it was.
- **`v7Runtime.enforcementStatus()` / `GET /api/v1/v7/enforcement`** still describe the
  legacy ledger gate (`budget.enforcementEnabled:false` when unified replaced it); it is an
  internal legacy diagnostic, unchanged by this slice. Readiness provenance and the legacy
  budget routes are the truthful unified views.
- **`v7Orchestration` (Mission Control) cost/budget view** still reads
  `v7Runtime.ledger` / `v7Runtime.budget.state` (legacy) and was not changed here; see the
  reassessment for the broader boundary work.
- **No cross-process lock; no real provider pricing/metering** (same limits as w272).
- Not merged / pushed: lead owns integration, full-suite confirmation and timeline status.

## 8. Files / verification commands

```bash
node --test apps/local-runtime/test/v7-p004-single-authority.test.js
node --test apps/local-runtime/test/v7-p004-spending-runtime.test.js \
  apps/local-runtime/test/v7-runtime-enforcement.test.js \
  apps/local-runtime/test/v7-nightshift-execution.test.js \
  apps/local-runtime/test/v7-p007-readiness-runtime.test.js \
  apps/local-runtime/test/v7-runtime-wiring.test.js \
  apps/local-runtime/test/v7-overnight-exercise.test.js
npm test
npm run secret-scan   # after staging
```

Observed results (Node v24.15.0, 2026-12-23, full log `/tmp/w286-full-suite.log` outside the repo):

```text
node --test apps/local-runtime/test/v7-p004-single-authority.test.js
# tests 13 · pass 13 · fail 0 · skipped 0

node --test (spending-runtime + runtime-enforcement + nightshift-execution +
            p007-readiness-runtime + runtime-wiring + overnight-exercise)
# tests 59 · pass 58 · fail 0 · skipped 1  (exit 0)

npm test
# tests 2713 · pass 2667 · fail 0 · skipped 46 · cancelled 0 · todo 0 · exit 0
```

## 9. Tests (new file `apps/local-runtime/test/v7-p004-single-authority.test.js`, 13)

Every runtime uses a temp SQLite FILE through all 67 migrations, a temp dataDir, a fake
clock, the real `DurablePromptScheduler` with an injected deterministic local worker, and no
network/paid/provider call.

| # | Test | Proves |
|---|---|---|
| 1 | flag OFF keeps legacy budget routes + ledger | `POST /v7/budget/limits` 201 has no unified marker, limit is in `v7Runtime.budget.limits()`, `v7Spending.listBudgets()` empty, no `v7.spending.state.v1` row; local prompt completes |
| 2 | flag OFF + `v7BudgetEnforcement` | legacy gate still holds over-cap prompt with `v7BudgetHold.code='budget_exceeded'` and no `v7SpendingHold`; no unified budget written |
| 3 | ON: legacy cap enforced by unified gate | legacy `POST /budget/limits` 201 → legacy ledger has 0 limits, unified budget node with same id/path requested 50; prompt estimate 60 held `budget_exceeded`, worker 0, no reservation; `GET /budget`, `/budget/limits` (+`authority:'unified'`), `/v7/status` budget block report unified |
| 4 | legacy workspace/project → hierarchy effective min | workspace node 50 + project request 200 → project effective/flat 50, clamped (requested 200 kept); prompt held; lower workspace 30 → effective 30; raise workspace 200 → effective 200, held prompt promoted and completes once; `GET /budget` snapshot totals/byLabel = 60 and snapshot limit ids are budget ids |
| 5 | lowered cap blocks queued | cap 100 → queued prompt → legacy `POST /budget/limits` same id to 10 → scheduler start → waiting `budget_exceeded`, worker 0, 0 reservations |
| 6 | lowered cap blocks retry | cap 100, attempt 1 fails/releases; legacy lower to 10; `POST /prompts/:id/retry` → attempts 2 waiting `budget_exceeded`, worker still 1, only released attempt-1 record, no attempt-2 reservation |
| 7 | Night Shift shares the legacy-configured cap | legacy account cap 80 = unified parent node; NS session node (requested 100) effective 80, clamped, parentId = legacy budget id; NS reserve channel `night_shift` 1 call; normal 60 held; raise legacy parent to 200 via legacy route → held normal completes (50+60), session effective 100 again |
| 8 | tamper 503 | tampered unified authority amount (old digest kept): legacy GET budget/limits → 503 `v7/spending-state-unreadable`, legacy limit POST → 503, `/v7/status` 503, prompt held with code, worker 0, digest unchanged |
| 9 | restart persistence | legacy-route cap 100 → runtime B same DB: GET limits 1 same id/requested 100, legacy ledger 0 limits; first prompt 60 completes, second held (60+60>100), callCount 1 |
| 10 | both flags ON → one hold/reservation | held prompt only `v7SpendingHold` (no `v7BudgetHold`), legacy `outstanding` 0, legacy `promptReservationCount` 0, unified callCount 0; raise cap 100 → completes with callCount 1, 1 unified reservation, legacy ledger reservations/usage 0, attempts 2 (one denied + one funded claim) |
| 11 | refused legacy hold-model mutations / unmappable scopes | all 9 hold-model routes 409 `v7/budget-authority-unified` with actionable `use` (quarantine → `/spending/quarantine`); DELETE + `/remove` of unified id 409 `v7/budget-legacy-remove-unsupported`; team/overnight_session limits 400 `v7/budget-legacy-scope-unsupported`; revision unchanged, legacy ledger empty (no profile/billing permission), GET outstanding unified |
| 12 | pre-existing legacy cap fails closed | legacy cap set with flag OFF → boot ON same DB: legacy limit still 1, GET limits unified [] + `unmigratedLegacyLimits[1]`, GET budget `count 1/code legacy_budget_limit_unmigrated`; prompt held with that code, worker 0; legacy-id DELETE 200 authority legacy → prompt promoted/completed once; unified budgets remain 0 |
| 13 | readiness budget observation | unified ON, legacy-configured cap, running prompt holds a unified reservation: `GET /v7/readiness` `activeLeases` has `kind:'spending_reservation' id:'spending:<reservationId>'` and no `budget_reservation`; leases check not Disabled |

## 10. Evidence labels

- **BUILT:** `spendingRuntime.js` legacy bridge, app.js unified route branches / guard /
  readiness / status, new test file, this doc.
- **FIXTURE_TESTED / VERIFIED_TEST:** 13/13 new tests; related suites (see §8).
- **REGRESSION_TESTED:** see the full `npm test` result below.
- **MERGE_PENDING:** branch `swarm/v7-budget-authority` not merged. Lead owns integration and
  timeline.
