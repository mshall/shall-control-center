# V7.1 / SW-601 — current-validation pin/count batch refresh at 3aa3f402 (R05 chain + w560/w570/w573 + w543 + w549)

> **Status:** FIXTURE_TESTED / PIN REFRESH — **affected targeted keychain-free set 116/116 pass; R02 restore subset 23/23; R02 matrix 95/95 (both opt-in envs); w566 journey opt-in 1/1; w572-flagged migration-count tests 23/23; secret scan clean (see §6).** No product source edit; no fact, mapping, count, plan/report digest or verdict changed. R05 remains **BLOCKED** (w417 still `fail` 1/9 scenarios, 8/31 criteria, 23 missing, 46 blockers; w436 still `fail` 3/9, 11/31, 20 missing, 40 blockers).
> **Task:** `SW-601/R05/P1-08/current-validation batch`
> **Branch:** `swarm/v7-r05-runtime-current-validation-reconcile` · **Base:** `3aa3f4028d135e5749968e0a8c08d04ffd51a4ae`
> **Worktree:** `.worktrees/worker-601-runtime-pins-batch` · **Timeline:** tree `tree-5b69afa374319480` (parent assignment; no new task id assigned)
> **As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64

## 1. Scope — current validation pins/counts only

24 modified files + this new handoff doc. **No product source was edited** (`git diff` contains only test/evidence/doc files). No full `npm test`; no Keychain/SecureStore/credentials test was run or imported.

| Area | Files updated | Change |
|---|---|---|
| R05 base chain | 4 evidence JSONs, 4 tests, 4 docs | current fingerprint pins + `fingerprintRefreshW601`; chain assertions extended W550 → W601 |
| R05 w560 evidence | `reports/evidence/v10-r05-watchdog-stall-exhaustion-evidence-2026-12-23.json` | its w417/w436 evidence-JSON fingerprints re-pinned; `provenanceRefreshW601` added |
| R05 w570 | test, doc, evidence JSON | 22 referenced + 5 source-evidence fingerprints + 2 historical file SHA-256 pins refreshed; `provenanceRefreshW601` added to builder/evidence; sealed plan/report digests unchanged |
| R05 w573 | test, doc, evidence JSON | w417/w436/w560 file SHA-256 pins refreshed; `underTest` + `historicalEvidence` hashes refreshed; **W573-F1 marked fixed, W573-F2 marked superseded/amended**; `amendmentW601` added |
| L1 w543 | test, evidence, doc | `app.js` base-source digest re-pinned; `provenanceRefreshW601` added; 64/64 evaluations unchanged |
| L2 w549 | test, evidence, doc | app.js bytes 999901→1001927 (+ current SHA-256); underTest hashes/appJsBytes refreshed; `provenanceRefreshW601` added; 14/14 tests unchanged |

**No assertion was weakened or dropped.** Current-state checks were moved from W550 to W601; historical W550 (and all earlier) blocks stay recorded verbatim. `W573-F2` is the only wording change: the w570 limits stay recorded as the base-time snapshot, while the W573 test now asserts the **current** SW-583 Steer UI markers instead of "Steer UI is not shipped".

## 2. Current snapshot facts (computed from file bytes at 3aa3f402)

| Item | Value |
|---|---|
| `apps/local-runtime/src/app.js` | **16276 lines / 1001927 bytes**; SHA-256 `b364e7870e70419e47bdcced0e05e4d54b342349a8bead37eaf83fee4faac185` (was 999901 / `f56818bf…49034` at W550) |
| `apps/local-runtime/src/v7Runtime.js` | 99017 bytes; SHA-256 `aa87184fffaa5e569e4deaeb84e6bb27f49d6f4ad1d5dc8ac24a6ed860361b3f` (was 98011 / `c4f29bca…`) |
| `apps/local-runtime/src/promptQueueOperations.js` | 66598 bytes; SHA-256 `ec09c13087175398042a50a75c99019a1e24775855678bbe3dbd31bf69a76beb` (was 64723 / `709c0404…`) |
| Migrations | **68 files**, head **0069_v10_account_security**, **171** restored tables |

## 3. R05 refresh — `fingerprintRefreshW601`

Common block fields on all four evidence JSONs: `task: SW-601/R05`, `worker: w601-runtime-pins-batch`, `branch: swarm/v7-r05-runtime-current-validation-reconcile`, `worktree: .worktrees/worker-601-runtime-pins-batch`, `baseCommit: 3aa3f402…`, `refreshedAt: 2026-12-23T13:05:26Z`, `sourceEdits: 0`, `factsChanged: false`, `countsChanged: false`, `planDigestUnchanged: true`, `reportDigestUnchanged: true`, the unchanged plan/report digests, `doc` = this file, `unchangedFingerprintCount`, and `changedFingerprints` (before/after bytes + SHA-256).

