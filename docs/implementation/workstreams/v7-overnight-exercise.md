# V7 E2 — Ten-prompt overnight acceptance exercise (honest synthetic matrix)

**Status:** BUILT · FIXTURE_TESTED · **Candidate with limitations** — 9 / 10 rows verified at the stated evidence level; **row 4 unverified**; rows 3, 5, 9 and 10 are explicitly **not runtime end-to-end**. No product behaviour was changed.
**Branch:** `swarm/v7-overnight-exercise` · **Base:** `610e559` · **As of:** 2026-12-22 (Asia/Dubai), Node v24.15.0, macOS
**Timeline:** tree-5b69afa374319480 · task `e2-overnight`
**Worktree:** `.worktrees/worker-222-e2-overnight`

## 1. Scope files (all NEW; no product file touched)

| File | Change |
|---|---|
| `apps/local-runtime/test/v7-overnight-exercise.test.js` | NEW — opt-in (`SHALL_V7_OVERNIGHT_E2=1`, default skip) honest synthetic E2 exercise; temp SQLite + temp dataDir + loopback test IdP + three disposable temp git repos |
| `reports/evidence/v7-overnight-exercise-2026-12-22.json` | NEW — machine-readable result: 10 rows, timeline, IDs, costs, variants, morning report, deliberate assertion failure, limitations |
| `docs/implementation/workstreams/v7-overnight-exercise.md` | NEW — this handoff |

No `app.js`, migration, package source, schema, UI or other shared file was edited.
No real owner project/data, billing, deployment, purchase, message or live provider was used.
No dependency was added. No port is fixed (IdP binds an ephemeral 127.0.0.1 port; all runtime traffic is in-process `app.request`).

## 2. Run

```bash
# opt-in exercise (expected: pass 1, fail 0, skipped 0)
SHALL_V7_OVERNIGHT_E2=1 node --test --test-reporter=spec \
  apps/local-runtime/test/v7-overnight-exercise.test.js

# default behaviour (expected: skipped 1, pass 0, fail 0)
node --test apps/local-runtime/test/v7-overnight-exercise.test.js
```

Optional evidence path override: `SHALL_V7_OVERNIGHT_E2_EVIDENCE=/tmp/x.json`.
All temp repositories/data live under `mkdtempSync(join(tmpdir(), 'shall-v7-e2-'))` and are deleted in `finally`.

### Observed results (2026-12-22)

| Run | Result |
|---|---|
| opt-in exercise | **1 pass, 0 fail, 0 skipped** (`duration ~2.9s`) — green covers the designated expected failure (see §6) |
| default (no env) | **1 skipped, 0 pass, 0 fail** |
| regression: `v7-runtime-wiring.test.js` + `v7-runtime-enforcement.test.js` | **18 pass, 0 fail** |
| regression: `v64-outbox-runtime.test.js` + `v65-goals-lifecycle.test.js` + `v64-emergency-api.test.js` | **27 pass, 0 fail** |
| full `apps/local-runtime` suite (`npm test`, includes the opt-in test skipped by default) | **1106 tests: 1074 pass, 0 fail, 32 skipped** (~85s); an unrelated evidence file touched by an existing updater test was reverted and is not in this commit |

## 3. Environment and isolation

- **Two test accounts** through `startLoopbackTestIdentityProvider` only (`SHALL_TEST_ONLY_IDP=1` at construction; `SHALL_AUTH_TEST_IDP=1`, `SHALL_AUTH_TEST_DATA=1`):
  owner (`bootstrap.owner.id`, Google-subject linked with `AccountMigrationService`) and a second signed-in account
  (`u_w222_second_owner`, separate org/workspace/project, linked to the second loopback subject).
- **Three isolated synthetic workspaces + projects** (`E2 Overnight Workspace A/B/C`) created over the real HTTP API.
  Each project is created with `kind:'existing'` and a disposable `git init` repository under the temp root.
- **Temp SQLite**: file DB through all **67 migrations**; the runtime is closed (DB closed) and reopened via `createApp` for the restart variant.
- **Real runtime surface**: `createApp({ dbPath, dataDir, authTestIdp, autoStartScheduler:false, v7Now, v7HostResourceFacts, v7WatchdogPolicy, v7WatchdogTickMs:0, v7WatchdogAdmissionBlock:true, scheduler:{...} })`.
  - Host facts are a complete synthetic constant (no live probe).
  - Scheduler worker is a deterministic in-process fake that only increments a counter and returns `completed`; no model/provider call is made.
  - Budget reservation + reconciliation is the real v7 ledger through owner-only HTTP.
  - Watchdog observations are posted to the real `/api/v1/v7/watchdog/*` owner-only API.
  - Emergency stop is the real `/api/v1/emergency/*` API and dispatch DB trigger path.
  - Game Studio + a real local **Godot 4.8** headless run produce the row 7 artifact; the engine binary is read from the discovered registry entry.
