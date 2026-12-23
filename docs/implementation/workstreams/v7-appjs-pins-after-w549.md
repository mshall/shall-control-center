# V7.1 / SW-550 — app.js fingerprint refresh after SW-549 (R05 four evidence JSONs + w543 source digest)

> **Status:** FIXTURE_TESTED / PIN REFRESH — **R05 four-file 36/36, w543 wired graph validation 16/16, related watchdog/offline 109/109, secret scan clean.** All **48** recorded current R05 fingerprints were recomputed from file bytes; **22** changed and were chained in `fingerprintRefreshW550` (the other 26 are unchanged). Facts, mappings, `observedAt`, plan/report digests, counts, the W480-F1/F2 fixes and the strict `fail` verdicts are unchanged. **w417 remains `fail` (1/9 scenarios, 8/31 criteria, 23 missing, 46 blockers); w436 remains `fail` (3/9, 11/31, 20 missing, 40 blockers; disk_pressure 3/3).** R05 remains **BLOCKED**.
> **Task:** `SW-550/R05/P1-08` · **Branch:** `swarm/v7-appjs-pins-after-w549` · **Base:** `eaea455372fb968841f2cb67a18a3686c924c72b`
> **Worktree:** `.worktrees/worker-550-appjs-pins` · **Timeline:** tree `tree-5b69afa374319480`, task `SW-550/R05/P1-08`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Provenance chain (R05):** SW-426 → SW-434 → SW-471 → SW-482 → SW-488 → SW-496 → SW-520 → SW-529 → SW-533 → **SW-550** (all earlier refresh blocks retained as history)

> **Evidence label:** FIXTURE_TESTED / PIN REFRESH for provenance only.
> No product source was edited, no report fact, mapping truth, observation timestamp,
> count, plan/report digest or verdict changed, and this is **not live qualification,
> not an R05 pass and not self-certification**.

## 1. Scope — 15 modified files + 1 new doc; zero source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | SW-550 header; `fingerprintRefreshW550` chain assertions; still **8** tests |
| `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | SW-550 header; W550 assertions for the w417 cascade and its own evidence JSON; still **13** tests |
| `apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | SW-550 header; W550 cascade assertions; still **6** tests |
| `apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js` | W550 added to every chain block list; all 48 current fingerprints still checked; still **9** tests |
| `apps/local-runtime/test/v7-p108-project-graph-route-wired-validation.test.js` | `BASE_SOURCE_DIGESTS['apps/local-runtime/src/app.js']` re-pinned to current SHA-256; W550 provenance metadata added to the opt-in evidence object; **16** tests / **64** evaluations unchanged |
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` | app.js pin `999858 → 999901`; this test pin refreshed; `fingerprintRefreshW550` added (7 unchanged) |
| `reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json` | 6 cascaded pins refreshed; `fingerprintRefreshW550` added (6 unchanged) |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` | 3 cascaded pins refreshed; `fingerprintRefreshW550` added (9 unchanged) |
| `reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json` | 11 cascaded pins refreshed; `fingerprintRefreshW550` added (4 unchanged) |
| `reports/evidence/v71-p108-project-graph-route-wired-validation-2026-12-23.json` | `observed.source.baseSourceDigests['apps/local-runtime/src/app.js']` re-pinned to current SHA-256; `provenanceRefreshW550` added; **evaluations/findings/result unchanged** |
| `docs/implementation/workstreams/v10-r05-additional-fault-evidence.md` | Top SW-550 provenance note |
| `docs/implementation/workstreams/v10-r05-watchdog-quota-validation.md` | Top SW-550 provenance note |
| `docs/implementation/workstreams/v10-r05-remaining-fault-scenarios.md` | Top SW-550 provenance note |
| `docs/implementation/workstreams/v10-r05-evidence-chain-validation.md` | SW-550 provenance note; W550 chain coverage |
| `docs/implementation/workstreams/v71-p108-project-graph-route-wired-validation.md` | Top SW-550 provenance re-pin note (app.js digest only; runtimeBuildInfo.js deliberately not added) |
| `docs/implementation/workstreams/v7-appjs-pins-after-w549.md` | **NEW** — this handoff |

No edit to `app.js`, `runtimeBuildInfo.js`, `releaseProvenanceAdapter.js`,
`releaseRoute.js`, `faultLab.js`, `runWatchdog.js`, `failover.js`, `v7Runtime.js`,
`v7ProjectGraphWiring.js`, `projectGraphRoute.js`, `projectGraphAdapter.js`,
`projectDependencyGraph.js`, routes, UI, schema, migrations, the ledger JSON/MD or
any other test/doc. No merge, rebase or push.

## 2. Root cause — SW-549 changed app.js after the W533 pins

