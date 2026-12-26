# Device B distributed CI — w871 / r249 (12-file expanded pure suite, 810 tests)

**Verdict:** BUILT · VERIFIED_TEST — a real x86_64 Device B CI job ran at the
exact main commit `4ce0e86d50a3b8c3c8ae279295007d140c31c6c3` and produced a valid
commit-bound `shall.localCI.evidence.v1` record. **CI execution evidence only —
this is not a merge-gate policy/review decision or merge authorization.**

| | |
|---|---|
| Task / tree | `DEVICE-B-DISTRIBUTED-CI-R249` (P1) / `tree-5b69afa374319480` |
| Commit (`origin/main` / HEAD) | `4ce0e86d50a3b8c3c8ae279295007d140c31c6c3` |
| Tree | `6ad8dc6e897895b7ec8407e4278bb389ccb87f3e` |
| Base (first parent) | `974ae35d0ea7e9bad11ed9d934affa0dfcc42939` |
| Branch | `swarm/device-b-distributed-ci-r249` |
| Job id | `w871-distributed-ci-4ce0e86d-r249` |
| Suite | `distributed-ci-expanded-pure-suite-r249` ← named suite spec `device-b-expanded-pure-suite-r249` (12 pure test files) |
| Suite spec sha256 | `sha256:36c032c3b8708b8f23bc21b3554f259b016c6cffa6d03a9fb671dba321049623` |
| Device | `vanthor-intel-worker` → hostname `Mohameds-MBP`, x86_64, macOS 26.5.2, Node v24.15.0, git 2.50.1 |
| Placement | **placed → device-b-intel** (`reasonCode: placed`) from measured A/B telemetry |
| Remote result | **810 tests, 810 pass, 0 fail, 0 skipped, 0 cancelled, 0 todo**, TAP duration 518.487011 ms, runner 633.53 ms, exit 0, timedOut false |
| Evidence digest | **`sha256:388a73360edd4e47721c08ca573ba145fa6d77bbf8f5459cf1a623ca1088781a`** |
| Validation | `{valid: true, code: "evidence/valid"}` |
| Log digest | `sha256:d81883d0f0740d93394ed197fd84fd26c5566bbb5ebdac00b426ee6d39fdac7b` |

## The run in one paragraph

The controller measured Device A and Device B telemetry into
`placement/placement-input.json` and called `planCIWorkloadPlacement` → placed
on `device-b-intel`. It created an incremental git bundle (prerequisite
`2104731190df27498564d02f44b447a86c88e771`, 11 commits behind HEAD, 1,239,547
bytes), fetched it into `~/vanthor/repos/vanthor.git` as
`refs/vanthor-ci/4ce0e86d50a3b8c3c8ae279295007d140c31c6c3`, created the
detached worktree
`/Users/shall/vanthor/work/vanthor-4ce0e86d50a3b8c3c8ae279295007d140c31c6c3`
at the exact commit/tree, wrote `SOURCE_COMMIT`, and launched the existing w786
runner (`~/vanthor/worker/vanthor-remote-job-runner.mjs`, sha256
`94ede4b2…` unchanged). The runner executed `/usr/local/bin/node --test
--test-reporter=tap` on the twelve files in that worktree. The controller
re-parsed TAP and verified counts, timestamps, log digests, host facts and
source integrity, then sealed the evidence record.

**Note:** the w819 runner script was **not modified** — it already supported the
data-only named-suite loader (`--suite`). The only new repo inputs were the
suite spec (`device-b-expanded-pure-suite-r249.json`), this evidence bundle, a
new r249 test file and the r249 workstream doc.

## Files in this bundle