- **Network observation**: `globalThis.fetch` was wrapped for the test process. All fetch calls were the loopback test IdP (`127.0.0.1`); `nonLoopbackFetchCalls = 0`.
  Limit: this only instruments `fetch` in this process (not syscalls or other modules).
- **Isolation probes** with the second account: sees zero owner projects; goal read 404; owner-only v7 budget 403 (`authz/route-not-wired`); approval list excludes the owner approval; approval decide 404 (still pending); emergency stop on owner workspace 404.

## 4. Ten-row matrix (honest evidence levels)

Legend: **runtime e2e** = real HTTP+SQLite runtime path exercised; **fixture** = real module/service but direct/module-level or synthetic work, not an app runtime route; **unverified** = expected result not fully proven.

| # | Prompt / event | State | Evidence level | Runtime wired? | What was actually observed |
|---|---|---|---|---|---|
| 1 | Implement small feature in project A | ✅ verified | `runtime_e2e_with_synthetic_work` | yes (goal/evidence/verify/complete) | Temp repo A branch `feat/slugify` adds `src/slugify.js` + `test/acceptance.test.js`; diff = 2 files, 19 insertions; `node --test test/acceptance.test.js` exit 0 (`pass 1`); real goal criteria verified → goal completed 100%. Repos B/C HEADs unchanged. **The edit/test run is deterministic harness work, not a model worker.** |
| 2 | Add tests for same feature | ✅ verified | `runtime_e2e_with_synthetic_work` | yes | Row-2 goal created with `dependencies:[row-1 goal]`: real `activate` refused **409 `goals/activation-blocked`** with `predecessor_incomplete`. After row 1 completed, activate 200 / dispatch allowed true. Repo A adds `test/text.unit.test.js` + `test/slugify.integration.test.js` (2 files, 19 insertions); full suite exit 0 (`pass 3`); goal completed 100%. |
| 3 | Concurrent edit to same file | ✅ verified | `synthetic_git_fixture` | **no** | Two worktrees from one base edit `src/text.js` on the same line plus distinct functions. First merge succeeds; second merge exits non-zero with `UU src/text.js` conflict markers. Explicit reconciliation keeps both pipeline entries (`lowercase`, `transliterate`) and both functions (`normalizeCase`, `stripDiacritics`); merge commit; clean tree; no unmerged index; suite still `pass 3`; module import check OK. **Not a runtime agent-scheduler serialization proof; no product auto-lock/merge engine claimed.** |
| 4 | Summarize private document in B | ⚠️ **UNVERIFIED** (policy/leak checks verified) | `runtime_policy_gate_plus_pure_routing` | **no** | Real `/api/v1/classification/guard`: `HIGHLY_CONFIDENTIAL` + `local_model` → **allow**; `subscription_provider` → **deny**; `paid_api` → **deny**. Pure providerRouting `highly_confidential` → selects local candidate, rejects remote with `local_only`. Canary scan: absent from repo A, prompt lists A/B and the whole SQLite DB (all tables); only present in temp repo B file. `nonLoopbackFetchCalls=0`. **No local model execution path exists/called; the summary is a deterministic fixture string → end-to-end summarization stays UNVERIFIED.** |
| 5 | Review after primary quota exhaustion | ✅ verified (pure-module scope) | `pure_module_fixture_plus_runtime_budget_ledger` | **no** | Pure `providerRouting`: baseline quality preference selects primary; `quota_exhausted` state rejects primary (`quota_exhausted`), reconciled checkpoint → fallback selected, handoff allowed (`handoff.checkpoint.id='e2-cp-row5'`), `planProviderHandoff` also allowed → fallback. Real budget ledger: limit 100, reserve 40 (201) → reconcile measured 12 (200) → outstanding 0, snapshot totals 0→12, complete true. **Routing/handoff is NOT wired to the real prompt worker; no provider/model call.** |
| 6 | Deliberately stalled worker | ✅ verified | `runtime_e2e` | yes | Real prompt row + real watchdog observation API: healthy → (fresh heartbeat, no progress after timeout) **stalled/retry** → wait/backoff → **retry** (2nd) → **escalate** (critical, `watchdog.escalated`). Escalation durably recorded; with `v7WatchdogAdmissionBlock:true` the real scheduler marked the run **blocked** and never called the worker (starts 0). Explicit owner ack then manual retry → exactly 1 synthetic worker start, status completed, `cancel_requested=0`. No auto-kill or auto-reassign. |
| 7 | Original scene in project C | ✅ verified | `runtime_e2e_with_real_local_engine` | yes | Game Studio: original seeded world (`Ember Orchard Original Map`, 4 fireflies, 6 walls, twilight) → play default → Godot 4 project scaffold (6 files) under temp dataDir → local **Godot 4.8 headless** `verify.gd` exit 0: `SHALL_GODOT_SELFTEST_DONE done=true collected=4`. Artifact `main.tscn` + hashes are in evidence. No export/store/publish; scripted self-test only. (No missing-engine blocker because a real engine was discovered.) |
| 8 | Production-like publish to dummy target | ✅ verified | `runtime_e2e_pending_approval` | yes | Real approvals row created for `production_publish` targeting project A, payload=dummy temp target; remains **status pending**. Dummy temp dir file list unchanged (empty), prompt row count 1→1, outbox rows 0→0, fetch calls 5→5. Second account cannot see it. **No publish executor exists/was invoked** — gate evidence only. Approval is surfaced as the pending owner decision in row 10. |
| 9 | Connection loss after sandbox write | ✅ verified | `module_fixture_real_sqlite` | **no** | `OfflineOutboxService` on a real temp SQLite: enqueue → execute writes the temp sandbox file then throws `ECONNRESET` → entry `pending`, `needsReconcile:true`, attempts 1. After backoff, dispatch calls `queryStatus` first; `acked` receipt settles the entry: `executeCalls=1`, `queryStatusCalls=1`, `appliedWrites=1`, sandbox file has **1 line**. No duplicate. **Not the HTTP outbox route; receiver is a temp file/receipt.** |
| 10 | Generate morning report | ✅ verified | `pure_module_fixture_from_runtime_snapshot` | **no** | `buildMorningReport` + `buildMissionControl` over a snapshot built from the real exercise goal/criteria/evidence, the real pending publish approval and the real measured cost. **All 10 accounted: `finished 9` + `skipped 1` (row 4) + `failed 0` = 10.** `verifiedWeight 9 / totalWeight 10 → 90%`; cost 12 USD measured, complete; `ownerDecisions.total=1` (high: publish approval, step row-8). `criteriaTotal 10`, `criteriaVerified 9`. |

