# V10 R05 / SW-488 — evidence timestamp correction and cascading fingerprint chain fix

> **Status:** FIXED / FIXTURE_TESTED — **W480-F1 (Medium) and W480-F2 (Low) are FIXED; w417 8/8, w434 13/13, w436 6/6 and the w480 chain test 9/9 pass; the 109-test related set passes; secret scan clean.** Counts, plan/report digests, report truth and the strict `fail` verdicts are unchanged. **w417 is still fail (1/9 scenarios, 8/31 criteria, 23 missing, 46 blockers); w436 is still fail (3/9, 11/31, 20 missing, 40 blockers). R05 remains BLOCKED.**
> **Task:** `SW-488/R05` · **Branch:** `swarm/v10-r05-evidence-timestamp-chain-fix` · **Base:** `0a5d36fa0fc64fccfcb2c5cf3c7a999f4a76bb10`
> **Worktree:** `.worktrees/worker-488-r05-timestamp-fix` · **Timeline:** tree `tree-5b69afa374319480`, task `SW-488/R05`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Provenance chain:** SW-426 → SW-434 → SW-471 → SW-482 → **SW-488** (all earlier refresh blocks retained as history)

> **Evidence label:** FIXED / FIXTURE_TESTED for the evidence-chain findings. This is
> an evidence repair and provenance refresh only: **no product source was edited**,
> no report fact, mapping truth, count, digest or verdict was changed, and this is
> **not live qualification, not an R05 pass and not self-certification**.

