# V10 CI train — independent audit (CI-TRAIN-INDEPENDENT-AUDIT)

**Verdict: PASS_WITH_FINDINGS**

> **Fix addendum (CI-TRAIN-AUDIT-FIXES, worker w643):** F1, F2 and F3 in §3
> were **FIXED** on branch `swarm/v10-ci-train-audit-fixes`; see §8 for the
> fix, the updated regression tests and residuals. The §3 text below is the
> preserved historical record of the audited HEAD `7431bb2b`.

**Task:** `CI-TRAIN-INDEPENDENT-AUDIT` · **Worker:** `w642-ci-train-audit`
**Repo:** `/Users/shall/Documents/Peraonal/Work/ShallControlCenter`, worktree
`.worktrees/worker-642-ci-train-audit`
**Branch:** `swarm/v10-ci-train-audit`
**Base / audited HEAD:** `7431bb2b8b0affb20edb8d526be6efbfcabb8d44`
**Audit date (UTC):** 2026-12-23
**Evidence labels:** CODE_AUDITED + FIXTURE_TESTED (local, targeted,
keychain-free, network-free). No rollout happened in this workstream. No
after-window metric was measured.

This is a read-only audit. Only three new files were added (the independent
test file, this document, and its JSON evidence companion). No product,
workflow, script or pre-existing test was edited.

## 1. What was audited

Commits in the audited range:

| Commit | Subject | Files read |
|---|---|---|
| `71efa907` | ci(v10): add atomic heavy-test admission lease and local PR train gate (CI-TRAIN-ADMISSION) | `.github/workflows/ci.yml`, `scripts/ci/admission-lease.mjs`, `scripts/ci/capacity-gate.mjs`, `scripts/ci/read-capacity-metadata.mjs`, `scripts/ci/pr-train.mjs` |
| `7431bb2b` | ci(v10): add read-only CI metrics baseline/after tool (CI-METRICS) | `scripts/ci/ci-metrics.mjs` |

Workflow history checked with `git diff 71efa907^ 71efa907 -- .github/workflows/release.yml .github/workflows/security.yml .github/workflows/ci-hygiene.yml`:
**zero lines** — only `ci.yml` changed among the workflows. `release.yml`
still declares its own non-cancelling `release-${{ github.ref }}` group
(`cancel-in-progress: false`).

Source SHA-256 prefixes (first 16 hex) at the audited HEAD:

| File | SHA-256 prefix |
|---|---|
| `scripts/ci/admission-lease.mjs` | `838c551c2c22f77d` |
| `scripts/ci/capacity-gate.mjs` | `26a034c4bb1a5996` |
| `scripts/ci/read-capacity-metadata.mjs` | `b8e0a944b8d693a6` |
| `scripts/ci/pr-train.mjs` | `6a95222d5f53bf1b` |
| `scripts/ci/ci-metrics.mjs` | `0a51a3a8d2a4358d` |
| `.github/workflows/ci.yml` | `4160f5b74202652b` |

## 2. Steering requirement → result

Status: **PASS** = verified in code and/or a local fixture test; **PASS\*** =
verified with a noted limitation/finding below.

