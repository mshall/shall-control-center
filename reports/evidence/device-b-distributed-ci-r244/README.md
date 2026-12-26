# Device B distributed CI — w851 / r244 (10-file expanded pure suite, 674 tests)

**Verdict:** BUILT · VERIFIED_TEST — a real x86_64 Device B CI job ran at the
exact commit `437ac70538c09d1d4de0fd290a07c91e93305117` and produced a valid commit-bound
`shall.localCI.evidence.v1` record. **CI execution evidence only — this is not
a merge-gate policy/review decision or merge authorization.**

| | |
|---|---|
| Task / tree | `DEVICE-B-DISTRIBUTED-CI-R244` (P1) / `tree-5b69afa374319480` |
| Commit | `437ac70538c09d1d4de0fd290a07c91e93305117` |
| Tree | `c615c636c44df4a9c26bbc2fd1031eaa2673c410` |
| Base (first parent) | `aab75abdb4d1cc54dcc3c54c1e2a290bfdd1c7f5` |
| Branch | `swarm/device-b-distributed-ci-r244` |
| Job id | `w851-distributed-ci-437ac705-r244` |
| Suite | `distributed-ci-expanded-pure-suite-r244` ← named suite spec `device-b-expanded-pure-suite-r244` (10 pure test files) |
| Device | `vanthor-intel-worker` → hostname `Mohameds-MBP`, x86_64, macOS 26.5.2, Node v24.15.0, git 2.50.1 |
| Placement | **placed → device-b-intel** (`reasonCode: placed`) from measured A/B telemetry |
| Remote result | **674 tests, 674 pass, 0 fail, 0 skipped, 0 cancelled, 0 todo**, TAP duration 390.322577 ms, runner 542.645 ms, exit 0, timedOut false |
| Evidence digest | **`sha256:4988adb1dc6515d441b97f1d5f85901fb6bffd4cda543ec0bde1654ac844e1dd`** |
| Validation | `{valid: true, code: "evidence/valid"}` |
| Log digest | `sha256:3f3f94249d93461a27475549e6eaacb6a6d5a9729ff76c5d14748b492928db6d` |

## The run in one paragraph

The controller measured Device A and Device B telemetry into
`placement/placement-input.json` and called `planCIWorkloadPlacement` → placed
on `device-b-intel`. It created an incremental git bundle (prerequisite
`99ae873f3a131a23aa8c0a4d6522431452d15c76`, 13 commits behind HEAD, 3,368,468
bytes), fetched it into `~/vanthor/repos/vanthor.git` as
`refs/vanthor-ci/437ac70538c09d1d4de0fd290a07c91e93305117`, created the
detached worktree
`/Users/shall/vanthor/work/vanthor-437ac70538c09d1d4de0fd290a07c91e93305117`
at the exact commit/tree, wrote `SOURCE_COMMIT`, and launched the existing w786
runner (`~/vanthor/worker/vanthor-remote-job-runner.mjs`, sha256
`94ede4b2…` unchanged). The runner executed `/usr/local/bin/node --test
--test-reporter=tap` on the ten files in that worktree. The controller
re-parsed TAP and verified counts, timestamps, log digests, host facts and
source integrity, then sealed the evidence record.

## Files in this bundle

