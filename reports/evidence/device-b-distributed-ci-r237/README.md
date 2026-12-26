# Device B distributed CI — w828 / r237 (expanded pure suite)

**Verdict:** BUILT · VERIFIED_TEST — a real x86_64 Device B CI job ran at the
exact commit `e3d06c62` and produced a valid commit-bound
`shall.localCI.evidence.v1` record. **CI execution evidence only — this is not
a merge-gate policy/review decision or merge authorization.**

| | |
|---|---|
| Task / tree | `DEVICE-B-DISTRIBUTED-CI-FINAL-COMMIT` / `tree-5b69afa374319480` |
| Commit | `e3d06c629471899d19cf2804aa5cd6487b01ecf5` |
| Tree | `4fddf5ba3615887526c20c24a9093817c01a3a2d` |
| Base (first parent) | `32c6857b7e3b342b106419e45817f7c93143dcb2` |
| Branch | `swarm/device-b-distributed-ci-final-commit` |
| Job id | `w828-distributed-ci-e3d06c62-r237` |
| Suite | `distributed-ci-expanded-pure-suite` ← named suite spec `device-b-expanded-pure-suite` (6 pure test files) |
| Device | `vanthor-intel-worker` → hostname `Mohameds-MBP`, x86_64, macOS 26.5.2, Node v24.15.0, git 2.50.1 |
| Placement | **placed → device-b-intel** (`reasonCode: placed`) from measured A/B telemetry |
| Remote result | **385 tests, 385 pass, 0 fail, 0 skipped, 0 cancelled, 0 todo**, TAP duration 274.66878 ms, runner 383.867 ms, exit 0, timedOut false |
| Evidence digest | **`sha256:dfa1f5575436cc3ada4107ecc3dd20ed9f409bab2d7cbddea1489cb7f9aadb04`** |
| Validation | `{valid: true, code: "evidence/valid"}` |
| Log digest | `sha256:cf2e5f552fc5e14dc0fd63221abc7f9bb88d2ac585309e881a08e8b97edb33c7` |

## The run in one paragraph

The controller measured Device A and Device B telemetry into
`placement/placement-input.json` and called `planCIWorkloadPlacement` → placed
on `device-b-intel`. It created an incremental git bundle (prerequisite
`1db46c9113133fe33e8fa5cf1c3b6bea33a0a235`, 13 commits behind HEAD, 574,407
bytes), fetched it into `~/vanthor/repos/vanthor.git` as
`refs/vanthor-ci/e3d06c62…`, created the detached worktree
`/Users/shall/vanthor/work/vanthor-e3d06c629471899d19cf2804aa5cd6487b01ecf5`
at the exact commit/tree, wrote `SOURCE_COMMIT`, and launched the existing w786
runner (`~/vanthor/worker/vanthor-remote-job-runner.mjs`, sha256
`94ede4b2…` unchanged). The runner executed `/usr/local/bin/node --test
--test-reporter=tap` on the six files in that worktree. The controller re-parsed
TAP and verified counts, timestamps, log digests, host facts and source
integrity, then sealed the evidence record.

## Files in this bundle

| Path | What it is |
|---|---|
| `evidence-x86_64.json` | The sealed `shall.localCI.evidence.v1` record (digest above). |
| `evidence-validation.json` | `validateLocalCIEvidence(record)` result (`valid:true`, digest). |
| `run-summary.json` | Orchestration summary: named suite, placement, remote facts, result, evidence fields, limits. |
| `suite-spec.json` | Copy of the selected named suite spec (`device-b-expanded-pure-suite`); sha256 `sha256:fcba167147d415d2666494903595e33e6ddfc57c8d0ea6586f6bc9f93c752ab3`. |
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
| `source/e3d06c629471-incremental.bundle` | The exact incremental bundle uploaded to `~/vanthor/repos/w819-e3d06c629471.bundle`. |
| `raw/result.json`, `raw/stdout.tap`, `raw/stderr.txt`, `raw/combined.log` | Actual Device B runner result + TAP/log bytes. |
| `raw/request.json`, `raw/marker.json`, `raw/attempts.ndjson` | w786 job protocol documents from Device B (attempt 1, one started + one finished). |
| `raw/job-events.json` | Controller-side start/poll/terminal events (first run: 1 start). |
| `baseline/*` | Local estimates baseline only (NOT the CI result): 385/385, max RSS 71,139,328 B. |
| `verification/idempotent-rerun.json` | Rerun of the same jobId adopted the completed result with 0 new starts (throwaway dir, not sealed). |
| `SHA256SUMS.txt` | sha256 of every file in this directory except itself. |
| `README.md` | This file. |

`README.md` and `verification/idempotent-rerun.json` were added after the
evidence record was sealed: they are covered by `SHA256SUMS.txt` but are **not**
in the frozen `evidence-x86_64.json` `artifactHashes` (30 entries: 24 pre-seal
file artifacts including `suite-spec.json`, plus the six `suite/…` file hashes).

