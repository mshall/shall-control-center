# Device B distributed CI — w843 / r241 (9-file expanded pure suite, 603 tests)

**Verdict:** BUILT · VERIFIED_TEST — a real x86_64 Device B CI job ran at the
exact commit `f4a9d120` and produced a valid commit-bound
`shall.localCI.evidence.v1` record. **CI execution evidence only — this is not
a merge-gate policy/review decision or merge authorization.**

| | |
|---|---|
| Task / tree | `DEVICE-B-DISTRIBUTED-CI-R241` (P1) / `tree-5b69afa374319480` |
| Commit | `f4a9d120fa88f0dd064628bcae756ddde7949f94` |
| Tree | `9cb54f501bac1c0d00134339cacd782abc7635f6` |
| Base (first parent) | `b73b56384cf3c8003d768f23c3655aaa376b384c` |
| Branch | `swarm/device-b-distributed-ci-r241` |
| Job id | `w843-distributed-ci-f4a9d120-r241` |
| Suite | `distributed-ci-expanded-pure-suite-r241` ← named suite spec `device-b-expanded-pure-suite-r241` (9 pure test files) |
| Device | `vanthor-intel-worker` → hostname `Mohameds-MBP`, x86_64, macOS 26.5.2, Node v24.15.0, git 2.50.1 |
| Placement | **placed → device-b-intel** (`reasonCode: placed`) from measured A/B telemetry |
| Remote result | **603 tests, 603 pass, 0 fail, 0 skipped, 0 cancelled, 0 todo**, TAP duration 360.445377 ms, runner 473.806 ms, exit 0, timedOut false |
| Evidence digest | **`sha256:91a881de186cba4735cafb1e5765bb0088009f3f475d8853ba13a3fc7d2a8f26`** |
| Validation | `{valid: true, code: "evidence/valid"}` |
| Log digest | `sha256:f2c3e09819c4cac3be7d70c5e8751c83d32f5cebecf75639bc195432bd7eb727` |

## The run in one paragraph

The controller measured Device A and Device B telemetry into
`placement/placement-input.json` and called `planCIWorkloadPlacement` → placed
on `device-b-intel`. It created an incremental git bundle (prerequisite
`1d02535260f547242ba86698f6e302e54cecdc77`, 15 commits behind HEAD, 2,030,360
bytes), fetched it into `~/vanthor/repos/vanthor.git` as
`refs/vanthor-ci/f4a9d120fa88f0dd064628bcae756ddde7949f94`, created the
detached worktree
`/Users/shall/vanthor/work/vanthor-f4a9d120fa88f0dd064628bcae756ddde7949f94`
at the exact commit/tree, wrote `SOURCE_COMMIT`, and launched the existing w786
runner (`~/vanthor/worker/vanthor-remote-job-runner.mjs`, sha256
`94ede4b2…` unchanged). The runner executed `/usr/local/bin/node --test
--test-reporter=tap` on the nine files in that worktree. The controller
re-parsed TAP and verified counts, timestamps, log digests, host facts and
source integrity, then sealed the evidence record.

## Files in this bundle

| Path | What it is |
|---|---|
| `evidence-x86_64.json` | The sealed `shall.localCI.evidence.v1` record (digest above). |
| `evidence-validation.json` | `validateLocalCIEvidence(record)` result (`valid:true`, digest). |
| `run-summary.json` | Orchestration summary: named suite, placement, remote facts, result, evidence fields, limits. |
| `suite-spec.json` | Copy of the selected named suite spec (`device-b-expanded-pure-suite-r241`); sha256 `sha256:466098caec2f7f814e52f49ba1831ceabb541a74a06a41c7f499106aab243a4f`. |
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
| `source/f4a9d120fa88-incremental.bundle` | The exact incremental bundle uploaded to `~/vanthor/repos/w819-f4a9d120fa88.bundle`. |
| `raw/result.json`, `raw/stdout.tap`, `raw/stderr.txt`, `raw/combined.log` | Actual Device B runner result + TAP/log bytes. |
| `raw/request.json`, `raw/marker.json`, `raw/attempts.ndjson` | w786 job protocol documents from Device B (attempt 1, one started + one finished). |
| `raw/job-events.json` | Controller-side start/poll/terminal events (first run: 1 start). |
| `baseline/*` | Local estimates baseline only (NOT the CI result): 603/603, max RSS 75,218,944 B. |
| `verification/idempotent-rerun.json` | Rerun of the same jobId adopted the completed result with 0 new starts (throwaway dir, not sealed). |
| `SHA256SUMS.txt` | sha256 of every file in this directory except itself. |
| `README.md` | This file. |

