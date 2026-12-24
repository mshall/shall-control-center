# V10 — Local-first workflow transition (dormant manual / final-qualification mode)

**Status:** **BUILT · FIXTURE_TESTED · LOCAL ONLY — NOT APPLIED REMOTELY.**
**Task:** `LOCAL-FIRST-WORKFLOWS` · **Branch:** `swarm/v10-local-workflows-manual` · **Base:** `746928e143607aef4ffc38334b93ff5920a5c324`
**Worktree:** `.worktrees/worker-657-local-workflows` · **As of:** 2026-12-24 (Asia/Dubai) · Node v24.15.0
**Evidence label:** local offline validation and fixture tests only. Nothing was pushed, opened as a PR, merged, dispatched, fetched or applied remotely. No hosted workload was started or changed by this worker. No Keychain, credentials, live devices or system-network changes were used.

## 1. Owner steer and purpose

Effective 2026-12-24 the owner steer is **local-first**: routine Shall Actions, timed uploads, auto-push, capacity polling, train leases and scheduled dispatches are suspended. GitHub is used only for history/review later; there is **no hosted workload until the owner explicitly requests final qualification**.

This change prepares the four Shall workflows for that later, separately authorized transition. It removes automatic trigger paths **in the local working tree only** and preserves the job graph, checks, admission/lease and train tooling dormant. The single remaining event for every workflow is manual `workflow_dispatch`.

## 2. Trigger matrix — exact before / after

| Workflow | Triggers BEFORE (base `746928e1`) | Triggers AFTER (this branch) |
|---|---|---|
| `.github/workflows/ci.yml` | `push: branches: [main]`; `pull_request:` (unfiltered); `workflow_dispatch:` | `workflow_dispatch:` only |
| `.github/workflows/ci-hygiene.yml` | `schedule: - cron: '23 * * * *'`; `workflow_dispatch:` | `workflow_dispatch:` only |
| `.github/workflows/security.yml` | `schedule: - cron: '17 3 * * 1'`; `workflow_dispatch:` | `workflow_dispatch:` only |
| `.github/workflows/release.yml` | `push: tags: ["v*"]`; `workflow_dispatch:` | `workflow_dispatch:` only, with required inputs `approval` and `approved_sha` and a fail-closed guard |

Offline validator event matrix for the edited tree:

```json
{
  "ci-hygiene.yml": ["workflow_dispatch"],
  "ci.yml": ["workflow_dispatch"],
  "release.yml": ["workflow_dispatch"],
  "security.yml": ["workflow_dispatch"]
}
```

Notes per workflow:

- **`ci.yml`** — All five jobs (`changes`/classify-changes, `secret-scan`, `admission`, `test`, `release-lease`), their `needs`, `if`, permissions, timeouts, caches and steps are unchanged. The PR-aware concurrency expression and `cancel-in-progress` expression are kept dormant. For a manual dispatch `github.event_name` is `workflow_dispatch`, so the group falls through to `ci-run-<run_id>` and `cancel-in-progress` evaluates false: a manual run gets its own group and **never replaces a pending run**. The `pull_request` branch of the expression is retained only for a future authorized restoration. The change classifier is already fail-safe for a manual event (`non-pr-or-push-full` ⇒ full suite when dispatched).
- **`ci-hygiene.yml`** — only the scheduled trigger is removed (the cron line is gone). `workflow_dispatch`, `permissions: actions: write / contents: read`, the `ci-hygiene` concurrency group, the 5-minute timeout, the narrow repo/workflow allowlists and `STALE_RUN_APPLY: 'true'` are preserved dormant. **Dispatching it would still cancel superseded/stale Shall `ci`/`security` runs — do not dispatch before authorization.**
- **`security.yml`** — only the weekly scheduled trigger is removed. The manual secret-scan job is preserved dormant. During development the local equivalent (`node scripts/secret-scan.mjs` plus local tests) is primary.
- **`release.yml`** — only `push: tags: ["v*"]` is removed; all verification steps are preserved (checkout, Node 24, `npm ci`, Chromium install, Chrome detection, secret scan, budgeted full tests, tracked-files source archive, `actions/upload-artifact@v7` with 14-day retention). No tag creation, registry publish or release publishing step exists or was added (the only artifact is the verification source archive). Two guards were added:
  1. **Job-level exact-token gate:** `verify` has `if: ${{ inputs.approval == 'APPROVED-FROZEN-RELEASE-QUALIFICATION' }}`; the required `approval` choice input defaults to `not-approved`, with the exact token as the only other option.
  2. **First-step fail-closed guard:** requires `approved_sha` (required string input) to equal `$GITHUB_SHA` and the approval env to equal the exact token; otherwise it prints an error and `exit 1` before any checkout, install, scan or test step runs.

