# W828 / r237 — expanded Device B distributed CI at e3d06c62

**Status:** BUILT · VERIFIED_TEST — a real x86_64 Device B CI job ran at exact
commit `e3d06c62` over an expanded pure suite (6 files, 385 tests) and produced
a valid commit-bound `shall.localCI.evidence.v1` record.
**Tree:** `tree-5b69afa374319480` · **Branch:** `swarm/device-b-distributed-ci-final-commit` ·
**Base/HEAD commit:** `e3d06c629471899d19cf2804aa5cd6487b01ecf5` (tree
`4fddf5ba3615887526c20c24a9093817c01a3a2d`) · **Worker:** `w828-device-b-ci-final` ·
**Date:** 2026-12-26.
**Mode:** local-only, zero spend — no cloud/accounts/credentials/Keychain, no
downloads/installs, no sudo/Kiorly, no push/PR; remote writes only under
`~/vanthor/work`, `~/vanthor/evidence`, `~/vanthor/repos` over the existing
`vanthor-intel-worker` SSH alias with `BatchMode=yes` and strict host-key checking.

This builds on the w819 runner (`docs/implementation/workstreams/distributed-ci-runner.md`);
the w819 evidence directory is untouched.

**Files (all new except the explicitly-authorized extension of the w819 runner):**

- `scripts/local/distributed-ci-runner.mjs` — extended with a safe named-suite
  loader (`--suite`), a `suite-spec.json` evidence copy, suite provenance in
  `run-summary.json`, and count-aware limit text. Default unchanged.
- `scripts/local/distributed-ci-suites/device-b-expanded-pure-suite.json` — the
  data-only named suite spec (suiteId + 6 test files, no command/shell fields).
- `packages/shall-product/test/distributedCISuiteSpec.test.js` — 6 new tests
  (loader safety + replay of the committed r237 evidence).
- `docs/implementation/workstreams/distributed-ci-runner-r237.md` — this document.
- `reports/evidence/device-b-distributed-ci-r237/**` — the r237 evidence bundle.

No `app.js`, lifecycle/client file or other worker's design/test file was edited.

---

## 1. Runner extension: named suites (`--suite`)

The w819 runner already accepted `--files a,b` + `--suite-id`, so no arbitrary
shell was ever supported. To make the expanded suite a reproducible named job
spec instead of an ad-hoc flag list:

```bash
node scripts/local/distributed-ci-runner.mjs \
  --job-id w828-distributed-ci-e3d06c62-r237 \
  --commit e3d06c629471899d19cf2804aa5cd6487b01ecf5 \
  --suite device-b-expanded-pure-suite \
  --evidence-dir reports/evidence/device-b-distributed-ci-r237
```

- `--suite <name>` resolves `scripts/local/distributed-ci-suites/<name>.json`
  (script-relative, repo-local). `<name>` must match
  `^[a-z0-9][a-z0-9-]{2,63}$`; the resolved path must stay inside the suites
  directory. Missing/invalid JSON fails closed.
- Spec schema `w819.distributed-ci.suite.v1`; `suiteId` matches
  `^[a-z0-9][a-z0-9-]{2,79}$`; `files` is a non-empty list of 1..20 `.test.js`
  paths, each matching the existing test-path regex, no `..`/absolute paths, no
  duplicates. Every path is checked against the exact commit's git objects
  before anything runs. Specs are **data only** — `command`, `shell` or other
  unknown fields are ignored (the loader returns a fixed shape) and never
  executed.
- `--suite` cannot be combined with `--files` or `--suite-id` (usage error);
  omitting all three keeps the w819 default: `distributed-ci-pure-suite` with the
  same four files. Constants `DISTRIBUTED_CI_SUITE_ID` and
  `DISTRIBUTED_CI_TEST_FILES` are unchanged.
- When a named suite is selected, the exact spec bytes are copied to
  `suite-spec.json` inside the evidence dir (so it is covered by the frozen
  `artifactHashes` and by `SHA256SUMS.txt`), and `run-summary.json` records
  `suiteName` + `suiteSpecSha256`. The limits text now uses the actual file
  count (`6 selected pure test files`) instead of the old hard-coded four.