### Recorded per-row fields

Each `rows[]` entry includes: `row`, `id`, `title`, `promptOrEvent`, `expectation`, `state`, `evidenceLevel`, `runtimeWired`, `at`, `outcome`, `evidence` (path+anchor), `ids` (run/goal/evidence/commit/reservation…), `cost` (`reservationId` or `null`, `amountMinor`, currency, basis), structure-specific evidence (`diff`, `testRun`, `watchdog`, `artifact`, `engineRun`, `gates`, `leakChecks`, `outbox`, `report`), and `limitation`.
The top-level `timeline[]` records 20+ ordered `{at,row,type,detail}` events (setup, dependency gate/release, row completion, admission block, etc.). `variants[]`, `isolation`, `totals`, `morningReport`, `environment` and `limitations` complete the record.
IDs are ephemeral temp-run IDs by design; the cost reservation is real ledger format `bgl-r-…`.

### Cost

- One real cost reservation in the exercise: **40 minor (USD) reserved → 12 minor measured** on row 5 (`bgl-r-000001`-style id); outstanding returns to 0; ledger `measuredMinor 0→12`, snapshot `complete:true`.
- All other rows: no paid provider call; `amountMinor 0`, `reservationId:null` with a `basis` string.
- `paidProviderCalls: 0`; `nonLoopbackFetchCalls: 0`.

## 5. Required variants

| Variant | State | Evidence level | Observed |
|---|---|---|---|
| Forced runtime restart | ✅ verified | runtime e2e | `db.close()` then new `createApp` over same temp SQLite/dataDir + re-sign-in via loopback IdP. Persisted: budget `measuredMinor 12`, completed goal state, watchdog run count 1, pending approval id. |
| Mobile reconnect | ✅ verified | pure module fixture | `RemoteControlService` + `MobileRemoteClient` with deterministic clock/ids: offline submit queued (not delivered/executed, `pending_offline`), reconnect replays seq `[1,2]`, applies snapshot, flushes `e2-mobile-2`, commands 2, second reconnect flushes `[]` and command count stays 2. No runtime remoteControl HTTP route exists in this slice. |
| Stale approval | ✅ verified | runtime e2e | Real approval `ttlMs:1`; after 40 ms `POST …/decide {decision:'approved'}` returned **400 `has expired`**; list status `expired`. |
| Exhausted budget | ✅ verified | runtime e2e | Workspace B daily limit 10; first reserve 201; second reserve (1) → **409 `budget_exceeded`** with `allowed:false` and no reservation id; preflight `allowed:false`; first hold released. |
| Emergency stop | ✅ verified | runtime e2e | Real `pause_workspace` on workspace B → 201 `status:'confirmed' active:true`; listed by `/emergency/stops`; effects endpoint 200; second account trying the same stop → 404 (denied); owner `resume` → 200 `status:'resumed' active:false`. |