## 3. What is local vs remotely applied

**Local only — nothing applied remotely.**

- Changed locally on branch `swarm/v10-local-workflows-manual` in worktree `.worktrees/worker-657-local-workflows`, based on `746928e143607aef4ffc38334b93ff5920a5c324`.
- No `git push`, PR, merge, fetch, dispatch, workflow edit via GitHub UI/API, or hosted run was performed. No remote workflow definition was touched.
- The remote/default branch still carries the base definitions (`ci` push+PR, hourly hygiene, weekly security, tag release) until an owner-approved integration applies this patch. Therefore **no claim is made that automatic runs have stopped**; old-definition runs can still occur.
- This branch's files do not affect GitHub Actions until they are applied to the relevant ref (scheduled workflows only run from the default branch).

## 4. Transition risks while the old default-branch workflows remain live

| Risk | Detail | Mitigation in this patch |
|---|---|---|
| Default-branch `ci` still auto-runs | Until this patch is applied, pushes to `main` and PR events still start hosted `ci` (including admission/lease writes and full tests). Opening a PR or pushing the merge commit to apply this patch can itself trigger an old-definition run before the new triggers take effect. | Do not push/PR/merge without the owner's frozen-SHA + transition approval. Apply in a controlled window and expect old-definition events from the application step. |
| Hourly `ci-hygiene` still scheduled | Cron `'23 * * * *'` lives on `main`; its next scheduled occurrence can cancel stale `ci`/`security` runs (and consumes a hosted run). | Land the patch as the owner authorizes; consider cancelling/disabling the schedule only through an owner-approved remote action (not done here). |
| Weekly `security` still scheduled | Cron `'17 3 * * 1'` lives on `main` until applied. | Local secret scan is primary during development; land the patch with the transition. |
| Tag release still armed | Pushing any `v*` tag while `main` has the old `release.yml` starts the old release workflow. | Do not create/push tags; the local patch removes the tag trigger and adds approval guards. |
| Already queued / in-flight runs | Runs started under old definitions are not cancelled or altered by a local patch. Pending runs may consume capacity or perform old behaviours. | Owner decision on whether to let them drain or cancel via an explicitly authorized action; a local patch does not stop them. |
| Dependabot configuration remains | `.github/dependabot.yml` was not changed (out of scope). Dependabot PRs can still be opened and, while old `main` definitions exist, their PR events can trigger the old `pull_request` path. | Decide separately whether to pause Dependabot under a new owner steer; not changed here. |
| No server-side guard-rail observed | Reported read-only check at 03:13Z: branch protection/rulesets absent. Without server-side rules, a push/tag is not blocked by GitHub policy. | Owner-approved frozen SHA + transition decision only; workflow trigger edits are not access control. |
| `ci-hygiene`/`ci` write permissions are dormant, not revoked | A mistaken manual dispatch of `ci-hygiene` applies stale-run cancellation (`actions: write`); a mistaken `ci` dispatch runs admission/lease writes (`contents: write`). `security`/`release` stay `contents: read`. | Do not dispatch; no hosted workload until explicit final qualification. Trigger removal is the primary control, guards cover release. |
| Release guard depends on exact inputs | The choice must be the exact token and `approved_sha` must equal the dispatched commit. A default dispatch (`not-approved`) skips the `verify` job; a wrong SHA fails at the first guard step. | Exact-token job gate + first-step fail-closed guard; offline validator enforces both. Guard only protects `release.yml`; it is not a general authorization for other workflows. |

## 5. Rollback

All rollback steps below are proposals only; none was executed remotely.

