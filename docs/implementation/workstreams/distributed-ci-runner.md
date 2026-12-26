# W819 — distributed CI runner: real Device B job from the current commit

**Status:** BUILT · VERIFIED_TEST — real planned placement from measured telemetry,
real x86_64 Device B git worktree at the exact commit, real `node --test` run on
Device B, valid commit-bound `shall.localCI.evidence.v1` record.
**Tree:** `tree-5b69afa374319480` · **Branch:** `swarm/distributed-ci-runner-real-job` ·
**Base/HEAD commit:** `b467ecc05a4fc34d23835e6bbee9db89a77a645a` (tree
`b7c96a4749a316aca1f64c7c91660e524a3680f6`) · **Worker:** `w819-distributed-ci-runner` ·
**Date:** 2026-12-26.
**Mode:** local-only, zero spend — no cloud/accounts/credentials/Keychain, no
downloads/installs, no sudo/Kiorly, no push/PR; remote writes only under
`~/vanthor/work`, `~/vanthor/evidence`, `~/vanthor/repos` over the existing
`vanthor-intel-worker` SSH alias with `BatchMode=yes` and strict host-key checking.

**New files only (no app.js / lifecycleIntegration / other workers' files touched):**

- `scripts/local/distributed-ci-runner.mjs` — the controller + pure helpers + parsers.
- `packages/shall-product/test/distributedCIRunner.test.js` — 13 pure/replay tests.
- `docs/implementation/workstreams/distributed-ci-runner.md` — this document.
- `reports/evidence/distributed-ci-real-r235/**` — coordinator evidence bundle.

---

## 1. What became real

Before this change the placement planner (`packages/shall-product/src/ciWorkloadPlacement.js`)
and the w786 remote worker job runner existed separately; this runner makes a
**real CI job** flow from the real commit to the real x86_64 Device B and back
into a w781 `shall.localCI.evidence.v1` record:

```
local git HEAD b467ecc0 (tree b7c96a47…)
  │  git archive is NOT used; an incremental git bundle carries the exact commit
  ▼
SSH vanthor-intel-worker  (BatchMode=yes, StrictHostKeyChecking=yes, no agent forwarding)
  │  probe: real os/CPU/load/vm_stat/pmset/memory_pressure/disk + CI markers
  ▼
planCIWorkloadPlacement({now, workloads:[…], devices:[device-a-m5, device-b-intel], state})
  │  → placed device-b-intel (reasonCode "placed")
  ▼
~/vanthor/repos/vanthor.git fetch bundle: refs/vanthor-ci/<full sha>
  │  → git worktree add --detach ~/vanthor/work/vanthor-<full sha> refs/vanthor-ci/<sha>
  │  → write SOURCE_COMMIT; verify HEAD/tree/ls-tree/file sha256 against local git
  ▼
existing ~/vanthor/worker/vanthor-remote-job-runner.mjs (sha256 94ede4b2…, unchanged)
  │  node --test --test-reporter=tap <4 pure files>; detached, idempotent per jobId
  ▼
status polling (jobId + remote marker) → fetch result.json/stdout.tap/stderr.txt
  │  re-parse TAP, compare counts + log digests, re-verify source integrity
  ▼
createLocalCIEvidence → validateLocalCIEvidence → evidence-x86_64.json
```

The runner does not call any LLM, does not install anything, does not use the
network other than this SSH alias, and never merges.

## 2. Placement from measured telemetry (not invented)

The runner collects real telemetry on both devices into
`telemetry/telemetry-a.json` / `telemetry/telemetry-b.json`; the derived facts and
the exact planner input are saved as `telemetry/derived-facts.json` and
`placement/placement-input.json`, the planner output as `placement/plan.json`.

| Measurement (run time) | Device A `device-a-m5` | Device B `device-b-intel` |
|---|---|---|
| arch / OS | arm64, macOS 27.0.1, 18 cores | x86_64, macOS 26.5.2, 12 cores |
| 1-min load average / per core | 5.5835 / 0.3102 | 1.8647 / 0.1554 |
| available memory (vm_stat free+inactive+speculative) | 25,559,695,360 B | 6,086,291,456 B |
| free disk | 171,893,653,504 B | 296,404,807,680 B |
| thermal (from `pmset -g therm` CPU limits) | **null — no CPU power record** (unknown) | nominal (CPU_Speed_Limit 100, CPU_Scheduler_Limit 100) |
| power (`pmset -g batt`) | AC, 100% | AC, 100% |
| memory pressure (`memory_pressure -Q`) | nominal (74% free) | nominal (70% free) |
| CI state | **unknown** (no probe on A → ci.running/pending null) | running 0, pending 0 (2 completed w786 markers, controller state 2 completed jobs) |
| Kiorly | **unknown → conservatively active + foreground** | not shared (Vanthor-dedicated) |

The only pending/running CI jobs visible to the w786 state store are the two
completed w786 jobs; no live worker marker exists. That is real measured CI
occupancy, not an assumption.

Planner result (`placement/decision.json`):

```text
decision: placed
deviceId: device-b-intel
reasonCode: placed
explanation: Placed on device-b-intel (x86_64, vanthor-dedicated, preferred): all eligibility and capacity checks passed.
```

Device A's evaluated blockers (all real consequences of its measured/unknown
telemetry, not a hard-coded device exclusion):