The named suite `device-b-expanded-pure-suite` (`suiteId`
`distributed-ci-expanded-pure-suite`, spec sha256
`fcba167147d415d2666494903595e33e6ddfc57c8d0ea6586f6bc9f93c752ab3`) lists:

```
packages/shall-product/test/worktreeOwnershipPlanner.test.js
packages/shall-product/test/mergeTrainMissionView.test.js
packages/shall-product/test/contextCompressionPlanner.test.js
packages/shall-product/test/ciCachePolicy.test.js
packages/shall-product/test/changeImpactPlanner.test.js
packages/shall-product/test/ciWorkloadPlacement.test.js
```

Local confirmation before the distributed run (same `node --test
--test-reporter=tap`, no `node_modules`): **385 tests, 385 pass, 0 fail, 0
skipped, 0 cancelled, TAP duration 79.48775 ms, exit 0**.

## 2. Real run r237 — placement, exact source, execution

Command evidence is in `reports/evidence/device-b-distributed-ci-r237/`; the
README there has the full field-by-field detail.

**Placement (real measured telemetry at run time):** `decision: placed`,
`deviceId: device-b-intel`, `reasonCode: placed`. Device B was eligible (x86_64,
12 cores, load1 2.1631, 6,072,778,752 B available memory, 295,672,152,064 B free
disk, thermal nominal derived from measured pmset CPU limits 100/100, AC 100%,
memory pressure nominal, CI running 0 / pending 0). Device A was blocked with
real-gap codes only: `defer_unknown_telemetry` (no pmset CPU record → thermal
null), `defer_unknown_telemetry` (CI running/pending unprobed → null),
`defer_architecture_mismatch` (arm64 vs required x86_64), `defer_kiorly_priority`
(Kiorly unobservable → conservatively active+foreground), `defer_ci_capacity`
(capacity 2, running/pending null). Workload fingerprint
`w819-ci:5257b8ce22dcac55f68eb5c1f0db1f5bbd2aba3403268c276cbda8656d157d5e`.

**Exact source on B:** incremental bundle with dynamically resolved prerequisite
`1db46c9113133fe33e8fa5cf1c3b6bea33a0a235` (nearest local ancestor present in the
remote bare repo; 13 commits behind HEAD; 574,407 bytes; sha256
`7bda7766…`) — not hard-coded; `32c6857b…` was also present (14 behind) so the
closer prerequisite won. Uploaded to
`~/vanthor/repos/w819-e3d06c629471.bundle`, fetched as
`refs/vanthor-ci/e3d06c629471…`, and created a **new** detached worktree
`/Users/shall/vanthor/work/vanthor-e3d06c629471899d19cf2804aa5cd6487b01ecf5`
(no existing worktree disturbed). Pre- and post-run verification: HEAD
`e3d06c62…`, tree `4fddf5ba…`, SOURCE_COMMIT matches, 6 file sha256 equal the
local git blobs, ls-tree equal, status only `?? SOURCE_COMMIT`.

**Execution on B:** existing unchanged w786 runner
(`~/vanthor/worker/vanthor-remote-job-runner.mjs`, sha256
`94ede4b287c67b187033a296b3901e85dd5a670c068005647b06b25e3778845f`) ran
`/usr/local/bin/node --test --test-reporter=tap` on the six files in that
worktree.

| Field | Value |
|---|---|
| jobId / attempt | `w828-distributed-ci-e3d06c62-r237` / 1 |
| status / exit / timedOut | completed / 0 / false |
| **tests / pass / fail / skipped / cancelled / todo** | **385 / 385 / 0 / 0 / 0 / 0** |
| TAP duration_ms / runner durationMs | 274.66878 / 383.867 |
| startedAt → finishedAt (UTC) | 2026-12-26T02:06:02.189Z → 2026-12-26T02:06:02.573Z |
| stdout sha256 | `a01f59d6003a732ff4e0be97bf30dda057bb3de74a014530617d56da0a519d38` |
| stderr | empty (0 bytes) |
| logDigest (combined log) | `sha256:cf2e5f552fc5e14dc0fd63221abc7f9bb88d2ac585309e881a08e8b97edb33c7` |
| evidence digest | **`sha256:dfa1f5575436cc3ada4107ecc3dd20ed9f409bab2d7cbddea1489cb7f9aadb04`** |
| validation | `{valid: true, code: "evidence/valid"}` |
| outcomes | `{pass: 3, fail: 0, skip: 0}` (three mandatory check records; test check carries 385/385) |