Main's merge `eaea4553` of SW-549's runtime build observation (`122640b9`) changed
`apps/local-runtime/src/app.js` from **999858** bytes
(`3028c997245d65f1d12295c55d11f5d68ce2bf3a989655c34adf7ffd8f2e067d`) to
**999901** bytes
(`f56818bfb9ce62cbe33628bd77b231706a1f978bdf2613e918cc083a7b749034`).
app.js line count is still 16276. The w417/w434 evidence JSONs and the w543
`BASE_SOURCE_DIGESTS` still held the old app.js pin, so the four R05 tests (fingerprint/chain
assertions) and the two w543 wiring-guard/final tests failed on the merged base
before this refresh.
No fixture, mapping, digest or verdict was stale; only provenance pins were.

SW-549 also added `apps/local-runtime/src/runtimeBuildInfo.js` (plus
`releaseProvenanceAdapter.js` / `releaseRoute.js` edits). **Decision (minimal):**
`runtimeBuildInfo.js` is **not** added to w543's `BASE_SOURCE_DIGESTS` — that
guard is the validated five-file graph-route source set
(`v7ProjectGraphWiring.js`, `projectGraphRoute.js`, `projectGraphAdapter.js`,
`projectDependencyGraph.js`, `app.js`); `runtimeBuildInfo.js` is unrelated to
the project-graph route and was never part of the validated slice. The R05
`referencedFileFingerprints` sets are likewise unchanged in membership — only
their recorded values were recomputed. No source file, including
`runtimeBuildInfo.js`, was edited.

## 3. R05 refresh — `fingerprintRefreshW550` on all four evidence JSONs

All four new blocks carry `task: SW-550/R05`, `worker: w550-appjs-pins`,
`branch: swarm/v7-appjs-pins-after-w549`, `worktree: .worktrees/worker-550-appjs-pins`,
`baseCommit: eaea455372fb968841f2cb67a18a3686c924c72b`,
`refreshedAt: 2026-12-23T10:30:44Z`, `sourceEdits: 0`, `factsChanged: false`,
`countsChanged: false`, `planDigestUnchanged: true`, `reportDigestUnchanged: true`,
the unchanged plan/report digests and `doc` pointing at this file. `before`
snapshots equal the previously recorded W533 after values; `after` snapshots
equal the current file bytes/SHA-256. Earlier W426…W533 blocks are untouched
history.

| Evidence | Changed pins | Unchanged | Key transitions (bytes) |
|---|---:|---:|---|
| w417 | 2 | 7 | app.js `999858 → 999901`; w417 test `90140 → 95563` |
| w434 | 6 | 6 | app.js `999858 → 999901`; w417 test `90140 → 95563`; w417 JSON `64441 → 66617`; w417 doc `24057 → 24559`; w434 test `69353 → 75270`; w434 doc `20986 → 21463` |
| w436 | 3 | 9 | w417 JSON `64441 → 66617`; w436 test `100806 → 104960`; w436 doc `29499 → 30001` |
| w480 | 11 | 4 | w417/w434/w436 JSONs (`64441→66617`, `44599→48262`, `58777→61420`); w417/w434/w436 tests (`90140→95563`, `69353→75270`, `100806→104960`); w480 test `60163 → 62547`; w417/w434/w436/w480 docs (`24057→24559`, `20986→21463`, `29499→30001`, `22568→23666`) |

All **48** recorded current fingerprints (w417 9 + w434 12 + w436 12 + w480 15)
match actual bytes/SHA-256; 22 entries changed across the four files (2+6+3+11),
26 unchanged. Chain assertions cover **W426 → W434 → W471 → W482 → W488 → W496 → W520 → W529 → W533 → W550**
for w417, **W471 → W482 → W488 → W496 → W520 → W529 → W533 → W550** for w434,
**w442 → W471 → W482 → W488 → W496 → W520 → W529 → W533 → W550** for w436, and the
w480 JSON/own pins. No assertion was dropped or weakened: current-state checks
were routed through W550 and additional W550 block assertions were added to each
of the four tests; the chain test still recomputes every fingerprint from bytes.

**Fixed history preserved:** W480-F1 (all 16 w417 mapping `observedAt` values
remain `2026-12-23T10:00:09.000Z`) and W480-F2 (the w417 doc top supersession
note) are unchanged. Facts, mappings, invariants, plan/report digests
(`sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac` /
`sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c` for
w417; `sha256:4613ef25aefe13debc8d32cce644bc962bfd55fd319ba1b7d78edf721e082011` /
`sha256:8f663e2b206df9caf6a899b8ab2341b6690ff2edf0852860e4499d0a37df8455` for
w436), counts and strict `fail` verdicts are unchanged.

## 4. w543 wired graph validation — app.js source digest re-pin only

| Item | Before | After |
|---|---|---|
| `BASE_SOURCE_DIGESTS['apps/local-runtime/src/app.js']` (test) | `3028c997…e067d` | `f56818bf…49034` |
| `observed.source.baseSourceDigests['apps/local-runtime/src/app.js']` (evidence JSON) | `3028c997…e067d` | `f56818bf…49034` |
| other four base source digests (`v7ProjectGraphWiring.js`, `projectGraphRoute.js`, `projectGraphAdapter.js`, `projectDependencyGraph.js`) | unchanged | unchanged |
| app.js line count | 16276 | 16276 |

