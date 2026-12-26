# Device B distributed CI — w858 / r246 (11-file expanded pure suite, 734 tests)

**Verdict:** BUILT · VERIFIED_TEST — a real x86_64 Device B CI job ran at the
exact main commit `46de42677b59ab8e77d72ab3b9bf4009319731c5` and produced a valid
commit-bound `shall.localCI.evidence.v1` record. **CI execution evidence only —
this is not a merge-gate policy/review decision or merge authorization.**

| | |
|---|---|
| Task / tree | `DEVICE-B-DISTRIBUTED-CI-R246` (P1) / `tree-5b69afa374319480` |
| Commit (`origin/main` / HEAD) | `46de42677b59ab8e77d72ab3b9bf4009319731c5` |
| Tree | `40eefdbd50ef861d37cd89e17b103c623a6f1d90` |
| Base (first parent) | `70d9f5915d8833230736845c516f2c4a5ade18ea` |
| Branch | `swarm/device-b-distributed-ci-r246` |
| Job id | `w858-distributed-ci-46de4267-r246` |
| Suite | `distributed-ci-expanded-pure-suite-r246` ← named suite spec `device-b-expanded-pure-suite-r246` (11 pure test files) |
| Suite spec sha256 | `sha256:0a40ae3e8e8525129c6298ac8274103c15544252acadd517b03201b31f44fa17` |
| Device | `vanthor-intel-worker` → hostname `Mohameds-MBP`, x86_64, macOS 26.5.2, Node v24.15.0, git 2.50.1 |
| Placement | **placed → device-b-intel** (`reasonCode: placed`) from measured A/B telemetry |
| Remote result | **734 tests, 734 pass, 0 fail, 0 skipped, 0 cancelled, 0 todo**, TAP duration 473.183415 ms, runner 591.208 ms, exit 0, timedOut false |
| Evidence digest | **`sha256:fcec06c289c7502de1fee50549c59507ccaf51f09ce596f7099488b328a53cba`** |
| Validation | `{valid: true, code: "evidence/valid"}` |
| Log digest | `sha256:2c9dd31bca103f40d770727b36220fbc352ee2952351ef95376f606068175273` |

## The run in one paragraph

The controller measured Device A and Device B telemetry into
`placement/placement-input.json` and called `planCIWorkloadPlacement` → placed
on `device-b-intel`. It created an incremental git bundle (prerequisite
`684b53b12d84bd81d3d66a9d62b3112400ffe52f`, 13 commits behind HEAD, 445,491
bytes), fetched it into `~/vanthor/repos/vanthor.git` as
`refs/vanthor-ci/46de42677b59ab8e77d72ab3b9bf4009319731c5`, created the
detached worktree
`/Users/shall/vanthor/work/vanthor-46de42677b59ab8e77d72ab3b9bf4009319731c5`
at the exact commit/tree, wrote `SOURCE_COMMIT`, and launched the existing w786
runner (`~/vanthor/worker/vanthor-remote-job-runner.mjs`, sha256
`94ede4b2…` unchanged). The runner executed `/usr/local/bin/node --test
--test-reporter=tap` on the eleven files in that worktree. The controller
re-parsed TAP and verified counts, timestamps, log digests, host facts and
source integrity, then sealed the evidence record.

## Files in this bundle