| Steer item | Result | Independent evidence |
|---|---|---|
| PR-number-only cancellation; `cancel-in-progress: true` only for PR | PASS | `ci.yml:16-18`; AUDIT-W1 (one `cancel-in-progress`, group expression, no `github.ref`, no `event_name == 'push'`) |
| main push / `workflow_dispatch` unique per `run_id`, every main push preserved incl. pending | PASS | `ci.yml:17`; `format('run-{0}', github.run_id)` fallback; AUDIT-W1 |
| release untouched | PASS | `git diff` zero lines; `release.yml:13-15` still `release-${{ github.ref }}` / `cancel-in-progress: false`; AUDIT-W1 |
| sequential changes → secret-scan → admission → test → release-lease | PASS | `ci.yml:47,68,104,150`; AUDIT-W2 `needs` chain |
| only admission/release-lease get `contents: write` and `GITHUB_TOKEN`; test never gets the token | PASS | two `contents: write`, two `GITHUB_TOKEN:` occurrences, both only in those jobs; test has no `permissions:`/token. `ci.yml:72-73,154-155,166`; AUDIT-W2 |
| timeouts / caches / Node 24 / 900 s budget / change-aware / no skip-ci preserved | PASS | 5/5/70/25/5 minute timeouts; four `node-version: 24`; npm+Playwright caches; `CI_TEST_BUDGET_SECONDS: 900`; no `paths`/skip filter; `FORCE_FULL: 'false'`; `ci.yml:24,49,57,71,107-123,141`; AUDIT-W1/W2 |
| docs-only skips admission/test, secret-scan still runs | PASS | `ci.yml:69,105` gate on `changes.code=='true'` and `admission.admitted=='true'`; secret-scan has no `if:`; AUDIT-W2 |
| atomic ref creation | PASS | `POST /git/refs` only; 422 treated as a lost race, never force; AUDIT-L2: 4 concurrent racers → 1 ref (201/422), no PATCH |
| fixed bucket math: acquire only with ≥30m left; 25m heavy + 5m buffer | PASS | `admission-lease.mjs:20-29,39-41,321-331`; AUDIT-L1: exactly 30m admitted, 1ms less waits for next bucket |
| no stale-break / force / PATCH | PASS | no PATCH anywhere in lease; bucket roll never touches a foreign ref; AUDIT-L2/L4 |
| 422 → wait/recheck | PASS | `admission-lease.mjs:287-291,367-370`; AUDIT-L2 |
| next-bucket recovery when holder crashes | PASS | old ref untouched; waiter admitted in bucket+1; AUDIT-L4 |
| release only own holder/ref, idempotent, wrong holder cannot delete | PASS | `admission-lease.mjs:399-442`; AUDIT-L3; release checks holder + leaseRef + bucket + sha then re-reads ref; no DELETE for foreign holder |
| duplicate-release TOCTOU documented (residual) | PASS\* | AUDIT-L5 reproduces it: after both releases re-read the same commit, first DELETE frees the ref, a successor acquires, second DELETE removes **the successor's** ref. GitHub REST has no compare-and-delete. See §5 |
| missing / read-only token fail-closed, no test bypass | PASS | AUDIT-L7: missing token rejects before any request (even with injected request); 403 writes → `lease-write-denied`, no ref. AUDIT-L6: retries bounded then `github-unavailable` + `GITHUB_OUTPUT admitted=false` |
| network/retry/timeout behaviour | PASS\* | AUDIT-L6: 3 transient retries then success; 4 attempts then fail-closed. *No explicit per-request fetch timeout in `admission-lease.mjs:100-118` (see §5)* |
| metadata never leaks token | PASS | metadata fields are fixed identity fields; token is never in blobs; AUDIT-L6 asserts metadata, result and all stored blobs do not contain the token; error text is redacted |
| capacity gate pure/no network; missing/null/malformed/unknown/stale/clock-skew defer; priority busy/unknown defer; tight thresholds | PASS | `capacity-gate.mjs:47-155`; AUDIT-C1 boundaries (future exactly 5m allowed, +1ms deferred; 15m age allowed, +1ms stale; thresholds ≥ defer); AUDIT-C2 no network primitive in source |
| read collector GET-only, token never printed, local config not committed, no hardcoded private names | PASS | AUDIT-C3: all requests GET, token absent from stdout/stderr/written snapshot, response body not stored, 403 repo `known:false` with `http-403` → gate defers `priority-repo-unknown`; AUDIT-C4 default paths in `.git`, not in `git ls-files`, no private owner/repo literal |
| test busy/unknown/tight/available | PASS | AUDIT-C1; gate allow when known/fresh/below thresholds |
| manifest 5–10, single area, high-risk isolated, evidence-only rejected, source requires report/r01 | PASS | `pr-train.mjs:103-158`; AUDIT-T1; 5 and 10 accepted boundaries exercised by the existing suite |
| manifest all checks: current/same head/all passed | PASS | `pr-train.mjs:181-238`; AUDIT-T1 wrong head, wrong per-record sha, failed status, missing record, stale checks all rejected. *Per-record sha/checkedAt optional — §5* |
| one open train; hourly new-train limit; updates allowed | PASS | AUDIT-T2: same train `mode:update` after 2h; different train → `train-already-open`; after merge exactly 3600s allowed, 1ms earlier `hourly-limit` |
| plan/validate fail closed | PASS | AUDIT-T1 `snapshot-missing` + valid manifest/checks/state still defers; existing suite covers busy/tight/malformed/stale/empty |
| publish/merge gated on capacity allow; deferred → no remote | PASS | AUDIT-T4: busy capacity → 0 gh calls, no state file; dry-run → 0 gh calls, no state file; existing suite covers publish gate too |
| merge requires green PR checks + green main push ci run | PASS\* | AUDIT-T4: failed PR check → no `gh pr merge`, state stays open; green PR + green main ci push for the merge sha → recorded merged. **But see F1/F2** |
| record-open / record-update / record-merged semantics | PASS\* | AUDIT-T2 failed record-open does not move the hour/open state; existing suite covers record-update. **F1 affects the record-merged fallback** |
| failed validation consumes no hour | PASS | AUDIT-T2 + existing CLI suite (invalid record-open leaves state byte-identical) |
| no direct main push | PASS | no `git push`/`gh ... push` in `pr-train.mjs`; publish only `gh pr create --base main --head <branch>`; merge only `gh pr merge --squash`; AUDIT-T4 asserts gh arguments contain no `push` |
| ci-metrics definitions: failureCount, wallRunnerMinutes, concurrency, queue p50/p95, compare reduction | PASS | AUDIT-M1: failures = completed non-success/non-cancelled/non-skipped (incl. `timed_out`); cancelled/skipped separate; runner minutes 1.5 from completed non-skipped; back-to-back intervals do not overlap; p50 2.5 / p95 3.85; runCount 50% and failureCount 100% reduction |
| incomplete snapshots refused | PASS | AUDIT-M2: top-level complete:false, entry complete:false, entry errors, missing/extra repo, role change and job-mode change all rejected with structured error codes |
| no private names in metrics | PASS | AUDIT-C4-style static check on capacity scripts + existing metrics suite; metrics source has no hardcoded owner/repo (`v10-ci-metrics.test.js` includes same class of check) |
| baseline may be measured later; no after claim | PASS | baseline tool uses a window argument; no 80–90% verdict encoded in `compare`; existing baseline doc says after **NOT MEASURED**; §5 |

