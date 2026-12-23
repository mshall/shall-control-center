# V10 R05 / SW-482 — fault evidence fingerprints refresh 2 on current main

> **Status:** REFRESHED / FIXTURE_TESTED — **w417 8/8, w434 13/13, w436 6/6 tests pass; facts, mappings and digests unchanged; strict report verdict still `fail`; R05 remains BLOCKED.**
> **Task:** `SW-482/R05` · **Branch:** `swarm/v10-r05-fault-evidence-fingerprints-refresh-2` · **Base:** `86f37fc5f5414f1643c9e3adbaa47ef05ddf7ca7`
> **Worktree:** `.worktrees/worker-482-fault-refresh-2` · **Timeline:** tree `tree-5b69afa374319480`, task `SW-482/R05`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Provenance chain:** SW-426 → SW-434 → SW-471 → **SW-482** (all prior refresh blocks kept as history)

> **Evidence label:** REFRESHED / FIXTURE_TESTED for the SW-417, SW-434 and
> SW-436 evidence. This is an evidence-maintenance refresh only: no source
> file was edited, no fact/mapping/digest/verdict was changed, and this is
> **not** live qualification, **not** an R05 pass and **not** self-certification.

## 1. Scope — three test files, three evidence JSONs, one new doc; zero source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | SW-482 header note; `fingerprintRefreshW482` assertions; the prior SW-426 → SW-434 → SW-471 chain now continues through W482 to the current bytes. Still **8** tests. No fixture/mapping/invariant/report logic changed. |
| `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | SW-482 header note; `fingerprintRefreshW482` assertions plus chain checks; direct source-byte checks for app.js and the w417 test. Still **13** tests. |
| `apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | SW-482 header note; `fingerprintRefreshW482` assertions (w417 evidence JSON + this test's own fingerprint) and w442/W471-chain check. Still **6** tests. |
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` | Re-pinned 2 stale `referencedFileFingerprints` entries (app.js, own test); added `fingerprintRefreshW482`. All facts/digests/counts/verdict unchanged. |
| `reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json` | Re-pinned 4 stale `referencedFileFingerprints` entries (app.js, w417 test, w417 evidence JSON, own test); added `fingerprintRefreshW482`. All facts/digests/counts/claims unchanged. |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` | Re-pinned 2 stale `referencedFileFingerprints` entries (w417 evidence JSON, own test); added `fingerprintRefreshW482` carrying the w442 and W471 chain. All facts/mappings/counts/report digest unchanged. |
| `docs/implementation/workstreams/v10-r05-fault-evidence-fingerprints-refresh-2.md` | **NEW** — this handoff. |

No edit to `runWatchdog.js`, `app.js`, `faultLab.js`, `offlineOutbox.js`,
`failover.js`, `v7Runtime.js`, `promptQueueOperations.js`, routes, UI, schema,
migrations, existing docs, source manifest, evidence ledger, CP or any other
test. No merge, rebase or push.

## 2. Cause — stale source pins after SW-473, not behavior failures

On base `86f37fc5`, before this refresh the three scoped files were at
**25 pass / 2 fail**: the w417 evidence-json test and the w434 evidence-json
test each failed only the first fingerprint-byte assertion for `app.js`
(`997349 !== 997382`). No behavior test failed. The w436 suite passed at base
because its fingerprint list pins the w417 evidence JSON, not `app.js`
directly; refreshing the w417 evidence JSON (pin + provenance block) makes
that cascaded pin stale, and the provenance edits change each test's own bytes.

| Source change after the previous refresh | File | Bytes before → after |
|---|---|---|
| SW-473 (`a898508c`; merged `8a28ccaf`) — plugin action route wired through the action boundary | `apps/local-runtime/src/app.js` | 997349 → **997382** |
| SW-482 provenance assertion edit (self-pin cascade) | `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | 62378 → **65723** |
| SW-482 provenance assertion edit (self-pin cascade) | `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | 43908 → **46396** |
| SW-482 provenance assertion edit (self-pin cascade) | `apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | 82814 → **84828** |

`app.js` before = `997349` /
`c47bc27295b2c5c299c00a32a427d8af4aecf26a20f1449ad1063b4e137e51c6`;
after = `997382` /
`79d7231859396f9f841fa08ed39458b9afa27e0ff840694ad5e0cfa70a827877`.

No other fingerprinted source changed: `runWatchdog.js` (45352 /
`61daf23a…a2e6e44b`), `faultLab.js`, `failover.js`, `v7Runtime.js`,
`offlineOutbox.js`, `migrate.js` and the w400 evidence/test/doc pins are
byte-identical to SW-471.

## 3. Refresh — actual current bytes, chained from the historical blocks

The tests have no evidence-rewrite environment switch, so this refresh is a
**minimal re-pin to the actual bytes and SHA-256 on current main**. Every
fingerprint is recomputed and asserted by the tests against the live files.
Prior refresh blocks (`fingerprintRefresh`, `fingerprintRefreshW434`,
`fingerprintRefreshW471`, `w417Refresh`, `w442Refresh`) stay recorded as
history; new `fingerprintRefreshW482` blocks carry `before -> after` so the
chain remains verifiable.

### 3.1 w417 evidence (`reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json`)

| Path | Before | After |
|---|---|---|
| `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | 62378 / `35d7017b…e466d3a` | **65723 / `cba45baf…6495afa5`** |
| `apps/local-runtime/src/app.js` | 997349 / `c47bc272…e137e51c6` | **997382 / `79d72318…a827877`** |

Unchanged: **7** (faultLab.js, runWatchdog.js, failover.js, v7Runtime.js,
w400 evidence, w400 test file, w400 doc). `unchangedFingerprintCount: 7`.
Full after hashes: test `cba45bafdc8a81186f1b20c1805b05eced5a32686741bab5d873e6cf6495afa5`;
app.js `79d7231859396f9f841fa08ed39458b9afa27e0ff840694ad5e0cfa70a827877`.

### 3.2 w434 evidence (`reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json`)

| Path | Before | After |
|---|---|---|
| `apps/local-runtime/src/app.js` | 997349 / `c47bc272…e137e51c6` | **997382 / `79d72318…a827877`** |
| `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | 62378 / `35d7017b…e466d3a` | **65723 / `cba45baf…6495afa5`** |
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` | 48423 / `fb47be52…74fa077` | **50906 / `e37c4290…ce72c81`** |
| `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | 43908 / `4a80b48b…74cfb733` | **46396 / `47de6fae…a4e24024`** |

Unchanged: **8**. `unchangedFingerprintCount: 8`. The `w417Refresh` and
`fingerprintRefreshW471` blocks stay as history; the new W482 block carries
997349 → 997382 for app.js and the three self/cascade pins above.
Full after hashes: w417 JSON
`e37c4290bde7158f62bb2129f118de2519c083579f4caa9795fe63f61ce72c81`;
w434 test `47de6fae9f2c69d4507c998ce36ae3e36779ab4291ee2d799a4816a1a4e24024`.

### 3.3 w436 evidence (`reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json`)

| Path | Before | After |
|---|---|---|
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` | 48423 / `fb47be52…74fa077` | **50906 / `e37c4290…ce72c81`** |
| `apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | 82814 / `716a90a6…385e39ac` | **84828 / `ba68deb0…c1e7eba0b`** |

Unchanged: **10**. `unchangedFingerprintCount: 10`. The
`w442Refresh.w417FingerprintRefresh.after` value (45698 / `2961f479…`) stays
as history; the W471 block carries 45698 → 48423 and the W482 block carries
48423 → 50906 (`e37c4290bde7158f62bb2129f118de2519c083579f4caa9795fe63f61ce72c81`).
Full after hash for this test:
`ba68deb0d5a6809b05b4e124621fe81cb7a881b9aa503ee1d12d732c1e7eba0b`.

### 3.4 Chain assertions added (no assertion weakened or removed)

- w417 test: W426 `after` == W434 `before`; W434 `after` == W471 `before`;
  W471 `after` == W482 `before` for paths W482 changed (for runWatchdog.js,
  unchanged by W482, W471 `after` == current); W482 `after` == current
  `referencedFileFingerprints`; all four hashes differ along the chain; W482
  app.js `before` is pinned to 997349 / `c47bc272…e137e51c6` and `after` to
  997382 / `79d72318…a827877`. Existing W426/W434/W471 field assertions
  (task, base, counts, digests) remain.
- w434 test: W434 app/test `after` == W471 `before`; W471 `after` == W482
  `before`; W482 `after` == current w417 pin; direct byte/SHA checks for
  app.js, the w417 test file, and the W482 changed paths. Existing
  `before == SW-426 after` assertion remains.
- w436 test: w442 `after` == W471 `before`; W471 `after` == W482 `before`;
  W482 `after` == current w417 pin; every changed path's `after` == its
  recorded fingerprint and differs from its `before`. Existing fingerprint,
  mapping, digest and boundary assertions remain.

## 4. Facts, mappings and digests — unchanged (re-derived by the tests)

| Evidence | Plan digest | Report digest / counts | Verdict |
|---|---|---|---|
| w417 | `sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac` (unchanged) | `sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c` — scenarios 9 / passed 1 / failed 0 / blocked 8; criteria 31 / passed 8 / failed 0 / missing 23; observations 8; negative controls 8 detected, 23 missing, 0 missed | **`fail`**; R05 blocked; selfCertified false |
| w434 | w417 plan digest unchanged; 13 validation tests, 12 claims all `pass` | w417 report digest unchanged; no new report digest; 13/13 tests live | PASS WITH LOW OBSERVATIONS (W434-O1/O2 fixed by SW-448; evidence text unchanged) |
| w436 | `sha256:4613ef25aefe13debc8d32cce644bc962bfd55fd319ba1b7d78edf721e082011` (unchanged) | `sha256:8f663e2b206df9caf6a899b8ab2341b6690ff2edf0852860e4499d0a37df8455` — scenarios 9 / passed 3 / failed 0 / blocked 6; criteria 31 / passed 11 / failed 0 / missing 20; observations 11; negative controls 11 detected, 20 missing, 0 missed | **`fail`**; R05 blocked |

**disk_pressure remains 3/3 mapped** (real SQLITE_FULL positive fixture +
broken controls) and the w436 report digest is exactly the SW-442 value above.
**R05 ledger counts unchanged: 3/9 scenarios pass, 11/31 criteria, 6/9
blocked, 40 blockers.** No fact, mapping, invariant, count, blocker count or
verdict was edited. All tests re-derive the fixture facts and compare them to
the evidence JSON.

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
| Secret scan | **passed — 1936 tracked + untracked text files, 0 findings** (current tree, includes the 6 modified files and this new doc) |
| Full workspace suite | not run (optional; heavy) — targeted tests above only |

## 6. Limits

- Evidence-maintenance only: no product behavior, gate, mapping, fact,
  invariant, digest or verdict changed. Evidence labels and open gaps remain:
  w417 still 1/9 scenarios passed / 8 of 31 criteria; w436 still 3/9 scenarios
  passed / 11 of 31 criteria; both strict reports still `fail`, R05 blocked
  (40 blockers).
- Pins bind evidence to this exact validated tree only. Any later change to a
  fingerprinted module, test, evidence file or doc requires a fresh refresh;
  this refresh does not make the evidence immutable.
- The refresh is **provenance chaining**, not a new independent review. It
  re-runs the existing tests; it does not re-qualify behavior under live
  conditions. Not an R05 pass, not a GO.
- Historical prose/docs out of scope still quote earlier hashes and were not
  edited (for example `docs/implementation/workstreams/v10-r05-additional-fault-evidence.md`,
  `v10-r05-watchdog-quota-validation.md`, `v10-r05-remaining-fault-scenarios.md`,
  `v10-r05-fault-evidence-fingerprints-refresh.md`,
  `v7-offline-outbox-disk-pressure-retry.md` and its evidence JSON). They are
  historical snapshots; the machine-checked fingerprints live in these three
  evidence JSONs and their tests.
- One host (macOS arm64), Node v24.15.0. No merge/rebase/push performed; the
  Lead owns integration, source manifest, evidence ledger and CP.
