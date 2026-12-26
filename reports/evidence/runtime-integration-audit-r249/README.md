# Evidence — W868 runtime-integration audit / call-site map (round 249)

> **Status:** COMPLETE · **Verdict:** **ONE_AUTHORITATIVE_WIRED_REST_UNWIRED_OR_ADVISORY**
> **Worker:** `w868-runtime-integration-audit` · **Branch:** `swarm/runtime-integration-audit`
> **Verified HEAD:** `4ce0e86d50a3b8c3c8ae279295007d140c31c6c3` (latest main after Round 248; locally verified, no fetch/gh)
> **Report:** [`docs/implementation/workstreams/w868-runtime-integration-audit.md`](../../../docs/implementation/workstreams/w868-runtime-integration-audit.md)
> **Audit script:** [`scripts/audit/w868-runtime-integration-audit.mjs`](../../../scripts/audit/w868-runtime-integration-audit.mjs)
> **Captured:** 2026-12-26 ~14:48 GST (10:48 UTC), darwin arm64, Node v24.15.0
> **Note:** the audit-only commit sits on top of `4ce0e86d` and adds only this evidence directory, the report and the audit script (no product/pins/R01 edits). The audit script accepts `4ce0e86d` or an audit-only descendant.

## Files

| File | Purpose |
|---|---|
| `summary.json` | Machine-readable audit result: verdict, definitions, 19-module call-site matrix, execution-path anchors, safety call sites, 8 ranked gaps with seams/acceptance, quick facts, test results, limits |
| `call-site-matrix.json` | Compact one-row-per-module matrix for dashboards/automation |
| `raw/quick-facts.txt` | Live read-only quick facts (SHAs, installed bundle provenance, worktrees, backups, disk free, Help review counts, R01 state, Dev DB counts, runtime-config flag names) |
| `raw/static-audit-output.txt` | `node scripts/audit/w868-runtime-integration-audit.mjs` readable PASS log |
| `raw/static-audit-checks.json` | Same 66 checks, machine-readable |
| `raw/pure-modules-node-test.txt` | Targeted `node --test` output for the 15 pure-module test files: 892 tests / 892 pass / 0 fail |
| `raw/r01-real-source-manifest-test.txt` | R01 real-source-manifest test output: 6 tests / 6 pass |
| `raw/swarm-admission-wiring-tests.txt` | w794 app+worker and w799 crash-recovery test output: 15 tests, 13 pass; 2 app-level tests fail to import `createApp` because this fresh worktree has no `node_modules/@shall` workspace links (`@shall/shall-marketplace` missing) — environment limitation, not a product assertion failure |

## Headline result

- **Only ONE audited new/pure module changes authoritative prompt/goal/model execution: `globalSwarmAdmission`** — default `governed`, wired `app.js:1075-1082, 5274-5290, 5354` → `goalPromptWorker.js:264-346` (acquire/renew/reclaim/defer; release in `finally` at 568) for every prompt claimed by the single `DurablePromptScheduler`. Routes: status + revoke (`globalSwarmAdmissionRuntime.js:52-55, 524, 542`; registered `app.js:8581-8585`).
- **0 runtime references** to `localModelTaskRouter`, `localModelQualityLedger`, `localModelPoolController`, `localModelWorkerBroker`, `localModelConcurrencyPolicy`, `localAIResourceScheduler`, `contextCompressionPlanner`, `changeImpactPlanner`, `ciCachePolicy`, `worktreeOwnershipPlanner`.
- `ciWorkloadPlacement` is imported/called only by the manual `scripts/local/distributed-ci-runner.mjs:54-57,1583`; no product runtime call. The other three CI/context planners appear only as test-filename strings at `distributed-ci-runner.mjs:69-71`.
- `budgetForecast` (GET `/api/v1/v7/budget/forecast`), `tokenAccounting` (GET `/api/v1/outcome-economics/token-accounting`), `storageAdmission` (GET `/api/v1/v7/storage/admission`), `helpReviewApi` (GET/POST `/api/v1/v7/help/review*`) and `mergeTrainMissionView` (GET `/api/v1/v7/local-ci/merge-train/mission-view`) are wired **read-only/advisory or human-evidence owner surfaces only** — none is on an enforcement path.
- **Local model execution path** (`runPromptRun` app.js:4640; chat 4805-4850 → `defaultChatModel` fetch 4558; coding 5019-5149 → `ollamaCodingModel` codingAgent.js:526/534) has **no local-AI admission/slot/quality/task-routing call**, and **never records token usage**. Scheduler concurrency is env default 2 across projects / 1 per project (`app.js:5265-5266`); resource protection is opt-in (`SHALL_RESOURCE_AWARE=1` 5169, `SHALL_RESOURCE_PROFILE_AWARE=1` 5189).
- **Disk/storage admission is not enforcement**: `storageAdmissionApi.js:782-790` GET only; `evaluateAdmission` at `:273` inside preview builder; scanner at `:648`; `app.js` never calls it. Kiorly priority is not consulted by runtime.