```text
defer_unknown_telemetry   thermal state is missing or unrecognised
defer_unknown_telemetry   ci.running is missing or not a non-negative integer
defer_unknown_telemetry   ci.pending is missing or not a non-negative integer
defer_architecture_mismatch  requires x86_64 but device architecture is arm64
defer_kiorly_priority     Kiorly is active; Kiorly is foreground
defer_ci_capacity         no CI slot available (running/pending unknown)
```

The workload is explicitly an x86_64 macOS unit job (`requiredArchitectures:
['x86_64']`, `os: ['macos']`, node `>=24`, git `>=2.40`, `kind: 'unit'`), matching
the real w786/w814 x86_64 evidence convention for this pure JS suite. Estimates
(estimateClass `estimated`) come from a local baseline of the same suite at the
same commit: local `node --test` 269/269 pass, TAP duration 66.910917 ms,
max RSS 70,647,808 B → cpuSec 1, memory 141,295,616 B, disk 268,590,460 B
(tracked snapshot bytes). The local baseline is only an estimate source; it is
**not** the CI result.

## 3. Exact-commit source on Device B

`source/source-sync.json` records all of this; `source/post-run-verify.json` is a
second verification after the test run.

- Incremental git bundle created at local `HEAD` with prerequisite
  `b294191a4555944f57e6d35d3b4af67ae066b571` (resolved dynamically: the nearest
  local ancestor already present in the remote bare repo; distance 14 commits).
  `565,987` bytes, sha256 `3cefc121393dc9c3e0bbecd119f8d38a67b6b5ac895ad3b7dc04e7ea349b7c27`.
  (No `--prereq` is hard-coded; if none is found the runner falls back to a full
  bundle in the same evidence directory, bounded to one retry.)
- Uploaded to `~/vanthor/repos/w819-b467ecc05a4f.bundle` (sha verified before/
  after; remote temp path only inside `~/vanthor/repos`).
- Fetched into the existing bare repo
  `~/vanthor/repos/vanthor.git` as `refs/vanthor-ci/b467ecc05a4fc34d23835e6bbee9db89a77a645a`.
- Created detached worktree:
  `/Users/shall/vanthor/work/vanthor-b467ecc05a4fc34d23835e6bbee9db89a77a645a`
  (git worktree registered against the bare repo; no other worktree touched).
- `SOURCE_COMMIT` (untracked, only untracked file) contains the full commit SHA.
- Verified, then re-verified after the test run:
  `git rev-parse HEAD` = `b467ecc0…`, `git rev-parse HEAD^{tree}` = `b7c96a47…`,
  `git ls-tree HEAD -- <4 files>` equals the local git output byte-for-byte, all
  four file sha256 match the local git blobs, `git status --porcelain` is only
  `?? SOURCE_COMMIT`.