`README.md` and `verification/idempotent-rerun.json` were added after the
evidence record was sealed: they are covered by `SHA256SUMS.txt` but are **not**
in the frozen `evidence-x86_64.json` `artifactHashes` (33 entries: 24 pre-seal
file artifacts including `suite-spec.json`, plus the nine `suite/…` file hashes).

The nine selected pure files (all present as blobs at `f4a9d120`):

```
packages/shall-product/test/worktreeOwnershipPlanner.test.js
packages/shall-product/test/mergeTrainMissionView.test.js
packages/shall-product/test/contextCompressionPlanner.test.js
packages/shall-product/test/ciCachePolicy.test.js
packages/shall-product/test/changeImpactPlanner.test.js
packages/shall-product/test/ciWorkloadPlacement.test.js
packages/shall-product/test/localModelConcurrencyPolicy.test.js
packages/shall-product/test/budgetForecast.test.js
packages/shall-product/test/localModelWorkerBroker.test.js
```

## Placement evidence (why Device B)

- `device-b-intel`: **eligible** — all checks passed. Measured at
  2026-12-26T05:00:52.235Z: x86_64, 12 cores, load1 2.28466796875
  (0.1904/core), 6,192,414,720 B available memory, 294,190,313,472 B free disk,
  thermal nominal derived from `pmset -g therm` CPU_Speed_Limit 100 +
  CPU_Scheduler_Limit 100, AC 100%, memory pressure nominal, CI running 0 /
  pending 0 (4 marker records at run time).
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
  `w819-ci:d5d08ae8a39c0fdd95025e1b2422ba97df800eeefe902d7c469d79908b8b7c27`.

## Exact commit on Device B

- Bundle: **incremental**, prerequisite `1d02535260f547242ba86698f6e302e54cecdc77`
  (nearest local ancestor already present in the remote bare repo at check time;
  `git rev-list --count <prereq>..f4a9d120` = 15), 2,030,360 bytes, sha256
  `5c472dbb24c0e8d1d542c2a1d5a2c3389ed0ecb0bc2c13814185115797af0edd`.
  Resolved dynamically (no `--prereq` is hard-coded). `b73b56384` (first parent,
  16 commits behind) was also present but farther; the closer `c2a076e9`
  (distance 1) was not in the bare repo at check time — it arrives with this
  bundle fetch, because the bundle carries every commit reachable from
  `f4a9d120` and not from `1d0253526`.
- Uploaded to `~/vanthor/repos/w819-f4a9d120fa88.bundle`, fetched into the
  existing bare repo as
  `refs/vanthor-ci/f4a9d120fa88f0dd064628bcae756ddde7949f94`.
- Created a new detached worktree
  `/Users/shall/vanthor/work/vanthor-f4a9d120fa88f0dd064628bcae756ddde7949f94`;
  **no existing worktree was disturbed** (the w819/w828 historical worktrees
  and the device-b branch worktrees remain).
- Verified, then re-verified after the test run: `git rev-parse HEAD` =
  `f4a9d120…`, `git rev-parse HEAD^{tree}` = `9cb54f50…`, `SOURCE_COMMIT` =
  commit, nine suite file sha256 equal the local git blobs, `git ls-tree HEAD --
  <9 files>` equals local output, `git status --porcelain` is only
  `?? SOURCE_COMMIT`.
