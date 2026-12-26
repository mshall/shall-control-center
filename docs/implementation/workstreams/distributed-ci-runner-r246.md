# W858 / r246 — 11-file Device B distributed CI at 46de4267 (734 tests)

**Status:** BUILT · VERIFIED_TEST — a real x86_64 Device B CI job ran at exact
main commit `46de42677b59ab8e77d72ab3b9bf4009319731c5` over a new 11-file pure
suite (734 tests) and produced a valid commit-bound `shall.localCI.evidence.v1`
record. **Tree:** `tree-5b69afa374319480` · **Task:**
`DEVICE-B-DISTRIBUTED-CI-R246` (P1) · **Branch:**
`swarm/device-b-distributed-ci-r246` · **Base/HEAD commit:**
`46de42677b59ab8e77d72ab3b9bf4009319731c5` (tree
`40eefdbd50ef861d37cd89e17b103c623a6f1d90`) · **Worker:**
`w858-device-b-ci-734` · **Date:** 2026-12-26.
**Mode:** local-only, zero spend — no cloud/accounts/credentials/Keychain, no
downloads/installs, no sudo/Kiorly, no push/PR; remote writes only under
`~/vanthor/work`, `~/vanthor/evidence`, `~/vanthor/repos` over the existing
`vanthor-intel-worker` SSH alias with `BatchMode=yes` and strict host-key
checking. The old Mac (Device A) stays active; it is never disabled.

This builds on the w819 runner and the w851 r244 evidence
(`docs/implementation/workstreams/distributed-ci-runner-r244.md`); those
directories are untouched. The w819 runner was **not modified** — it already
supports the data-only named-suite loader (`--suite`) needed for this run.
`46de4267` is `origin/main` in this repository; the local `main` ref in the
shared checkout is a stale unrelated ref and was not used as the source of
truth.

**Files (all new):**

- `scripts/local/distributed-ci-suites/device-b-expanded-pure-suite-r246.json` —
  the data-only named suite spec (`suiteId`
  `distributed-ci-expanded-pure-suite-r246`, 11 test files).
- `packages/shall-product/test/distributedCISuiteSpecR246.test.js` — 4 new tests
  (suite loader/hash, r246 evidence replay, idempotency record, SHA256SUMS
  coverage).
- `docs/implementation/workstreams/distributed-ci-runner-r246.md` — this document.
- `reports/evidence/device-b-distributed-ci-r246/**` — the r246 evidence bundle.

No `app.js`, lifecycle/client file, runner script or other worker's design/test
file was edited.

---

## 1. Suite spec: `device-b-expanded-pure-suite-r246`

`--suite device-b-expanded-pure-suite-r246` loads
`scripts/local/distributed-ci-suites/device-b-expanded-pure-suite-r246.json`
(schema `w819.distributed-ci.suite.v1`, data-only; no `command`/`shell` fields).
Spec sha256:
`sha256:0a40ae3e8e8525129c6298ac8274103c15544252acadd517b03201b31f44fa17`.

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
                                                                     ---
                                                                     734
```

The r244 ten plus `localModelQualityLedger`. All eleven are blobs at
`46de4267` and were validated against that commit by the runner before anything
ran. Local confirmation with the same `node --test --test-reporter=tap` (no
`node_modules`): **734 tests, 734 pass, 0 fail, 0 skipped, 0 cancelled, TAP
duration 101.681417 ms, exit 0**. The runner's own local estimates baseline
during the real run also reported 734/734, exit 0.

```bash
node scripts/local/distributed-ci-runner.mjs \
  --job-id w858-distributed-ci-46de4267-r246 \
  --commit 46de42677b59ab8e77d72ab3b9bf4009319731c5 \
  --suite device-b-expanded-pure-suite-r246 \
  --evidence-dir reports/evidence/device-b-distributed-ci-r246