| Path | What it is |
|---|---|
| `evidence-x86_64.json` | The sealed `shall.localCI.evidence.v1` record (digest above). |
| `evidence-validation.json` | `validateLocalCIEvidence(record)` result (`valid:true`, digest). |
| `run-summary.json` | Orchestration summary: named suite, placement, remote facts, result, evidence fields, limits. |
| `suite-spec.json` | Copy of the selected named suite spec (`device-b-expanded-pure-suite-r246`); sha256 `sha256:0a40ae3e8e8525129c6298ac8274103c15544252acadd517b03201b31f44fa17`. |
| `bindings.json` | Commit/tree/parents, repoId, config + lockfile + suite file sha256, local ls-tree. |
| `placement/placement-input.json` | Exact input fed to the pure planner (includes `now`, notes, derived telemetry). |
| `placement/plan.json` | Full `planCIWorkloadPlacement` report (deterministic; replays from the input). |
| `placement/decision.json` | The single decision: placed on `device-b-intel`, with considered-device blockers. |
| `telemetry/telemetry-a.json` | Device A (controller) measured host telemetry + raw tool outputs. |
| `telemetry/telemetry-b.json` | Device B measured host telemetry over SSH + raw tool outputs + CI marker scan. |
| `telemetry/derived-facts.json` | Parsed facts actually used by the planner + CI state resolution. |
| `telemetry/ci-state-b.json` | Resolved CI state (running 0, pending 0, 6 markers) and its sources at run time. |
| `source/source-sync.json` | Bundle sha/size/prerequisite, ref, worktree, pre-run verification. |
| `source/post-run-verify.json` | Second integrity verification after the test run. |
| `source/runner-check.json` | Local vs installed w786 runner sha256; existing runner used unchanged. |
| `source/46de42677b59-incremental.bundle` | The exact incremental bundle uploaded to `~/vanthor/repos/w819-46de42677b59.bundle`. |
| `raw/result.json`, `raw/stdout.tap`, `raw/stderr.txt`, `raw/combined.log` | Actual Device B runner result + TAP/log bytes. |
| `raw/request.json`, `raw/marker.json`, `raw/attempts.ndjson` | w786 job protocol documents from Device B (attempt 1, one started + one finished). |
| `raw/job-events.json` | Controller-side start/poll/terminal events (first run: 1 start). |
| `baseline/*` | Local estimates baseline only (NOT the CI result): 734/734, max RSS 75,579,392 B. |
| `verification/idempotent-rerun.json` | Rerun of the same jobId adopted the completed result with 0 new starts (throwaway dir, not sealed). |
| `SHA256SUMS.txt` | sha256 of every file in this directory except itself. |
| `README.md` | This file. |

`README.md` and `verification/idempotent-rerun.json` were added after the
evidence record was sealed: they are covered by `SHA256SUMS.txt` but are **not**
in the frozen `evidence-x86_64.json` `artifactHashes` (35 entries: 24 pre-seal
file artifacts including `suite-spec.json`, plus the eleven `suite/…` file hashes).

The eleven selected pure files (all present as blobs at `46de4267`; the same
ten files as r244 plus `localModelQualityLedger`):

```
packages/shall-product/test/worktreeOwnershipPlanner.test.js      85
packages/shall-product/test/mergeTrainMissionView.test.js         31
packages/shall-product/test/contextCompressionPlanner.test.js     52
packages/shall-product/test/ciCachePolicy.test.js                106
packages/shall-product/test/changeImpactPlanner.test.js           50
packages/shall-product/test/ciWorkloadPlacement.test.js           61
packages/shall-product/test/localModelConcurrencyPolicy.test.js   69
packages/shall-product/test/budgetForecast.test.js                72
packages/shall-product/test/localModelWorkerBroker.test.js        77
packages/shall-product/test/localModelPoolController.test.js      71
packages/shall-product/test/localModelQualityLedger.test.js       60
                                                                 ---
                                                                 734
```

## Placement evidence (why Device B)

- `device-b-intel`: **eligible** — all checks passed. Measured at
  2026-12-26T08:15:18.778Z: x86_64, 12 cores, load1 2.25244140625
  (0.1877/core), 6,285,254,656 B available memory, 292,650,938,368 B free disk,
  thermal nominal derived from `pmset -g therm` CPU_Speed_Limit 100 +
  CPU_Scheduler_Limit 100, AC 100%, memory pressure nominal, CI running 0 /
  pending 0 (6 marker records at run time).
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
  `w819-ci:bfee1def655a1bd3f9f37f537a4aa70b36a3393229b7ee24a796648bce1ff02e`.

## Exact commit on Device B

- Bundle: **incremental**, prerequisite `684b53b12d84bd81d3d66a9d62b3112400ffe52f`
  (nearest local ancestor already present in the remote bare repo at check time;
  `git rev-list --count <prereq>..46de4267` = 13), 445,491 bytes, sha256
  `cf77aebeb50804cfce4ca42252c3a433337e77925492316118a4aae2b44394de`.
  Resolved dynamically (no `--prereq` is hard-coded). Device B also had
  `437ac705…` (25 behind) and the first parent `70d9f591…` (14 behind); the
  closer `684b53b1…` (13 behind) was the nearest present ancestor at check time
  and was chosen by the runner. Device B did not have `46de4267` before the run.
- Uploaded to `~/vanthor/repos/w819-46de42677b59.bundle`, fetched into the
  existing bare repo as
  `refs/vanthor-ci/46de42677b59ab8e77d72ab3b9bf4009319731c5`.