## Placement evidence (why Device B)

- `device-b-intel`: **eligible** — all checks passed. Measured: x86_64, 12 cores,
  load1 2.1631 (0.1803/core), 6,072,778,752 B available memory, 295,672,152,064 B
  free disk, thermal nominal derived from `pmset -g therm` CPU_Speed_Limit 100 +
  CPU_Scheduler_Limit 100, AC 100%, memory pressure nominal, CI running 0 /
  pending 0 (3 completed w786/w819 marker records at run time).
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
  `w819-ci:5257b8ce22dcac55f68eb5c1f0db1f5bbd2aba3403268c276cbda8656d157d5e`.

## Exact commit on Device B

- Bundle: **incremental**, prerequisite `1db46c9113133fe33e8fa5cf1c3b6bea33a0a235`
  (nearest local ancestor already in the remote bare repo; 13 commits behind
  HEAD), 574,407 bytes, sha256
  `7bda77663dd935979934fa4bbc185bc49855fb6a8342a8c6cf3b2e8616bd2f9b`.
  (`32c6857b…` was also present, 14 commits behind; the resolver picked the
  closest available prerequisite. No `--prereq` is hard-coded.)
- Uploaded to `~/vanthor/repos/w819-e3d06c629471.bundle`, fetched into the
  existing bare repo as `refs/vanthor-ci/e3d06c629471899d19cf2804aa5cd6487b01ecf5`.
- Created a new detached worktree
  `/Users/shall/vanthor/work/vanthor-e3d06c629471899d19cf2804aa5cd6487b01ecf5`;
  **no existing worktree was disturbed** (the w819 worktree at b467ecc0 and the
  six device-b branch worktrees remain).
- Verified, then re-verified after the test run: `git rev-parse HEAD` =
  `e3d06c62…`, `git rev-parse HEAD^{tree}` = `4fddf5ba…`, `SOURCE_COMMIT` =
  commit, six suite file sha256 equal the local git blobs, `git ls-tree HEAD --
  <6 files>` equals local output, `git status --porcelain` is only
  `?? SOURCE_COMMIT`.
- Manifest digest `sha256:8a5d13853b07270d860f9a4448b0dfe168e48da9ffbda67ad978125699538f86`.

## Real CI execution (Device B, x86_64)

Exact command executed by the existing w786 runner on Device B (cwd = worktree):

```
/usr/local/bin/node --test --test-reporter=tap \
  packages/shall-product/test/worktreeOwnershipPlanner.test.js \
  packages/shall-product/test/mergeTrainMissionView.test.js \
  packages/shall-product/test/contextCompressionPlanner.test.js \
  packages/shall-product/test/ciCachePolicy.test.js \
  packages/shall-product/test/changeImpactPlanner.test.js \
  packages/shall-product/test/ciWorkloadPlacement.test.js
```

| Field | Value |
|---|---|
| jobId | `w828-distributed-ci-e3d06c62-r237` |
| attempt | 1 (2 lines in `attempts.ndjson`: started + finished) |
| status / exit / timedOut | completed / 0 / false |
| **tests / pass / fail / cancelled / skipped / todo** | **385 / 385 / 0 / 0 / 0 / 0** |
| TAP `duration_ms` | 274.66878 |
| runner `durationMs` (spawn → result) | 383.867 |
| startedAt → finishedAt (UTC) | 2026-12-26T02:06:02.189Z → 2026-12-26T02:06:02.573Z |
| stdout sha256 | `a01f59d6003a732ff4e0be97bf30dda057bb3de74a014530617d56da0a519d38` |
| stderr | empty (0 bytes; sha256 `e3b0c442…`) |
| combined log sha256 (`logDigest`) | `cf2e5f552fc5e14dc0fd63221abc7f9bb88d2ac585309e881a08e8b97edb33c7` |
| SOURCE_COMMIT observed / matches | `e3d06c62…` / true |
| device facts from the result | hostname Mohameds-MBP, arch x64, macOS 26.5.2, node v24.15.0 |

The controller re-parses `stdout.tap` independently, asserts the re-parsed
summary equals `result.summary`, asserts stdout/stderr/combined SHA-256 equal
`result.logDigests`, and asserts `result.sourceCommitObserved === commit` and
`sourceCommitMatches === true`.

## Evidence checks (3/3 pass)

| id | category | status | basis |
|---|---|---|---|
| `distributed-ci-expanded-pure-suite-unit` | test | pass | Device B `node --test --test-reporter=tap` on 6 files: tests 385, pass 385, fail 0, skipped 0, cancelled 0, duration_ms 274.66878, runner durationMs 383.867, exit 0, timedOut false |
| `source-commit-bound` | security | pass | worktree HEAD/tree equal local git; SOURCE_COMMIT matches; 6 file sha256 equal local git blobs; ls-tree equal; status only `?? SOURCE_COMMIT`; manifest digest `sha256:8a5d1385…` |
| `native-architecture-confirmed` | architecture | pass | Device B probe: hostname Mohameds-MBP, os.arch x64, macOS 26.5.2, node v24.15.0, git 2.50.1; runner device.arch x64 |

