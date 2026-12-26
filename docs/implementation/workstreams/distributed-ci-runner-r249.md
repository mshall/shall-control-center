# W871 / r249 — 12-file Device B distributed CI at 4ce0e86d (810 tests)

**Status:** BUILT · VERIFIED_TEST — a real x86_64 Device B CI job ran at exact
main commit `4ce0e86d50a3b8c3c8ae279295007d140c31c6c3` (tree
`6ad8dc6e897895b7ec8407e4278bb389ccb87f3e`) over a new 12-file pure suite (810
tests) and produced a valid commit-bound `shall.localCI.evidence.v1` record.
**Tree:** `tree-5b69afa374319480` · **Task:** `DEVICE-B-DISTRIBUTED-CI-R249`
(P1) · **Branch:** `swarm/device-b-distributed-ci-r249` · **Base/HEAD commit:**
`4ce0e86d50a3b8c3c8ae279295007d140c31c6c3` · **Worker:**
`w871-device-b-ci-810` · **Date:** 2026-12-26.
**Mode:** local-only, zero spend — no cloud/accounts/credentials/Keychain, no
downloads/installs, no sudo/router/Kiorly, no push/PR; remote writes only under
`~/vanthor/work`, `~/vanthor/evidence`, `~/vanthor/repos` over the existing
`vanthor-intel-worker` SSH alias with `BatchMode=yes` and strict host-key
checking. Device A stays active; it is never disabled.

This builds on the w819 runner and the w858 r246 evidence
(`docs/implementation/workstreams/distributed-ci-runner-r246.md`); those
directories are untouched. The w819 runner was **not modified** — it already
supports the data-only named-suite loader (`--suite`) needed for this run.
`4ce0e86d` is `origin/main` in this repository and the worktree HEAD; the run
was bound to that exact commit.

**Files (all new):**

- `scripts/local/distributed-ci-suites/device-b-expanded-pure-suite-r249.json` —
  the data-only named suite spec (`suiteId`
  `distributed-ci-expanded-pure-suite-r249`, 12 test files).
- `packages/shall-product/test/distributedCISuiteSpecR249.test.js` — 4 new tests
  (suite loader/hash, r249 evidence replay, idempotency record, SHA256SUMS
  coverage).
- `docs/implementation/workstreams/distributed-ci-runner-r249.md` — this document.
- `reports/evidence/device-b-distributed-ci-r249/**` — the r249 evidence bundle.

No `app.js`, lifecycle/client file, runner script or other worker's design/test
file was edited.

---

## 1. Suite spec: `device-b-expanded-pure-suite-r249`

`--suite device-b-expanded-pure-suite-r249` loads
`scripts/local/distributed-ci-suites/device-b-expanded-pure-suite-r249.json`
(schema `w819.distributed-ci.suite.v1`, data-only; no `command`/`shell` fields).
Spec sha256:
`sha256:36c032c3b8708b8f23bc21b3554f259b016c6cffa6d03a9fb671dba321049623`.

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

The r246 eleven plus `localModelTaskRouter`. All twelve are blobs at
`4ce0e86d` and were validated against that commit by the runner before anything
ran. Local confirmation with the same `/usr/local/bin/node --test
--test-reporter=tap` (no `node_modules`): **810 tests, 810 pass, 0 fail, 0
skipped, 0 cancelled, 0 todo, TAP duration 127.572292 ms (first check) /
273.518959 ms (final check), exit 0, stderr empty**. Per-file counts were
confirmed individually (85, 31, 52, 106, 50, 61, 69, 72, 77, 71, 60, 76 → 810).
The runner's own local estimates baseline during the real run also reported
810/810, exit 0 (TAP duration 134.297375 ms, max RSS 74,629,120 B).

```bash
node scripts/local/distributed-ci-runner.mjs \
  --job-id w871-distributed-ci-4ce0e86d-r249 \
  --commit 4ce0e86d50a3b8c3c8ae279295007d140c31c6c3 \
  --suite device-b-expanded-pure-suite-r249 \
  --evidence-dir reports/evidence/device-b-distributed-ci-r249
```

## 2. Real run r249 — placement, exact source, execution

Full field-by-field detail is in
`reports/evidence/device-b-distributed-ci-r249/README.md`.