| Path | What it is |
|---|---|
| `evidence-x86_64.json` | The sealed `shall.localCI.evidence.v1` record (digest above). |
| `evidence-validation.json` | `validateLocalCIEvidence(record)` result (`valid:true`, digest). |
| `run-summary.json` | Orchestration summary: named suite, placement, remote facts, result, evidence fields, limits. |
| `suite-spec.json` | Copy of the selected named suite spec (`device-b-expanded-pure-suite-r249`); sha256 `sha256:36c032c3…`. |
| `bindings.json` | Commit/tree/parents, repoId, config + lockfile + suite file sha256, local ls-tree. |
| `placement/placement-input.json` | Exact input fed to the pure planner (includes `now`, notes, derived telemetry). |
| `placement/plan.json` | Full `planCIWorkloadPlacement` report (deterministic; replays from the input). |
| `placement/decision.json` | The single decision: placed on `device-b-intel`, with considered-device blockers. |
| `telemetry/telemetry-a.json` | Device A (controller) measured host telemetry + raw tool outputs. |
| `telemetry/telemetry-b.json` | Device B measured host telemetry over SSH + raw tool outputs + CI marker scan. |
| `telemetry/derived-facts.json` | Parsed facts actually used by the planner + CI state resolution. |
| `telemetry/ci-state-b.json` | Resolved CI state (running 0, pending 0) and its sources at run time. |
| `source/source-sync.json` | Bundle sha/size/prerequisite, ref, worktree, pre-run verification. |
| `source/post-run-verify.json` | Second integrity verification after the test run. |
| `source/runner-check.json` | Local vs installed w786 runner sha256; existing runner used unchanged. |
| `source/4ce0e86d50a3-incremental.bundle` | The exact incremental bundle uploaded to `~/vanthor/repos/w819-4ce0e86d50a3.bundle`. |
| `raw/result.json`, `raw/stdout.tap`, `raw/stderr.txt`, `raw/combined.log` | Actual Device B runner result + TAP/log bytes. |
| `raw/request.json`, `raw/marker.json`, `raw/attempts.ndjson` | w786 job protocol documents from Device B (attempt 1, one started + one finished). |
| `raw/job-events.json` | Controller-side start/poll/terminal events (first run: 1 start). |
| `baseline/*` | Local estimates baseline only (NOT the CI result): 810/810, max RSS 74,629,120 B. |
| `verification/idempotent-rerun.json` | Rerun of the same jobId adopted the completed result with 0 new starts (throwaway dir, not sealed). |
| `SHA256SUMS.txt` | sha256 of every file in this directory except itself. |
| `README.md` | This file. |

`README.md` and `verification/idempotent-rerun.json` were added after the
evidence record was sealed: they are covered by `SHA256SUMS.txt` but are **not**
in the frozen `evidence-x86_64.json` `artifactHashes` (36 entries: 24 pre-seal
file artifacts including `suite-spec.json`, plus the twelve `suite/…` file hashes).

The twelve selected pure files (all present as blobs at `4ce0e86d`; the same
eleven files as r246 plus `localModelTaskRouter`):

```
packages/shall-product/test/worktreeOwnershipPlanner.test.js          85
packages/shall-product/test/mergeTrainMissionView.test.js             31
packages/shall-product/test/contextCompressionPlanner.test.js         52
packages/shall-product/test/ciCachePolicy.test.js                    106
packages/shall-product/test/changeImpactPlanner.test.js               50
packages/shall-product/test/ciWorkloadPlacement.test.js               61
packages/shall-product/test/localModelConcurrencyPolicy.test.js       69
packages/shall-product/test/budgetForecast.test.js                    72
packages/shall-product/test/localModelWorkerBroker.test.js            77
packages/shall-product/test/localModelPoolController.test.js          71
packages/shall-product/test/localModelQualityLedger.test.js           60
packages/shall-product/test/localModelTaskRouter.test.js              76
                                                                     ---
                                                                     810
```

## Placement evidence (why Device B)

- `device-b-intel`: **eligible** — all checks passed. Measured at
  2026-12-26T10:45:30.922Z: x86_64, 12 cores, load1 1.23583984375
  (0.10299/core), 6,489,550,848 B available memory, 291,775,135,744 B free disk,
  thermal nominal derived from `pmset -g therm` CPU_Speed_Limit 100 +
  CPU_Scheduler_Limit 100, AC 100%, memory pressure nominal, CI running 0 /
  pending 0 (7 marker records at run time).
- `device-a-m5` blockers (all from measured/unknown telemetry; no hard-coded
  device exclusion):
  - `defer_unknown_telemetry` (thermal state missing — no `pmset` CPU power record → null)
  - `defer_unknown_telemetry` (CI state unprobed → `ci.running` null)
  - `defer_unknown_telemetry` (CI state unprobed → `ci.pending` null)
  - `defer_architecture_mismatch` (arm64 vs required x86_64)
  - `defer_kiorly_priority` (Kiorly unobservable → conservatively active+foreground)
  - `defer_ci_capacity` (capacity 2, running/pending null)
- Exact planner result: `decision: placed`, `deviceId: device-b-intel`,
  `reasonCode: placed`,
  `explanation: "Placed on device-b-intel (x86_64, vanthor-dedicated, preferred): all eligibility and capacity checks passed."`
