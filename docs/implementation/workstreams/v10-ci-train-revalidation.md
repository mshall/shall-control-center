# V10 CI train — round 138 independent re-validation (CI-TRAIN-INDEPENDENT-AUDIT)

**Verdict: PASS_WITH_FINDINGS**

**Task:** `CI-TRAIN-INDEPENDENT-AUDIT` (round 138 re-validation)
**Worker:** `w642-ci-train-audit`
**Branch:** `swarm/v10-ci-train-reaudit`
**Worktree:** `/Users/shall/Documents/Peraonal/Work/ShallControlCenter/.worktrees/worker-642-ci-train-reaudit`
**Base / audited HEAD:** `df96df90f515d3409839a5f77e47522c5f529551`
(`7431bb2b` + w642 audit `7bcf8bb2` + w643 fixes `df96df90`)
**Date (UTC):** 2026-12-23/24
**Evidence labels:** CODE_AUDITED + FIXTURE_TESTED (local, targeted,
keychain-free, network-free). No rollout happened and no after-window metric
was measured in this round.

This round is local-only. No push, PR, merge, remote write, Kiorly access,
browser, Keychain or full `npm test` was used. **No product, workflow,
script, existing test, w643 test or w643 doc was edited**: only three new
files were added (see §6).

## 1. Verdict against the round-138 steer

| Steer item | Result | Independent evidence (new `v10-ci-train-revalidation.test.js`) |
|---|---|---|
| **AUDIT-F1** fixed: `record-merged` requires exact merge SHA; missing/wrong rejected; state intact; correct accepted | **PASS** | RF1-1/2/3: `evaluateMainRun(run)` without sha → `merge-sha-required`; blank/non-string → same; wrong `head_sha` → `main-run-sha-mismatch`; `applyRecordMerged` rejected attempts return no state and never mutate the input; CLI missing/wrong flag and wrong/mismatched run all exit 2 with the state file **byte-identical**; correct sha + correct run → exit 0, `history.mergeSha === MERGE`; `manifest.mergeSha` alternative accepted; its mismatch rejected |
| F1: merge command binds the post-merge main `ci` push run to the exact resolved merge commit | **PASS** | RF1-4: green main run at another SHAs → `main-run-not-observed`, train open, state bytes unchanged; red run at the merge SHA → `main-run-not-green`; green run at MERGE → exit 0, history `mergeSha === MERGE`. The merge call is pinned: `pr merge 42 --squash --match-head-commit <HEAD>` |
| F1 bypass attempts: `manifest.mergeSha` mismatch, flag precedence, idempotent repeats, empty head | **PASS*** | RF1-2/3/5: manifest-wrong → defer; blank manifest → `merge-sha-required`; explicit `--merge-sha` wins (documented) in both directions and the run must still match; wrong/missing sha after close → `merge-sha-mismatch` / `merge-sha-required` with state unchanged; same sha repeat → idempotent, timestamps unchanged. **One low-severity malformed-state gap remains — RF4 (§3).** Empty run `head_sha` → `main-run-missing-sha` |
| **AUDIT-F2** fixed: missing `headRefOid` / `state` fail closed, no gh merge | **PASS** | RF2-1: `headRefOid` undefined/null/''/'   '/123 → exit 2 `pr-head-missing`, exactly 1 gh call (read-only view), no `gh pr merge`, state byte-identical. RF2-2: missing/blank state → `pr-state-missing`; CLOSED/MERGED → `pr-not-open`; 1 view call, no merge |
| F2: mismatch control; matching head always passed to `--match-head-commit` | **PASS** | RF2-3: differing `headRefOid` → `pr-head-mismatch`, only the view call; matching → exit 0 and exact `pr merge 42 --squash --match-head-commit <HEAD>`; whitespace-padded equal head is trimmed and pinned |
| **AUDIT-F3** fixed: `total_count` change on a later page → incomplete / compare refuses | **PASS** | RF3-1: full page 1 (`per_page: 2`, total 2, 2 runs) → page 2 requested → total 3 → `complete:false`, repo complete false, `metrics:null`, `runs-truncated expected 3 got 2`, compare → `after-incomplete` (and `baseline-incomplete` in reverse). A mid-pagination **decrease** is also incomplete |
| F3: jobs variant + growth first seen on page 3 | **PASS** | RF3-2: full jobs page 1 → page 2 total grows 1→2 → `jobs-truncated expected 2 got 1`, snapshot incomplete, compare refuses. RF3-3: page 1/2 stable, page 3 total grows 3→4 → `runs-truncated` (proves every requested page is re-checked, not just page 2) |
| F3: normal pagination still complete | **PASS** | RF3-3 stable: all pages with equal total → `complete:true`, runs total 3; full page 1 + empty page 2 with same total → `complete:true`, 2 runs; no truncation on the normal path |
| F3: run attempt selection | **PASS** | RF3-4: a run with `run_attempt: 2` is fetched via `/actions/runs/9/attempts/2/jobs` — the recorded attempt is used, not silently attempt 1 |
| All prior invariants (workflow, lease, capacity, PR train, metrics) | **PASS** | Re-established independently in R-W1/W2, R-L1..L7, R-C1/C2, R-T1/T2, R-M1/M2 (§2). Existing targeted suite (66 original + 22 w643-updated audit tests) also re-run: 88/88 pass |
| Bypass: runAttempt mismatch must not transfer ownership | **PASS** | R-L5: same run id/sha/workflow at attempt 2 reuses its **own** lease (reused:true, no second ref); a different run id with matching sha/attempt cannot acquire/delete (`not-owner`); same run id with different sha has a different holder |
| Bypass: duplicate-release TOCTOU | **unchanged residual** | R-L6 still reproduces: both releases re-read our commit, first DELETE frees the ref, successor acquires, second DELETE removes the successor's ref. No compare-and-delete in GitHub REST; documented, not fixed |
| No rollout / after-rollout claims | **PASS** | No network call; after window **NOT MEASURED**; baseline unchanged in prior docs |