- Created a new detached worktree
  `/Users/shall/vanthor/work/vanthor-46de42677b59ab8e77d72ab3b9bf4009319731c5`;
  **no existing worktree was disturbed** (the runner only creates/reuses this
  exact path; 17 worktrees are present on the remote bare repo after the run,
  including the historical w819/w828/w843 worktrees).
- Verified, then re-verified after the test run: `git rev-parse HEAD` =
  `46de4267…`, `git rev-parse HEAD^{tree}` = `40eefdbd…`, `SOURCE_COMMIT` =
  commit, eleven suite file sha256 equal the local git blobs, `git ls-tree HEAD
  -- <11 files>` equals local output, `git status --porcelain` is only
  `?? SOURCE_COMMIT`.
- Manifest digest `sha256:1f49b78ce0361b25b5c134ffff81aebc3baff8cdc5f9ccce23cd62f61cabf94b`.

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
  packages/shall-product/test/localModelQualityLedger.test.js
```

| Field | Value |
|---|---|
| jobId | `w858-distributed-ci-46de4267-r246` |
| attempt | 1 (2 lines in `attempts.ndjson`: started + finished; pid 89706) |
| status / exit / timedOut | completed / 0 / false |
| **tests / pass / fail / cancelled / skipped / todo** | **734 / 734 / 0 / 0 / 0 / 0** |
| TAP `duration_ms` | 473.183415 |
| runner `durationMs` (spawn → result) | 591.208 |
| startedAt → finishedAt (UTC) | 2026-12-26T08:15:32.982Z → 2026-12-26T08:15:33.574Z |
| stdout sha256 / bytes | `18fb75f071ebfe7eb0880b099cc0a20a3ab0615db1307a89a55196d3ad133597` / 153,430 |
| stderr | empty (0 bytes; sha256 `e3b0c442…`) |
| combined log sha256 (`logDigest`) | `2c9dd31bca103f40d770727b36220fbc352ee2952351ef95376f606068175273` |
| SOURCE_COMMIT observed / matches | `46de4267…` / true |
| device facts from the result | hostname Mohameds-MBP, arch x64, macOS 26.5.2, node v24.15.0 |
| controller driver | `{starts: 1, adoptedExisting: false}` |

`raw/combined.log` is byte-identical to `stdout.tap` + `"\n"` + `stderr.txt`
(153,431 bytes; verified byte-for-byte).

The controller re-parses `stdout.tap` independently, asserts the re-parsed
summary equals `result.summary`, asserts stdout/stderr/combined SHA-256 equal
`result.logDigests`, and asserts `result.sourceCommitObserved === commit` and
`sourceCommitMatches === true`.

Per-file test counts confirmed locally with the same 11 files (734 total):
worktreeOwnershipPlanner 85, mergeTrainMissionView 31,
contextCompressionPlanner 52, ciCachePolicy 106, changeImpactPlanner 50,
ciWorkloadPlacement 61, localModelConcurrencyPolicy 69, budgetForecast 72,
localModelWorkerBroker 77, localModelPoolController 71,
localModelQualityLedger 60 → **734**. The runner's local estimates baseline
during the real run also reported 734/734, exit 0.

## Evidence checks (3/3 pass)

| id | category | status | basis |
|---|---|---|---|
| `distributed-ci-expanded-pure-suite-r246-unit` | test | pass | Device B `node --test --test-reporter=tap` on 11 files: tests 734, pass 734, fail 0, skipped 0, cancelled 0, duration_ms 473.183415, runner durationMs 591.208, exit 0, timedOut false |
| `source-commit-bound` | security | pass | worktree HEAD/tree equal local git; SOURCE_COMMIT matches; 11 file sha256 equal local git blobs; ls-tree equal; status only `?? SOURCE_COMMIT`; manifest digest `sha256:1f49b78c…` |
| `native-architecture-confirmed` | architecture | pass | Device B probe: hostname Mohameds-MBP, os.arch x64, macOS 26.5.2, node v24.15.0, git 2.50.1; runner device.arch x64 |

The evidence record's `outcomes` are `{pass: 3, fail: 0, skip: 0}` — these are
the three mandatory check records, not the 734 test cases (the test check
carries the 734/734 count in its message and `raw/result.json`/`raw/stdout.tap`).

## Evidence fields (summary)

- Commit/tree/base: `46de4267…` / `40eefdbd…` / `70d9f591…`; branch
  `swarm/device-b-distributed-ci-r246`; repoId
  `sha256:84b3d7ef8198fc0d71c33d492916ac58f60c289a401942dee8dd3acb48e04ae0`.
- Architecture x86_64; deviceId `vanthor-intel-worker`; OS
  `macOS 26.5.2 (Darwin x86_64; host Mohameds-MBP)`; runtime `node v24.15.0`;
  toolchain `git 2.50.1`.
- evidenceId `ev-46de4267-x86_64-vanthor-intel-worker-distributed-ci-expanded-pure-suite-r246`,
  candidateId `cand-w819-distributed-ci-expanded-pure-suite-r246-46de4267`,
  `startedAt` / `endedAt`: `2026-12-26T08:15:32.982Z` /
  `2026-12-26T08:15:33.574Z`; outcomes `{pass:3, fail:0, skip:0}`;
  `logDigest` `sha256:2c9dd31b…`.
- `artifactHashes` has 35 entries: 24 pre-seal file artifacts in this dir
  (baseline, bindings, placement, raw, source, telemetry, suite spec) plus
  eleven `suite/<file>` sha256 values.
- `policyId: w819-distributed-ci-runner-evidence-v1`, `policyVersion: 1`.
  This is an evidence label only; **no merge-gate policy, review, ownership or
  authorization was evaluated and no merge is claimed**.

## Idempotent rerun (same jobId, zero duplicate executions)

A second invocation of the same `--job-id`, commit and named suite was run with
the same arguments but a throwaway `--evidence-dir /tmp/w858-idem-evidence-r246`,
so the sealed canonical record above was not overwritten. Result
(`verification/idempotent-rerun.json`):

- `driver: {starts: 0, adoptedExisting: true}` (first run: starts 1, adoptedExisting false).
- The w786 `status` returned the existing completed result; no `start` was issued
  and no duplicate test process ran. Remote `attempts.ndjson` stayed at 2 lines
  (one started + one finished, attempt 1, pid 89706); result timestamps are
  identical (`startedAt`/`finishedAt`/`durationMs`/`attempt`); raw logs and
  request/marker/attempts are byte-identical to the canonical run (7/7).
- The source worktree was reused (`reused: true`, no new bundle, no new worktree).
- The rerun rebuilt valid evidence in the throwaway dir with digest
  `sha256:d225b23435568aee332ca8747062fe34cc9597d4f6461f58a1b49ed313e43094`.
  That digest differs from the canonical record because controller-side local
  baseline + telemetry were re-measured on the rerun; the adopted remote result
  is identical. The canonical sealed evidence digest did not change.

## Reproduce / verify

```bash
# re-validate the sealed evidence record (no network)
node --input-type=module -e '
  import { validateLocalCIEvidence } from "./packages/shall-product/src/localCIEvidenceGate.js";
  import fs from "node:fs";
  const e = JSON.parse(fs.readFileSync("reports/evidence/device-b-distributed-ci-r246/evidence-x86_64.json","utf8"));
  console.log(validateLocalCIEvidence(e), e.digest);'