- Manifest digest `sha256:e39ed502b40e39a640633dd255a6cce60212a36b4c7df1d6f28f439c1006c5ae`.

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
  packages/shall-product/test/localModelWorkerBroker.test.js
```

| Field | Value |
|---|---|
| jobId | `w843-distributed-ci-f4a9d120-r241` |
| attempt | 1 (2 lines in `attempts.ndjson`: started + finished; pid 81547) |
| status / exit / timedOut | completed / 0 / false |
| **tests / pass / fail / cancelled / skipped / todo** | **603 / 603 / 0 / 0 / 0 / 0** |
| TAP `duration_ms` | 360.445377 |
| runner `durationMs` (spawn → result) | 473.806 |
| startedAt → finishedAt (UTC) | 2026-12-26T05:01:04.376Z → 2026-12-26T05:01:04.851Z |
| stdout sha256 / bytes | `279becc5008299a6ca3dfb5ff2d7e3f0716de6953fd7be6f99a5e4cd42eea960` / 126,924 |
| stderr | empty (0 bytes; sha256 `e3b0c442…`) |
| combined log sha256 (`logDigest`) | `f2c3e09819c4cac3be7d70c5e8751c83d32f5cebecf75639bc195432bd7eb727` |
| SOURCE_COMMIT observed / matches | `f4a9d120…` / true |
| device facts from the result | hostname Mohameds-MBP, arch x64, macOS 26.5.2, node v24.15.0 |

`raw/combined.log` is byte-identical to `stdout.tap` + `"\n"` + `stderr.txt`
(126,925 bytes; recreated from those two files only if absent, per w678/w828).

The controller re-parses `stdout.tap` independently, asserts the re-parsed
summary equals `result.summary`, asserts stdout/stderr/combined SHA-256 equal
`result.logDigests`, and asserts `result.sourceCommitObserved === commit` and
`sourceCommitMatches === true`.

Per-file test counts in the local baseline (same 9 files, 603 total) were:
worktreeOwnershipPlanner 85, mergeTrainMissionView 31,
contextCompressionPlanner 52, ciCachePolicy 106, changeImpactPlanner 50,
ciWorkloadPlacement 61, localModelConcurrencyPolicy 69, budgetForecast 72,
localModelWorkerBroker 77 → **603**.

## Evidence checks (3/3 pass)

| id | category | status | basis |
|---|---|---|---|
| `distributed-ci-expanded-pure-suite-r241-unit` | test | pass | Device B `node --test --test-reporter=tap` on 9 files: tests 603, pass 603, fail 0, skipped 0, cancelled 0, duration_ms 360.445377, runner durationMs 473.806, exit 0, timedOut false |
| `source-commit-bound` | security | pass | worktree HEAD/tree equal local git; SOURCE_COMMIT matches; 9 file sha256 equal local git blobs; ls-tree equal; status only `?? SOURCE_COMMIT`; manifest digest `sha256:e39ed502…` |
| `native-architecture-confirmed` | architecture | pass | Device B probe: hostname Mohameds-MBP, os.arch x64, macOS 26.5.2, node v24.15.0, git 2.50.1; runner device.arch x64 |

The evidence record's `outcomes` are `{pass: 3, fail: 0, skip: 0}` — these are
the three mandatory check records, not the 603 test cases (the test check
carries the 603/603 count in its message and `raw/result.json`/`raw/stdout.tap`).

## Evidence fields (summary)

- Commit/tree/base: `f4a9d120…` / `9cb54f50…` / `b73b56384…`; branch
  `swarm/device-b-distributed-ci-r241`; repoId
  `sha256:84b3d7ef8198fc0d71c33d492916ac58f60c289a401942dee8dd3acb48e04ae0`.
- Architecture x86_64; deviceId `vanthor-intel-worker`; OS
  `macOS 26.5.2 (Darwin x86_64; host Mohameds-MBP)`; runtime `node v24.15.0`;
  toolchain `git 2.50.1`.
- evidenceId `ev-f4a9d120-x86_64-vanthor-intel-worker-distributed-ci-expanded-pure-suite-r241`,
  candidateId `cand-w819-distributed-ci-expanded-pure-suite-r241-f4a9d120`,
  `startedAt` / `endedAt`: `2026-12-26T05:01:04.376Z` /
  `2026-12-26T05:01:04.851Z`; outcomes `{pass:3, fail:0, skip:0}`;
  `logDigest` `sha256:f2c3e098…`.
- `artifactHashes` has 33 entries: 24 pre-seal file artifacts in this dir
  (baseline, bindings, placement, raw, source, telemetry, suite spec) plus nine
  `suite/<file>` sha256 values.
- `policyId: w819-distributed-ci-runner-evidence-v1`, `policyVersion: 1`.
  This is an evidence label only; **no merge-gate policy, review, ownership or
  authorization was evaluated and no merge is claimed**.

## Idempotent rerun (same jobId, zero duplicate executions)

A second invocation of the same `--job-id`, commit and named suite was run with
the same arguments but a throwaway `--evidence-dir /tmp/w843-idem-evidence`, so
the sealed canonical record above was not overwritten. Result
(`verification/idempotent-rerun.json`):

- `driver: {starts: 0, adoptedExisting: true}` (first run: starts 1, adoptedExisting false).
- The w786 `status` returned the existing completed result; no `start` was issued
  and no duplicate test process ran. Remote `attempts.ndjson` stayed at 2 lines
  (one started + one finished, attempt 1, pid 81547); result timestamps are
  identical (`startedAt`/`finishedAt`/`durationMs`/`attempt`); raw logs and
  request/marker/attempts are byte-identical to the canonical run.
- The source worktree was reused (`reused: true`, no new bundle, no new worktree).
- The rerun rebuilt valid evidence in the throwaway dir with digest
  `sha256:008a836143bfb0698dfb1712b5d72401696fa820cc1c6ec14ac99f9bd6c9953d`.
  That digest differs from the canonical record because controller-side local
  baseline + telemetry were re-measured on the rerun; the adopted remote result
  is identical. The canonical sealed evidence digest did not change.

## Reproduce / verify

```bash
# re-validate the sealed evidence record (no network)
node --input-type=module -e '
  import { validateLocalCIEvidence } from "./packages/shall-product/src/localCIEvidenceGate.js";
  import fs from "node:fs";
  const e = JSON.parse(fs.readFileSync("reports/evidence/device-b-distributed-ci-r241/evidence-x86_64.json","utf8"));
  console.log(validateLocalCIEvidence(e), e.digest);'