## 1. Scope — 12 modified files + 1 new doc; zero source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | SW-488 header; asserts every stored `observedAt` equals the fixed `10:00:09Z` clock and is `>= predeclaredAt`; **strict replay** of the stored mappings with no clock override must be accepted and re-derive digest/counts; W488 chain assertions. Still **8** tests. |
| `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | SW-488 header; W488 assertions for the w417 cascade and its own evidence JSON. Still **13** tests. |
| `apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | SW-488 header; W488 chain assertions (W471 → W482 → W488) and own evidence refresh checks. Still **6** tests. |
| `apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js` | W480-F1 test now requires accepted strict replay and the fixed timestamps (no `assert.throws` expectation); W480-F2 test now requires the doc-top supersession note and retained history; chain test knows **W482 and W488**; repaired W471 committed-history lookup; checks all 48 fingerprints (33 + w480's 15). Still **9** tests. |
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` | All **16** mapping `observedAt` values corrected; SW-488 amendment added; w417 test pin refreshed; `fingerprintRefreshW488` added. |
| `reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json` | 5 cascaded pins refreshed; `fingerprintRefreshW488` added (7 unchanged). |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` | 3 cascaded pins refreshed; `fingerprintRefreshW488` added (9 unchanged). |
| `reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json` | 15 own pins refreshed to current bytes (W482 state included); `fingerprintRefreshW488` added; W480-F1/F2 marked `fixed` with `fixedBy: SW-488/R05` and resolution; chain metadata updated. |
| `docs/implementation/workstreams/v10-r05-additional-fault-evidence.md` | **Top supersession note** with current counts/digest and the W480-F1 timestamp fix; historical pre-SW-425 snapshot left intact. |
| `docs/implementation/workstreams/v10-r05-watchdog-quota-validation.md` | Top SW-488 provenance note. |
| `docs/implementation/workstreams/v10-r05-remaining-fault-scenarios.md` | Top SW-488 provenance note. |
| `docs/implementation/workstreams/v10-r05-evidence-chain-validation.md` | SW-488 remediation note; findings marked FIXED with resolutions; fingerprint/chain paragraphs updated. |
| `docs/implementation/workstreams/v10-r05-evidence-timestamp-chain-fix.md` | **NEW** — this handoff. |

No edit to `faultLab.js`, `runWatchdog.js`, `failover.js`, `offlineOutbox.js`,
`promptQueueOperations.js`, `app.js`, routes, UI, schema, migrations, the source
manifest, ledgers, CP or any other test/doc. No merge, rebase or push.

## 2. W480-F1 — FIXED (Medium): w417 stored `observedAt` now matches the fixed clock

Before SW-488 every w417 mapping stored `observedAt = 2026-12-23T06:00:09.000Z`,
before the plan `predeclaredAt = 2026-12-23T09:00:00.000Z`; replaying the stored
mappings raised `faultLab/observation-before-plan`. The w417 test/doc already fixed
the observations at `2026-12-23T10:00:09.000Z` (`T0 = 10:00:00Z`, `OBSERVED_AT =
T0 + 9_000`).

- **Fix:** all **16** `mappings[*].observation.observedAt` and
  `mappings[*].negativeControl.observedAt` values are now
  **`2026-12-23T10:00:09.000Z`** (8 observations + 8 negative controls).
- **Strict replay check (added, not weakened):** the w417 test rebuilds the report
  from the evidence JSON's own mappings **with no `observedAt` override** via
  `predeclareFaultLabPlan` + `evaluateFaultLabRun`; it asserts faultLab accepts the
  observations (no observation-before-plan), re-derives plan digest
  `sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac`,
  report digest
  `sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c`,
  every count, all 46 blockers, and `verifyFaultLabReport(report).valid === true`.
  It also asserts every stored timestamp equals the fixed clock and is `>=` the
  plan `predeclaredAt`, and that no `06:00:09Z` remains.
- **Truth preserved:** report digest, counts, blocker codes, scenario statuses,
  pass/fail verdicts and `R05 BLOCKED` are exactly unchanged. EvaluatedAt stays
  `2026-12-23T10:10:00.000Z` (1798020600000).
- **w480 chain test updated:** it previously asserted that stored replay throws and
  that `06:00:09Z` was stored. It now asserts the fixed state and exact replay; the
  finding record in the evidence JSON is `status: fixed`, `fixedBy: SW-488/R05`.

## 3. W480-F2 — FIXED (Low): w417 doc top now supersedes the stale counts

The original w417 handoff doc keeps its pre-SW-425 snapshot as history. A top
blockquote now states, before §1:

- current state after the SW-425/P1-04/R05 amendment (`G-W417-5`): **verdict
  `fail`; 1/9 scenarios passed** (`duplicate_events` only), **8/31 criteria
  passed, 23 missing**, 8 observations, 8 negative controls detected (23 missing,
  0 missed), **46 blocking blockers** (23 `faultLab/evidence-missing` + 23
  `faultLab/negative-control-missing`);
- current report digest
  `sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c` and
  unchanged plan digest `sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac`;
- the W480-F1 `10:00:09Z` timestamp fix; and
- that the historical prose below (including the old `9 / 22 / 0` criteria row,
  `44` blockers row and superseded digest
  `sha256:1b4047b25e046246bf1be3b2e6670e62686d619a4b8f3de0470eca00d1dec231`) is
  retained as history and is superseded.

The w480 chain test now asserts this top note, the current counts/digest and the
retained history; the w417 JSON `amendments` records the SW-488 fix.

## 4. Cascading fingerprint refresh — W482 state included, no assertion weakened

`refreshedAt` on all new blocks: `2026-12-23T06:35:18Z`. Every new block is
`fingerprintRefreshW488`, `task: SW-488/R05`, `sourceEdits: 0`,
`factsChanged: false`, `countsChanged: false`, `planDigestUnchanged: true`,
`reportDigestUnchanged: true`, with the unchanged plan/report digests.
`before -> after` chains continue from W482; earlier W426/W434/W471/W482 blocks are
untouched history.

| Evidence | Changed pins | Unchanged | Key transitions (bytes) |
|---|---:|---:|---|
| w417 | 1 | 8 | w417 test `65723 → 71932` |
| w434 | 5 | 7 | w417 JSON `50906 → 54661`; w417 test `65723 → 71932`; w417 doc `20335 → 22048`; w434 test `46396 → 50362`; w434 doc `18624 → 19070` |
| w436 | 3 | 9 | w417 JSON `50906 → 54661`; w436 test `84828 → 87511`; w436 doc `27053 → 27481` |
| w480 | 11 | 4 | all six w417/w434/w436 JSON/test pins cascaded from the pre-W482 values recorded by w480; w480 test `41048 → 50567`; w480 doc `15138 → 18427`; the three test files and docs above |

All **48** recorded current fingerprints (w417 9 + w434 12 + w436 12 + w480 15)
match actual bytes/SHA-256. The w480 chain test now checks its own 15 pins too.
Chain assertions cover **W426 → W434 → W471 → W482 → W488** for w417,
**W471 → W482 → W488** for w434 and **w442 → W471 → W482 → W488** for w436,
including exact byte/SHA continuity (W482's legacy `before.path` extra key is
normalized only for comparison). The W471 committed-history check now finds the
commit that introduced W471 and the last evidence-file commit before it, then
asserts W471 `before` equals those committed bytes and `after` equals the next
refresh's `before` or current bytes. No prior assertion was removed.

## 5. Verification (SW-488 reruns)

| Check | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | **tests 8 · pass 8 · fail 0 · skipped 0 · exit 0** |
| `node --test apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | **tests 13 · pass 13 · fail 0 · skipped 0 · exit 0** |
| `node --test apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | **tests 6 · pass 6 · fail 0 · skipped 0 · exit 0** |
| `node --test apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js` | **tests 9 · pass 9 · fail 0 · skipped 0 · exit 0** |
| four-file combined scoped run | **tests 36 · pass 36 · fail 0 · skipped 0 · exit 0** |
| related set (runWatchdog*.test.js, failover tests, faultlab-validation, disk-pressure-retry, v7-e3-fixes) | **tests 109 · pass 109 · fail 0 · skipped 0 · exit 0** |
| `npm run secret-scan` | **passed — 1950 tracked text files, 0 findings** (current tree; includes the new doc) |

```bash
node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js \
  apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js \
  apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js \
  apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js

node --test packages/shall-execute/test/runWatchdog*.test.js \
  packages/shall-router/test/failover.test.js \
  packages/shall-router/test/failoverRouting.test.js \
  apps/local-runtime/test/v10-r05-faultlab-validation.test.js \
  apps/local-runtime/test/v7-offline-outbox-disk-pressure-retry.test.js \
  apps/local-runtime/test/v7-e3-fixes.test.js

npm run secret-scan
```

The full workspace suite was not re-run for SW-488 (the original SW-480 audit's
full-suite result remains as historical context in its doc); no failure is waived.

## 6. Limits

- Evidence repair only: no product behavior, gate, mapping truth, invariant, count,
  digest or verdict changed. w417 remains `fail` (1/9, 8/31, 23 missing, 46
  blockers) and w436 remains `fail` (3/9, 11/31, 20 missing, 40 blockers); R05 is
  **still BLOCKED**. Not an R05 pass, not a live qualification, not a GO.
- The timestamp correction fixes serialization of the intended fixed clock; it does
  not re-run the w417 fixtures or add live/system fault evidence. Observations
  remain synthetic/injected. The stale `06:00:09Z` value is gone from current
  mappings and is recorded only as history in this doc.
- Fingerprint equality is exact for this commit only; any later edit to a
  fingerprinted file needs another chained refresh. The W480 audit's historical
  full-suite/package numbers are not re-vouched by SW-488.
- One host (macOS arm64), Node v24.15.0. No merge/rebase/push; the Lead is integrator.