- Workload fingerprint:
  `w819-ci:ea5b1ae8b6d6976afb9bedad874947b87fe1e5a80c87115f4aed5e602abb7db9`.
- Planner estimate: `{cpuSec: 2, memoryBytes: 149258240, diskBytes: 299430345}`.

## Exact commit on Device B

- Bundle: **incremental**, prerequisite `2104731190df27498564d02f44b447a86c88e771`
  (nearest candidate already present in the remote bare repo at check time;
  `git rev-list --count <prereq>..4ce0e86d` = 11), 1,239,547 bytes, sha256
  `bc44f74605d3c7b95ab441fac3ec84ec0d122c1d82544d7fbac32b71a0d4967b`.
  Resolved dynamically (no `--prereq` is hard-coded). Before the run Device B
  did **not** have `4ce0e86d`. It did have both the merge's first parent
  `974ae35d0ea7e9bad11ed9d934affa0dfcc42939` (present, distance **12** by
  `rev-list --count`) and `2104731190df27498564d02f44b447a86c88e771` (present
  via `swarm/device-b-local-model-task-router`, distance **11**). Because a
  merge's `rev-list` distance counts all commits reachable from the tip but
  not from the prerequisite, the first parent is 12 behind while the
  second-parent-side commit is 11 behind; the runner chose the strictly nearer
  present candidate `2104731190df…` (11). Its second parent `c28b8798…` was
  not present. Device B's local worktree for `210473119` existed elsewhere and
  was **not** touched — the CI run used only a bundle fetch + its own new
  detached worktree.
- Uploaded to `~/vanthor/repos/w819-4ce0e86d50a3.bundle`, fetched into the
  existing bare repo as
  `refs/vanthor-ci/4ce0e86d50a3b8c3c8ae279295007d140c31c6c3` (fetch status 0,
  `fallbackFull: false`).
- Created a new detached worktree
  `/Users/shall/vanthor/work/vanthor-4ce0e86d50a3b8c3c8ae279295007d140c31c6c3`;
  **no existing worktree was disturbed** (the runner only creates/reuses this
  exact path; 18 worktrees were present on the remote bare repo before the run
  and 19 after, including the historical w819/w828/w843 worktrees and the 12
  device-b branch worktrees).
- Verified, then re-verified after the test run: `git rev-parse HEAD` =
  `4ce0e86d…`, `git rev-parse HEAD^{tree}` = `6ad8dc6e…`, `SOURCE_COMMIT` =
  commit, twelve suite file sha256 equal the local git blobs, `git ls-tree HEAD
  -- <12 files>` equals local output, `git status --porcelain` is only
  `?? SOURCE_COMMIT`.
- Manifest digest `sha256:49a5389d315f50dad5b019e6be03acde7f499e5d0d4074b2e652374d989101dd`.
- Post-run remote state confirmed directly: HEAD `4ce0e86d…`, TREE `6ad8dc6e…`,
  SOURCE_COMMIT `4ce0e86d…`, status `?? SOURCE_COMMIT`, snapshot ref and
  uploaded bundle sha256 still match.

## Real CI execution (Device B, x86_64)

Exact command executed by the existing w786 runner on Device B (cwd = worktree):

```
/usr/local/bin/node --test --test-reporter=tap \
  packages/shall-product/test/worktreeOwnershipPlanner.test.js \
  packages/shall-product/test/mergeTrainMissionView.test.js \
  packages/shall-product/test/contextCompressionPlanner.test.js \
  packages/shall-product/test/ciCachePolicy.test.js \
  packages/shall-product/test/changeImpactPlanner.test.js \
  packages/shall-product/test/ciWorkloadPlacement.test.js \
  packages/shall-product/test/localModelConcurrencyPolicy.test.js \
  packages/shall-product/test/budgetForecast.test.js \
  packages/shall-product/test/localModelWorkerBroker.test.js \
  packages/shall-product/test/localModelPoolController.test.js \
  packages/shall-product/test/localModelQualityLedger.test.js \
  packages/shall-product/test/localModelTaskRouter.test.js
```