The w543 test still asserts the same five-file source digest guard before and
after the run; the evidence JSON gained a `provenanceRefreshW550` block
(`changedDigests` before/after, `unchangedSourceDigestCount: 4`,
`findingsChanged: false`, `evaluationsChanged: false`, `countsChanged: false`,
`verdictChanged: false`, `sourceEdits: 0`) and its `observed.source.baseSourceDigests`
app.js value now equals the live file. **`evaluations` is still 64 entries
(64 passed, 0 failed), both findings (W543-DL1, W543-DL2) and the verdict
`WIRED_GRAPH_ROUTE_INDEPENDENTLY_VALIDATED_NO_NEW_FINDING` are unchanged**, and the
16 `node:test` tests are unchanged in count and logic. `baseCommit` /
`validatedSourceCommit` remain `5ff0e8eef2f505a790afccfcfed7eb75502b310d` as the
original validation commit; the doc's provenance note records the re-pin.
The `provenanceRefreshW550` field is also present in the test's opt-in evidence
object so a future evidence run reproduces the metadata.

## 5. Verification (SW-550 reruns)

| Check | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | **tests 8 · pass 8 · fail 0 · skipped 0 · exit 0** |
| `node --test apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | **tests 13 · pass 13 · fail 0 · skipped 0 · exit 0** |
| `node --test apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | **tests 6 · pass 6 · fail 0 · skipped 0 · exit 0** |
| `node --test apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js` | **tests 9 · pass 9 · fail 0 · skipped 0 · exit 0** |
| four-file combined scoped run | **tests 36 · pass 36 · fail 0 · skipped 0 · exit 0** |
| `node --test apps/local-runtime/test/v7-p108-project-graph-route-wired-validation.test.js` | **tests 16 · pass 16 · fail 0 · skipped 0 · exit 0** (64/64 evaluations) |
| related set (runWatchdog*.test.js, failover tests, faultlab-validation, disk-pressure-retry, v7-e3-fixes) | **tests 109 · pass 109 · fail 0 · skipped 0 · exit 0** |
| `npm run secret-scan` | **passed — 2077 tracked text files, 0 findings** |
| `git diff --check` | clean |

```bash
node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js \
  apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js \
  apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js \
  apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js

node --test apps/local-runtime/test/v7-p108-project-graph-route-wired-validation.test.js

node --test packages/shall-execute/test/runWatchdog*.test.js \
  packages/shall-router/test/failover.test.js \
  packages/shall-router/test/failoverRouting.test.js \
  apps/local-runtime/test/v10-r05-faultlab-validation.test.js \
  apps/local-runtime/test/v7-offline-outbox-disk-pressure-retry.test.js \
  apps/local-runtime/test/v7-e3-fixes.test.js

npm run secret-scan
```

The full workspace suite was not re-run for SW-550 (the earlier SW-480 audit's
full-suite result remains historical context); no failure is waived.

## 6. Limits and follow-up

- **Known out-of-scope cascade:** the w417/w436/w480 evidence JSON byte changes
  make `apps/local-runtime/test/v10-high-findings-ledger-validation.test.js`
  (which pins those audit inputs to the pre-W550 bytes) fail **1 of 10 tests** on
  this tree (the other 9 pass): `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json`
  recorded byte length `64441 != 66617`. This is the same ledger-validation input
  cascade that followed SW-533 (handled then by a separate SW-535 refresh), and
  the ledger validation test / ledger evidence JSON were **not** edited here —
  they are outside SW-550's file scope. **Follow-up:** re-pin the ledger
  validation audit inputs (w417/w436/w480 evidence JSONs and their recorded
  sha256/bytes) in a dedicated refresh task; the ledger's 70 rows, 56/12/2
  counts, commits and findings are unchanged and were not touched.
- Provenance repair only: no product behavior, gate, mapping truth, invariant,
  timestamp, count, digest or verdict changed. w417 remains `fail` (1/9
  scenarios, 8/31 criteria, 23 missing, 46 blockers), w436 remains `fail`
  (3/9, 11/31, 20 missing, 40 blockers; disk_pressure 3/3), w434 is 13/13,
  w480 is 9/9. R05 is still **BLOCKED** — not an R05 pass, not a live
  qualification, not a GO.
- This refresh does not re-run the w417/w436 fault fixtures or add live/system
  fault evidence; observations remain synthetic/injected. W480-F1/F2 stay fixed.
- w543 findings/evals are unchanged: 64/64 evaluations, W543-DL1 and W543-DL2
  still re-observed documented limits, verdict unchanged; `runtimeBuildInfo.js`
  is intentionally not added to its five-file source digest guard.
- Fingerprint equality is exact for this commit only; any later edit to a
  fingerprinted file needs another chained refresh. Historical full-suite and
  package numbers in the w480/w543 audits are not re-vouched by SW-550.
- One host (macOS arm64), Node v24.15.0. No merge/rebase/push; the Lead is
  integrator.