| Evidence | Changed / total | Key transitions |
|---|---:|---|
| w417 | 3 / 9 | test, `v7Runtime.js` 98011→99017, `app.js` 999901→1001927 |
| w434 | 7 / 12 | `v7Runtime.js`, `app.js`, w417 test/evidence JSON/doc, own test/doc |
| w436 | 4 / 12 | own test/doc, w417 evidence JSON, `promptQueueOperations.js` 64723→66598 |
| w480 | 11 / 15 | w417/w434/w436 evidence JSONs + tests + docs, own test/doc (unchanged: faultLab, runWatchdog, failover, fingerprint-refresh doc) |

All **48** current fingerprints (w417 9 + w434 12 + w436 12 + w480 15) recompute; **25** changed, **23** unchanged. The four base tests now assert continuity through **W426 → … → W550 → W601** (w417), **W471 → … → W601** (w434), **w442 → … → W601** (w436), plus the w480 own pins. The w480 negative-control test still detects a tampered digest, fingerprint or mapped fact.

Cascade after the w417/w436 JSON changes:
- **w560 evidence** (`v10-r05-watchdog-stall-exhaustion-evidence`): 2/9 fingerprints refreshed (w417/w436 JSONs), `provenanceRefreshW601` added; its own 5 tests pass.
- **w570 evidence**: 22 referenced + 5 source-evidence fingerprints recomputed, w417/w436/w560 historical file SHA-256 pins refreshed (10 referenced, 4 source-evidence and 3 historical hashes changed), `provenanceRefreshW601` added; **the sealed plan/report digests and counts are unchanged**.
- **w573 evidence/test**: `underTest` (w570 evidence/test/doc) and `historicalEvidence` (w417/w436/w560) hashes refreshed; W573-F1 fixed, W573-F2 superseded; `amendmentW601` added; **9/9 tests pass**. No w570 evidence limit text or sealed plan/report digest was rewritten.

### W573-F2 wording amendment

At base 3de37c89, w570's limit sentence "Steer UI is not shipped / watchdogRecovery in progress" was already stale after SW-568; at 3aa3f402 SW-583 has also shipped the Steer route/queue UI. The W573 test now asserts current client markers (`queue-steer-confirm`, `data-queue-steer=`, `openQueueSteerModal`) instead of "not shipped", while still asserting the w570 limits are retained verbatim as history. The W573 doc top carries a SW-601 amendment block; no sealed w570 plan/report digest changed.

## 4. w543 and w549 refresh

- **w543 graph-route wired validation**: only `BASE_SOURCE_DIGESTS['apps/local-runtime/src/app.js']` (test) and `observed.source.baseSourceDigests['apps/local-runtime/src/app.js']` (evidence) re-pinned `f56818bf…` → `b364e787…`; other 4 source digests unchanged; `provenanceRefreshW601` added; **16/16 tests, 64/64 evaluations, W543-DL1/DL2 and verdict unchanged**.
- **w549 runtime build-observation validation**: static-scope `app.js` bytes assertion 999901 → **1001927** plus an explicit SHA-256 assertion; lines still 16276. `underTest` refreshed: `releaseProvenanceAdapter.js`, `releaseProvenance.js`, w549 test, this validation test and doc, appJsBytes; `provenanceRefreshW601` added. **14/14 tests, findings (W554-F1 Low, W554-F2 Low, W554-O1 Info) and verdict unchanged**.

## 5. Verification (all targeted, keychain-free)

