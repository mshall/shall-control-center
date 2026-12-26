# Distributed CI real run — w819 / r235

**Verdict:** BUILT · VERIFIED_TEST — a real x86_64 Device B CI job ran at the
exact commit and produced a valid commit-bound `shall.localCI.evidence.v1`
record.

| | |
|---|---|
| Task / tree | `DISTRIBUTED-CI-RUNNER` / `tree-5b69afa374319480` |
| Commit | `b467ecc05a4fc34d23835e6bbee9db89a77a645a` |
| Tree | `b7c96a4749a316aca1f64c7c91660e524a3680f6` |
| Base (first parent) | `45f42ad8ba80e03b0d4d9aa3fa47806c3870e4d9` |
| Branch | `swarm/distributed-ci-runner-real-job` |
| Job id | `w819-distributed-ci-b467ecc0-r235` |
| Suite | `distributed-ci-pure-suite` (4 pure test files) |
| Device | `vanthor-intel-worker` → hostname `Mohameds-MBP`, x86_64, macOS 26.5.2, Node v24.15.0, git 2.50.1 |
| Placement | **placed → device-b-intel** (`reasonCode: placed`) from measured A/B telemetry |
| Remote result | **269 tests, 269 pass, 0 fail, 0 skipped, 0 cancelled**, TAP duration 244.931353 ms, runner 350.651 ms, exit 0 |
| Evidence digest | **`sha256:1c9de64c9d76ba4896f6800726287c917312dcd59774a861e0ce2c1ac221bd8b`** |
| Validation | `{valid: true, code: "evidence/valid"}` |
| Log digest | `sha256:92f5d5bc7cb4d164354d420ea88cba7f195e8a8bd71dc083f5c02a4368755bcc` |

## The run in one paragraph

The controller measured Device A and Device B telemetry, built the exact pure
planner input and called `planCIWorkloadPlacement` → placed on `device-b-intel`.
It created an incremental git bundle (prerequisite
`b294191a4555944f57e6d35d3b4af67ae066b571`, 565,987 bytes), fetched it into
`~/vanthor/repos/vanthor.git` as `refs/vanthor-ci/b467ecc0…`, created the detached
worktree `/Users/shall/vanthor/work/vanthor-b467ecc05a4fc34d23835e6bbee9db89a77a645a`
at the exact commit/tree, wrote `SOURCE_COMMIT`, and launched the existing w786
runner (`~/vanthor/worker/vanthor-remote-job-runner.mjs`, sha256
`94ede4b2…` unchanged). The runner executed
`/usr/local/bin/node --test --test-reporter=tap` on the four files in that
worktree. The controller re-parsed TAP and verified counts, timestamps, log
digests, host facts and source integrity, then sealed the evidence record.

## Files in this bundle

| Path | What it is |
|---|---|
| `evidence-x86_64.json` | The sealed `shall.localCI.evidence.v1` record (digest above). |
| `evidence-validation.json` | `validateLocalCIEvidence(record)` result (`valid:true`, digest). |
| `run-summary.json` | Orchestration summary: placement decision, remote facts, result, evidence fields, limits. |
| `bindings.json` | Commit/tree/parents, repoId, config + lockfile + suite file sha256, local ls-tree. |
| `placement/placement-input.json` | Exact input fed to the pure planner (includes `now`, notes, derived telemetry). |
| `placement/plan.json` | Full `planCIWorkloadPlacement` report (deterministic; replays from the input). |
| `placement/decision.json` | The single decision: placed on `device-b-intel`, with considered-device blockers. |
| `telemetry/telemetry-a.json` | Device A (controller) measured host telemetry + raw tool outputs. |
| `telemetry/telemetry-b.json` | Device B measured host telemetry over SSH + raw tool outputs + CI marker scan. |
| `telemetry/derived-facts.json` | Parsed facts actually used by the planner + CI state resolution. |
| `telemetry/ci-state-b.json` | Resolved CI state (running 0, pending 0) and its sources. |
| `source/source-sync.json` | Bundle sha/size/prerequisite, ref, worktree, pre-run verification. |
| `source/post-run-verify.json` | Second integrity verification after the test run. |
| `source/runner-check.json` | Local vs installed w786 runner sha256; existing runner used unchanged. |
| `source/b467ecc05a4f-incremental.bundle` | The exact bundle uploaded to `~/vanthor/repos/w819-b467ecc05a4f.bundle`. |
| `raw/result.json`, `raw/stdout.tap`, `raw/stderr.txt`, `raw/combined.log` | Actual Device B runner result + TAP/log bytes. |
| `raw/request.json`, `raw/marker.json`, `raw/attempts.ndjson` | w786 job protocol documents from Device B (attempt 1, one started + one finished). |
| `raw/job-events.json` | Controller-side start/poll/terminal events. |
| `baseline/*` | Local estimates baseline only (NOT the CI result): 269/269, 66.910917 ms, max RSS 70,647,808 B. |
| `verification/idempotent-rerun.json` | Rerun of the same jobId adopted the completed result with 0 new starts (throwaway dir, not sealed). |
| `SHA256SUMS.txt` | sha256 of every file in this directory except itself. |
| `README.md` | This file. |