## 3. Findings (confirmed with failing-the-fix characterization tests)

The findings below are real behaviour of the code at `7431bb2b`. They were
**not fixed** (this workstream may only add validation tests + docs). Each
characterization test asserts today's behaviour and is labelled `AUDIT-F*`;
when a fix lands, that test should fail and force a doc update.

### F1 — MEDIUM — `record-merged` without a merge SHA accepts any green main push run

| | |
|---|---|
| Where | `scripts/ci/pr-train.mjs:774` (`mergeSha: args['merge-sha'] \|\| manifest.mergeSha`), `scripts/ci/pr-train.mjs:534` (`if (mergeSha && sha !== String(mergeSha))`), `scripts/ci/pr-train.mjs:464` |
| Documentation | `docs/implementation/workstreams/v10-ci-pr-train-admission.md:389` ("green main push ci run for the merge"), and the fallback command at `:446` passes **no** `--merge-sha`; `:410` says `head_sha === mergeSha` "when a merge sha is known" |
| Actual | With no `--merge-sha` and no `manifest.mergeSha`, `evaluateMainRun(run, {})` accepts **any** completed, successful, `push`/`main`/`ci` run, e.g. `head_sha = cccc…`; `applyRecordMerged` then clears `openTrain`, updates the history and exits 0. The documented §6.7 fallback invocation is exactly this path. |
| Expected | `record-merged` should require the real merge commit SHA (resolved from `gh pr view --json mergeCommit` or supplied) and refuse when `mainRun.head_sha !== mergeSha`; missing merge SHA should defer (`main-run-sha-mismatch` / `merge-sha-required`), not accept "any green main run". |
| Evidence | AUDIT-F1: pure call `applyRecordMerged(opened, {trainId, now, mainRun})` → `ok:true`, state cleared; CLI `record-merged --manifest … --main-run …` (no merge-sha) → exit 0. Control: same run with `{mergeSha: MERGE}` → `main-run-sha-mismatch`, not green. |
| Impact | The one-open-train/hour window can be released (and a merge recorded) before the merge commit's own main push CI is green, or by a stale green run from an unrelated commit. `merge` itself resolves the merge commit correctly (`:861-905`), so this affects the documented recovery path / direct `record-merged` use. |