```

## 2. Real run r246 — placement, exact source, execution

Full field-by-field detail is in
`reports/evidence/device-b-distributed-ci-r246/README.md`.

**Placement (real measured telemetry at run time):** `decision: placed`,
`deviceId: device-b-intel`, `reasonCode: placed`. Device B was eligible (x86_64,
12 cores, load1 2.25244140625, 6,285,254,656 B available memory, 292,650,938,368
B free disk, thermal nominal derived from measured pmset CPU limits 100/100, AC
100%, memory pressure nominal, CI running 0 / pending 0, 6 markers). Device A
was blocked with real-gap codes only: `defer_unknown_telemetry` (no pmset CPU
record → thermal null), `defer_unknown_telemetry` ×2 (CI running/pending
unprobed → null), `defer_architecture_mismatch` (arm64 vs required x86_64),
`defer_kiorly_priority` (Kiorly unobservable → conservatively active+foreground),
`defer_ci_capacity` (capacity 2, running/pending null). Workload fingerprint
`w819-ci:bfee1def655a1bd3f9f37f537a4aa70b36a3393229b7ee24a796648bce1ff02e`.

**Exact source on B:** incremental bundle with dynamically resolved prerequisite
`684b53b12d84bd81d3d66a9d62b3112400ffe52f` (nearest local ancestor present in
the remote bare repo at check time; 13 commits behind HEAD; 445,491 bytes;
sha256 `cf77aebeb50804cfce4ca42252c3a433337e77925492316118a4aae2b44394de`) —
not hard-coded. B also had `437ac705…` (25 behind) and the first parent
`70d9f591…` (14 behind) present; the nearer `684b53b1…` was chosen. B did not
have `46de4267` before the run. Uploaded to
`~/vanthor/repos/w819-46de42677b59.bundle`, fetched as
`refs/vanthor-ci/46de42677b59ab8e77d72ab3b9bf4009319731c5`, and created a **new**
detached worktree
`/Users/shall/vanthor/work/vanthor-46de42677b59ab8e77d72ab3b9bf4009319731c5`
(no existing worktree disturbed; 17 worktrees present after the run). Pre- and
post-run verification: HEAD `46de4267…`, tree `40eefdbd…`, SOURCE_COMMIT
matches, 11 file sha256 equal the local git blobs, ls-tree equal, status only
`?? SOURCE_COMMIT`; manifest digest
`sha256:1f49b78ce0361b25b5c134ffff81aebc3baff8cdc5f9ccce23cd62f61cabf94b`.

**Execution on B:** existing unchanged w786 runner
(`~/vanthor/worker/vanthor-remote-job-runner.mjs`, sha256
`94ede4b287c67b187033a296b3901e85dd5a670c068005647b06b25e3778845f`) ran
`/usr/local/bin/node --test --test-reporter=tap` on the eleven files in that
worktree.

| Field | Value |
|---|---|
| jobId / attempt | `w858-distributed-ci-46de4267-r246` / 1 |
| status / exit / timedOut | completed / 0 / false |
| **tests / pass / fail / skipped / cancelled / todo** | **734 / 734 / 0 / 0 / 0 / 0** |
| TAP duration_ms / runner durationMs | 473.183415 / 591.208 |
| startedAt → finishedAt (UTC) | 2026-12-26T08:15:32.982Z → 2026-12-26T08:15:33.574Z |
| stdout sha256 / bytes | `18fb75f071ebfe7eb0880b099cc0a20a3ab0615db1307a89a55196d3ad133597` / 153,430 |
| stderr | empty (0 bytes) |
| logDigest (combined log) | `sha256:2c9dd31bca103f40d770727b36220fbc352ee2952351ef95376f606068175273` |
| evidence digest | **`sha256:fcec06c289c7502de1fee50549c59507ccaf51f09ce596f7099488b328a53cba`** |
| validation | `{valid: true, code: "evidence/valid"}` |
| outcomes | `{pass: 3, fail: 0, skip: 0}` (three mandatory check records; test check carries 734/734) |
| controller driver | `{starts: 1, adoptedExisting: false}` |

Evidence: `ev-46de4267-x86_64-vanthor-intel-worker-distributed-ci-expanded-pure-suite-r246`,
commit `46de4267…`, tree `40eefdbd…`, base `70d9f591…`, `artifactHashes` = 35
entries (24 pre-seal file artifacts + eleven `suite/…` hashes), `logDigest`
above. Checks: `distributed-ci-expanded-pure-suite-r246-unit` (test, pass),
`source-commit-bound` (security, pass), `native-architecture-confirmed`
(architecture, pass). `raw/combined.log` is byte-identical to stdout + `"\n"` +
stderr (153,431 bytes).

## 3. Idempotent rerun

A second invocation with the **same jobId/commit/suite** went to a throwaway
`--evidence-dir /tmp/w858-idem-evidence-r246` so the canonical sealed record
was not overwritten. Result in `verification/idempotent-rerun.json`:
`driver: {starts: 0, adoptedExisting: true}` (first run: starts 1,
adoptedExisting false); the w786 status returned the completed result, no start
was issued, remote `attempts.ndjson` stayed at 2 lines, timestamps/attempt are
identical, raw logs are byte-identical (7/7), and the source worktree was
reused. The rerun rebuilt valid evidence with digest
`sha256:d225b23435568aee332ca8747062fe34cc9597d4f6461f58a1b49ed313e43094`
(difference = re-measured controller-side baseline/telemetry; remote result
identical). The canonical evidence digest did not change.
`verification/idempotent-rerun.json` and `README.md` were added after sealing and
are covered by `SHA256SUMS.txt`, not by the frozen `artifactHashes`.

## 4. Tests / checks

- `node --test packages/shall-product/test/distributedCISuiteSpecR246.test.js` —
  4 pass (new: 11-file suite/suiteId/hash, r246 evidence replay 734/734 +
  35 artifact hashes, idempotency record, SHA256SUMS coverage).
- `node --test packages/shall-product/test/distributedCIRunner.test.js` — 13
  pass (w819 runner tests, unchanged).
- `node --test packages/shall-product/test/distributedCISuiteSpec.test.js` — 6
  pass (w828 r237 spec/evidence tests, unchanged).
- `node --test packages/shall-product/test/distributedCISuiteSpecR241.test.js` —
  4 pass (r241 spec/evidence tests, unchanged).
- `node --test packages/shall-product/test/distributedCISuiteSpecR244.test.js` —
  4 pass (r244 spec/evidence tests, unchanged).
- `node --test packages/shall-product/test/localCIEvidenceGate.test.js` — 17
  pass (evidence builder/validator tests).
- New suite on Device B: **734 tests, 734 pass, 0 fail** (above).
- Local baseline of the same eleven files: **734 tests, 734 pass, 0 fail, 0
  skipped** (above).
- `shasum -a 256 -c SHA256SUMS.txt` in the evidence dir: 29 files OK.
- Repo secret scan, `git diff --check` and staged-diff check run before commit.

## 5. Reproduce

```bash
node scripts/local/distributed-ci-runner.mjs \
  --job-id w858-distributed-ci-46de4267-r246 \
  --commit 46de42677b59ab8e77d72ab3b9bf4009319731c5 \
  --suite device-b-expanded-pure-suite-r246 \
  --evidence-dir reports/evidence/device-b-distributed-ci-r246
```

`--plan-only` stops after telemetry + placement (no remote writes). Reproducing
the full run regenerates controller-side baseline/telemetry and therefore a
different evidence digest; the committed `evidence-x86_64.json` is the sealed
record of the first real run. Re-running with the same jobId adopts the
completed remote job (0 starts).

## 6. Limits / honesty

- Only the eleven selected pure test files ran; no L4/full suite, no install, no
  cloud, no credentials, no Kiorly. No `node_modules` was needed.
- This is **CI execution evidence only** — no merge-gate policy, review,
  ownership or authorization was evaluated and no merge is claimed.
- Device A Kiorly is unobservable → conservatively busy; A's thermal and CI
  state gaps fail closed. B's thermal is derived from measured pmset CPU limits.
- The local baseline is only an estimate source; the CI result is Device B only.
- `baseSha` is the commit's first parent; `branch` is this worker's local branch.
- Named suite specs are repo-local data; the runner never accepts a command,
  shell string, binary path or arbitrary file list from an untrusted source.