- No node_modules, keys or untracked files were copied (the worktree is a git
  checkout of tracked content only).

Manifest digest `sha256:58e4773e4baca9106448500926b496c619077f278c975cad08d4637f444df466`
binds commit/tree/worktree/ref/file hashes.

## 4. Real CI execution (Device B, x86_64)

The existing w786 runner was not modified or re-uploaded: its installed sha256
`94ede4b287c67b187033a296b3901e85dd5a670c068005647b06b25e3778845f` equals the
local `scripts/local/vanthor-remote-job-runner.mjs` hash (see
`source/runner-check.json`). For safety, if the installed runner were missing or
different, the script copies the w786 runner (digest-addressed) only under
`~/vanthor/work/runner/`, never outside the allowed roots.

Exact command executed by the w786 job runner on Device B (cwd = the worktree):

```
/usr/local/bin/node --test --test-reporter=tap \
  packages/shall-product/test/ciCachePolicy.test.js \
  packages/shall-product/test/changeImpactPlanner.test.js \
  packages/shall-product/test/contextCompressionPlanner.test.js \
  packages/shall-product/test/ciWorkloadPlacement.test.js
```

`raw/result.json` (from the remote runner) + `raw/stdout.tap` + `raw/stderr.txt`:

| Field | Value |
|---|---|
| jobId | `w819-distributed-ci-b467ecc0-r235` |
| attempt | 1 (2 lines in `attempts.ndjson`: started, finished) |
| status / exit / timedOut | completed / 0 / false |
| **tests / pass / fail / cancelled / skipped / todo** | **269 / 269 / 0 / 0 / 0 / 0** |
| TAP `duration_ms` | 244.931353 |
| runner `durationMs` (spawn → result) | 350.651 |
| startedAt → finishedAt (UTC) | 2026-12-26T00:49:30.717Z → 2026-12-26T00:49:31.068Z |
| stdout sha256 | `55d6568a0f0012aeef555b6e2da375080738819118db7f9d6980f371d4c5bb0c` |
| stderr | empty (`e3b0c442…`, 0 bytes) |
| combined log sha256 (`logDigest`) | `92f5d5bc7cb4d164354d420ea88cba7f195e8a8bd71dc083f5c02a4368755bcc` |
| SOURCE_COMMIT observed / matches | `b467ecc0…` / true |
| device facts from the result | hostname Mohameds-MBP, arch x64, macOS 26.5.2, node v24.15.0 |

The controller re-parses `stdout.tap` independently, asserts the re-parsed summary
equals `result.summary`, asserts the stdout/stderr/combined SHA-256 values equal
`result.logDigests`, and asserts `result.sourceCommitObserved === commit` and
`sourceCommitMatches === true`. A test failure would still produce valid evidence
with a `fail` test check and non-zero fail outcome; no check is ever fabricated.

## 5. Commit-bound evidence record

`evidence-x86_64.json` is the frozen `shall.localCI.evidence.v1` record built by
`createLocalCIEvidence` and checked by `validateLocalCIEvidence`:

| Field | Value |
|---|---|
| evidenceId | `ev-b467ecc0-x86_64-vanthor-intel-worker-distributed-ci-pure-suite` |
| repoId | `sha256:84b3d7ef8198fc0d71c33d492916ac58f60c289a401942dee8dd3acb48e04ae0` |
| commitSha / treeHash / baseSha | `b467ecc0…` / `b7c96a47…` / `45f42ad8…` (first parent) |
| branch | `swarm/distributed-ci-runner-real-job` |
| deviceId / architecture / os | `vanthor-intel-worker` / `x86_64` / `macOS 26.5.2 (Darwin x86_64; host Mohameds-MBP)` |
| suiteId | `distributed-ci-pure-suite` |
| runtimeVersions / toolchainVersions | `{node: "v24.15.0"}` / `{git: "2.50.1"}` |
| lockfileHashes | `package-lock.json` sha256 `9d1ea498…` |
| configHashes | `package.json`, `packages/shall-product/package.json`, `apps/local-runtime/package.json`, `packages/shall-policy/package.json` (sha256 from git blobs) |
| outcomes | `{pass: 3, fail: 0, skip: 0}` |
| checks | `distributed-ci-pure-suite-unit` (test, pass), `source-commit-bound` (security, pass), `native-architecture-confirmed` (architecture, pass) |
| logDigest | `sha256:92f5d5bc…` |
| artifactHashes | hash of every saved artifact before the record (raw logs/result, placement, telemetry, source, baseline) plus the four `suite/…` git blob hashes |
| **digest** | **`sha256:1c9de64c9d76ba4896f6800726287c917312dcd59774a861e0ce2c1ac221bd8b`** |