**Placement (real measured telemetry at run time):** `decision: placed`,
`deviceId: device-b-intel`, `reasonCode: placed`. Device B was eligible (x86_64,
12 cores, load1 1.23583984375, 6,489,550,848 B available memory, 291,775,135,744
B free disk, thermal nominal derived from measured pmset CPU limits 100/100, AC
100%, memory pressure nominal, CI running 0 / pending 0, 7 markers). Device A
was blocked with real-gap codes only: `defer_unknown_telemetry` ×3 (no pmset CPU
record → thermal null; CI running/pending unprobed → null),
`defer_architecture_mismatch` (arm64 vs required x86_64),
`defer_kiorly_priority` (Kiorly unobservable → conservatively active+foreground),
`defer_ci_capacity` (capacity 2, running/pending null). Workload fingerprint
`w819-ci:ea5b1ae8b6d6976afb9bedad874947b87fe1e5a80c87115f4aed5e602abb7db9`;
planner estimate `{cpuSec: 2, memoryBytes: 149258240, diskBytes: 299430345}`.

**Exact source on B:** incremental bundle with dynamically resolved prerequisite
`2104731190df27498564d02f44b447a86c88e771` (nearest local ancestor present in
the remote bare repo at check time; 11 commits behind HEAD; 1,239,547 bytes;
sha256 `bc44f74605d3c7b95ab441fac3ec84ec0d122c1d82544d7fbac32b71a0d4967b`) —
not hard-coded. Device B did not have `4ce0e86d` before the run. It did have
the first parent `974ae35d0ea7e9bad11ed9d934affa0dfcc42939` (distance **12** by
`git rev-list --count`) and `2104731190df27498564d02f44b447a86c88e771` (present
via `swarm/device-b-local-model-task-router`, distance **11**). Because a
merge's `rev-list` distance counts every commit reachable from the tip but not
from the prerequisite, the first parent is 12 behind while the
second-parent-side commit is 11 behind; the runner chose the nearer present
candidate `2104731190df…` (11). Second parent `c28b8798…` was not present.
Uploaded to `~/vanthor/repos/w819-4ce0e86d50a3.bundle`, fetched as
`refs/vanthor-ci/4ce0e86d50a3b8c3c8ae279295007d140c31c6c3` (status 0,
`fallbackFull: false`), and created a **new** detached worktree
`/Users/shall/vanthor/work/vanthor-4ce0e86d50a3b8c3c8ae279295007d140c31c6c3`
(no existing worktree disturbed; 18 worktrees present before, 19 after the
run). Pre- and post-run verification: HEAD `4ce0e86d…`, tree `6ad8dc6e…`,
SOURCE_COMMIT matches, 12 file sha256 equal the local git blobs, ls-tree equal,
status only `?? SOURCE_COMMIT`; manifest digest
`sha256:49a5389d315f50dad5b019e6be03acde7f499e5d0d4074b2e652374d989101dd`.

**Execution on B:** existing unchanged w786 runner
(`~/vanthor/worker/vanthor-remote-job-runner.mjs`, sha256
`94ede4b287c67b187033a296b3901e85dd5a670c068005647b06b25e3778845f`) ran
`/usr/local/bin/node --test --test-reporter=tap` on the twelve files in that
worktree.

| Field | Value |
|---|---|
| jobId / attempt | `w871-distributed-ci-4ce0e86d-r249` / 1 |
| status / exit / timedOut | completed / 0 / false |
| **tests / pass / fail / skipped / cancelled / todo** | **810 / 810 / 0 / 0 / 0 / 0** |
| TAP duration_ms / runner durationMs | 518.487011 / 633.53 |
| startedAt → finishedAt (UTC) | 2026-12-26T10:45:46.964Z → 2026-12-26T10:45:47.598Z |
| stdout sha256 / bytes | `6f35b9de21ab31a177d1dbed9afe475da83fc3ee48dc69786991832bca378e0c` / 169,856 |
| stderr | empty (0 bytes) |
| logDigest (combined log) | `sha256:d81883d0f0740d93394ed197fd84fd26c5566bbb5ebdac00b426ee6d39fdac7b` |
| evidence digest | **`sha256:388a73360edd4e47721c08ca573ba145fa6d77bbf8f5459cf1a623ca1088781a`** |
| validation | `{valid: true, code: "evidence/valid"}` |
| outcomes | `{pass: 3, fail: 0, skip: 0}` (three mandatory check records; test check carries 810/810) |
| controller driver | `{starts: 1, adoptedExisting: false}` |