### F2 — LOW (defence-in-depth) — `merge` skips PR-head pinning when `gh pr view` omits `headRefOid`

| | |
|---|---|
| Where | `scripts/ci/pr-train.mjs:848` (`if (view.headRefOid && plan.checks.headSha && view.headRefOid !== plan.checks.headSha)`), `:854` (`if (view.headRefOid) mergeArgs.push('--match-head-commit', …)`) |
| Actual | A `gh pr view --json statusCheckRollup,headRefOid,state,mergeable,mergeStateStatus` result that lacks `headRefOid` produces no mismatch reason and `gh pr merge 42 --squash` **without** `--match-head-commit`; the merge is recorded. AUDIT-F2 returns exit 0 in this case. |
| Expected | Fail closed: require non-empty `headRefOid` (and `state === 'OPEN'`) and defer when absent (`pr-head-missing`), so the reviewed/checked head cannot be skipped over. State is checked only if present (`:842`), same class of conditional guard. |
| Evidence | AUDIT-F2: view with green rollup but no `headRefOid` → exit 0, `gh pr merge 42 --squash` called, state cleared. Control with `headRefOid` present but different from `checks.headSha` → exit 2 `pr-head-mismatch`, only one gh call (view), no merge. |
| Impact | Real `gh pr view --json headRefOid` normally returns the field, so this is not a network bypass; it is a fail-open on a malformed/partial view payload or a change in the `gh` output contract. The PR head is otherwise what GitHub merges, so the local check-head binding is lost. |

### F3 — LOW — metrics pagination trusts only the first page's `total_count`

| | |
|---|---|
| Where | `scripts/ci/ci-metrics.mjs:790` and `:827` (`if (totalCount === null) totalCount = data.total_count`), `:801` and `:838` (`if (runs/jobs.length >= totalCount) break`) |
| Actual | The collector records `total_count` from the first page only. If a later page reports a larger `total_count` (GitHub counts can change while a window that ends at the current second is paginated), the loop never sees it, stops once the first-page total is reached, and the snapshot is marked `complete:true` with fewer runs/jobs than the API's final total. |
| Expected | Re-check `total_count` on every page (or at least compare against the latest value) and throw `runs-truncated` / `jobs-truncated` (→ `complete:false`) when it grows, so a "complete" snapshot cannot silently miss boundary-second runs created during pagination. |
| Evidence | AUDIT-F3: fake page 1 `{total_count:2, 2 runs}`, page 2 (never requested) would be `{total_count:3, run 3}` → snapshot `complete:true`, `runs.total=2`, no `page=2` request. |
| Impact | Low-probability completeness gap at the window boundary; all other truncation paths (short page, empty page, max pages) are correctly marked incomplete. No effect on window lengths or baseline numbers already collected. |

## 4. Residual gaps / risk notes (not code defects found in this audit)

These are limits of what the implementation (or a fixture-level audit) can
claim. Most are already acknowledged in the two prior workstream docs.

1. **Dependabot / fork read-only token.** GitHub supplies a read-only token
   for these PRs. `admission` then fails closed with `lease-write-denied`
   (`ci.yml` has `contents: write` at job level, but GitHub downgrades it);
   heavy tests do not run and the run is red — never silently green. No
   maintainer bypass is implemented. Rollout must accept this or re-run from a
   trusted branch. Not exercised against live GitHub.