# SHA256SUMS check
(cd reports/evidence/device-b-distributed-ci-r241 && shasum -a 256 -c SHA256SUMS.txt)

# rerun the same job (adopts the completed remote result by jobId; use a throwaway
# evidence dir to keep this sealed canonical record untouched)
node scripts/local/distributed-ci-runner.mjs \
  --job-id w843-distributed-ci-f4a9d120-r241 \
  --commit f4a9d120fa88f0dd064628bcae756ddde7949f94 \
  --suite device-b-expanded-pure-suite-r241 \
  --evidence-dir /tmp/w843-idem-evidence
```

Reproducing will regenerate controller-side baseline/telemetry files and
therefore a different evidence digest; `evidence-x86_64.json` here is the
sealed record of the first real run (2026-12-26T05:01:04Z UTC).

## Honest limits

- Only the nine selected pure test files ran; no L4/full suite, no install, no
  cloud, no credentials, no Kiorly. `node_modules` is not needed for these pure
  modules (confirmed locally: 603/603 in 97.30225 ms TAP duration).
- Device A Kiorly state is unobservable here → conservatively busy. Device A
  thermal and CI state are unknown → planner fail-closed. Device B thermal is a
  derived signal from measured pmset CPU limits (not a fabricated Apple enum).
- The local baseline is only an estimate source; the CI result is Device B only.
- `baseSha` is the commit's first parent; the record is not a merge authorization.