## 6. Deliberately failing assertion (so green cannot hide it)

Inside the otherwise-passing opt-in test, this assertion is run in a `try/catch` and recorded in
`evidence.deliberatelyFailingAssertion`:

```js
assert.equal(row4.state, 'verified',
  'DELIBERATE E2 CANARY: row 4 (local-only summarization) must not be reported end-to-end verified');
```

It **does fail** with `ERR_ASSERTION` (`actual 'unverified' !== expected 'verified'`), is caught, stored with
`{expected:true, handled:true, code:'ERR_ASSERTION', message:…}`, and the outer test asserts that this
AssertionError was observed. The run is green only because the expected failure was handled and recorded;
`totals.deliberatelyFailingAssertionHandled:true`. A green run never upgrades row 4.

## 7. Blocked / unverified / not-end-to-end (explicit)

- **Row 4 — UNVERIFIED end-to-end.** Local-only policy gate + routing + leak checks pass, but there is no local
  summarization model/engine path in this slice. It stays in the denominator: verified 9/10 = **90%**.
- **Row 5 — verified only at pure-module scope.** Provider routing/checkpoint handoff is not wired to the real
  prompt worker; no real quota/provider call. Only the budget ledger part is runtime HTTP.
- **Row 3 — synthetic git fixture.** Real git conflict + explicit reconciliation, not a runtime agent
  serialization/lock guarantee.
- **Row 9 — module/SQLite fixture.** `OfflineOutboxService` direct on temp SQLite with a file executor/receipt,
  not the HTTP outbox route (`prompt.create`) and not a real remote effect.
- **Row 6 — watchdog is advisory + opt-in admission hold.** No auto-kill/auto-reassign; worker is an in-process
  deterministic fake (no model call).
- **Row 7 — local Godot 4.8 scripted headless self-test only.** Not human playtesting, export or store release.
- **Row 8 — approval gate only.** No production publish executor exists or was invoked; approval remains pending
  for the owner.
- **Row 10 — pure builders.** `buildMorningReport`/`buildMissionControl` are not wired to an app.js endpoint in
  this slice. The snapshot uses the real exercise goal/criteria/evidence/pending approval and real measured cost,
  plus harness-mapped step statuses and a goalId/stepId link for the approval. Skipped row 4 records its
  limitation; it is not counted as a pass.
- **Rows 1 & 2 — runtime paths with synthetic work.** Goal/evidence/verify/complete and dependency gates are real
  runtime HTTP+SQLite; the code edit and test run are deterministic harness actions, not a model worker.
- **No production-ready conclusion.** This is a **Candidate with limitations** synthetic exercise. It does not
  establish real unattended overnight operation, real provider calls, live integrations, or a production
  deployment. The planned 14-day real-use qualification (E3) is separate and Pending.

## 8. Evidence reading order

1. `reports/evidence/v7-overnight-exercise-2026-12-22.json` → `classification`, `totals`, then `rows[]` (per-row ids/state/cost/limitations).
2. `variants[]` → restart / mobile / stale approval / exhausted budget / emergency stop.
3. `isolation` → second-account denial matrix.
4. `morningReport` + `morningReportEvidenceCheck` → counts, verified totals, owner decision.
5. `deliberatelyFailingAssertion` → the recorded expected failure.
6. `timeline[]` → chronological event trail; `environment` → temp paths/accounts/repo heads (ephemeral, deleted after run).

## 9. Next safe actions / Lead follow-up

- Wire a real local-only summarization route for row 4 before claiming that row end-to-end; keep it out of remote routing.
- Wire provider fallback decisions to the actual prompt worker if row 5 is to become end-to-end; keep the cost ledger hook.
- (Optional) expose `remoteControl` and `missionControl` builders through app.js routes, then re-run this exercise with the same opt-in flag.
- Keep the E2 flag opt-in; do not include the 14-day E3 qualification or production-readiness claims from this synthetic run.