## 2. Prior invariants re-established (independent test file)

The new test file has its **own** fake GitHub git-data API (atomic 201/422 ref
create), virtual/stepping clocks, manifest fixtures and fake `gh`; it imports
nothing from the authors' or w643's test helpers.

| Area | Tests in `v10-ci-train-revalidation.test.js` |
|---|---|
| workflow | R-W1 PR-number-only cancellation, per-run_id main/dispatch, release group untouched, no skip-ci/paths; R-W2 chain changes→secret-scan→admission→test→release-lease, only the 2 write jobs have contents:write/GITHUB_TOKEN, timeouts 5/5/70/25/5, 4×Node24, caches, 900 s budget, docs-only still secret-scan |
| admission lease | R-L1 45m bucket / exactly 30m remaining allowed / 1ms less waits / 25m+5m buffer; R-L2 3-racer atomic race, exactly one 201/ref, waiters recover after release, no PATCH; R-L3 same-holder reacquire idempotent, wrong holder cannot delete; R-L4 cancelled holder’s ref stays until bucket roll, waiter rolls next bucket; R-L7 missing token makes zero requests, read-only write 403→`lease-write-denied`, 3 transient retries then success, 4 attempts then `github-unavailable`, token absent from metadata/results |
| capacity | R-C1 gate boundaries: future exactly 5m allowed, +1ms clock-skew; age 15m allowed, +1ms stale; thresholds at `>=` defer; priority busy/unknown defer; missing/malformed defer; gate source has no network primitives. R-C2 collector GET-only, token/raw body absent from stdout/stderr/file, 403 repo → `known:false`/`http-403` → `priority-repo-unknown`; default config/snapshot inside `.git` and untracked |
| PR train | R-T1 manifest 5–10/one area/high-risk isolation/evidence-only/source+report; per-entry passed/current checks; capacity required in `evaluateTrain`; one open train; rolling hour (3600s boundary); merge does not reset `lastOpenedAt`. R-T2 busy capacity → **zero gh calls** for publish and merge; dry-run → zero gh calls / no state; no gh args include the word `push`; deferred state untouched |
| metrics | R-M1 failureCount excludes cancelled/skipped (includes `timed_out`), wallRunnerMinutes 1.5 from completed non-skipped jobs, half-open concurrency, R-7 p50 2.5 / p95 3.85, runCount 50% and failureCount 100% reductions; R-M2 compare refuses invalid/incomplete/mismatched-role/job-mode snapshots |