| Path | What it is |
|---|---|
| `evidence-x86_64.json` | The sealed `shall.localCI.evidence.v1` record (digest above). |
| `evidence-validation.json` | `validateLocalCIEvidence(record)` result (`valid:true`, digest). |
| `run-summary.json` | Orchestration summary: named suite, placement, remote facts, result, evidence fields, limits. |
| `suite-spec.json` | Copy of the selected named suite spec (`device-b-expanded-pure-suite-r244`); sha256 `sha256:0fb7a54247a48c5bae7c1750725a0df92a9d3c7b5890973a929b2562030042d5`. |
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
| `source/437ac70538c0-incremental.bundle` | The exact incremental bundle uploaded to `~/vanthor/repos/w819-437ac70538c0.bundle`. |
| `raw/result.json`, `raw/stdout.tap`, `raw/stderr.txt`, `raw/combined.log` | Actual Device B runner result + TAP/log bytes. |
| `raw/request.json`, `raw/marker.json`, `raw/attempts.ndjson` | w786 job protocol documents from Device B (attempt 1, one started + one finished). |
| `raw/job-events.json` | Controller-side start/poll/terminal events (first run: 1 start). |
| `baseline/*` | Local estimates baseline only (NOT the CI result): 674/674, max RSS 76,054,528 B. |
| `verification/idempotent-rerun.json` | Rerun of the same jobId adopted the completed result with 0 new starts (throwaway dir, not sealed). |
| `SHA256SUMS.txt` | sha256 of every file in this directory except itself. |
| `README.md` | This file. |

`README.md` and `verification/idempotent-rerun.json` were added after the
evidence record was sealed: they are covered by `SHA256SUMS.txt` but are **not**
in the frozen `evidence-x86_64.json` `artifactHashes` (34 entries: 24 pre-seal
file artifacts including `suite-spec.json`, plus the ten `suite/…` file hashes).

The ten selected pure files (all present as blobs at `437ac705`):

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
                                                                 ---
                                                                 674
```

`localModelPoolController.test.js` (71 tests) is the new tenth file on top of
the r241 nine; the other nine are the same r241 pure files.

## Placement evidence (why Device B)

- `device-b-intel`: **eligible** — all checks passed. Measured at
  2026-12-26T07:04:13.796Z: x86_64, 12 cores, load1 1.939453125
  (0.1616/core), 6,322,991,104 B available memory, 293,456,195,584 B free disk,
  thermal nominal derived from `pmset -g therm` CPU_Speed_Limit 100 +
  CPU_Scheduler_Limit 100, AC 100%, memory pressure nominal, CI running 0 /
  pending 0 (5 marker records at run time).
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
  `w819-ci:d077e0fe7680729ac7d192282faf1838c8ee0e08093506f609a8e897b3d59948`.

## Exact commit on Device B

- Bundle: **incremental**, prerequisite `99ae873f3a131a23aa8c0a4d6522431452d15c76`
  (nearest local ancestor already present in the remote bare repo at check time;
  `git rev-list --count <prereq>..437ac705` = 13), 3,368,468 bytes, sha256
  `fd573fd6d48b956afe29e8c20d2f630d9c110f0d974769e5fae6db36ccd0f89c`.
  Resolved dynamically (no `--prereq` is hard-coded). `aab75abdb` (first parent,
  14 commits behind) was also present but farther; the closer `99ae873f3` was
  the nearest present ancestor at check time and was chosen by the runner.
- Uploaded to `~/vanthor/repos/w819-437ac70538c0.bundle`, fetched into the
  existing bare repo as
  `refs/vanthor-ci/437ac70538c09d1d4de0fd290a07c91e93305117`.
- Created a new detached worktree
  `/Users/shall/vanthor/work/vanthor-437ac70538c09d1d4de0fd290a07c91e93305117`;
  **no existing worktree was disturbed** (the w819/w828/w843 historical
  worktrees and the device-b branch worktrees remain).
- Verified, then re-verified after the test run: `git rev-parse HEAD` =
  `437ac705…`, `git rev-parse HEAD^{tree}` = `c615c636…`, `SOURCE_COMMIT` =
  commit, ten suite file sha256 equal the local git blobs, `git ls-tree HEAD --
  <10 files>` equals local output, `git status --porcelain` is only
  `?? SOURCE_COMMIT`.
- Manifest digest `sha256:ea0ac380bf89e5ef3aa26d9abc19c748d9b4fe96d894872df552ead6d9f77bde`.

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
  packages/shall-product/test/localModelPoolController.test.js
```