Evidence: `ev-e3d06c62-x86_64-vanthor-intel-worker-distributed-ci-expanded-pure-suite`,
commit `e3d06c62…`, tree `4fddf5ba…`, base `32c6857b…`, `artifactHashes` = 30
entries (24 pre-seal file artifacts + six `suite/…` hashes), `logDigest` above. Checks:
`distributed-ci-expanded-pure-suite-unit` (test, pass),
`source-commit-bound` (security, pass), `native-architecture-confirmed`
(architecture, pass).

## 3. Idempotent rerun

A second invocation with the **same jobId/commit/suite** went to a throwaway
`--evidence-dir /tmp/w828-idem-evidence` so the canonical sealed record was not
overwritten. Result in `verification/idempotent-rerun.json`:
`driver: {starts: 0, adoptedExisting: true}` (first run: starts 1,
adoptedExisting false); the w786 status returned the completed result, no start
was issued, remote `attempts.ndjson` stayed at 2 lines, timestamps/attempt are
identical, raw logs are byte-identical, and the source worktree was reused. The
rerun rebuilt valid evidence with digest
`sha256:3418ca8445b5f5e46cc49393e76d3ca087b59012e698a07a0784fa745f3c85e4`
(difference = re-measured controller-side baseline/telemetry; remote result
identical). The canonical evidence digest did not change.
`verification/idempotent-rerun.json` and `README.md` were added after sealing and
are covered by `SHA256SUMS.txt`, not by the frozen `artifactHashes`.

## 4. Tests / checks

- `node --test packages/shall-product/test/distributedCIRunner.test.js` — 13 pass
  (w819 tests, unchanged).
- `node --test packages/shall-product/test/distributedCISuiteSpec.test.js` — 6
  pass (new: default preserved, named suite resolves to six files, unsafe
  suite names/file lists fail closed, malformed specs rejected + valid custom
  spec is data-only, r237 evidence replay/validation + 385-count check,
  SHA256SUMS coverage).
- Together: **19 tests, 19 pass, 0 fail**.
- Expanded suite on Device B: **385 tests, 385 pass, 0 fail** (above).
- `shasum -a 256 -c SHA256SUMS.txt` in the evidence dir: 29 files OK.
- Repo secret scan, `git diff --check` and staged-diff check run before commit.

## 5. Reproduce

```bash
node scripts/local/distributed-ci-runner.mjs \
  --job-id w828-distributed-ci-e3d06c62-r237 \
  --commit e3d06c629471899d19cf2804aa5cd6487b01ecf5 \
  --suite device-b-expanded-pure-suite \
  --evidence-dir reports/evidence/device-b-distributed-ci-r237
```

`--plan-only` stops after telemetry + placement (no remote writes). Reproducing
the full run regenerates controller-side baseline/telemetry and therefore a
different evidence digest; the committed `evidence-x86_64.json` is the sealed
record of the first real run.

## 6. Limits / honesty

- Only the six selected pure test files ran; no L4/full suite, no install, no
  cloud, no credentials, no Kiorly. No `node_modules` was needed.
- This is **CI execution evidence only** — no merge-gate policy, review,
  ownership or authorization was evaluated and no merge is claimed.
- Device A Kiorly is unobservable → conservatively busy; A's thermal and CI
  state gaps fail closed. B's thermal is derived from measured pmset CPU limits.
- The local baseline is only an estimate source; the CI result is Device B only.
- `baseSha` is the commit's first parent; `branch` is this worker's local branch.
- Named suite specs are repo-local data; the runner never accepts a command,
  shell string, binary path or arbitrary file list from an untrusted source.
