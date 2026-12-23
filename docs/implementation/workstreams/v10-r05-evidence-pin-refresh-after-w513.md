# V10 R05 / SW-520 — evidence pin refresh after the SW-513 permission-admin merge

> **Status:** FIXTURE_TESTED / PIN REFRESH — **w417 8/8, w434 13/13, w436 6/6, chain 9/9 pass (36/36 combined); the 109-test related watchdog/offline set passes; secret scan clean.** Counts, mappings, `observedAt` values, plan/report digests and the strict `fail` verdicts are unchanged. **w417 is still fail (1/9 scenarios, 8/31 criteria, 23 missing, 46 blockers); w436 is still fail (3/9, 11/31, 20 missing, 40 blockers); disk_pressure 3/3.** R05 remains BLOCKED.
> **Task:** `SW-520/R05` · **Branch:** `swarm/v10-r05-evidence-pin-refresh-after-w513` · **Base:** `f3c1d5c505e1443c9e8676452d9fc158fd993ae3`
> **Worktree:** `.worktrees/worker-520-r05-refresh` · **Timeline:** tree `tree-5b69afa374319480`, task `SW-520/R05`
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
> **Provenance chain:** SW-426 → SW-434 → SW-471 → SW-482 → SW-488 → SW-496 → **SW-520** (all earlier refresh blocks retained as history)

> **Evidence label:** FIXTURE_TESTED / PIN REFRESH for evidence provenance only.
> No product source was edited, no report fact, mapping truth, timestamp, count,
> digest or verdict changed, and this is **not live qualification, not an R05
> pass and not self-certification**.

## 1. Scope — 12 modified files + 1 new doc; zero source edits

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | SW-520 header; W520 chain assertions for app.js → w417 test. Still **8** tests. |
| `apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | SW-520 header; W520 assertions for the w417 cascade and its own evidence JSON. Still **13** tests. |
| `apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | SW-520 header; W520 chain assertions and own evidence refresh checks. Still **6** tests. |
| `apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js` | W520 added to every chain block list; all 48 current fingerprints still checked; W480 W496→W520→current continuity asserted. Still **9** tests. |
| `reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json` | app.js pinned to `999014`; w417 test pin current; `fingerprintRefreshW520` added (7 unchanged). |
| `reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json` | 6 cascaded pins refreshed; `fingerprintRefreshW520` added (6 unchanged). |
| `reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json` | 3 cascaded pins refreshed; `fingerprintRefreshW520` added (9 unchanged). |
| `reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json` | 11 of its 15 own pins refreshed; `fingerprintRefreshW520` added (4 unchanged). |
| `docs/implementation/workstreams/v10-r05-additional-fault-evidence.md` | Top SW-520 provenance note; the SW-488 W480-F1/F2 supersession note is unchanged. |
| `docs/implementation/workstreams/v10-r05-watchdog-quota-validation.md` | Top SW-520 provenance note. |
| `docs/implementation/workstreams/v10-r05-remaining-fault-scenarios.md` | Top SW-520 provenance note. |
| `docs/implementation/workstreams/v10-r05-evidence-chain-validation.md` | SW-520 provenance note; W520 chain coverage. |
| `docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w513.md` | **NEW** — this handoff. |

No edit to `faultLab.js`, `runWatchdog.js`, `failover.js`, `v7Runtime.js`,
`offlineOutbox.js`, `promptQueueOperations.js`, `app.js`, routes, UI, schema,
migrations or any other test/doc. No merge, rebase or push.

## 2. Root cause — main merged SW-513 and changed `app.js` after the W496 pins

Main's merge `f3c1d5c5` of SW-513's permission-admin change
(`36dd795c`, plus the related boundary/permission tests) changed
`apps/local-runtime/src/app.js` from **998704** bytes
(`4db57e9e54b7a41aaf1a487768948444521bd8bffff940843f06167af8f23eb6`) to
**999014** bytes
(`461de4e52e0b24692a83d4a741d609015850d0fe50386413316d3e18de74ebdc`).
The w417 and w434 evidence JSONs recorded the old 998704-byte `app.js` pin, so
their fingerprint loops and the chain test failed on the merged base `f3c1d5c5`
before this refresh. No fixture, mapping, digest or verdict was stale; only the
provenance pins were.

## 3. Refresh — `fingerprintRefreshW520` on all four evidence JSONs

