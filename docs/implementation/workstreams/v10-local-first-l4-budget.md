# V10 — local-first L4 adjustable wall budget (LOCAL-L4-BUDGET)

**Status:** **BUILT · LOCAL FIXTURE TESTED · LOCAL ONLY.**
**Task:** `LOCAL-L4-BUDGET` · **Branch:** `swarm/local-l4-budget`
**Base SHA:** `0be29dc6e6a8c7447806171f34f1e3b0e1b2c8ae` (latest local-first candidate, code `c86fe5cb`/`0be29dc6`)
**Worktree:** `.worktrees/worker-698-l4-budget` · **As of:** 2026-12-24 (Asia/Dubai) · Node v24.15.0
**Evidence label:** local plan/unit/fixture evidence only. No push/PR/merge/fetch/gh, no Kiorly, no credentials/Keychain/live data/network/deploy/spend, **no L4 execute**.

## 1. Why

On the latest candidate the local L4 full regression hit the fixed 900s wall-clock budget under external host contention with **0 assertion failures** (3890 tests passed when stopped). The 900s budget is correct for official CI; a contended local host needs an explicit, local-only time allowance without touching any CI budget or gate.

## 2. What changed

- **`scripts/local/pipeline.mjs`**
  - New exported constants `L4_DEFAULT_BUDGET_SECONDS=900`, `L4_MIN_BUDGET_SECONDS=60`, `L4_MAX_BUDGET_SECONDS=7200`, `L4_BUDGET_ENV_VAR='CI_TEST_BUDGET_SECONDS'`, `L4_BUDGET_HOST_ENV='L4_BUDGET_SECONDS'`.
  - New L4-only option **`--budget-seconds <n>`** (also `--budget-seconds=<n>`) and host env **`L4_BUDGET_SECONDS`**. Precedence: **flag > env > default 900**. Validation is strict decimal integer **60..7200 inclusive**; invalid/missing/out-of-range/non-integer values throw `UsageError` → JSON `status: "usage-error"`, exit **2**, before any docker build/run. `--budget-seconds` on L0–L3 is refused as L4-only.
  - `docker run` in both `plan.steps[run-full-regression].command` and `plan.shell` now passes **`-e CI_TEST_BUDGET_SECONDS=<n>`** before the image. Nothing else changes: `--network none`, `--cpus 2`, `--memory 10g`, `--pids-limit 512`, one container run, non-root `node` user, full test globs, packaging smoke, checkout branch rules all identical.
  - Reports **`budgetSeconds`** in `report.budgetSeconds`, `report.resources.budgetSeconds` and `report.plan.budgetSeconds`; `report.budget` records `{ budgetSeconds, source: 'flag'|'env'|'default', envVar, hostEnvVar, defaultSeconds, minSeconds, maxSeconds }`.
  - `validatePlan` gained `l4-wall-budget-env` (plan text contains `-e CI_TEST_BUDGET_SECONDS=<n>` matching the reported `budgetSeconds`, integer in 60..7200) and `container-honours-test-budget` (container script references `CI_TEST_BUDGET_SECONDS` and `run-budgeted-tests.mjs`). All previous checks remain.
  - `--help` documents the option.
- **`scripts/local/l4-container.sh`**
  - `CI_TEST_BUDGET_SECONDS` is validated as an integer **60..7200** (default 900 when unset; leading zeros normalized, invalid values exit 2) and then exported to `scripts/ci/run-budgeted-tests.mjs` exactly as before. Header line echoes the budget.
- **`apps/local-runtime/test/v10-local-pipeline.test.js`**
  - Existing L4 plan test now asserts default 900 in report/plan/resources, the shell `-e CI_TEST_BUDGET_SECONDS=900`, the two new validation checks and container guards.
  - New test: env-only override, flag-beats-env, inclusive boundaries 60/7200, `--budget-seconds=<n>` form, L4-only rejection on L0, unchanged resource gates/one container/network none, CI files still 900, fake docker log contains only `info` probes.
  - New test: rejects `59`, `7201`, `abc`, `1.5`, `900.5`, empty and missing flag values plus invalid `L4_BUDGET_SECONDS` (`-10` etc.) with exit 2 before any run/build; pure `resolveL4BudgetSeconds` default/env/flag precedence assertions.
  - `runNode` strips a host `L4_BUDGET_SECONDS` unless a test sets it explicitly (deterministic tests).
- **`scripts/local/README.md`** — L4 budget flag/env, validation, precedence, report fields, `-e CI_TEST_BUDGET_SECONDS=<n>` plan string, new plan-validation checks, CI-stays-900 note.
- **`docs/implementation/workstreams/v10-local-first-steer-2026-12-24.md`** — resource guardrail line points at the local L4 budget knob and this document.

## 3. Unchanged gates / CI parity

- `.github/workflows/ci.yml` **not touched** — `CI_TEST_BUDGET_SECONDS: 900` stays.
- `.github/ci-budget.json` **not touched** — `maxTestWallSeconds: 900`, `testConcurrency: 2`, `testCommand` stay.
- `.github/workflows/*`, `scripts/ci/*`, `l4.Dockerfile`, test selection/globs, secret scan, packaging smoke, checkout/branch checks, non-root user, `--network none`, resource caps, single container: unchanged.
- Local L4 default (no flag, no env) emits the same 900 budget as CI: `-e CI_TEST_BUDGET_SECONDS=900`; official CI/PR behavior is identical at 900.
- This is a budget relaxation **for local L4 only**, explicitly requested; no assertion, prerequisite or gate is skipped.

## 4. Verification (local, targeted, 2026-12-24)

- `node --test --test-concurrency=1 --test-timeout=120000 apps/local-runtime/test/v10-local-pipeline.test.js` → **16 tests, 16 pass, 0 fail, 0 skipped** (~16.3s), including the two new budget tests.
- Same command plus `apps/local-runtime/test/v10-ci-governance.test.js` → **23 tests, 23 pass, 0 fail** (~9.5s); governance tests still pin CI at `CI_TEST_BUDGET_SECONDS: 900` and `maxTestWallSeconds <= maxTestJobMinutes * 60`.
- Fake-engine `L4 --plan --json` smoke: default `budgetSeconds=900` / `source=default`; `L4_BUDGET_SECONDS=1800` → 1800 / `env`; `--budget-seconds 3600` with env 1800 → 3600 / `flag`; plan string `docker run ... --network none --cpus 2 --memory 10g --pids-limit 512 -e CI_TEST_BUDGET_SECONDS=<n> "$L4_IMAGE" ...`; `planValidation.ok=true`; `--budget-seconds 59` → exit 2 usage error; fake docker log shows `info` probes only.
- `node scripts/secret-scan.mjs` → **passed: 2434 tracked text files, 0 findings** (current tree only).
- `git diff --check` → exit 0; `node --check scripts/local/pipeline.mjs`, `node --check apps/local-runtime/test/v10-local-pipeline.test.js`, `bash -n scripts/local/l4-container.sh` → exit 0.
- Changed files: `scripts/local/pipeline.mjs`, `scripts/local/l4-container.sh`, `scripts/local/README.md`, `apps/local-runtime/test/v10-local-pipeline.test.js`, `docs/implementation/workstreams/v10-local-first-steer-2026-12-24.md`, this new document. **No `.github/**`, `scripts/ci/**`, Dockerfile or test gate was changed.**
- **No L4 execution** (no `--execute`, no Docker build/run) and no network/GitHub/Keychain/credential/live-data operation was performed.