| Field | Value |
|---|---|
| jobId | `w851-distributed-ci-437ac705-r244` |
| attempt | 1 (2 lines in `attempts.ndjson`: started + finished; pid 86480) |
| status / exit / timedOut | completed / 0 / false |
| **tests / pass / fail / cancelled / skipped / todo** | **674 / 674 / 0 / 0 / 0 / 0** |
| TAP `duration_ms` | 390.322577 |
| runner `durationMs` (spawn → result) | 542.645 |
| startedAt → finishedAt (UTC) | 2026-12-26T07:04:32.251Z → 2026-12-26T07:04:32.794Z |
| stdout sha256 / bytes | `5ea00af403fbbb6de24ddddc48f954c5b1603994f95578f1aeb1ca2a143c58f6` / 140,799 |
| stderr | empty (0 bytes; sha256 `e3b0c442…`) |
| combined log sha256 (`logDigest`) | `3f3f94249d93461a27475549e6eaacb6a6d5a9729ff76c5d14748b492928db6d` |
| SOURCE_COMMIT observed / matches | `437ac705…` / true |
| device facts from the result | hostname Mohameds-MBP, arch x64, macOS 26.5.2, node v24.15.0 |

`raw/combined.log` is byte-identical to `stdout.tap` + `"\n"` + `stderr.txt`
(140,800 bytes; recreated from those two files only if absent, per w678/w828).

The controller re-parses `stdout.tap` independently, asserts the re-parsed
summary equals `result.summary`, asserts stdout/stderr/combined SHA-256 equal
`result.logDigests`, and asserts `result.sourceCommitObserved === commit` and
`sourceCommitMatches === true`.

Per-file test counts in the local baseline (same 10 files, 674 total) were:
worktreeOwnershipPlanner 85, mergeTrainMissionView 31,
contextCompressionPlanner 52, ciCachePolicy 106, changeImpactPlanner 50,
ciWorkloadPlacement 61, localModelConcurrencyPolicy 69, budgetForecast 72,
localModelWorkerBroker 77, localModelPoolController 71 → **674**.

## Evidence checks (3/3 pass)

| id | category | status | basis |
|---|---|---|---|
| `distributed-ci-expanded-pure-suite-r244-unit` | test | pass | Device B `node --test --test-reporter=tap` on 10 files: tests 674, pass 674, fail 0, skipped 0, cancelled 0, duration_ms 390.322577, runner durationMs 542.645, exit 0, timedOut false |
| `source-commit-bound` | security | pass | worktree HEAD/tree equal local git; SOURCE_COMMIT matches; 10 file sha256 equal local git blobs; ls-tree equal; status only `?? SOURCE_COMMIT`; manifest digest `sha256:ea0ac380…` |
| `native-architecture-confirmed` | architecture | pass | Device B probe: hostname Mohameds-MBP, os.arch x64, macOS 26.5.2, node v24.15.0, git 2.50.1; runner device.arch x64 |

The evidence record's `outcomes` are `{pass: 3, fail: 0, skip: 0}` — these are
the three mandatory check records, not the 674 test cases (the test check
carries the 674/674 count in its message and `raw/result.json`/`raw/stdout.tap`).

## Evidence fields (summary)

- Commit/tree/base: `437ac705…` / `c615c636…` / `aab75abdb…`; branch
  `swarm/device-b-distributed-ci-r244`; repoId
  `sha256:84b3d7ef8198fc0d71c33d492916ac58f60c289a401942dee8dd3acb48e04ae0`.
- Architecture x86_64; deviceId `vanthor-intel-worker`; OS
  `macOS 26.5.2 (Darwin x86_64; host Mohameds-MBP)`; runtime `node v24.15.0`;
  toolchain `git 2.50.1`.