2. **Light gate jobs are outside the heavy lease.** `changes`,
   `secret-scan`, the `admission` job while it polls (up to 55m) and
   `release-lease` still count as concurrent CI jobs. The lease caps heavy
   `test` jobs at one at a time only; there is no GitHub-enforced "max two
   total CI jobs" cap. Two different PRs could both have admission waiters.
3. **The local coordinator is voluntary.** State is per-git-dir by default
   (overridable); another operator, another worktree without a shared state,
   or a direct `gh`/`git` invocation can ignore it. `record-open` /
   `record-update` validate only the manifest unless `--checks` (or
   `--capacity`) is passed (`pr-train.mjs:723-739`); `record-open` can
   consume the hour without a checks/capacity record. State writes are plain
   `writeFileSync` with no inter-process lock (`:268-271`): two simultaneous
   coordinator processes could both pass preconditions and overwrite state.
   `checksHeadSha` is stored at open (`:417`) but is not read by any gate;
   `record-update` does not refresh it. Real enforcement needs branch
   protection / required checks / an external coordinator.
4. **Branch-protection namespace.** Lease refs live under
   `refs/heads/ci-admission/heavy-<bucket>`. A ruleset that blocks branch
   creation there, blocks this prefix, or caps `GITHUB_TOKEN` read-only makes
   admission fail closed; the namespace must be allowed for admission and
   release-lease. No ruleset or branch protection was added or verified.
5. **Duplicate release TOCTOU (documented residual, reproduced by AUDIT-L5).**
   GitHub REST has no compare-and-delete. `release` re-reads the ref right
   before DELETE (`admission-lease.mjs:413-422`) but the DELETE is by ref path.
   Two concurrent same-holder releases can interleave as: both re-read our
   commit → first DELETE succeeds → a successor acquires the ref → second
   DELETE removes the successor's ref. The tested workflow has one release
   job per run, so this is not expected in normal operation; recovery is the
   bucket roll. Absolute atomicity would need another mechanism (e.g. a
   tombstone update/CAS), not a patch here.
6. **Bucket math relies on each runner's clock.** `leaseBucket` uses the
   runner `Date.now()` (injectable). No server-time reference exists; large
   clock skew between runners could let a run in bucket N and one in N+1 both
   believe they hold the lock. The capacity gate's clock-skew deferral does
   not cover admission. GitHub-hosted runners are normally NTP-synced.
7. **Admission fetch has no explicit request timeout.** Unlike ci-metrics
   (`AbortSignal.timeout`, `ci-metrics.mjs:670-672`), `createGithubRequest`
   in `admission-lease.mjs:100-118` sets no `signal`. A stalled fetch is
   bounded only by platform fetch defaults / the 70m admission job timeout;
   the bounded retry logic (AUDIT-L6) only sees thrown errors / 429 / 5xx.
8. **Release result exit code.** `release` returns exit 0 with
   `released:false, reason:'not-owner' | 'lease-unreadable'`
   (`admission-lease.mjs:407-411`): the `release-lease` workflow job is green
   even when it did not free a lease. The ref then waits for the bucket roll.
   Correct for safety (never delete a foreign ref) but not visible as a job
   failure.
9. **True 48h after measurement is pending.** The baseline (582 runs,
   2026-12-21T19:15:24Z .. 2026-12-23T19:15:24Z, documented as read-only
   public data) exists; the after window **was not measured**, and this audit
   made no network call. No rollout claim is made. The 80–90% run-count target
   must be evaluated only on a complete, equal-length, later, non-overlapping
   48h snapshot. `compareSnapshots` emits window mismatch / overlap / "after
   not later" as **warnings** and still returns `ok:true`
   (`ci-metrics.mjs:1053-1069`); callers must refuse to report reductions when
   those warnings are present.
10. **Per-record local-check provenance is optional.** `validateChecks`
    only compares `record.sha` when present and only checks `record.checkedAt`
    when present (`pr-train.mjs:226-234`); the doc (§6.2) calls both optional.
    AUDIT-T3 pins that all entries can be `{status:'passed'}` with no
    per-record sha/timestamp as long as the top-level `checks.headSha` and
    `checkedAt` are supplied and fresh. This is consistent with the doc but
    weaker provenance than one check per entry.
