# V10 R05 / SW-471 — fault evidence fingerprints refresh on current main

> **Status:** REFRESHED / FIXTURE_TESTED — **w417 8/8, w434 13/13, w436 6/6 tests pass; facts, mappings and digests unchanged; strict report verdict still `fail`; R05 remains BLOCKED.**
> **Task:** `SW-471/R05` · **Branch:** `swarm/v10-r05-fault-evidence-fingerprints-refresh` · **Base:** `bfcfeeace7b6a01f9282ffa6a4e6df9891b172f6`
> **Worktree:** `.worktrees/worker-471-fault-evidence-refresh` · **Timeline:** tree `tree-5b69afa374319480`, task `SW-471/R05`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

> **Evidence label:** REFRESHED / FIXTURE_TESTED for the SW-417, SW-434 and
> SW-436 evidence. This is an evidence-maintenance refresh only: no source
> file was edited, no fact/mapping/digest/verdict was changed, and this is
> **not** live qualification, **not** an R05 pass and **not** self-certification.

## 1. Scope — three test files, three evidence JSONs, one new doc; zero source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | SW-471 header note; `fingerprintRefreshW471` assertions; the prior SW-426 → SW-434 chain now continues through W471 to the current bytes. Still **8** tests. No fixture/mapping/invariant/report logic changed. |
| `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | SW-471 header note; `fingerprintRefreshW471` assertions plus chain checks; direct source-byte checks for runWatchdog.js and the w417 test. Still **13** tests. |
| `apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | SW-471 header note; `fingerprintRefreshW471` assertions (w417 evidence JSON + this test's own fingerprint) and w442-chain check. Still **6** tests. |
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` | Re-pinned 3 stale `referencedFileFingerprints` entries (runWatchdog.js, app.js, own test); added `fingerprintRefreshW471`. All facts/digests/counts/verdict unchanged. |
| `reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json` | Re-pinned 5 stale `referencedFileFingerprints` entries (runWatchdog.js, app.js, w417 test, w417 evidence JSON, own test); added `fingerprintRefreshW471`. All facts/digests/counts/claims unchanged. |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` | Re-pinned 2 stale `referencedFileFingerprints` entries (w417 evidence JSON, own test); added `fingerprintRefreshW471` carrying the w442 chain. All facts/mappings/counts/report digest unchanged. |
| `docs/implementation/workstreams/v10-r05-fault-evidence-fingerprints-refresh.md` | **NEW** — this handoff. |

No edit to `runWatchdog.js`, `app.js`, `faultLab.js`, `offlineOutbox.js`,
`failover.js`, `v7Runtime.js`, `promptQueueOperations.js`, routes, UI, schema,
migrations, existing docs, source manifest, evidence ledger, CP or any other
test. No merge, rebase or push.

## 2. Cause — stale source pins after later merges, not behavior failures

On base `bfcfeeac`, before this refresh the three scoped files were at
**25 pass / 2 fail**: w417 evidence-json test and w434 evidence-json test each
failed only the first fingerprint-byte assertion (`runWatchdog.js 44741 !==
45352`). No behavior test failed.

| Source change after the previous refresh | File | Bytes before → after |
|---|---|---|
| SW-448 (`c81f31af`) and SW-459 (`7e35e6f6`) | `packages/shall-execute/src/runWatchdog.js` | 44741 → **45352** |
| SW-461 (`bec88e27`), SW-445 (`75314e64`), SW-428 (`01607a04`) | `apps/local-runtime/src/app.js` | 996449 → **997349** |
| SW-448 (`c81f31af`) | `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | 40749 → **43908** (defect-assertion wording/expectations updated by the fix) |

`runWatchdog.js` before = `44741` /
`315c711c77c72cc1c2d415b77593d3c9489e16e6a787a4732c44e0a0b9055b37`;
after = `45352` /
`61daf23a3feda2a81d4a697ed696edd6ae8d6a91fed864cebcd0b06dc2a6e44b`.
`app.js` before = `996449` /
`1daea79681ea424d98a44f36d71c744b6034bc3b20c15c575a21f701ac412941`;
after = `997349` /
`c47bc27295b2c5c299c00a32a427d8af4aecf26a20f1449ad1063b4e137e51c6`.

The remaining stale entries are self-inflicted provenance edits (documented
below), not source drift.

## 3. Refresh — actual current bytes, chained from the historical blocks

The tests have no evidence-rewrite environment switch, so this refresh is a
**minimal re-pin to the actual bytes and SHA-256 on current main**. Every
fingerprint is recomputed and asserted by the tests against the live files.
Prior refresh blocks (`fingerprintRefresh`, `fingerprintRefreshW434`,
`w442Refresh`) stay recorded as history; new `fingerprintRefreshW471` blocks
carry `before -> after` so the chain remains verifiable.

### 3.1 w417 evidence (`reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json`)

| Path | Before | After |
|---|---|---|
| `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | 59388 / `d7cc2059…1ddbe` | **62378 / `35d7017b…466d3a`** |
| `packages/shall-execute/src/runWatchdog.js` | 44741 / `315c711c…055b37` | **45352 / `61daf23a…2a6e44b`** |
| `apps/local-runtime/src/app.js` | 996449 / `1daea796…ac412941` | **997349 / `c47bc272…e137e51c6`** |

Unchanged: **6** (faultLab.js, failover.js, v7Runtime.js, w400 evidence,
w400 test file, w400 doc). `unchangedFingerprintCount: 6`.

### 3.2 w434 evidence (`reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json`)

| Path | Before | After |
|---|---|---|
| `packages/shall-execute/src/runWatchdog.js` | 44741 / `315c711c…055b37` | **45352 / `61daf23a…2a6e44b`** |
| `apps/local-runtime/src/app.js` | 996449 / `1daea796…ac412941` | **997349 / `c47bc272…e137e51c6`** |
| `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | 59388 / `d7cc2059…1ddbe` | **62378 / `35d7017b…466d3a`** |
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` | 45698 / `2961f479…f53a3cb` | **48423 / `fb47be52…74fa077`** |
| `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | 40749 / `b789fb2d…f16d2d10` | **43908 / `4a80b48b…74cfb733`** |

Unchanged: **7**. `unchangedFingerprintCount: 7`. The `w417Refresh` block
(`appBefore` 995342 → `appAfter` 996449) stays as history; the new W471 block
carries 996449 → 997349 and the other three changed files.

### 3.3 w436 evidence (`reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json`)

| Path | Before | After |
|---|---|---|
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` | 45698 / `2961f479…f53a3cb` | **48423 / `fb47be52…74fa077`** |
| `apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | 80334 / `a4230f39…d9f5e539d` | **82814 / `716a90a6…385e39ac`** |

Unchanged: **10**. `unchangedFingerprintCount: 10`. The
`w442Refresh.w417FingerprintRefresh.after` value (45698 / `2961f479…`) stays
as history and is asserted equal to the W471 `before` value; the W471 block
carries the chain to the current w417 JSON (48423 /
`fb47be523a6d1b46bc9e7bc4f536d5a9d6c2c3c5bd0a180ff3802176d74fa077`).

### 3.4 Chain assertions added (no assertion weakened or removed)

- w417 test: W426 `after` == W434 `before`; W434 `after` == W471 `before`;
  W471 `after` == current `referencedFileFingerprints`; all four hashes differ
  along the chain; W471 runWatchdog `before` is pinned to 44741 / `315c711c…`.
  Existing W426/W434 field assertions (task, base, counts, digests) remain.
- w434 test: W434 app/test `after` == W471 `before`; W471 `after` == current
  w417 pin; direct byte/SHA checks for app.js, runWatchdog.js and the w417
  test file. Existing `before == SW-426 after` assertion remains.
- w436 test: w442 `after` == W471 `before`; W471 `after` == current w417 pin;
  every changed path's `after` == its recorded fingerprint and differs from
  its `before`. Existing fingerprint, mapping, digest and boundary assertions
  remain.

## 4. Facts, mappings and digests — unchanged (re-derived by the tests)

| Evidence | Plan digest | Report digest / counts | Verdict |
|---|---|---|---|
| w417 | `sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac` (unchanged) | `sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c` — scenarios 9 / passed 1 / failed 0 / blocked 8; criteria 31 / passed 8 / failed 0 / missing 23; observations 8; negative controls 8 detected, 23 missing, 0 missed | **`fail`**; R05 blocked; selfCertified false |
| w434 | w417 plan digest unchanged; 13 validation tests, 12 claims all `pass` | w417 report digest unchanged; no new report digest; 13/13 tests live | PASS WITH LOW OBSERVATIONS (W434-O1/O2 fixed by SW-448; evidence text unchanged) |
| w436 | `sha256:4613ef25aefe13debc8d32cce644bc962bfd55fd319ba1b7d78edf721e082011` (unchanged) | `sha256:8f663e2b206df9caf6a899b8ab2341b6690ff2edf0852860e4499d0a37df8455` — scenarios 9 / passed 3 / failed 0 / blocked 6; criteria 31 / passed 11 / failed 0 / missing 20; observations 11; negative controls 11 detected, 20 missing, 0 missed | **`fail`**; R05 blocked |

**disk_pressure remains 3/3 mapped** (real SQLITE_FULL positive fixture +
broken controls) and the w436 report digest is exactly the SW-442 value above.
No fact, mapping, invariant, count, blocker count or verdict was edited.
All tests re-derive the fixture facts and compare them to the evidence JSON.

## 5. Verification

```bash
# each scoped file, separately
node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js
node --test apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js
node --test apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js

# combined scoped run
node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js \
  apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js \
  apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js

# related watchdog/failover/offline tests
node --test packages/shall-execute/test/runWatchdog*.test.js \
  packages/shall-router/test/failover.test.js \
  packages/shall-router/test/failoverRouting.test.js \
  apps/local-runtime/test/v10-r05-faultlab-validation.test.js \
  apps/local-runtime/test/v7-offline-outbox-disk-pressure-retry.test.js \
  apps/local-runtime/test/v7-e3-fixes.test.js

# tracked + untracked (excluding git-ignored) secret scan
npm run secret-scan
```

| Check | Result |
|---|---|
| w417 test | **tests 8 · pass 8 · fail 0 · exit 0** |
| w434 test | **tests 13 · pass 13 · fail 0 · exit 0** |
| w436 test | **tests 6 · pass 6 · fail 0 · exit 0** |
| Combined scoped run | **tests 27 · pass 27 · fail 0 · skipped 0 · exit 0** |
| Related run (11 files) | **tests 109 · pass 109 · fail 0 · skipped 0 · exit 0** |
| Secret scan | **passed — 1911 tracked text files, 0 findings** (current tree only, includes the 7 scoped files) |
| Full workspace suite | not run (optional; heavy) — targeted tests above only |

## 6. Limits

- Evidence-maintenance only: no product behavior, gate, mapping, fact,
  invariant, digest or verdict changed. Evidence labels and open gaps remain:
  w417 still 1/9 scenarios passed / 8 of 31 criteria; w436 still 3/9 scenarios
  passed / 11 of 31 criteria; both strict reports still `fail`, R05 blocked.
- Pins bind evidence to this exact validated tree only. Any later change to a
  fingerprinted module, test, evidence file or doc requires a fresh refresh;
  this refresh does not make the evidence immutable.
- The refresh is **provenance chaining**, not a new independent review. It
  re-runs the existing tests; it does not re-qualify behavior under live
  conditions. Not an R05 pass, not a GO.
- Historical prose/docs out of scope still quote earlier hashes and were not
  edited (for example `docs/implementation/workstreams/v10-r05-additional-fault-evidence.md`,
  `v10-r05-watchdog-quota-validation.md`, `v10-r05-remaining-fault-scenarios.md`,
  `v7-offline-outbox-disk-pressure-retry.md` and its evidence JSON). They are
  historical snapshots; the machine-checked fingerprints live in these three
  evidence JSONs and their tests.
- One host (macOS arm64), Node v24.15.0. No merge/rebase/push performed; the
  Lead owns integration, source manifest, evidence ledger and CP.