The evidence record's `outcomes` are `{pass: 3, fail: 0, skip: 0}` — these are
the three mandatory check records, not the 385 test cases (the test check
carries the 385/385 count in its message and `raw/result.json`/`raw/stdout.tap`).

## Evidence fields (summary)

- Commit/tree/base: `e3d06c62…` / `4fddf5ba…` / `32c6857b…`; branch
  `swarm/device-b-distributed-ci-final-commit`; repoId
  `sha256:84b3d7ef8198fc0d71c33d492916ac58f60c289a401942dee8dd3acb48e04ae0`.
- Architecture x86_64; deviceId `vanthor-intel-worker`; OS
  `macOS 26.5.2 (Darwin x86_64; host Mohameds-MBP)`; runtime `node v24.15.0`;
  toolchain `git 2.50.1`.
- `startedAt` / `endedAt`: `2026-12-26T02:06:02.189Z` /
  `2026-12-26T02:06:02.573Z`; outcomes `{pass:3, fail:0, skip:0}`;
  `logDigest` `sha256:cf2e5f55…`.
- `artifactHashes` has 30 entries: 24 pre-seal file artifacts in this dir
  (baseline, bindings, placement, raw, source, telemetry, suite spec) plus six
  `suite/<file>` sha256 values.
- `policyId: w819-distributed-ci-runner-evidence-v1`, `policyVersion: 1`.
  This is an evidence label only; **no merge-gate policy, review, ownership or
  authorization was evaluated and no merge is claimed**.

## Idempotent rerun (same jobId, zero duplicate executions)

A second invocation of the same `--job-id`, commit and named suite was run with
the same arguments but a throwaway `--evidence-dir /tmp/w828-idem-evidence`, so
the sealed canonical record above was not overwritten. Result
(`verification/idempotent-rerun.json`):

- `driver: {starts: 0, adoptedExisting: true}` (first run: starts 1, adoptedExisting false).
- The w786 `status` returned the existing completed result; no `start` was issued
  and no duplicate test process ran. Remote `attempts.ndjson` stayed at 2 lines
  (one started + one finished, attempt 1, pid 74210); result timestamps are
  identical (`startedAt`/`finishedAt`/`durationMs`/`attempt`); raw logs and
  request/marker/attempts are byte-identical to the canonical run.
- The source worktree was reused (`reused: true`, no new bundle, no new worktree).
- The rerun rebuilt valid evidence in the throwaway dir with digest
  `sha256:3418ca8445b5f5e46cc49393e76d3ca087b59012e698a07a0784fa745f3c85e4`.
  That digest differs from the canonical record because controller-side local
  baseline + telemetry were re-measured on the rerun; the adopted remote result
  is identical. The canonical sealed evidence digest did not change.

## Reproduce / verify

```bash
# re-validate the sealed evidence record (no network)
node --input-type=module -e '
  import { validateLocalCIEvidence } from "./packages/shall-product/src/localCIEvidenceGate.js";
  import fs from "node:fs";
  const e = JSON.parse(fs.readFileSync("reports/evidence/device-b-distributed-ci-r237/evidence-x86_64.json","utf8"));
  console.log(validateLocalCIEvidence(e), e.digest);'

# SHA256SUMS check
(cd reports/evidence/device-b-distributed-ci-r237 && shasum -a 256 -c SHA256SUMS.txt)

# rerun the same job (adopts the completed remote result by jobId; use a throwaway
# evidence dir to keep this sealed canonical record untouched)
node scripts/local/distributed-ci-runner.mjs \
  --job-id w828-distributed-ci-e3d06c62-r237 \
  --commit e3d06c629471899d19cf2804aa5cd6487b01ecf5 \
  --suite device-b-expanded-pure-suite \
  --evidence-dir /tmp/w828-idem-evidence
```

Reproducing will regenerate controller-side baseline/telemetry files and
therefore a different evidence digest; `evidence-x86_64.json` here is the
sealed record of the first real run (2026-12-26T02:06:02Z UTC).

## Honest limits

- Only the six selected pure test files ran; no L4/full suite, no install, no
  cloud, no credentials, no Kiorly. `node_modules` is not needed for these pure
  modules (confirmed locally: 385/385 in 79.48775 ms TAP duration).
- Device A Kiorly state is unobservable here → conservatively busy. Device A
  thermal and CI state are unknown → planner fail-closed. Device B thermal is a
  derived signal from measured pmset CPU limits (not a fabricated Apple enum).
- The local baseline is only an estimate source; the CI result is Device B only.
- `baseSha` is the commit's first parent; the record is not a merge authorization.