- **Before a remote application (now):** revert the local commit on this branch (`git revert <local-commit>`), or discard the working-tree edits. The base `746928e1` trigger definitions return unchanged. Do not re-add automatic triggers except under a new explicit owner steer.
- **After an owner-approved remote application (later):** revert through an owner-approved commit/PR to the base trigger definitions, with the owner's transition decision recorded. Restoring old triggers means old automatic behaviour returns: `ci` on `push` to `main` and on `pull_request`; `ci-hygiene` every hour at :23; `security` weekly Monday 03:17 UTC; `release` on every `v*` tag. **Only re-add these under a new steer after explicit owner approval.**
- Keep the release approval guard (`approval`/`approved_sha`) even in a rollback; removing it must be a separate explicit decision.
- A rollback never pushes tags, publishes packages or dispatches runs from this worker.

Reference only — the old trigger blocks (do not re-add without a new owner steer):

```yaml
# ci.yml (old)
on:
  push:
    branches: [main]
  pull_request:
  workflow_dispatch:

# ci-hygiene.yml (old)
on:
  schedule:
    - cron: '23 * * * *'
  workflow_dispatch:

# security.yml (old)
on:
  schedule:
    - cron: '17 3 * * 1'
  workflow_dispatch:

# release.yml (old)
on:
  push:
    tags: ["v*"]
  workflow_dispatch:
```

## 6. Preserved dormant tooling (unchanged unless noted)

- **`ci.yml` jobs:** `changes` (`classify-changes`), `secret-scan`, `admission` (`heavy-test-admission`, atomic git-ref lease, `contents: write`), `test` (full Linux suite, Node 24, Chromium, budget 900s, wall 25m, no token), `release-lease` (`contents: write`, own-holder-only release). Timeouts 5/5/70/25/5 minutes, action pins (`actions/checkout@v7`, `actions/setup-node@v7`, `actions/cache@v4`), PR-only concurrency logic and unique `run_id` group preserved.
- **CI helper scripts unchanged:** `scripts/ci/classify-changes.mjs`, `scripts/ci/admission-lease.mjs`, `scripts/ci/run-budgeted-tests.mjs`, `scripts/ci/pr-train.mjs`, `scripts/ci/ci-metrics.mjs`, `scripts/ci/capacity-gate.mjs`, `scripts/ci/stale-run-audit.mjs`.
- **`ci-hygiene.yml` job:** `stale-runs` + `scripts/ci/stale-run-audit.mjs`, allowlists, 5-minute timeout, `actions: write`.
- **`security.yml` job:** `secret-scan` + `scripts/secret-scan.mjs`, 5-minute timeout.
- **`release.yml` job:** all verification steps and action pins preserved; source archive artifact upload remains (verification output only, no registry/release publish).
- **New offline validator:** `scripts/ci/verify-workflow-triggers.mjs` — reads workflows as text only. Asserts all four required workflows exist, each has exactly `workflow_dispatch` (mapping, inline, flow list/map, quoted or sequence forms), rejects any other trigger (`push`, `pull_request`, `pull_request_target`, `schedule`, `repository_dispatch`, `release`, `workflow_run`, `create`, `issues`, `workflow_call`, …), any `cron` key, job-level reusable-workflow callers (local or external; step-level action pins are allowed), and release tag/publish commands/actions; checks the release approval inputs and guards; prints the event matrix JSON/summary and exits non-zero on violation. Comments and `run:` script text are not treated as trigger declarations. No network/parser dependency.
- **New tests:** `apps/local-runtime/test/v10-local-workflow-triggers.test.js` (9 focused, keychain-free tests; temp-dir CLI checks) covering manual-only acceptance, push/pull_request/schedule/repository_dispatch/release/workflow_run/create/issues/workflow_call triggers, inline/quoted/sequence forms, comment/script false positives, reusable callers, release publish commands, release approval guard mutations and missing workflows.

## 7. Decision needed before any remote application

**Nothing in this document authorizes a remote change or a hosted run.** The owner must explicitly decide:

1. **Closure confirmation** — owner confirms the local-first closure condition for allowing the transition.
2. **Frozen SHA approval** — owner approves the exact commit SHA of this branch (reported for `swarm/v10-local-workflows-manual`; resolve with `git rev-parse HEAD`) as the frozen transition candidate.
3. **Explicit final-qualification request** — owner explicitly requests the remote application/final qualification; until then no push, PR, merge, tag, dispatch, workflow run or hosted workload.