| Field | Value |
|---|---|
| jobId | `w871-distributed-ci-4ce0e86d-r249` |
| attempt | 1 (2 lines in `attempts.ndjson`: started + finished; pid 95658) |
| status / exit / timedOut | completed / 0 / false |
| **tests / pass / fail / cancelled / skipped / todo** | **810 / 810 / 0 / 0 / 0 / 0** |
| TAP `duration_ms` | 518.487011 |
| runner `durationMs` (spawn → result) | 633.53 |
| startedAt → finishedAt (UTC) | 2026-12-26T10:45:46.964Z → 2026-12-26T10:45:47.598Z |
| stdout sha256 / bytes | `6f35b9de21ab31a177d1dbed9afe475da83fc3ee48dc69786991832bca378e0c` / 169,856 |
| stderr | empty (0 bytes; sha256 `e3b0c442…`) |
| combined log sha256 (`logDigest`) | `d81883d0f0740d93394ed197fd84fd26c5566bbb5ebdac00b426ee6d39fdac7b` |
| combined log bytes | 169,857 |
| SOURCE_COMMIT observed / matches | `4ce0e86d…` / true |
| device facts from the result | hostname Mohameds-MBP, arch x64, macOS 26.5.2, node v24.15.0 |
| runner version | 1.0.0 |
| controller driver | `{starts: 1, adoptedExisting: false}` |

`raw/combined.log` is byte-identical to `stdout.tap` + `"\n"` + `stderr.txt`
(169,857 bytes; verified byte-for-byte). `raw/combined.log` is matched by the
repo's `.gitignore` rule `*.log` and is therefore **force-added** to git
(`git add -f`); the file is present and covered by `SHA256SUMS.txt`.

The controller re-parses `stdout.tap` independently, asserts the re-parsed
summary equals `result.summary`, asserts stdout/stderr/combined SHA-256 equal
`result.logDigests`, and asserts `result.sourceCommitObserved === commit` and
`sourceCommitMatches === true`. An independent re-validation of the committed
record returned `{valid: true, code: "evidence/valid"}` with matching digest.

Per-file test counts confirmed locally with the same 12 files (810 total):
worktreeOwnershipPlanner 85, mergeTrainMissionView 31,
contextCompressionPlanner 52, ciCachePolicy 106, changeImpactPlanner 50,
ciWorkloadPlacement 61, localModelConcurrencyPolicy 69, budgetForecast 72,
localModelWorkerBroker 77, localModelPoolController 71,
localModelQualityLedger 60, localModelTaskRouter 76 → **810**. The runner's
local estimates baseline during the real run also reported 810/810, exit 0
(max RSS 74,629,120 B; estimates `{cpuSec: 2, memoryBytes: 149258240,
diskBytes: 299430345}`).

## Evidence checks (3/3 pass)

| id | category | status | basis |
|---|---|---|---|
| `distributed-ci-expanded-pure-suite-r249-unit` | test | pass | Device B `node --test --test-reporter=tap` on 12 files: tests 810, pass 810, fail 0, skipped 0, cancelled 0, duration_ms 518.487011, runner durationMs 633.53, exit 0, timedOut false |
| `source-commit-bound` | security | pass | worktree HEAD/tree equal local git; SOURCE_COMMIT matches; 12 file sha256 equal local git blobs; ls-tree equal; status only `?? SOURCE_COMMIT`; manifest digest `sha256:49a5389d…` |
| `native-architecture-confirmed` | architecture | pass | Device B probe: hostname Mohameds-MBP, os.arch x64, macOS 26.5.2, node v24.15.0, git 2.50.1; runner device.arch x64 |

The evidence record's `outcomes` are `{pass: 3, fail: 0, skip: 0}` — these are
the three mandatory check records, not the 810 test cases (the test check
carries the 810/810 count in its message and `raw/result.json`/`raw/stdout.tap`).

## Evidence fields (summary)

- Commit/tree/base: `4ce0e86d…` / `6ad8dc6e…` / `974ae35d…`; branch
  `swarm/device-b-distributed-ci-r249`; repoId
  `sha256:84b3d7ef8198fc0d71c33d492916ac58f60c289a401942dee8dd3acb48e04ae0`.
- Architecture x86_64; deviceId `vanthor-intel-worker`; OS
  `macOS 26.5.2 (Darwin x86_64; host Mohameds-MBP)`; runtime `node v24.15.0`;
  toolchain `git 2.50.1`.
- evidenceId `ev-4ce0e86d-x86_64-vanthor-intel-worker-distributed-ci-expanded-pure-suite-r249`,
  candidateId `cand-w819-distributed-ci-expanded-pure-suite-r249-4ce0e86d`,
  `startedAt` / `endedAt`: `2026-12-26T10:45:46.964Z` /
  `2026-12-26T10:45:47.598Z`; outcomes `{pass:3, fail:0, skip:0}`;
  `logDigest` `sha256:d81883d0…`.