11. **Manual update path.** Only `publish` and `merge` are gated remote
    subcommands; updating an open PR branch means running `plan` (must allow),
    pushing the branch manually (the lead), then `record-update`. There is no
    remote update command and no `git push` in the coordinator — the discipline
    is voluntary (see 3).
12. **Merge polling timeout leaves the train open.** Default `--wait-seconds`
    1800 and 30-run list; if the merge happened but the main run is not seen
    green in time the command defers with the train still open. The fallback
    is `record-merged --main-run`, which is currently subject to F1. Polling
    also picks the first `ci` run for the merge SHA and stops on any completed
    chosen run, so a non-`ci` run for that SHA seen first can defer early.
13. **State `record-merged` / `merge` time uses `Date.now()` after plan.**
    `pr-train.mjs:905` records `lastMergedAt`/history with the wall clock
    rather than the caller's `--now`; harmless in production, but it makes
    `--now`-driven replays non-deterministic after the merge.
14. **`--pr` override in `merge`.** `prNumber = Number(args.pr || openTrain.prNumber)`
    (`pr-train.mjs:829`) does not require the override to equal the open
    train's recorded PR; the checked PR head must still equal
    `plan.checks.headSha`. This is an operator-confusion risk, not a bypass of
    the head binding (once F2 is fixed).

## 5. Independent test coverage added