## Quick facts (captured live, read-only)

| Fact | Value |
|---|---|
| HEAD / branch | `4ce0e86d50a3b8c3c8ae279295007d140c31c6c3` / `swarm/runtime-integration-audit` |
| `origin/main` local cache (no fetch) | `4ce0e86d50a3…` |
| local `main` ref | `746928e14360…` — 798 commits behind `origin/main` cache (stale) |
| lead worktree branch `local-first/2026-12-24-steer` | `c28b87988cab…` — same tree as HEAD (`git diff c28b8798 HEAD` empty) |
| Installed Stable + Dev | both sourceCommit `395bc3038d8789e70e5e00455e695c2c487d5686`, build 301, staging, ad-hoc, notarized false; 0 runtime/src diffs vs HEAD (`git diff --name-only 395bc303 HEAD` = 4 docs/R01 files only); installed `app.js` sha256 `f2b73cd7…` == git 395bc303 and HEAD |
| Git worktrees | 370 entries (354 dirs under `.worktrees/`; rest main checkout + `/private/tmp` trees) |
| Backups | Stable `…/shall-control-center/backups`: 51 entries (48 dirs + 3 db files); Dev `…-dev/deploy-backups`: 42 dirs (latest 20261226-144208) |
| Disk free | `df -k /System/Volumes/Data`: 148,571,268 KiB ≈ 141.7 GiB available; 85% used (live, fluctuates) |
| Help review repo store | 30 articles, **0 decisions, 0 comments, 0 events** |
| R01 manifest at HEAD | `digestValid=true`, `valid=false`, `gateStatus=blocked`, `releaseReady=false`, errors=5, pending=3, 0 artifacts, signing unknown; repo.commit `ac945b585f89`, candidate `v10-r01-source-checkout-ac945b585f89`; R01 test 6/6 pass |
| Dev runtime DB (read-only counts) | models ollama/active=4; `prompt_runs=0`, `work_items=0`, `routing_decisions=0`, `model_scores=0`, `resource_usage=0`; swarm admission state rows=1, leases=0, events=0. Stable DB not openable read-only. |
| Runtime config (Dev+Stable) | exports only `SHALL_NODE_BIN`, `SHALL_PORT`, `SHALL_ROOT`, `SHALL_STATE_DIR`; no `SHALL_V7_*` opt-in flag names present |
| Active workers via list | **not available** in this subagent tool registry — not verified |

## Reproduce

```bash
# in .worktrees/worker-868-runtime-integration-audit at 4ce0e86d (plus this audit's untracked new files)
node scripts/audit/w868-runtime-integration-audit.mjs
# -> W868-AUDIT ALL_PASS checks=66 pass=66 fail=0

node --test \
  packages/shall-product/test/localModelTaskRouter.test.js \
  packages/shall-product/test/localModelQualityLedger.test.js \
  packages/shall-product/test/localModelPoolController.test.js \
  packages/shall-product/test/localModelWorkerBroker.test.js \
  packages/shall-product/test/localModelConcurrencyPolicy.test.js \
  packages/shall-product/test/localAIResourceScheduler.test.js \
  packages/shall-product/test/contextCompressionPlanner.test.js \
  packages/shall-product/test/changeImpactPlanner.test.js \
  packages/shall-product/test/ciCachePolicy.test.js \
  packages/shall-product/test/ciWorkloadPlacement.test.js \
  packages/shall-product/test/worktreeOwnershipPlanner.test.js \
  packages/shall-product/test/budgetForecast.test.js \
  packages/shall-product/test/tokenAccounting.test.js \
  packages/shall-product/test/mergeTrainMissionView.test.js \
  packages/shall-product/test/globalSwarmAdmission.test.js
# -> 892 tests, 892 pass, 0 fail

node --test apps/local-runtime/test/v10-r01-real-source-manifest.test.js
# -> 6 tests, 6 pass, 0 fail
```

## Limits

- Static inspection + targeted tests at HEAD `4ce0e86d`; no full L4, no live model call, no network/credentials/spend, no Kiorly, no push/PR/fetch/gh.
- App-level `createApp` tests could not run in this fresh worktree (no `node_modules/@shall` workspace links); worker-level admission/fencing/recovery + source-audit tests passed. The authoritative gate claim relies on exact source lines + those passing tests.
- Quick facts are point-in-time; Stable DB read-only open failed (`unable to open database file`) and was not modified. Dev DB counts were read while Dev app was running.
- No enforcement claim is made for any read-only/advisory surface or any unwired pure planner.