## Placement evidence (why Device B)

- `device-b-intel`: **eligible** — all checks passed. Measured: x86_64, 12 cores,
  load1 1.8647 (0.155/core), 6,086,291,456 B available memory, 296,404,807,680 B
  free disk, thermal nominal derived from `pmset -g therm` CPU_Speed_Limit 100 +
  CPU_Scheduler_Limit 100, AC 100%, memory pressure nominal (70% free), CI
  running 0 / pending 0.
- `device-a-m5` blockers (all from measured/unknown telemetry; no hard-coded
  device exclusion): `defer_unknown_telemetry` (no `pmset` CPU power record →
  thermal null), `defer_unknown_telemetry` (CI state unprobed → running/pending
  null), `defer_architecture_mismatch` (arm64 vs required x86_64),
  `defer_kiorly_priority` (Kiorly unknown → conservatively active+foreground),
  `defer_ci_capacity` (null running/pending).
- Exact planner result: `decision: placed`, `deviceId: device-b-intel`,
  `reasonCode: placed`.

## Evidence checks (3/3 pass)

| id | category | status | basis |
|---|---|---|---|
| `distributed-ci-pure-suite-unit` | test | pass | Device B `node --test --test-reporter=tap` on 4 files: tests 269, pass 269, fail 0, skipped 0, duration_ms 244.931353, exit 0 |
| `source-commit-bound` | security | pass | worktree HEAD/tree equal local git; SOURCE_COMMIT matches; 4 file sha256 equal local git blobs; ls-tree equal; status only `?? SOURCE_COMMIT`; manifest digest `sha256:58e4773e…` |
| `native-architecture-confirmed` | architecture | pass | Device B probe: hostname Mohameds-MBP, os.arch x64, macOS 26.5.2, node v24.15.0, git 2.50.1; runner device.arch x64 |

## Evidence fields (summary)

- Commit/tree/base: `b467ecc0…` / `b7c96a47…` / `45f42ad8…`; branch
  `swarm/distributed-ci-runner-real-job`; repoId
  `sha256:84b3d7ef8198fc0d71c33d492916ac58f60c289a401942dee8dd3acb48e04ae0`.
- Architecture x86_64; deviceId `vanthor-intel-worker`; OS
  `macOS 26.5.2 (Darwin x86_64; host Mohameds-MBP)`; runtime `node v24.15.0`;
  toolchain `git 2.50.1`.
- Config hashes: `package.json`, `packages/shall-product/package.json`,
  `apps/local-runtime/package.json`, `packages/shall-policy/package.json` (from
  git blobs at the commit). Lockfile: `package-lock.json`
  `sha256:9d1ea498…`.
- `startedAt` / `endedAt`: `2026-12-26T00:49:30.717Z` /
  `2026-12-26T00:49:31.068Z`; outcomes `{pass:3, fail:0, skip:0}`;
  `logDigest` `sha256:92f5d5bc…`.
- `artifactHashes` cover all pre-seal artifacts in this dir (baseline, bindings,
  placement, raw, source, telemetry) plus `suite/<file>` sha256 values.
- `policyId: w819-distributed-ci-runner-evidence-v1`, `policyVersion: 1`.
  This is an evidence label only; **no merge-gate policy, review, ownership or
  authorization was evaluated and no merge is claimed**.

## Reproduce / verify

```bash
# re-run the validated evidence check (no network)
node --input-type=module -e '
  import { validateLocalCIEvidence } from "./packages/shall-product/src/localCIEvidenceGate.js";
  import fs from "node:fs";
  const e = JSON.parse(fs.readFileSync("reports/evidence/distributed-ci-real-r235/evidence-x86_64.json","utf8"));
  console.log(validateLocalCIEvidence(e), e.digest);'

# rerun everything from the exact HEAD (will reuse the completed remote result by jobId)
node scripts/local/distributed-ci-runner.mjs \
  --job-id w819-distributed-ci-b467ecc0-r235 \
  --commit b467ecc05a4fc34d23835e6bbee9db89a77a645a \
  --evidence-dir reports/evidence/distributed-ci-real-r235
```

Reproducing will regenerate timestamps and therefore a different evidence
digest; `evidence-x86_64.json` here is the sealed record of the first real run
(2026-12-26T00:49:30Z–00:49:31Z UTC).

## Honest limits

- Only the four selected pure test files ran; no L4/full suite, no install, no
  cloud, no credentials, no Kiorly.
- Device A Kiorly state is unobservable here → conservatively busy. Device A
  thermal and CI state are unknown → planner fail-closed. Device B thermal is a
  derived signal from measured pmset CPU limits (not a fabricated Apple enum).
- The baseline is only an estimate source; the CI result is Device B only.
- `baseSha` is the commit's first parent; the record is not a merge authorization.