| Check | Result |
|---|---|
| Combined affected set (faultLab + w417 + w434 + w436 + w480 + w560 + w561 + quotaRetry + w570 + w573 + w543 + w549) | **116 tests · 116 pass · 0 fail · 0 skipped · exit 0** |
| R02 restore subset (w563 rehearsal 5, w575 wiring+UI 12, w581 validation 6) | **23 tests · 23 pass · 0 fail · 0 skipped** |
| R02 matrix (15 files, both opt-in envs) | **95 tests · 95 pass · 0 fail · 0 skipped** (test-generated 2 evidence files reverted) |
| w566 durable-context journey (opt-in, temp evidence path) | **1 test · 1 pass · 0 fail · 0 skipped** |
| w572-flagged migration-count tests (v7-runtime-wiring, v7-runtime-enforcement, v7-p002-queue-goals-characterization) | **23 tests · 23 pass · 0 fail · 0 skipped** (68 migrations/head 0069) |
| `node scripts/secret-scan.mjs` | see §6 (clean) |
| Broad keychain-free `*validation*.test.js` run (56 files; excludes keychain/credential tests) | 554 tests · 519 pass · **21 fail (all out of this batch's scope; §7)** · 14 skipped |

Exact commands:

```bash
node --test packages/shall-product/test/faultLab.test.js \
  apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js \
  apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js \
  apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js \
  apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js \
  apps/local-runtime/test/v10-r05-watchdog-stall-exhaustion-evidence.test.js \
  apps/local-runtime/test/v10-r05-partial-backup-stop-evidence.test.js \
  packages/shall-execute/test/runWatchdog.quotaRetry.test.js \
  apps/local-runtime/test/v10-r05-strict-nine-scenario-validation.test.js \
  apps/local-runtime/test/v10-r05-strict-unified-report-independent-validation.test.js \
  apps/local-runtime/test/v7-p108-project-graph-route-wired-validation.test.js \
  apps/local-runtime/test/v7-p010-release-runtime-build-observation-validation.test.js

node --test apps/local-runtime/test/v10-r02-disposable-restore-rehearsal.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-wiring.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-ui.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-hardening-wiring-validation.test.js

SHALL_V10_PRODUCT_PROOF_JOURNEY=1 SHALL_V10_PRODUCT_PROOF_EVIDENCE=/tmp/w566-evidence-final.json \
  node --test apps/local-runtime/test/v10-product-proof-durable-context-journey.test.js

node --test apps/local-runtime/test/v7-runtime-wiring.test.js \
  apps/local-runtime/test/v7-runtime-enforcement.test.js \
  apps/local-runtime/test/v7-p002-queue-goals-characterization.test.js
```

## 6. Secret scan

`node scripts/secret-scan.mjs` → `secret scan passed: 2217 tracked text files, 0 findings (current tree only)` (exit 0, before staging the new doc); `git diff --check` clean. No secret value was added.

## 7. Remaining pin debt / failures NOT in this batch (do not attribute to SW-601)

- **Help validation pins — w599 (out of scope; do not touch).** `v10-h08-help-ui-inventory-validation` 7 + `v10-help-context-kpi-wording-validation` 1 + `v10-help-new-ui-content-validation` 1 = 9 failing validation tests (v3-client/help counts after later w583–w596 merges). Not edited here.
- **Ledger validation pins — w600 (out of scope; do not touch).** `v10-high-findings-ledger-validation` 6 failing tests after later ledger/doc changes. Not edited here.
- **Semantic migration-ordinal mismatch — w602 (separate fix; no product source edit allowed here).** After SW-562's 67→68 sweep, `releaseProvenanceAdapter` maps `diagnostics.database.migrations` count 68 to `databaseMigrationVersion` `'68'` while candidates carry head `'0069_v10_account_security.sql'` (ordinal 69); `releaseProvenance.js` compares ordinal → expected `Verified` becomes `Mismatched`. Failing: `v7-p010-release-provenance-identity-conflict-validation` 3, `v7-p010-release-provenance-team-identity-validation` 1 (plus `v7-p010-release-provenance-identity-conflict.test.js` 1 in the release-provenance set). **Not repinned; left for w602.**
- **Environmental, not a pin:** `v7-p003-egress-consume-once-validation` 1 fail (`main repo node_modules is available for the temp child` — this fresh worktree has no `node_modules`).
- **Intentional RED:** `v7-p009-stop-independent-validation` 1 fail — reproduces the documented defect W356-D1 (test title says RED).
- **Exact 67/170 migration pins:** the w572-flagged tests now pass at 68/0069; remaining `>=67` guards in `v10-product-proof-durable-context-journey.test.js` and `v7-p010-release-route-independent.test.js` pass and some historical comments/titles still say 67 (not assertions). No exact 67/170 migration assertion remains in scope.
- **w566 journey evidence JSON** still records its original base-time `migrationGate.applied: 67` and was not rewritten (the opt-in journey now computes 68 at this snapshot; its run used a temp evidence path). Treat the committed JSON as the historical w566 snapshot, not current counts.

## 8. Limits

- Provenance repair only: no product behaviour, gate, mapping truth, observation timestamp, count, digest, verdict or finding was changed. w417 remains `fail` (1/9, 8/31, 23 missing, 46 blockers); w436 `fail` (3/9, 11/31, 20 missing, 40 blockers); w434 13/13; w480 9/9; w570 strict `pass` (9/9, 31/31) and w573 9/9; w543 16/16; w549 14/14. **R05 remains BLOCKED; not an R05 pass, not live qualification, not a release GO.**
- Fingerprint equality is exact for this commit only; any later edit to a fingerprinted file requires another chained refresh. Historical W550 and earlier refresh blocks remain unchanged as history.
- The w570 limits and other docs' earlier snapshot wording remain historical; **W573-F2 is explicitly amended** (see §3). No sealed plan/report digest was rewritten.
- No full `npm test` (critical Keychain stop); the broad validation run excludes keychain/credential test files, and its 21 remaining failures are listed in §7 as owned by w599/w600/w602 or purely environmental/intentional RED.
- One host (macOS arm64), Node v24.15.0. No merge/rebase/push; the Lead is integrator.