All new blocks carry `task: SW-520/R05`, `worker: w520-r05-refresh`,
`branch: swarm/v10-r05-evidence-pin-refresh-after-w513`,
`worktree: .worktrees/worker-520-r05-refresh`,
`baseCommit: f3c1d5c505e1443c9e8676452d9fc158fd993ae3`,
`refreshedAt: 2026-12-23T08:13:12Z`, `sourceEdits: 0`,
`factsChanged: false`, `countsChanged: false`,
`planDigestUnchanged: true`, `reportDigestUnchanged: true`, the unchanged
plan/report digests and `doc` pointing at this file. `before` snapshots equal
the previously recorded W496 after values; `after` snapshots equal the
current file bytes/SHA-256. Earlier W426/W434/W471/W482/W488/W496 blocks are
untouched history.

| Evidence | Changed pins | Unchanged | Key transitions (bytes) |
|---|---:|---:|---|
| w417 | 2 | 7 | app.js `998704 → 999014`; w417 test `76030 → 80339` |
| w434 | 6 | 6 | app.js `998704 → 999014`; w417 test `76030 → 80339`; w417 JSON `57824 → 60029`; w417 doc `22513 → 23027`; w434 test `53826 → 58774`; w434 doc `19517 → 20006` |
| w436 | 3 | 9 | w417 JSON `57824 → 60029`; w436 test `90160 → 93373`; w436 doc `27955 → 28469` |
| w480 | 11 | 4 | w417/w434/w436 JSONs (`57824→60029`, `33383→37121`, `50826→53470`); w417/w434/w436 tests (`76030→80339`, `53826→58774`, `90160→93373`); w480 test `52862 → 55291`; w417/w434/w436/w480 docs (`22513→23027`, `19517→20006`, `27955→28469`, `19401→20429`) |

All **48** recorded current fingerprints (w417 9 + w434 12 + w436 12 + w480 15)
match actual bytes/SHA-256. Chain assertions cover **W426 → W434 → W471 → W482
→ W488 → W496 → W520** for w417, **W471 → W482 → W488 → W496 → W520** for w434,
**w442 → W471 → W482 → W488 → W496 → W520** for w436, and the w480
W496→W520→current step for its 15 own pins. No assertion was dropped or
weakened: current-state checks were routed through W520 and additional W520
block assertions were added.

**Fixed history preserved:** W480-F1 (all 16 w417 mapping `observedAt` values
remain `2026-12-23T10:00:09.000Z`) and W480-F2 (the w417 doc top supersession
note) are unchanged. Facts, mappings, invariants, plan/report digests
(`sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac` /
`sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c` for
w417; `sha256:4613ef25aefe13debc8d32cce644bc962bfd55fd319ba1b7d78edf721e082011` /
`sha256:8f663e2b206df9caf6a899b8ab2341b6690ff2edf0852860e4499d0a37df8455` for
w436), counts and strict `fail` verdicts are unchanged.

## 4. Verification (SW-520 reruns)

| Check | Result |
|---|---|
| `node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js` | **tests 8 · pass 8 · fail 0 · skipped 0 · exit 0** |
| `node --test apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js` | **tests 13 · pass 13 · fail 0 · skipped 0 · exit 0** |
| `node --test apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js` | **tests 6 · pass 6 · fail 0 · skipped 0 · exit 0** |
| `node --test apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js` | **tests 9 · pass 9 · fail 0 · skipped 0 · exit 0** |
| four-file combined scoped run | **tests 36 · pass 36 · fail 0 · skipped 0 · exit 0** |
| related set (runWatchdog*.test.js, failover tests, faultlab-validation, disk-pressure-retry, v7-e3-fixes) | **tests 109 · pass 109 · fail 0 · skipped 0 · exit 0** |
| `npm run secret-scan` | **passed — 2011 tracked text files, 0 findings** (current tree; includes this new doc) |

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

The full workspace suite was not re-run for SW-520 (the original SW-480
audit's full-suite result remains as historical context in its doc); no
failure is waived.

## 5. Limits

- Provenance repair only: no product behavior, gate, mapping truth, invariant,
  timestamp, count, digest or verdict changed. w417 remains `fail` (1/9
  scenarios, 8/31 criteria, 23 missing, 46 blockers) and w436 remains `fail`
  (3/9, 11/31, 20 missing, 40 blockers; disk_pressure 3/3); w434 is 13/13
  fixture claims and w480 is 9/9 chain checks. R05 is **still BLOCKED** — not
  an R05 pass, not a live qualification, not a GO.
- This refresh does not re-run the w417/w436 fault fixtures or add live/system
  fault evidence; observations remain synthetic/injected. W480-F1/F2 are
  already fixed by SW-488 and stay fixed here.
- Fingerprint equality is exact for this commit only; any later edit to a
  fingerprinted file needs another chained refresh. The historical full-suite
  and package numbers in the w480 audit are not re-vouched by SW-520.
- One host (macOS arm64), Node v24.15.0. No merge/rebase/push; the Lead is
  integrator.