New file: `apps/local-runtime/test/v10-ci-train-independent-audit.test.js`
(own fake GitHub git-data API, own virtual/stepping clocks, own manifest
fixtures — it imports nothing from the authors' test files).

22 tests, all local and network-free:

| Area | Tests |
|---|---|
| workflow | AUDIT-W1 concurrency/unique groups/release; AUDIT-W2 chain, permissions/token, timeouts, caches, Node 24, 900 s budget, docs-only gate, no skip-ci |
| admission | AUDIT-L1 boundary math; L2 4-way atomic race + recovery; L3 concurrent same-holder re-acquire; L4 cancelled holder → bucket roll; L5 duplicate-release TOCTOU residual; L6 transient retry/exhaustion + no token leak + CLI `admitted=false`; L7 missing/read-only token |
| capacity / collector | AUDIT-C1 boundaries/priority/tight; C2 purity (no network primitives); C3 GET-only, token/body redaction, 403 → defer; C4 git-dir paths, untracked, no private literals |
| PR train | AUDIT-T1 manifest/check policy; T2 state/hour/update/fail-no-consume; T3 optional provenance; T4 gated publish/merge + no push; **F1** record-merged missing merge SHA; **F2** missing headRefOid |
| metrics | AUDIT-M1 definitions/reductions; M2 incomplete/mismatched snapshot rejection; **F3** total_count drift |

## 6. Verification (actually run)

Working directory and branch verified first:
`git rev-parse --show-toplevel` → the worktree path above;
`git branch --show-current` → `swarm/v10-ci-train-audit`;
`git rev-parse HEAD` → `7431bb2b8b0affb20edb8d526be6efbfcabb8d44`.

Targeted keychain-free, network-free test run (no full `npm test`):

```bash
node --test \
  apps/local-runtime/test/v10-ci-train-independent-audit.test.js \
  apps/local-runtime/test/v10-ci-train-admission.test.js \
  apps/local-runtime/test/v10-ci-governance.test.js \
  apps/local-runtime/test/v10-ci-metrics.test.js
# tests 88, pass 88, fail 0, cancelled 0, skipped 0, todo 0 (duration ~1.3s)
#   = 66 pre-existing tests + 22 new independent tests
```

The new file alone was repeated five times (`pass 22 / fail 0` each) after
fixing two fixture mistakes in the new test file (a job-block comment-extraction
helper and two expected capacity boundary fixtures) — no source file was
touched to make tests pass.

```bash
git diff --check     # exit 0
node scripts/secret-scan.mjs   # passed: 2306 tracked text files, 0 findings
git status --short   # only the three new untracked audit files before commit
```

No `npm test`, no Keychain, no browser, no live network, no remote write, no
push/PR/merge was used. The tests inject every GitHub request / gh answer.

## 7. Bottom line

- The steer's main invariants are implemented correctly at `7431bb2b`:
  PR-only cancellation, preserved main runs, token-scoped write jobs, atomic
  ref admission with fixed 45/30/25/5-minute math, fail-closed capacity gate,
  GET-only collector, one-open-train/hour policy, gated publish/merge and
  honest metric definitions.
- **Fix before relying on the fallback/recovery path:** F1 (record-merged
  merge-SHA binding) — and tighten F2 (require `headRefOid`/`state` rather
  than conditionally checking them) and F3 (re-check `total_count` per page).
- **Remaining rollout gaps stay open:** Dependabot/fork token, light gates
  outside the heavy lease, voluntary local coordinator, branch-protection
  namespace, duplicate-release TOCTOU, and the true 48h after measurement
  (NOT MEASURED here).

## 8. Fix addendum — CI-TRAIN-AUDIT-FIXES (worker w643)

**Status: F1, F2 and F3 are FIXED locally (FIXTURE_TESTED).** The §3 findings
above are preserved unchanged as the record of the audited HEAD `7431bb2b`.

Branch: `swarm/v10-ci-train-audit-fixes`; base:
`7bcf8bb2b5b8e9b065e8bd721469c6fbb11fd215` (`7431bb2b` + independent audit
`w642`). Local-only work: no push, PR, merge, remote GitHub call, full
`npm test`, Keychain, browser or live network write was used. The tests inject
every `gh` answer / GitHub request.

### 8.1 What changed

| Finding | Fix |
|---|---|
| F1 | `evaluateMainRun(run, {mergeSha})` now requires a non-blank `mergeSha`: missing → `merge-sha-required`, a different `head_sha` → `main-run-sha-mismatch`. `applyRecordMerged` rejects a missing/mismatching SHA before any state transition (`openTrain` is never cleared); an idempotent repeat of an already-merged train must also supply the same SHA. The `merge` command resolves the merge commit (`gh pr view --json mergeCommit`) and records only the green main `ci` push run whose `head_sha` equals that exact SHA. `record-merged` takes an explicit `--merge-sha <sha>` (or `manifest.mergeSha`); a missing SHA defers exit 2 and the state file stays byte-identical. Docs §6.3/6.5/6.6/6.7/§8 were updated: the recovery invocation now includes `--merge-sha`, with `gh pr view <number> --json mergeCommit --jq .mergeCommit.oid` shown as the operator-run read to resolve it. |
| F2 | `merge` fails closed when `gh pr view --json ...` omits `headRefOid` or `state`: `pr-head-missing` / `pr-state-missing`, exit 2, only the read-only view call, no `gh pr merge`, state untouched. A present `headRefOid` must equal `plan.checks.headSha` (`pr-head-mismatch`); the merge call is always `gh pr merge <n> --squash --match-head-commit <headRefOid>`. |
| F3 | Runs and jobs pagination re-check `total_count` on every requested page: any change vs page 1 → `runs-truncated` / `jobs-truncated` (`expected` = latest total, `got` = collected count), repo `complete:false`; a runs-stage failure leaves that repo's metrics `null` and `compareSnapshots` refuses the snapshot (`baseline-incomplete` / `after-incomplete`). A full page (length == `per_page`) now advances to the next page even when `runs.length >= totalCount` from an earlier page; only a short/empty/no-progress page (or the page cap) ends the list. Stable normal pagination behaviour and call counts are unchanged (`paginatedFixture` / `--no-jobs` / empty-window assertions still pass untouched). |

Files changed:

- `scripts/ci/pr-train.mjs`
- `scripts/ci/ci-metrics.mjs`
- `apps/local-runtime/test/v10-ci-train-independent-audit.test.js`
- `apps/local-runtime/test/v10-ci-train-admission.test.js`
- `docs/implementation/workstreams/v10-ci-pr-train-admission.md`
- `docs/implementation/workstreams/v10-ci-metrics-baseline-after.md`
- `docs/implementation/workstreams/v10-ci-train-independent-audit.md` (this addendum)

Not edited: ledger/CP/README/R01/existing evidence payloads.

### 8.2 Finding pins now assert fixed behaviour

The three characterization tests were renamed `AUDIT-F1/F2/F3 (fixed)` and now
assert the fail-closed contract (regression assertions; all other invariants and
negative controls kept):

- **AUDIT-F1**: missing SHA → `merge-sha-required`; green run for `cccc…` with
  expected `MERGE` → `main-run-sha-mismatch` and state not cleared; CLI
  without `--merge-sha` → exit 2 + byte-identical state; CLI with wrong
  `--merge-sha` → exit 2; CLI with `--merge-sha MERGE` and the green `MERGE`
  run → exit 0 and `history.mergeSha === MERGE`; `manifest.mergeSha`
  alternative also works.
- **AUDIT-F2**: missing/blank `headRefOid` → exit 2 `pr-head-missing`, 1 gh
  call, no `gh pr merge`, state byte-identical; missing `state` → exit 2
  `pr-state-missing`, no merge; present mismatching head → `pr-head-mismatch`
  (control); present matching head → merge with `--match-head-commit HEAD`
  and merged state.
- **AUDIT-F3**: full page 1 (`per_page: 2`, `total_count: 2`, 2 runs) → page 2
  is requested and reports `total_count: 3` → `complete:false`,
  `runs-truncated` expected 3 got 2, metrics null, `compareSnapshots` refuses;
  jobs variant (full page 1, page 2 total 2) → `jobs-truncated`, incomplete;
  stable pagination → `complete:true` with all runs.

The authors' admission test file was updated for the new contract: it passes
`mergeSha` in the state-transition helpers, asserts `merge-sha-required` for a
missing SHA and `main-run-sha-mismatch` for a wrong one, pins the CLI
missing-`--merge-sha` defer with byte-identical state, and passes
`--merge-sha MERGE` for its red/green CLI cases. A new helper assertion pins
that `evaluateMainRun(run)` without a merge SHA is not green.

### 8.3 Verification (actually run)

Same targeted, keychain-free, network-free command as §6:

```bash
node --test \
  apps/local-runtime/test/v10-ci-train-independent-audit.test.js \
  apps/local-runtime/test/v10-ci-train-admission.test.js \
  apps/local-runtime/test/v10-ci-governance.test.js \
  apps/local-runtime/test/v10-ci-metrics.test.js
# tests 88, pass 88, fail 0, cancelled 0, skipped 0, todo 0
#   = 66 pre-existing tests + 22 independent audit tests (count unchanged)
```

`git diff --check` and the repository secret scan were run on the final tree;
the local commit SHA is reported to the lead.

### 8.4 Residuals (unchanged)

- **AUDIT-L5 duplicate-release TOCTOU is NOT fixed** (out of scope, unsafe to
  change here). GitHub REST has no compare-and-delete; AUDIT-L5 still reproduces
  the interleaving and remains a known-residual characterization. §4.5 stands.
- All other §4 residual notes stand as written: Dependabot/fork read-only
  token, light gates outside the heavy lease, voluntary local coordinator,
  branch-protection namespace, per-record provenance optional, merge polling
  timeout leaves the train open, and the true 48h after-window measurement
  remains NOT MEASURED.
- Scope note: `record-merged` is local-state-only and does not call `gh`; the
  merge SHA is explicit input (`--merge-sha`, else `manifest.mergeSha`; the
  flag wins when both are supplied). `merge` still resolves it from
  `gh pr view --json mergeCommit`.
- F3 boundary note: the per-page `total_count` re-check sees the total on
  pages that are actually requested. A short/empty page still ends the list
  (GitHub's pagination contract, request counts unchanged for normal
  snapshots), so no look-ahead request is added for single-page results; the
  fixed path is a full page followed by a later page whose total grew.