Also unchanged and re-checked in `R-L6`: the known duplicate-release residual.

## 3. New finding in this round

### RF4 — LOW — closed history entry without `mergeSha` accepts any merge SHA as an idempotent repeat

| | |
|---|---|
| Where | `scripts/ci/pr-train.mjs:472` — `if (closed.mergeSha && String(closed.mergeSha).toLowerCase() !== expectedSha.toLowerCase()) { return …'merge-sha-mismatch' }`. When `closed.mergeSha` is absent/falsy the equality check is skipped and line 474 returns `{ok:true,idempotent:true}`. |
| Related docs | Updated `v10-ci-pr-train-admission.md:361-367` says “Repeating it for the already-merged id with the same merge SHA is idempotent.” The w643 addendum §8.1 says an idempotent repeat “must also supply the same SHA”. |
| Actual | With a closed train whose history entry has `mergedAt` but no `mergeSha` (legacy/corrupt/hand-edited local state; `loadTrainState` validates only schema and `openTrain` shape), `applyRecordMerged(state, {trainId, now, mainRun, mergeSha: 'dddd…'})` returns **`ok:true, idempotent:true`** even when the passed main run is for an unrelated `ffff…` head. Through the CLI, `record-merged --merge-sha dddd…` exits **0**. The state is already closed, so nothing is re-opened; the defect is that the claimed same-SHA check is not enforced for this shape. |
| Expected | A closed record with no recorded `mergeSha` cannot be proven to have the “same merge SHA”: fail closed with a structured error (e.g. `merge-sha-missing-history`) instead of `idempotent:true`; or require `closed.mergeSha` to be a non-empty string and compare it strictly. |
| Evidence | `RF4 NEW FINDING (low)` test: pure call returns ok/idempotent true; CLI returns exit 0 with `idempotent:true` for arbitrary `--merge-sha`; control: when the closed record has `mergeSha`, a different expected sha is correctly rejected with `merge-sha-mismatch` and the state is unchanged. |
| Severity / reachability | Low. Every normal writer (`applyRecordMerged`) records `mergeSha` from the verified run; no state produced by the documented API has a closed record without it, and the state file is local/voluntary. This needs a legacy/corrupt/hand-edited state file. No fail-open on `openTrain`/normal record-merged path was found in this round. |
| Suggested fix (not applied) | In the `if (closed)` branch: `const recorded = typeof closed.mergeSha === 'string' ? closed.mergeSha.trim() : ''; if (!recorded) return { ok:false, errors:[{code:'merge-sha-missing-history', …}] };` then compare case-insensitively. Add a regression test alongside the existing `AUDIT-F1` test. |

**No other new defect was found in the F1/F2/F3 fix code.** The three
round-1 findings are fixed at `df96df90`.

## 4. Bypass attempts and their results