Only after that decision: re-run the offline validator, targeted tests, secret scan and `git diff --check`; review the diff; apply via the owner-approved process; then re-inspect the remote trigger/schedule state and record whether the service-side schedules/triggers are gone. Optional owner decisions: whether to pause Dependabot, whether to keep `ci-hygiene`'s `actions: write` dormant verbatim, and whether the release approval token/`approved_sha` scheme is acceptable. Do not claim zero automatic runs until remote application is verified.

## 8. Observed state (read-only, reported; not re-queried by this worker)

- Delegating lead's read-only observation: last automatic run seen was **`ci-hygiene` run `51494314583`**, scheduled at **02:45:41Z** on commit **`746928e1`**, conclusion **succeeded**, before this steer. This is history, not a claim that no further runs occurred or will occur.
- Delegating lead's read-only observation as of **03:13Z**: **no branch protection / rulesets** on the repository.
- This worker made no GitHub/network/gh calls; these two observations are recorded from the assignment and were not independently re-verified here.

## 9. Verification evidence (local, 2026-12-24)

- `node scripts/ci/verify-workflow-triggers.mjs` → exit 0: `PASS: 4 workflow(s) are workflow_dispatch-only; 0 violations.` Event matrix: all four → `["workflow_dispatch"]`.
- `node --test apps/local-runtime/test/v10-local-workflow-triggers.test.js` → **9 tests, 9 pass, 0 fail**.
- `node --test apps/local-runtime/test/v10-ci-governance.test.js` → **7 tests, 7 pass, 0 fail** (including the retained action pin assertions `checkout@v7`, `setup-node@v7`, `upload-artifact@v7`).
- `node --test apps/local-runtime/test/v10-ci-train-admission.test.js` → **32 tests, 32 pass, 0 fail**.
- `node --test apps/local-runtime/test/v10-ci-train-independent-audit.test.js` → **22 tests, 22 pass, 0 fail**.
- `node --test apps/local-runtime/test/v10-ci-train-revalidation.test.js` → **28 tests, 28 pass, 0 fail**.
- Combined targeted run of those four CI files: **89 tests, 89 pass, 0 fail**; adding the new validator file: **98 tests, 98 pass, 0 fail**.
- Offline YAML parse via the locally available PyYAML 6.0.3 (`yaml.safe_load`): all four workflows parse; `on` contains only `workflow_dispatch`; `release.yml` inputs are `approval` and `approved_sha` and the verify job `if` is the exact token gate.
- `node scripts/secret-scan.mjs` → passed (0 findings); `git diff --check` → clean (exit 0).
- Tests were updated only where old trigger pins became false: `v10-ci-governance.test.js` (ci/push/pull_request, security/hygiene schedule, release tag pins), `v10-ci-train-admission.test.js` (security schedule pin), `v10-ci-train-independent-audit.test.js` and `v10-ci-train-revalidation.test.js` (old `ci` on-block pin). No product source, CP, README, ledger or R01 was touched; all other workflows were untouched.

## 10. Files changed in this local commit

| File | Change |
|---|---|
| `.github/workflows/ci.yml` | manual-only trigger; dormant-mode comments; jobs/concurrency preserved |
| `.github/workflows/ci-hygiene.yml` | removed hourly cron; manual-only; dormant audit preserved |
| `.github/workflows/security.yml` | removed weekly cron; manual-only; manual secret scan preserved |
| `.github/workflows/release.yml` | removed tag push; manual-only; `approval`/`approved_sha` inputs + exact-token gate + fail-closed guard; no tag/publish |
| `scripts/ci/verify-workflow-triggers.mjs` | NEW offline validator (event matrix, trigger/cron/reusable-caller/release guard checks) |
| `apps/local-runtime/test/v10-local-workflow-triggers.test.js` | NEW 9-test keychain-free validator suite |
| `apps/local-runtime/test/v10-ci-governance.test.js` | trigger pins updated for manual-only; action pins preserved |
| `apps/local-runtime/test/v10-ci-train-admission.test.js` | trigger pin update only (security schedule → manual-only) |
| `apps/local-runtime/test/v10-ci-train-independent-audit.test.js` | trigger pin update only (old ci on-block → manual-only) |
| `apps/local-runtime/test/v10-ci-train-revalidation.test.js` | trigger pin update only (old ci on-block → manual-only) |
| `docs/implementation/workstreams/v10-local-first-workflow-transition.md` | NEW this document |