`evidence-validation.json` → `{valid: true, code: "evidence/valid", digest: sha256:1c9de64c…}`.
No merge-gate policy/review/authorization evaluation is performed or claimed.

## 6. Resume / idempotency check

A second invocation of the same command with the same `--job-id` and commit was
run against a throwaway evidence dir (`/tmp/w819-idem-evidence`, not committed):
the w786 job runner's `status` returned the existing completed result, the
controller made **0 start calls** (`driver: {starts: 0, adoptedExisting: true}`)
and rebuilt evidence from the same result (same startedAt/finishedAt). No
duplicate remote test process ran. If a marker is `running` with a live PID the
driver only polls; a dead/incomplete marker triggers a bounded retry
(`attempt+1`, max 3 starts by default). SSH transport errors during polling are
retried until the deadline without issuing a start. The rerun summary is saved
as `verification/idempotent-rerun.json` (not part of the sealed evidence's
`artifactHashes`, which were frozen at first completion).

## 7. Tests

New test file: 13 tests, all pass with `node --test` (no clock/fetch/SSH):

```
node --test packages/shall-product/test/distributedCIRunner.test.js
ℹ tests 13  ℹ pass 13  ℹ fail 0
```

They cover: measured-output parsers (`pmset`, memory pressure, `vm_stat`, TAP),
worktree/shasum parsing, fingerprint determinism, planner placement from the
recorded telemetry (A blockers + B placed), fail-closed unknown Device B thermal,
evidence validation/digest + commit/tree binding, byte-identical replay of the
committed placement input → plan, raw result/TAP count agreement, SHA256SUMS
verification, failed-test evidence honesty, and null-preserving telemetry
derivation.

The four pre-existing pure suites also ran at this commit on Device B:
269 tests, 269 pass, 0 fail (see above).

## 8. Reproduce

```bash
node scripts/local/distributed-ci-runner.mjs \
  --job-id w819-distributed-ci-b467ecc0-r235 \
  --commit b467ecc05a4fc34d23835e6bbee9db89a77a645a \
  --evidence-dir reports/evidence/distributed-ci-real-r235
# add --plan-only to stop after telemetry + placement (no remote writes)
```

Exit codes: 0 valid evidence + passing tests; 4 placement deferred or tests
failed (evidence still written for an executed job); 2 usage; 6 error/transport.
A failure writes `run-failure.json` in the evidence dir with the stage.

## 9. Limits / honesty

- Only the four selected pure test files run; no L4/full suite, no install, no
  cloud, no credentials, no Kiorly.
- No merge decision: this is commit-bound evidence, not `evaluateLocalCIMergeGate`;
  reviews/ownership/authorization are intentionally out of scope.
- Device A Kiorly state is not observable by this runner → conservatively treated
  as active+foreground (documented in `placement-input.json` notes). Device A
  thermal is unknown (no `pmset` CPU record) and CI state is unprobed → planner
  fails closed. Device B telemetry is all measured at probe time.
- Thermal on B is **derived** from the measured pmset CPU speed/scheduler limits
  (both 100, no warning recorded); it is not a fabricated Apple thermal enum.
  `pmset` said it had no thermal warning level recorded.
- `baseSha` is the commit's first parent; `branch` is the local worktree branch,
  not a target branch used by a merge gate.
- The local baseline is only an estimator for the planner's estimated fields; the
  recorded CI result is the Device B run only.
