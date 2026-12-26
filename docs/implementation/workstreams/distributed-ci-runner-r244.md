# W851 / r244 — 10-file Device B distributed CI at 437ac705 (674 tests)

**Status:** BUILT · VERIFIED_TEST — a real x86_64 Device B CI job ran at exact
commit `437ac70538c09d1d4de0fd290a07c91e93305117` over a new 10-file pure suite
(674 tests) and produced a valid commit-bound `shall.localCI.evidence.v1` record.
**Tree:** `tree-5b69afa374319480` · **Branch:** `swarm/device-b-distributed-ci-r244` ·
**Base/HEAD commit:** `437ac70538c09d1d4de0fd290a07c91e93305117` (tree
`c615c636c44df4a9c26bbc2fd1031eaa2673c410`) · **Worker:** `w851-device-b-ci-pool` ·
**Date:** 2026-12-26.
**Mode:** local-only, zero spend — no cloud/accounts/credentials/Keychain, no
downloads/installs, no sudo/Kiorly, no push/PR; remote writes only under
`~/vanthor/work`, `~/vanthor/evidence`, `~/vanthor/repos` over the existing
`vanthor-intel-worker` SSH alias with `BatchMode=yes` and strict host-key
checking. The old Mac (Device A) stays active; it is never disabled.

This builds on the w819 runner and the w828 r237 / w843 r241 evidence
(`docs/implementation/workstreams/distributed-ci-runner-r241.md`); those
directories are untouched. The w819 runner was **not modified** — it already
supports the data-only named-suite loader (`--suite`) needed for this run.

**Files (all new):**

- `scripts/local/distributed-ci-suites/device-b-expanded-pure-suite-r244.json` —
  the data-only named suite spec (`suiteId`
  `distributed-ci-expanded-pure-suite-r244`, 10 test files).
- `packages/shall-product/test/distributedCISuiteSpecR244.test.js` — 4 new tests
  (suite loader/hash, r244 evidence replay, idempotency record, SHA256SUMS
  coverage).
- `docs/implementation/workstreams/distributed-ci-runner-r244.md` — this document.
- `reports/evidence/device-b-distributed-ci-r244/**` — the r244 evidence bundle.

No `app.js`, lifecycle/client file, runner script or other worker's design/test
file was edited.

---

## 1. Suite spec: `device-b-expanded-pure-suite-r244`

`--suite device-b-expanded-pure-suite-r244` loads
`scripts/local/distributed-ci-suites/device-b-expanded-pure-suite-r244.json`
(schema `w819.distributed-ci.suite.v1`, data-only; no `command`/`shell` fields).
Spec sha256:
`sha256:0fb7a54247a48c5bae7c1750725a0df92a9d3c7b5890973a929b2562030042d5`.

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
                                                                     ---
                                                                     674
```

The r241 nine plus `localModelPoolController`. All ten are blobs at `437ac705`
and were validated against that commit by the runner before anything ran. Local
confirmation with the same `node --test --test-reporter=tap` (no `node_modules`):
**674 tests, 674 pass, 0 fail, 0 skipped, 0 cancelled, TAP duration 98.523708 ms,
exit 0**.

```bash
node scripts/local/distributed-ci-runner.mjs \
  --job-id w851-distributed-ci-437ac705-r244 \
  --commit 437ac70538c09d1d4de0fd290a07c91e93305117 \
  --suite device-b-expanded-pure-suite-r244 \
  --evidence-dir reports/evidence/device-b-distributed-ci-r244