- evidenceId `ev-437ac705-x86_64-vanthor-intel-worker-distributed-ci-expanded-pure-suite-r244`,
  candidateId `cand-w819-distributed-ci-expanded-pure-suite-r244-437ac705`,
  `startedAt` / `endedAt`: `2026-12-26T07:04:32.251Z` /
  `2026-12-26T07:04:32.794Z`; outcomes `{pass:3, fail:0, skip:0}`;
  `logDigest` `sha256:3f3f9424…`.
- `artifactHashes` has 34 entries: 24 pre-seal file artifacts in this dir
  (baseline, bindings, placement, raw, source, telemetry, suite spec) plus ten
  `suite/<file>` sha256 values.
- `policyId: w819-distributed-ci-runner-evidence-v1`, `policyVersion: 1`.
  This is an evidence label only; **no merge-gate policy, review, ownership or
  authorization was evaluated and no merge is claimed**.

## Idempotent rerun (same jobId, zero duplicate executions)

A second invocation of the same `--job-id`, commit and named suite was run with
the same arguments but a throwaway `--evidence-dir /tmp/w851-idem-evidence`, so
the sealed canonical record above was not overwritten. Result
(`verification/idempotent-rerun.json`):

- `driver: {starts: 0, adoptedExisting: true}` (first run: starts 1, adoptedExisting false).
- The w786 `status` returned the existing completed result; no `start` was issued
  and no duplicate test process ran. Remote `attempts.ndjson` stayed at 2 lines
  (one started + one finished, attempt 1, pid 86480); result timestamps are
  identical (`startedAt`/`finishedAt`/`durationMs`/`attempt`); raw logs and
  request/marker/attempts are byte-identical to the canonical run.
- The source worktree was reused (`reused: true`, no new bundle, no new worktree).
- The rerun rebuilt valid evidence in the throwaway dir with digest
  `sha256:6bbbe49a311077df87d410b2bf7eb606cc4657bb5ae2abc3add6029eee26afb6`.
  That digest differs from the canonical record because controller-side local
  baseline + telemetry were re-measured on the rerun; the adopted remote result
  is identical. The canonical sealed evidence digest did not change.

## Reproduce / verify

```bash
# re-validate the sealed evidence record (no network)
node --input-type=module -e '
  import { validateLocalCIEvidence } from "./packages/shall-product/src/localCIEvidenceGate.js";
  import fs from "node:fs";
  const e = JSON.parse(fs.readFileSync("reports/evidence/device-b-distributed-ci-r244/evidence-x86_64.json","utf8"));
  console.log(validateLocalCIEvidence(e), e.digest);'

# SHA256SUMS check
(cd reports/evidence/device-b-distributed-ci-r244 && shasum -a 256 -c SHA256SUMS.txt)

# rerun the same job (adopts the completed remote result by jobId; use a throwaway
# evidence dir to keep this sealed canonical record untouched)
node scripts/local/distributed-ci-runner.mjs \
  --job-id w851-distributed-ci-437ac705-r244 \
  --commit 437ac70538c09d1d4de0fd290a07c91e93305117 \
  --suite device-b-expanded-pure-suite-r244 \
  --evidence-dir /tmp/w851-idem-evidence
```

Reproducing will regenerate controller-side baseline/telemetry files and
therefore a different evidence digest; `evidence-x86_64.json` here is the
sealed record of the first real run (2026-12-26T07:04:32Z UTC).

## Honest limits

- Only the ten selected pure test files ran; no L4/full suite, no install, no
  cloud, no credentials, no Kiorly. `node_modules` is not needed for these pure
  modules (confirmed locally: 674/674 in 98.523708 ms TAP duration).
- Device A Kiorly state is unobservable here → conservatively busy. Device A
  thermal and CI state are unknown → planner fail-closed. Device B thermal is a
  derived signal from measured pmset CPU limits (not a fabricated Apple enum).
- The local baseline is only an estimate source; the CI result is Device B only.
- `baseSha` is the commit's first parent; the record is not a merge authorization.