| Attempt | Result |
|---|---|
| `record-merged` with no `--merge-sha` and no `manifest.mergeSha` (even with the correct green run) | defer exit 2 `merge-sha-required`; state byte-identical |
| `manifest.mergeSha` is wrong but run is green at MERGE | defer `main-run-sha-mismatch`; state byte-identical |
| `manifest.mergeSha` blank | defer `merge-sha-required` |
| Correct `--merge-sha` while `manifest.mergeSha` is wrong | allowed **by documented flag precedence**; the run must match the flag (`RF1-3`). This is not a bypass of SHA binding: the recorded history gets the run's verified sha. |
| Wrong `--merge-sha` while manifest is correct | defer `main-run-sha-mismatch` — the flag is not rescued by the manifest |
| Repeat after merge with wrong/missing SHA | defer `merge-sha-mismatch` / `merge-sha-required`, closed state unchanged |
| Repeat after merge with same SHA | `idempotent:true`, exit 0, state bytes (timestamps) unchanged |
| Closed history record with **no** recorded mergeSha + arbitrary `--merge-sha` | **RF4: accepted idempotent (low finding)** |
| Main run `head_sha` empty / null / whitespace, or mergeSha empty/whitespace/non-string | fail closed (`main-run-missing-sha` / `merge-sha-required` or mismatch) |
| `merge` with green main run at another SHA only | defer `main-run-not-observed`; train stays open |
| `merge` with a red main run at the exact SHA | defer `main-run-not-green`; train stays open |
| `gh pr view` without `headRefOid`, with blank/non-string head | defer `pr-head-missing`; one view call; no merge |
| `gh pr view` without `state`, blank state, or CLOSED/MERGED | `pr-state-missing` / `pr-not-open`; one view call; no merge |
| `headRefOid` present but different from checked head | `pr-head-mismatch`; one view call; no merge |
| `headRefOid` padded with whitespace but equal | accepted and pinned as trimmed head |
| `manifest.mergeSha` in the `merge` command | not used there: `merge` resolves `mergeCommit.oid` itself and binds the run to that resolved SHA; `manifest.mergeSha` is only the `record-merged` alternative (documented) |
| Lease runAttempt changed within the same run (re-run attempt 2) | same holder, reused:true, one ref; a different run id / sha cannot adopt or delete; attempt is metadata only (intended re-run adoption) |
| Metrics jobs with `run_attempt: 2` | jobs URL uses `/attempts/2/jobs`, not attempt 1 |
| `total_count` grows, shrinks, or grows first on page 3 | snapshot incomplete with `runs-truncated`/`jobs-truncated`; compare refuses |
| F3 boundary: total changes only after the last requested short/empty page | not observed by design — no look-ahead request is made; w643 documented this boundary (see §5) |

## 5. Residual gaps (unchanged; not new defects)

These remain from the previous audit / w643 notes and are out of scope here:

- **Dependabot/fork read-only token** fails closed (`lease-write-denied`); heavy tests do not run, run is red. No maintainer bypass; not tested live.
- **Light gate jobs** (`changes`, `secret-scan`, admission waiting, `release-lease`) are outside the heavy lease; no GitHub-enforced global max-2-jobs cap.
- **Local coordinator is voluntary**: per-git-dir state default, no inter-process lock; `record-open`/`record-update` validate checks/capacity only when supplied; state is local/forgeable. `merge` still does not tie a `--pr` override to the open train's recorded PR (only head binding). `merge`/record-merged post-merge `now` uses `Date.now()` rather than `--now` after the plan.
- **Branch-protection namespace** `refs/heads/ci-admission/heavy-*` must be writable for admission/release-lease; no ruleset/branch protection was added or verified.
- **Duplicate-release TOCTOU** is not fixed (R-L6 still reproduces; GitHub REST has no compare-and-delete).
- **Admission fetch has no explicit per-request timeout** (bounded retries still work); `release` exits 0 with `released:false` for `not-owner`/`lease-unreadable` (the ref waits for bucket roll).
- **Per-record local-check sha/checkedAt are optional** by design (top-level `checks.headSha`/`checkedAt` are still required).
- **Compare window mismatch/overlap are warnings, not errors** — callers must not report a reduction when those warnings are present.
- **F3 boundary**: the total_count re-check covers pages that are actually requested; a short/empty page ends the list without a look-ahead request. This is the documented boundary, not an un-rechecked requested page.
- **True 48h after-window measurement is NOT MEASURED**; no rollout claim. Baseline figures and the 80–90% target remain as documented earlier; this round made no network call.
- **Existing residual from w642 audit**: metrics compare warnings, merge polling timeout leaves the train open, `--pr` override, duplicate release TOCTOU, runner-clock bucket dependency, etc. — see `v10-ci-train-independent-audit.md` §4.