```

## 2. Real run r244 — placement, exact source, execution

Full field-by-field detail is in `reports/evidence/device-b-distributed-ci-r244/README.md`.

**Placement (real measured telemetry at run time):** `decision: placed`,
`deviceId: device-b-intel`, `reasonCode: placed`. Device B was eligible (x86_64,
12 cores, load1 1.939453125, 6,322,991,104 B available memory, 293,456,195,584 B
free disk, thermal nominal derived from measured pmset CPU limits 100/100, AC
100%, memory pressure nominal, CI running 0 / pending 0, 5 markers). Device A
was blocked with real-gap codes only: `defer_unknown_telemetry` (no pmset CPU
record → thermal null), `defer_unknown_telemetry` ×2 (CI running/pending
unprobed → null), `defer_architecture_mismatch` (arm64 vs required x86_64),
`defer_kiorly_priority` (Kiorly unobservable → conservatively active+foreground),
`defer_ci_capacity` (capacity 2, running/pending null). Workload fingerprint
`w819-ci:d077e0fe7680729ac7d192282faf1838c8ee0e08093506f609a8e897b3d59948`.

**Exact source on B:** incremental bundle with dynamically resolved prerequisite
`99ae873f3a131a23aa8c0a4d6522431452d15c76` (nearest local ancestor present in
the remote bare repo at check time; 13 commits behind HEAD; 3,368,468 bytes;
sha256 `fd573fd6d48b956afe29e8c20d2f630d9c110f0d974769e5fae6db36ccd0f89c`) —
not hard-coded. `aab75abdb` (first parent, 14 behind) was present but farther.
Uploaded to `~/vanthor/repos/w819-437ac70538c0.bundle`, fetched as
`refs/vanthor-ci/437ac70538c09d1d4de0fd290a07c91e93305117`, and created a **new**
detached worktree
`/Users/shall/vanthor/work/vanthor-437ac70538c09d1d4de0fd290a07c91e93305117`
(no existing worktree disturbed). Pre- and post-run verification: HEAD
`437ac705…`, tree `c615c636…`, SOURCE_COMMIT matches, 10 file sha256 equal the
local git blobs, ls-tree equal, status only `?? SOURCE_COMMIT`; manifest digest
`sha256:ea0ac380bf89e5ef3aa26d9abc19c748d9b4fe96d894872df552ead6d9f77bde`.

**Execution on B:** existing unchanged w786 runner
(`~/vanthor/worker/vanthor-remote-job-runner.mjs`, sha256
`94ede4b287c67b187033a296b3901e85dd5a670c068005647b06b25e3778845f`) ran
`/usr/local/bin/node --test --test-reporter=tap` on the ten files in that
worktree.

| Field | Value |
|---|---|
| jobId / attempt | `w851-distributed-ci-437ac705-r244` / 1 |
| status / exit / timedOut | completed / 0 / false |
| **tests / pass / fail / skipped / cancelled / todo** | **674 / 674 / 0 / 0 / 0 / 0** |
| TAP duration_ms / runner durationMs | 390.322577 / 542.645 |
| startedAt → finishedAt (UTC) | 2026-12-26T07:04:32.251Z → 2026-12-26T07:04:32.794Z |
| stdout sha256 / bytes | `5ea00af403fbbb6de24ddddc48f954c5b1603994f95578f1aeb1ca2a143c58f6` / 140,799 |
| stderr | empty (0 bytes) |
| logDigest (combined log) | `sha256:3f3f94249d93461a27475549e6eaacb6a6d5a9729ff76c5d14748b492928db6d` |
| evidence digest | **`sha256:4988adb1dc6515d441b97f1d5f85901fb6bffd4cda543ec0bde1654ac844e1dd`** |
| validation | `{valid: true, code: "evidence/valid"}` |
| outcomes | `{pass: 3, fail: 0, skip: 0}` (three mandatory check records; test check carries 674/674) |

Evidence: `ev-437ac705-x86_64-vanthor-intel-worker-distributed-ci-expanded-pure-suite-r244`,
commit `437ac705…`, tree `c615c636…`, base `aab75abdb…`, `artifactHashes` = 34
entries (24 pre-seal file artifacts + ten `suite/…` hashes), `logDigest` above.
Checks: `distributed-ci-expanded-pure-suite-r244-unit` (test, pass),
`source-commit-bound` (security, pass), `native-architecture-confirmed`
(architecture, pass). `raw/combined.log` is byte-identical to stdout + `"\n"` +
stderr (140,800 bytes).

## 3. Idempotent rerun

A second invocation with the **same jobId/commit/suite** went to a throwaway
`--evidence-dir /tmp/w851-idem-evidence` so the canonical sealed record was not
overwritten. Result in `verification/idempotent-rerun.json`:
`driver: {starts: 0, adoptedExisting: true}` (first run: starts 1,
adoptedExisting false); the w786 status returned the completed result, no start
was issued, remote `attempts.ndjson` stayed at 2 lines, timestamps/attempt are
identical, raw logs are byte-identical (7/7), and the source worktree was
reused. The rerun rebuilt valid evidence with digest
`sha256:6bbbe49a311077df87d410b2bf7eb606cc4657bb5ae2abc3add6029eee26afb6`
(difference = re-measured controller-side baseline/telemetry; remote result
identical). The canonical evidence digest did not change.
`verification/idempotent-rerun.json` and `README.md` were added after sealing and
are covered by `SHA256SUMS.txt`, not by the frozen `artifactHashes`.

## 4. Tests / checks

- `node --test packages/shall-product/test/distributedCISuiteSpecR244.test.js` —
  4 pass (new: 10-file suite/suiteId/hash, r244 evidence replay 674/674 +
  34 artifact hashes, idempotency record, SHA256SUMS coverage).
- `node --test packages/shall-product/test/distributedCIRunner.test.js` — 13
  pass (w819 runner tests, unchanged).
- `node --test packages/shall-product/test/distributedCISuiteSpec.test.js` — 6
  pass (w828 r237 spec/evidence tests, unchanged).
- `node --test packages/shall-product/test/distributedCISuiteSpecR241.test.js` —
  4 pass (r241 spec/evidence tests, unchanged).
- `node --test packages/shall-product/test/localCIEvidenceGate.test.js` — 17
  pass (evidence builder/validator tests).
- New suite on Device B: **674 tests, 674 pass, 0 fail** (above).
- `shasum -a 256 -c SHA256SUMS.txt` in the evidence dir: 29 files OK.
- Repo secret scan, `git diff --check` and staged-diff check run before commit.

## 5. Reproduce

```bash
node scripts/local/distributed-ci-runner.mjs \
  --job-id w851-distributed-ci-437ac705-r244 \
  --commit 437ac70538c09d1d4de0fd290a07c91e93305117 \
  --suite device-b-expanded-pure-suite-r244 \
  --evidence-dir reports/evidence/device-b-distributed-ci-r244
```

`--plan-only` stops after telemetry + placement (no remote writes). Reproducing
the full run regenerates controller-side baseline/telemetry and therefore a
different evidence digest; the committed `evidence-x86_64.json` is the sealed
record of the first real run. Re-running with the same jobId adopts the
completed remote job (0 starts).

## 6. Limits / honesty

- Only the ten selected pure test files ran; no L4/full suite, no install, no
  cloud, no credentials, no Kiorly. No `node_modules` was needed.
- This is **CI execution evidence only** — no merge-gate policy, review,
  ownership or authorization was evaluated and no merge is claimed.
- Device A Kiorly is unobservable → conservatively busy; A's thermal and CI
  state gaps fail closed. B's thermal is derived from measured pmset CPU limits.
- The local baseline is only an estimate source; the CI result is Device B only.
- `baseSha` is the commit's first parent; `branch` is this worker's local branch.
- Named suite specs are repo-local data; the runner never accepts a command,
  shell string, binary path or arbitrary file list from an untrusted source.