Evidence: `ev-4ce0e86d-x86_64-vanthor-intel-worker-distributed-ci-expanded-pure-suite-r249`,
commit `4ce0e86d…`, tree `6ad8dc6e…`, base `974ae35d…`, `artifactHashes` = 36
entries (24 pre-seal file artifacts + twelve `suite/…` hashes), `logDigest`
above. Checks: `distributed-ci-expanded-pure-suite-r249-unit` (test, pass),
`source-commit-bound` (security, pass), `native-architecture-confirmed`
(architecture, pass). `raw/combined.log` is byte-identical to stdout + `"\n"` +
stderr (169,857 bytes) and is force-added because `.gitignore` matches `*.log`.

## 3. Idempotent rerun

A second invocation with the **same jobId/commit/suite** went to a throwaway
`--evidence-dir /tmp/w871-idem-evidence-r249` so the canonical sealed record
was not overwritten. Result in `verification/idempotent-rerun.json`:
`driver: {starts: 0, adoptedExisting: true}` (first run: starts 1,
adoptedExisting false); the w786 status returned the completed result, no start
was issued, remote `attempts.ndjson` stayed at 2 lines (sha256 `a4a654f1…`
before and after; one started + one finished, attempt 1, pid 95658),
timestamps/attempt are identical, raw logs are byte-identical (7/7), and the
source worktree was reused (`reused: true`, no new bundle). The rerun rebuilt
valid evidence with digest
`sha256:6274c98e3349159a68b496874287363082e3021e7a88cd49a03056631d66885f`
(difference = re-measured controller-side baseline/telemetry; remote result
identical). The canonical evidence digest did not change.
`verification/idempotent-rerun.json` and `README.md` were added after sealing and
are covered by `SHA256SUMS.txt` (29 entries), not by the frozen `artifactHashes`.

## 4. Tests / checks

- `node --test packages/shall-product/test/distributedCISuiteSpecR249.test.js` —
  4 pass (new: 12-file suite/suiteId/hash, r249 evidence replay 810/810 + 36
  artifact hashes, idempotency record, SHA256SUMS coverage).
- `node --test packages/shall-product/test/distributedCIRunner.test.js` — 13
  pass (w819 runner tests, unchanged).
- `node --test packages/shall-product/test/distributedCISuiteSpec.test.js` — 6
  pass (r237 spec/evidence tests, unchanged).
- `node --test packages/shall-product/test/distributedCISuiteSpecR241.test.js` —
  4 pass (r241 spec/evidence tests, unchanged).
- `node --test packages/shall-product/test/distributedCISuiteSpecR244.test.js` —
  4 pass (r244 spec/evidence tests, unchanged).
- `node --test packages/shall-product/test/distributedCISuiteSpecR246.test.js` —
  4 pass (r246 spec/evidence tests, unchanged).
- `node --test packages/shall-product/test/localCIEvidenceGate.test.js` — 17
  pass (evidence builder/validator tests).
- New suite on Device B: **810 tests, 810 pass, 0 fail** (above).
- Local baseline of the same twelve files: **810 tests, 810 pass, 0 fail, 0
  skipped, 0 cancelled** (above).
- `shasum -a 256 -c SHA256SUMS.txt` in the evidence dir: 29 files OK.
- Repo secret scan, `git diff --check` and staged-diff check run before commit.

## 5. Reproduce

```bash
node scripts/local/distributed-ci-runner.mjs \
  --job-id w871-distributed-ci-4ce0e86d-r249 \
  --commit 4ce0e86d50a3b8c3c8ae279295007d140c31c6c3 \
  --suite device-b-expanded-pure-suite-r249 \
  --evidence-dir reports/evidence/device-b-distributed-ci-r249
```

`--plan-only` stops after telemetry + placement (no remote writes). Reproducing
the full run regenerates controller-side baseline/telemetry and therefore a
different evidence digest; the committed `evidence-x86_64.json` is the sealed
record of the first real run. Re-running with the same jobId adopts the
completed remote job (0 starts).

## 6. Limits / honesty

- Only the twelve selected pure test files ran; no L4/full suite, no install, no
  cloud, no credentials, no Kiorly. No `node_modules` was needed.
- This is **CI execution evidence only** — no merge-gate policy, review,
  ownership or authorization was evaluated and no merge is claimed.
- Device A Kiorly is unobservable → conservatively busy; A's thermal and CI
  state gaps fail closed. B's thermal is derived from measured pmset CPU limits.
- The local baseline is only an estimate source; the CI result is Device B only.
- `baseSha` is the commit's first parent; `branch` is this worker's local branch.
- Named suite specs are repo-local data; the runner never accepts a command,
  shell string, binary path or arbitrary file list from an untrusted source.