## 6. Files added and verification actually run

New files only (all untracked before commit):

- `apps/local-runtime/test/v10-ci-train-revalidation.test.js` — 28 independent tests
- `docs/implementation/workstreams/v10-ci-train-revalidation.md` — this document
- `docs/implementation/workstreams/v10-ci-train-revalidation.evidence.json`

No existing file (including w643’s tests/source/docs and the w642 audit
doc/test) was modified in this worktree by this round. Verified:
`git status --short` showed only the three new files; `git diff --stat` was
empty.

Targeted, keychain-free, network-free run:

```bash
node --test \
  apps/local-runtime/test/v10-ci-train-revalidation.test.js \
  apps/local-runtime/test/v10-ci-train-independent-audit.test.js \
  apps/local-runtime/test/v10-ci-train-admission.test.js \
  apps/local-runtime/test/v10-ci-governance.test.js \
  apps/local-runtime/test/v10-ci-metrics.test.js
# tests 116, pass 116, fail 0, cancelled 0, skipped 0, todo 0
#   = 88 prior tests + 28 new revalidation tests
```

The new file alone was run 5 times: `28 pass / 0 fail` each time.
`node scripts/secret-scan.mjs` → passed, 0 findings (2309 tracked text files
including the new files); `git diff --check` → exit 0.

No network, no Keychain, no browser, no `gh` subprocess, no full `npm test`,
no remote write, and no push/PR/merge was performed. The tests inject every
GitHub request and `gh` answer.

## 7. Bottom line

- **F1, F2 and F3 are verified fixed** at `df96df90`: exact merge-SHA binding
  (including missing/wrong SHA, manifest mismatch, empty head, idempotent
  wrong-SHA repeat), fail-closed PR view state/head fields with unconditional
  `--match-head-commit`, and per-page `total_count` re-check with
  incomplete/compare-refused snapshots.
- One **low-severity malformed-state gap (RF4)** remains in the idempotent
  closed-history branch: a closed record without `mergeSha` accepts any
  expected SHA as an idempotent repeat. Suggested fix is in §3; not applied
  here because this round may only add new validation files/docs.
- All prior lease/capacity/PR-train/metrics invariants and the known
  duplicate-release residual still reproduce as previously documented.
- **No rollout and no after-window measurement is claimed.**

---

## Addendum — RF4 fixed (CI-TRAIN-RF4-FIX, w644)

RF4 is now **fixed** on branch `swarm/v10-ci-train-rf4-fix` (base
`5fbac3bfc32b11b10a708d303f86fad084e45aef`). In `scripts/ci/pr-train.mjs`,
`applyRecordMerged`'s closed-history branch now requires a recorded non-empty
string `mergeSha`: a closed entry with `mergedAt` but missing/blank/non-string
`mergeSha` fails closed with `closed-history-merge-sha-missing` (no state
mutation), and a non-empty but different SHA still fails with
`merge-sha-mismatch`. Normal same-SHA repeats remain `ok:true, idempotent:true`
with state bytes unchanged. The `RF4 NEW FINDING (low)` test in
`v10-ci-train-revalidation.test.js` was replaced by an `RF4 FIXED` regression
test covering pure and CLI paths; all other tests are unchanged.

Verification: the five targeted suites total **116 tests, 116 pass, 0 fail**
(revalidation 28/28); `git diff --check` clean; secret scan 0 findings.
Details: `docs/implementation/workstreams/v10-ci-train-rf4-fix.md`.