# SHA256SUMS check
(cd reports/evidence/device-b-distributed-ci-r246 && shasum -a 256 -c SHA256SUMS.txt)

# rerun the same job (adopts the completed remote result by jobId; use a throwaway
# evidence dir to keep this sealed canonical record untouched)
node scripts/local/distributed-ci-runner.mjs \
  --job-id w858-distributed-ci-46de4267-r246 \
  --commit 46de42677b59ab8e77d72ab3b9bf4009319731c5 \
  --suite device-b-expanded-pure-suite-r246 \
  --evidence-dir /tmp/w858-idem-evidence-r246
```

Reproducing will regenerate controller-side baseline/telemetry files and
therefore a different evidence digest; `evidence-x86_64.json` here is the
sealed record of the first real run (2026-12-26T08:15:32Z UTC).

## Honest limits

- Only the eleven selected pure test files ran; no L4/full suite, no install, no
  cloud, no credentials, no Kiorly. `node_modules` is not needed for these pure
  modules (confirmed locally: 734/734 in 101.681417 ms TAP duration).
- Device A Kiorly state is unobservable here → conservatively busy. Device A
  thermal and CI state are unknown → planner fail-closed. Device B thermal is a
  derived signal from measured pmset CPU limits (not a fabricated Apple enum).
- The local baseline is only an estimate source; the CI result is Device B only.
- `baseSha` is the commit's first parent; the record is not a merge authorization.
- Local `main` in this worktree's repository is a stale unrelated ref
  (`746928e1`); `origin/main` is `46de4267`, which is the exact main commit
  this run was bound to and the worktree HEAD.
