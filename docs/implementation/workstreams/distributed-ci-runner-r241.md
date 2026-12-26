# W843 / r241 — 9-file Device B distributed CI at f4a9d120 (603 tests)

**Status:** BUILT · VERIFIED_TEST — a real x86_64 Device B CI job ran at exact
commit `f4a9d120` over a new 9-file pure suite (603 tests) and produced a valid
commit-bound `shall.localCI.evidence.v1` record.
**Tree:** `tree-5b69afa374319480` · **Branch:** `swarm/device-b-distributed-ci-r241` ·
**Base/HEAD commit:** `f4a9d120fa88f0dd064628bcae756ddde7949f94` (tree
`9cb54f501bac1c0d00134339cacd782abc7635f6`) · **Worker:** `w843-device-b-ci-latest` ·
**Date:** 2026-12-26.
**Mode:** local-only, zero spend — no cloud/accounts/credentials/Keychain, no
downloads/installs, no sudo/Kiorly, no push/PR; remote writes only under
`~/vanthor/work`, `~/vanthor/evidence`, `~/vanthor/repos` over the existing
`vanthor-intel-worker` SSH alias with `BatchMode=yes` and strict host-key
checking.

This builds on the w819 runner and the w828 r237 evidence
(`docs/implementation/workstreams/distributed-ci-runner-r237.md`); those
directories are untouched. The w819 runner was **not modified** — it already
supports the data-only named-suite loader (`--suite`) needed for this run.

**Files (all new):**

- `scripts/local/distributed-ci-suites/device-b-expanded-pure-suite-r241.json` —
  the data-only named suite spec (`suiteId`
  `distributed-ci-expanded-pure-suite-r241`, 9 test files).
- `packages/shall-product/test/distributedCISuiteSpecR241.test.js` — 4 new tests
  (suite loader/hash, r241 evidence replay, idempotency record, SHA256SUMS
  coverage).
- `docs/implementation/workstreams/distributed-ci-runner-r241.md` — this document.
- `reports/evidence/device-b-distributed-ci-r241/**` — the r241 evidence bundle.

No `app.js`, lifecycle/client file, runner script or other worker's design/test
file was edited.

---

## 1. Suite spec: `device-b-expanded-pure-suite-r241`

`--suite device-b-expanded-pure-suite-r241` loads
`scripts/local/distributed-ci-suites/device-b-expanded-pure-suite-r241.json`
(schema `w819.distributed-ci.suite.v1`, data-only; no `command`/`shell` fields).
Spec sha256:
`sha256:466098caec2f7f814e52f49ba1831ceabb541a74a06a41c7f499106aab243a4f`.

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
                                                                     ---
                                                                     603
```

The six r237 files plus `localModelConcurrencyPolicy`, `budgetForecast` and
`localModelWorkerBroker`. All nine are blobs at `f4a9d120` and were validated
against that commit by the runner before anything ran. Local confirmation with
the same `node --test --test-reporter=tap` (no `node_modules`): **603 tests, 603
pass, 0 fail, 0 skipped, 0 cancelled, TAP duration 97.30225 ms, exit 0**.

```bash
node scripts/local/distributed-ci-runner.mjs \
  --job-id w843-distributed-ci-f4a9d120-r241 \
  --commit f4a9d120fa88f0dd064628bcae756ddde7949f94 \
  --suite device-b-expanded-pure-suite-r241 \
  --evidence-dir reports/evidence/device-b-distributed-ci-r241