- `artifactHashes` has 36 entries: 24 pre-seal file artifacts in this dir
  (baseline, bindings, placement, raw, source, telemetry, suite spec) plus
  twelve `suite/<file>` sha256 values. Every non-suite artifact hash was
  re-checked against the file bytes; every suite hash equals the local git blob.
- `policyId: w819-distributed-ci-runner-evidence-v1`, `policyVersion: 1`.
  This is an evidence label only; **no merge-gate policy, review, ownership or
  authorization was evaluated and no merge is claimed**.

## Idempotent rerun (same jobId, zero duplicate executions)

A second invocation of the same `--job-id`, commit and named suite was run with
the same arguments but a throwaway `--evidence-dir /tmp/w871-idem-evidence-r249`,
so the sealed canonical record above was not overwritten. Result
(`verification/idempotent-rerun.json`):

- `driver: {starts: 0, adoptedExisting: true}` (first run: starts 1, adoptedExisting false).
- The w786 `status` returned the existing completed result; no `start` was issued
  and no duplicate test process ran. Remote `attempts.ndjson` stayed at 2 lines
  (one started + one finished, attempt 1, pid 95658; sha256 `a4a654f1…`
  before and after); result timestamps are identical (`startedAt`/`finishedAt`/
  `durationMs`/`attempt`); raw logs and request/marker/attempts are
  byte-identical to the canonical run (7/7: `stdout.tap`, `stderr.txt`,
  `combined.log`, `result.json`, `request.json`, `marker.json`,
  `attempts.ndjson`).
- The source worktree was reused (`reused: true`, `created: false`, no new
  bundle, no new worktree; `bundle: null`, `fetch: null`).
- The rerun rebuilt valid evidence in the throwaway dir with digest
  `sha256:6274c98e3349159a68b496874287363082e3021e7a88cd49a03056631d66885f`.
  That digest differs from the canonical record because controller-side local
  baseline + telemetry were re-measured on the rerun; the adopted remote result
  is identical. The canonical sealed evidence digest did not change.

## Reproduce / verify

```bash
# re-validate the sealed evidence record (no network)
node --input-type=module -e '
  import { validateLocalCIEvidence } from "./packages/shall-product/src/localCIEvidenceGate.js";
  import fs from "node:fs";
  const e = JSON.parse(fs.readFileSync("reports/evidence/device-b-distributed-ci-r249/evidence-x86_64.json","utf8"));
  console.log(validateLocalCIEvidence(e), e.digest);'

# SHA256SUMS check
(cd reports/evidence/device-b-distributed-ci-r249 && shasum -a 256 -c SHA256SUMS.txt)

# rerun the same job (adopts the completed remote result by jobId; use a throwaway
# evidence dir to keep this sealed canonical record untouched)
node scripts/local/distributed-ci-runner.mjs \
  --job-id w871-distributed-ci-4ce0e86d-r249 \
  --commit 4ce0e86d50a3b8c3c8ae279295007d140c31c6c3 \
  --suite device-b-expanded-pure-suite-r249 \
  --evidence-dir /tmp/w871-idem-evidence-r249
```

Reproducing will regenerate controller-side baseline/telemetry files and
therefore a different evidence digest; `evidence-x86_64.json` here is the
sealed record of the first real run (2026-12-26T10:45:46Z UTC).

## Honest limits

- Only the twelve selected pure test files ran; no L4/full suite, no install, no
  cloud, no credentials, no Kiorly. `node_modules` is not needed for these pure
  modules (confirmed locally: 810/810 in 127.572292 ms TAP duration, exit 0,
  stderr empty).
- Device A Kiorly state is unobservable here → conservatively busy. Device A
  thermal and CI state are unknown → planner fail-closed. Device B thermal is a
  derived signal from measured pmset CPU limits (not a fabricated Apple enum).
- The local baseline is only an estimate source; the CI result is Device B only.
- `baseSha` is the commit's first parent; the record is not a merge authorization.
- `origin/main` in this worktree's repository is `4ce0e86d`, which is the exact
  main commit this run was bound to and the worktree HEAD.
- No cloud/accounts/Keychain, no downloads/installs, no sudo/router/Kiorly; remote
  writes were confined to `~/vanthor/work`, `~/vanthor/evidence`,
  `~/vanthor/repos` over SSH alias `vanthor-intel-worker` with BatchMode and
  strict host-key checking.