```

## 2. Real run r241 — placement, exact source, execution

Full field-by-field detail is in `reports/evidence/device-b-distributed-ci-r241/README.md`.

**Placement (real measured telemetry at run time):** `decision: placed`,
`deviceId: device-b-intel`, `reasonCode: placed`. Device B was eligible (x86_64,
12 cores, load1 2.28466796875, 6,192,414,720 B available memory, 294,190,313,472 B
free disk, thermal nominal derived from measured pmset CPU limits 100/100, AC
100%, memory pressure nominal, CI running 0 / pending 0, 4 markers). Device A
was blocked with real-gap codes only: `defer_unknown_telemetry` (no pmset CPU
record → thermal null), `defer_unknown_telemetry` ×2 (CI running/pending
unprobed → null), `defer_architecture_mismatch` (arm64 vs required x86_64),
`defer_kiorly_priority` (Kiorly unobservable → conservatively active+foreground),
`defer_ci_capacity` (capacity 2, running/pending null). Workload fingerprint
`w819-ci:d5d08ae8a39c0fdd95025e1b2422ba97df800eeefe902d7c469d79908b8b7c27`.

**Exact source on B:** incremental bundle with dynamically resolved prerequisite
`1d02535260f547242ba86698f6e302e54cecdc77` (nearest local ancestor present in
the remote bare repo at check time; 15 commits behind HEAD; 2,030,360 bytes;
sha256 `5c472dbb…`) — not hard-coded. `b73b56384` (first parent, 16 behind) was
present but farther; the closer `c2a076e9` (distance 1) was not in the bare repo
at check time and arrives with this bundle fetch. Uploaded to
`~/vanthor/repos/w819-f4a9d120fa88.bundle`, fetched as
`refs/vanthor-ci/f4a9d120fa88f0dd064628bcae756ddde7949f94`, and created a **new**
detached worktree
`/Users/shall/vanthor/work/vanthor-f4a9d120fa88f0dd064628bcae756ddde7949f94`
(no existing worktree disturbed). Pre- and post-run verification: HEAD
`f4a9d120…`, tree `9cb54f50…`, SOURCE_COMMIT matches, 9 file sha256 equal the
local git blobs, ls-tree equal, status only `?? SOURCE_COMMIT`; manifest digest
`sha256:e39ed502b40e39a640633dd255a6cce60212a36b4c7df1d6f28f439c1006c5ae`.

**Execution on B:** existing unchanged w786 runner
(`~/vanthor/worker/vanthor-remote-job-runner.mjs`, sha256
`94ede4b287c67b187033a296b3901e85dd5a670c068005647b06b25e3778845f`) ran
`/usr/local/bin/node --test --test-reporter=tap` on the nine files in that
worktree.

| Field | Value |
|---|---|
| jobId / attempt | `w843-distributed-ci-f4a9d120-r241` / 1 |
| status / exit / timedOut | completed / 0 / false |
| **tests / pass / fail / skipped / cancelled / todo** | **603 / 603 / 0 / 0 / 0 / 0** |
| TAP duration_ms / runner durationMs | 360.445377 / 473.806 |
| startedAt → finishedAt (UTC) | 2026-12-26T05:01:04.376Z → 2026-12-26T05:01:04.851Z |
| stdout sha256 / bytes | `279becc5008299a6ca3dfb5ff2d7e3f0716de6953fd7be6f99a5e4cd42eea960` / 126,924 |
| stderr | empty (0 bytes) |
| logDigest (combined log) | `sha256:f2c3e09819c4cac3be7d70c5e8751c83d32f5cebecf75639bc195432bd7eb727` |
| evidence digest | **`sha256:91a881de186cba4735cafb1e5765bb0088009f3f475d8853ba13a3fc7d2a8f26`** |
| validation | `{valid: true, code: "evidence/valid"}` |
| outcomes | `{pass: 3, fail: 0, skip: 0}` (three mandatory check records; test check carries 603/603) |

Evidence: `ev-f4a9d120-x86_64-vanthor-intel-worker-distributed-ci-expanded-pure-suite-r241`,
commit `f4a9d120…`, tree `9cb54f50…`, base `b73b56384…`, `artifactHashes` = 33
entries (24 pre-seal file artifacts + nine `suite/…` hashes), `logDigest` above.
Checks: `distributed-ci-expanded-pure-suite-r241-unit` (test, pass),
`source-commit-bound` (security, pass), `native-architecture-confirmed`
(architecture, pass). `raw/combined.log` is byte-identical to stdout + `"\n"` +
stderr (126,925 bytes).

## 3. Idempotent rerun

A second invocation with the **same jobId/commit/suite** went to a throwaway
`--evidence-dir /tmp/w843-idem-evidence` so the canonical sealed record was not
overwritten. Result in `verification/idempotent-rerun.json`:
`driver: {starts: 0, adoptedExisting: true}` (first run: starts 1,
adoptedExisting false); the w786 status returned the completed result, no start
was issued, remote `attempts.ndjson` stayed at 2 lines, timestamps/attempt are
identical, raw logs are byte-identical (7/7), and the source worktree was
reused. The rerun rebuilt valid evidence with digest
`sha256:008a836143bfb0698dfb1712b5d72401696fa820cc1c6ec14ac99f9bd6c9953d`
(difference = re-measured controller-side baseline/telemetry; remote result
identical). The canonical evidence digest did not change.
`verification/idempotent-rerun.json` and `README.md` were added after sealing and
are covered by `SHA256SUMS.txt`, not by the frozen `artifactHashes`.

## 4. Tests / checks

- `node --test packages/shall-product/test/distributedCISuiteSpecR241.test.js` —
  4 pass (new: 9-file suite/suiteId/hash, r241 evidence replay 603/603 +
  33 artifact hashes, idempotency record, SHA256SUMS coverage).
- `node --test packages/shall-product/test/distributedCIRunner.test.js` — 13
  pass (w819 runner tests, unchanged).
- `node --test packages/shall-product/test/distributedCISuiteSpec.test.js` — 6
  pass (w828 r237 spec/evidence tests, unchanged).
- `node --test packages/shall-product/test/localCIEvidenceGate.test.js` — 17
  pass (evidence builder/validator tests).
- New suite on Device B: **603 tests, 603 pass, 0 fail** (above).
- `shasum -a 256 -c SHA256SUMS.txt` in the evidence dir: 29 files OK.
- Repo secret scan, `git diff --check` and staged-diff check run before commit.

## 5. Reproduce

```bash
node scripts/local/distributed-ci-runner.mjs \
  --job-id w843-distributed-ci-f4a9d120-r241 \
  --commit f4a9d120fa88f0dd064628bcae756ddde7949f94 \
  --suite device-b-expanded-pure-suite-r241 \
  --evidence-dir reports/evidence/device-b-distributed-ci-r241
```

`--plan-only` stops after telemetry + placement (no remote writes). Reproducing
the full run regenerates controller-side baseline/telemetry and therefore a
different evidence digest; the committed `evidence-x86_64.json` is the sealed
record of the first real run. Re-running with the same jobId adopts the
completed remote job (0 starts).

## 6. Limits / honesty

- Only the nine selected pure test files ran; no L4/full suite, no install, no
  cloud, no credentials, no Kiorly. No `node_modules` was needed.
- This is **CI execution evidence only** — no merge-gate policy, review,
  ownership or authorization was evaluated and no merge is claimed.
- Device A Kiorly is unobservable → conservatively busy; A's thermal and CI
  state gaps fail closed. B's thermal is derived from measured pmset CPU limits.
- The local baseline is only an estimate source; the CI result is Device B only.
- `baseSha` is the commit's first parent; `branch` is this worker's local branch.
- Named suite specs are repo-local data; the runner never accepts a command,
  shell string, binary path or arbitrary file list from an untrusted source.
