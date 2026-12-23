# V10 HIGH/MEDIUM findings remediation ledger — consolidated status (SW-397 / R07 / R08)

**Status:** **AUDITED AT MERGED BASE — documentation + evidence + deterministic test only. No source edits.**
**Branch:** `swarm/v10-high-findings-remediation-ledger` · **Base commit:** `06d181573e567105c9bb357153fc1527756cef0a` · **Task:** SW-397 / R07 / R08
**As of:** 2026-12-23T06:33:35+04:00 (Asia/Dubai) · **Rows:** 53 (High 24, Medium 27, Low 2)
**Machine-readable companion:** `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json`
**Focused test:** `apps/local-runtime/test/v10-high-findings-ledger.test.js`

## 1. What this ledger is

One evidence-backed register of the HIGH and MEDIUM findings raised by the recent independent
validation / audit workstreams (w350, w353, w356, w357, w359/w366, w362, w370, w371 revalidated
by w392, w373, w374, w376, w378, w382, w384, w386, w387, w392). It records the original finding,
the merged fix (commit + doc) where one exists, the independent verification test/doc reference,
and the remaining limitation. It does **not** edit source, change tests outside this scope, or
promote any gate / qualification flag.

Status vocabulary (each row carries exactly one):

| Status | Meaning |
|---|---|
| `FIXED_VERIFIED` | The fix commit is an ancestor of `06d1815` and merged test evidence exists and exercises the fixed behaviour. Fixture-tested, not production-verified unless the row says so. |
| `PARTIAL` | Only an additive / often unwired remediation exists; the original finding is not fully fixed. |
| `OPEN` | No merged fix at `06d1815`; the cited validation/audit evidence reproduces the gap. |
| `STALE_EVIDENCE` | The cited evidence predates relevant changes and was not revalidated; no current claim. |
| `UNQUALIFIED` | The claim cannot be qualified from the available evidence. |

The last two are part of the vocabulary but no row needed them at this snapshot.

## 2. Headline

- **53 rows** tracked: **High 24**, **Medium 27**, plus **2 low** rows that SW-397 explicitly names as resolved (kept so the named "resolved" list is complete).
- **19 FIXED_VERIFIED**, **9 PARTIAL**, **25 OPEN**, **0 STALE_EVIDENCE**, **0 UNQUALIFIED**.
- **Open High (7):** W350-R02-RESIDUAL; W373-F1; W376-F1; W378-G1; W378-G2; W384-F1 (w388 fix pending, not merged); W387-F1.
- **Partial High (6):** the six w350 high findings (F01/F02/F03/F04/F06/F08) — only the additive, **unwired** `isolatedRestoreService` + `restoreEvidenceAdapter` exist. None is retroactively fixed on the V7 runtime route.
- **Resolved and verified (19 rows):** W353-D1, W353-F1, W353-R1; W356-D1..D4; SW-357-F1; W362-F1, W362-F2; W359-F1/F2/G1 (fixed by w366; aliases W366-F1/F2/G1); W370-F1/F2; W374-D1; W371-A11Y-002 / -003-size / -009 (revalidated by w392).
- **Two special notes:** **W359-G1 (w366 G1) is opt-in only — default OFF**; **w350 findings have only an additive, unwired service** and R02/C4 stays unqualified (restoreDrill blocked by 3 honest blockers).

## 3. Matrix — counts match `matrix` in the evidence JSON

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | STALE_EVIDENCE | UNQUALIFIED | Total |
|---|---:|---:|---:|---:|---:|---:|
| High | 11 | 6 | 7 | 0 | 0 | 24 |
| Medium | 6 | 3 | 18 | 0 | 0 | 27 |
| Low | 2 | 0 | 0 | 0 | 0 | 2 |
| **Total** | **19** | **9** | **25** | **0** | **0** | **53** |

Rows by source workstream: w350=11 · w353=3 · w356=4 · w357=2 · w362=2 · w359=3 · w370=2 · w374=3 · w373=3 · w376=1 · w378=4 · w382=2 · w384=3 · w386=1 · w387=5 · w392=1 · w371=3.

## 4. Open High findings — what still blocks a claim

| ID | One-line state | What remains |
|---|---|---|
| `W350-R02-RESIDUAL` | Full-DB restore service and evidence adapter are additive and unwired; restoreDrill is still `blocked` (3 blockers: `account_manifest_missing` x2, `runtime_manifest_missing` x1). | Wire a route/UI to the isolated restore path; supply real account consent/revocation epoch proof and a sealed runtime manifest; rerun the real-receipt drill. No R02/C4 qualification. |
| `W373-F1` | Real host facts are sampled once at boot and stamped `observedAt=now, ageMs=0, stale:false`. | w391 added a pure TTL `liveHostFactsCache` (18/18 tests) but **nobody calls it**; wire app.js/readiness and rerun the w373 statfs probe. |
| `W376-F1` | Unattended readiness is enforced only at start, never re-evaluated mid-run. | Re-evaluate readiness during a running qualification plan; block accrual/completion when `unattendedAllowed` becomes false. No fix merged. |
| `W378-G1` | Release provenance is not wired to the runtime (no owner route/UI; no installed/running/tested facts). | w386 added the read-only adapter (17/17 tests) but app.js does not import it. Wire owner route + UI and collect real identity/artifact/signing facts. |
| `W378-G2` | Update routes have no signature/notarization/provenance gate; manifest schema rejects `signing`. | Add a real update signature/provenance gate; the read-only adapter is not a gate and the content updater is unchanged. |
| `W384-F1` | A refused resume confirmation leaves the step-up dialog open while the `role=alert` error is behind the inert/aria-hidden background. | **w388 fix is pending and is not merged at 06d1815** (no w388 commit exists on this base). w392 records all 10 w384 findings still open. |
| `W387-F1` | Frozen design-token core is not wired to runtime CSS/client (0/68 runtime src files mention it). | Generate CSS variables/helpers from `DESIGN_TOKENS` and add drift tests; P1-01 remains PARTIAL. |

Partial High (not fixed): `V10-R02-F01`, `F02`, `F03`, `F04`, `F06`, `F08` — additive service only, no wiring.

## 5. Resolved and verified — do not re-open these without new evidence

| ID | Fix (merged in base) | Verification |
|---|---|---|
| `W353-D1` | w355 `89d2c86` — curated model install egress gate | w365 S8 flipped; boundary-independent validation + w355 tests pass |
| `W353-F1` | w355 `89d2c86` — all knowledge writes gated | w365 S9 flipped; curated-knowledge 5/5 |
| `W353-R1` | w375 `25e5feb` — ollama load/unload + discover + model-evolution writes gated | w365 S11 flipped (FIXED W353-R1); 7 new w375 tests |
| `W356-D1..D4` | w363 `2660399` — stop-control starvation, legacy account scope, task scope, claim-time tamper | unchanged independent W356 suite 20/20 (was 16/20) |
| `SW-357-F1` | w355 `89d2c86` — bootstrap policy scope | w365 S10 fresh-DB + reopen; w355 bootstrap tests 8/8 |
| `W362-F1` | w369 `f9c7081` — barrier is a hold, not a failed attempt | independent suite 22/22 after flip + 4 new regression tests |
| `W362-F2` | w369 `f9c7081` — queued occurrence revalidates current rule | independent suite 22/22 |
| `W359-F1` (w366 F1) | w366 `03832f5` — durable conflict + release route | integration-queue runtime + w366 tests pass |
| `W359-F2` (w366 F2) | w366 `03832f5` — real `queueDigest` | integration-queue runtime + w366 tests pass |
| `W359-G1` (w366 G1) | w366 `03832f5` — approval digest | **opt-in only / default OFF**; see row limitation |
| `W370-F1` | w377 `fa22e04` — direct execute reserves through SpendingAuthority | 13/13 new + 17/17 W370 independent tests |
| `W370-F2` | w377 `fa22e04` — unified admission audit | W370 independent probe flipped |
| `W374-D1` | w377 `fa22e04` — direct execute consults stop-control | 13/13 new include W374 scope types + in-flight abort |
| `W371-A11Y-002` | w368 `13768be` — queue-delete focus key re-resolution | w392 refresh: dialog held 2.3s, Escape lands on re-resolved Delete |
| `W371-A11Y-003-SIZE` | w368 `13768be` — goal button min size | w392: 58.1x27.8, 0/28 under 24px; NEW containment defect still open (W392-A11Y-003) |
| `W371-A11Y-009` | w368 `13768be` — Help search focus ring | w392: 27/27 Help Center Tab stops have >=2px ring |

## 6. Full register — all 53 rows

ID | Severity | Source | Status | Fix commit (short) | Verification anchor (basenames; full paths in JSON) | Remaining limitation
---|---|---|---|---|---|---
| `V10-R02-F01` | High | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | Only the additive isolatedRestoreService (w358) + restoreEvidenceAdapter (w372) address a new path, and both are NOT runtime-wired. On 06d1815 restoreDrill still reports blocked with 3 blockers; the V7 runtime route is unchanged. No R02 qualification. |
| `V10-R02-F02` | High | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | Isolated-target preflight exists only in the additive unwired service. The V7 runtime restore-dir remains inside dataDir and createRestoreDrillPlan refuses it (restoreDrill/target_not_isolated). Not wired. |
| `V10-R02-F03` | High | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | Canonical migrate now runs only in the additive unwired restore service. The V7 runtime restore path is unchanged; no R02 qualification. |
| `V10-R02-F04` | High | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | Receipt hash chain exists only in the additive unwired service; the account consent/revocation epoch proof is still absent (account_manifest_missing x2). Evaluator remains blocked. |
| `V10-R02-F05` | Medium | w350 | **OPEN** | — |  | Not addressed by w358/w372 (stay as recorded at 06d1815): runtime_manifest_missing x1; no sealed runtime manifest. |
| `V10-R02-F06` | High | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | Table/row exclusions exist only in the additive unwired service; the V7 snapshot behavior is unchanged. Not wired. |
| `V10-R02-F07` | Medium | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | Explicit sanctioned exclusion categories/accounting were added only in the additive unwired restore evidence contract; the V7 snapshot path is unchanged. |
| `V10-R02-F08` | High | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | V7 secret/path exclusion helpers are used only by the new additive full-DB service (unwired). Legacy createBackup/restoreBackup is unchanged and remains un-gated. |
| `V10-R02-F09` | Medium | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | Mode-preserving restore exists only in the additive unwired service; the legacy path is unchanged. |
| `V10-R02-F10` | Medium | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | Preview/space/security gates exist only in the additive unwired service; the legacy path is unchanged; runtime sealing remains missing (F05). |
| `W350-R02-RESIDUAL` | High | w350 | **OPEN** | — | v10-r02-restore-evidence-contract.md<br>v10-r02-restore-evidence-contract.test.js | No HTTP route, UI or app.js wiring for isolatedRestoreService/restoreEvidenceAdapter at 06d1815. W372 real-receipt verdict = blocked: account_manifest_missing x2 + runtime_manifest_missing x1. R02/C4 is NOT qualified. |
| `W353-D1` | High | w353 | **FIXED_VERIFIED** | 89d2c86 | v7-boundary-independent-validation.md<br>v7-boundary-bootstrap.md<br>v7-boundary-independent-validation.test.js<br>v7-boundary-curated-knowledge.test.js<br>v7-bootstrap-policy-scope.test.js | Resolved only behind SHALL_V7_BOUNDARY_FACADE=1 / createApp({v7BoundaryFacade:true}) which stays default OFF; fixture-tested, not production/live-provider verified. |
| `W353-F1` | High | w353 | **FIXED_VERIFIED** | 89d2c86 | v7-boundary-independent-validation.md<br>v7-boundary-bootstrap.md<br>v7-boundary-independent-validation.test.js<br>v7-boundary-curated-knowledge.test.js<br>v7-bootstrap-policy-scope.test.js | Resolved only behind the default-OFF boundary facade; fixture-tested; P0-03/P0-11 is not complete. |
| `W353-R1` | High | w353 | **FIXED_VERIFIED** | 25e5feb | v7-boundary-independent-validation.md<br>v7-model-runtime-boundary.md<br>v7-boundary-independent-validation.test.js<br>v7-model-runtime-boundary.test.js | Resolved only behind the default-OFF boundary facade. w375 records other unwrapped siblings still open: routing/team policy writes, the opt-in hardware idle-unload path, and broad route inventory. No full P0-03/P0-11 coverage claim. |
| `W356-D1` | High | w356 | **FIXED_VERIFIED** | 2660399 | v7-p009-stop-independent-validation.md<br>v7-p009-stop-fixes.md<br>v7-p009-stop-independent-validation.test.js<br>v7-p009-stop-fixes.test.js | Fixture-tested against a temp SQLite (67 migrations) only; no production/live scheduler verification. |
| `W356-D2` | High | w356 | **FIXED_VERIFIED** | 2660399 | v7-p009-stop-independent-validation.md<br>v7-p009-stop-fixes.md<br>v7-p009-stop-independent-validation.test.js<br>v7-p009-stop-fixes.test.js | Fixture-tested only (fresh legacy runtime normalization path); no production/live verification. |
| `W356-D3` | High | w356 | **FIXED_VERIFIED** | 2660399 | v7-p009-stop-independent-validation.md<br>v7-p009-stop-fixes.md<br>v7-p009-stop-independent-validation.test.js<br>v7-p009-stop-fixes.test.js | Fixture-tested only; identifier semantics covered by regression tests, not live account data. |
| `W356-D4` | Medium | w356 | **FIXED_VERIFIED** | 2660399 | v7-p009-stop-independent-validation.md<br>v7-p009-stop-fixes.md<br>v7-p009-stop-independent-validation.test.js<br>v7-p009-stop-fixes.test.js | Fixture-tested only; fail-closed ledger check at claim time, no production verification. |
| `SW-357-F1` | High | w357 | **FIXED_VERIFIED** | 89d2c86 | v7-boundary-independent-validation.md<br>v7-boundary-bootstrap.md<br>v7-boundary-independent-validation.test.js<br>v7-bootstrap-policy-scope.test.js | Fixed behind the default-OFF boundary facade; facade OFF remains the old ungated path; fixture-tested only. |
| `SW-357-F2` | Medium | w357 | **OPEN** | — | v10-r05-synthetic-runtime-journey.md<br>v10-r05-synthetic-runtime-journey.test.js | Still unwired at 06d1815: app.js import scan has 0 references to evidenceGate, verificationDossier, faultLab, permissionRehearsal, ownerReadinessReport and lifecycleEvidenceAdapter. QA-01/R04/R05/R07 and release status stay Deferred/LIMITED. No fix merged. |
| `W362-F1` | High | w362 | **FIXED_VERIFIED** | f9c7081 | v7-schedules-executor-independent.md<br>v7-schedules-defect-fixes.md<br>v7-schedules-executor-independent.test.js<br>v7-schedules-defect-fixes.test.js | Fixture-tested only; retryMax=1 and failurePolicy=pause cases covered. W362-F3 (low, catch-up precedence) remains documented, not changed. |
| `W362-F2` | Medium | w362 | **FIXED_VERIFIED** | f9c7081 | v7-schedules-executor-independent.md<br>v7-schedules-defect-fixes.md<br>v7-schedules-executor-independent.test.js<br>v7-schedules-defect-fixes.test.js | Fixture-tested only; fail-open when the current rule is not checkable is documented; no production run. |
| `W359-F1` | Medium | w359 | **FIXED_VERIFIED** | 03832f5 | v7-p005-integration-queue-runtime.md<br>v7-p005-integration-fixes.md<br>v7-p005-integration-queue-runtime.test.js<br>v7-p005-integration-fixes.test.js | P0-05 local git integration slice only; no push/rollback; fixture-tested only. |
| `W359-F2` | Low | w359 | **FIXED_VERIFIED** | 03832f5 | v7-p005-integration-queue-runtime.md<br>v7-p005-integration-fixes.md<br>v7-p005-integration-queue-runtime.test.js<br>v7-p005-integration-fixes.test.js | Low severity (kept because SW-397 names w366 F2 as resolved); local git only; fixture-tested only. |
| `W359-G1` | Medium | w359 | **FIXED_VERIFIED** | 03832f5 | v7-p005-integration-queue-runtime.md<br>v7-p005-integration-fixes.md<br>v7-p005-integration-queue-runtime.test.js<br>v7-p005-integration-fixes.test.js | OPT-IN ONLY: enforced only with SHALL_V7_INTEGRATION_REQUIRE_APPROVAL=1 or createApp({v7RequireIntegrationApproval:true}); DEFAULT OFF. No UI/v3-client collects approvals; enabling it changes the caller contract. |
| `W370-F1` | High | w370 | **FIXED_VERIFIED** | fa22e04 | v7-p004-unified-spending-independent.md<br>v7-direct-execute-spending.md<br>v7-p004-unified-spending-independent.test.js<br>v7-direct-execute-spending.test.js | Fixture-tested only (injected runner, temp SQLite); no live provider spend or production verification. |
| `W370-F2` | Low | w370 | **FIXED_VERIFIED** | fa22e04 | v7-p004-unified-spending-independent.md<br>v7-direct-execute-spending.md<br>v7-p004-unified-spending-independent.test.js<br>v7-direct-execute-spending.test.js | Low severity (kept because SW-397 names w370 F2 as resolved); fixture-tested only. |
| `W374-D1` | High | w374 | **FIXED_VERIFIED** | fa22e04 | v7-p003-runtime-permission-matrix.md<br>v7-direct-execute-spending.md<br>v7-p003-runtime-permission-matrix.test.js<br>v7-direct-execute-spending.test.js | Fixture-tested only; cooperative AbortSignal cancellation (no OS process kill); no production verification. |
| `W374-F2` | Medium | w374 | **OPEN** | — | v7-p003-runtime-permission-matrix.md<br>v10-r04-scenario-evidence-traceability.md<br>v7-p003-runtime-permission-matrix.test.js | Still open/observation at 06d1815 (w390 GAP-12 records W374-F2 still open). No fix merged. |
| `W374-O1` | Medium | w374 | **OPEN** | — | v7-p003-runtime-permission-matrix.md<br>v10-r04-scenario-evidence-traceability.md<br>v7-p003-runtime-permission-matrix.test.js | Still open at 06d1815 (w390 GAP-12 records W374-O1 still open). No fix merged. |
| `W373-F1` | High | w373 | **OPEN** | — | v7-p007-readiness-independent.md<br>v7-p007-readiness-independent.test.js | w391 added a pure TTL liveHostFactsCache (18/18 tests) but it is NOT wired into app.js/readiness; 06d1815 still samples host facts at boot. Open; no fix merged. |
| `W373-F2` | Medium | w373 | **OPEN** | — | v7-p007-readiness-independent.md<br>v7-p007-readiness-independent.test.js | No fix merged at 06d1815; readiness evidence still ignores the real configured owner limit. |
| `W373-F3` | Medium | w373 | **OPEN** | — | v7-p007-readiness-independent.md<br>v7-p007-readiness-independent.test.js | No fix merged at 06d1815; unattendedAllowed=true remains reachable with egress enforcement Disabled. |
| `W376-F1` | High | w376 | **OPEN** | — | v7-p012-qualification-runtime-independent.md<br>v7-p012-qualification-runtime-independent.test.js | Still open at 06d1815; no fix merged. Fixture-tested reproduction (backup stale mid-run). |
| `W378-G1` | High | w378 | **OPEN** | — | v7-p010-release-provenance-runtime.md<br>v7-p010-release-provenance-adapter.md<br>v7-p010-release-provenance-runtime.test.js<br>v7-p010-release-provenance-adapter.test.js | w386 added a read-only releaseProvenanceAdapter (17/17 tests) but it is NOT imported by app.js and exposes no route/UI; G1 remains open at 06d1815. Also needs real installed identity, artifact/manifest hashes, signing/notarization and a real test receipt. |
| `W378-G2` | High | w378 | **OPEN** | — | v7-p010-release-provenance-runtime.md<br>v7-p010-release-provenance-adapter.md<br>v7-p010-release-provenance-runtime.test.js | Still open at 06d1815; w386 adapter is not an update gate; content updater unchanged (signed_app_bundle_updater required only). No fix merged. |
| `W378-G3` | Medium | w378 | **OPEN** | — | v7-p010-release-provenance-runtime.md<br>v7-p010-release-provenance-runtime.test.js | Still open at 06d1815; w386 adapter carries signing claims as metadata/attestation only (no team identity, no codesign/notarytool). No fix merged. |
| `W378-G4` | Medium | w378 | **OPEN** | — | v7-p010-release-provenance-runtime.md<br>v7-p010-release-provenance-adapter.md<br>v7-p010-release-provenance-runtime.test.js | Still open at 06d1815; w386 collects more fields but is unwired and beta is still outside the pure evaluator channel plan. No fix merged. |
| `SW-382-F1` | Medium | w382 | **OPEN** | — | v7-p106-plugin-health-runtime.md<br>v7-p106-plugin-health-runtime.test.js | Still open at 06d1815; no fix merged. Credential-shaped providerError retains in response and plugin-connections.json audit. |
| `SW-382-F2` | Medium | w382 | **OPEN** | — | v7-p106-plugin-health-runtime.md<br>v7-p106-plugin-health-runtime.test.js | Still open at 06d1815; dual derivation remains (canonical evaluatePluginHealth not wired; no aggregate health API). No fix merged. |
| `W384-F1` | High | w384 | **OPEN** | — | v10-stop-control-ui-a11y.md<br>v10-h05-full-a11y-reaudit-refresh.md<br>v10-stop-control-ui-a11y.test.js | OPEN at 06d1815. w388 fix is pending and NOT merged (no w388 commit exists on this base). w392 records all 10 w384 findings still open; no source fix merged. |
| `W384-F2` | Medium | w384 | **OPEN** | — | v10-stop-control-ui-a11y.md<br>v10-h05-full-a11y-reaudit-refresh.md<br>v10-stop-control-ui-a11y.test.js | Still open at 06d1815; no fix merged (w392 confirms all w384 findings open). |
| `W384-F3` | Medium | w384 | **OPEN** | — | v10-stop-control-ui-a11y.md<br>v10-h05-full-a11y-reaudit-refresh.md<br>v10-stop-control-ui-a11y.test.js | Still open at 06d1815; no fix merged (w392 confirms all w384 findings open). |
| `W386-V1` | Medium | w386 | **OPEN** | — | v7-p010-release-provenance-adapter.md<br>v7-p010-release-provenance-adapter.test.js | Open packaging fact at 06d1815: packaging must pass --version matching the runtime semver or rewrite all version sources. The read-only adapter is not wired and this is not a release defect claim beyond the observed code. |
| `W387-F1` | High | w387 | **OPEN** | — | v10-p101-design-token-conformance.md<br>v10-p101-design-token-conformance.test.js | Still open at 06d1815; no fix merged. P1-01 audit is PARTIAL: runtime CSS does not consume DESIGN_TOKENS as the single source. |
| `W387-F2` | Medium | w387 | **OPEN** | — | v10-p101-design-token-conformance.md<br>v10-p101-design-token-conformance.test.js | Still open at 06d1815; no fix merged. |
| `W387-F3` | Medium | w387 | **OPEN** | — | v10-p101-design-token-conformance.md<br>v10-p101-design-token-conformance.test.js | Still open at 06d1815; no fix merged. |
| `W387-F4` | Medium | w387 | **OPEN** | — | v10-p101-design-token-conformance.md<br>v10-p101-design-token-conformance.test.js | Still open at 06d1815; no fix merged. |
| `W387-F9` | Medium | w387 | **OPEN** | — | v10-p101-design-token-conformance.md<br>v10-p101-design-token-conformance.test.js | Still open at 06d1815; no fix merged. |
| `W392-A11Y-003` | Medium | w392 | **OPEN** | — | v10-h05-full-a11y-reaudit-refresh.md<br>v10-h05-accessibility-audit.test.js | New at 06d1815; no fix merged. The w371 min-width size fix is verified but this containment/occlusion defect remains open. |
| `W371-A11Y-002` | High | w371 | **FIXED_VERIFIED** | 13768be | v10-h05-full-a11y-reaudit-refresh.md<br>v10-h05-full-a11y-reaudit.md<br>v10-h05-accessibility-audit.test.js<br>v10-h05-a11y-residual.test.js | Fixed by w368 (13768be) and revalidated in real Chromium by w392; opt-in browser fixture only, no production verification. |
| `W371-A11Y-003-SIZE` | Medium | w371 | **FIXED_VERIFIED** | 13768be | v10-h05-full-a11y-reaudit-refresh.md<br>v10-h05-full-a11y-reaudit.md<br>v10-h05-accessibility-audit.test.js<br>v10-h05-a11y-residual.test.js | Size fixed and verified; the same control still overflows the composer row at 390 (new W392-A11Y-003, OPEN). |
| `W371-A11Y-009` | Medium | w371 | **FIXED_VERIFIED** | 13768be | v10-h05-full-a11y-reaudit-refresh.md<br>v10-h05-full-a11y-reaudit.md<br>v10-h05-accessibility-audit.test.js<br>v10-h05-a11y-residual.test.js | Fixed by w368 (13768be) and revalidated in real Chromium by w392; opt-in browser fixture only, no production verification. |

## 7. Reproduce and verify

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger.test.js
node --test apps/local-runtime/test/*.test.js
npm test
npm run secret-scan
```

The focused test is static and deterministic: it parses the JSON ledger, asserts schema + allowed
statuses/severities, checks every evidence path exists and every cited commit is a commit reachable
from `06d1815` (ancestor check), recomputes the matrix from the rows, compares
it with the JSON matrix and the Markdown matrix at the base, and pins the named open/resolved
statuses (including the opt-in-only/w350-unwired caveats). It makes no network calls and uses no
clock, randomness or generated identifiers.

## 8. Limits and what this ledger does NOT claim

- **Evidence snapshot only.** It consolidates merged docs/tests/evidence at base `06d181573e567105c9bb357153fc1527756cef0a`; it does not re-run the independent validations or production.
- **FIXED_VERIFIED is not production verification.** The underlying suites are fixture/opt-in-browser tests on temp SQLite/dataDir/loopback IdP; the rows say so.
- **The boundary facade is default OFF.** W353-D1/F1/R1 and SW-357-F1 are fixed only when `SHALL_V7_BOUNDARY_FACADE=1`; with it OFF the old behaviour is unchanged.
- **w366 G1 is opt-in only** (`SHALL_V7_INTEGRATION_REQUIRE_APPROVAL=1`); no UI collects approvals and enabling it changes the caller contract.
- **w350 is not fixed.** The additive `isolatedRestoreService` / `restoreEvidenceAdapter` are not wired; the V7 runtime restore path is unchanged; R02/C4 stays unqualified and `restoreDrill` still reports blocked (3 blockers).
- **w388 fix is pending/not merged**; W384-F1 stays OPEN and w392 records all 10 w384 findings open.
- **w391 TTL collector and w386 adapter are unwired**; their presence does not close W373-F1 / W378-G1.
- **Low-only findings not named by SW-397 are out of scope** (e.g. w362-F3, w373-F4, w374-O3, w378-G5, w384-F7/F10, w387-F5/F6/F7/F8, the six w392 44px advisories). They remain recorded in their source docs, not in this matrix.
- `STALE_EVIDENCE` / `UNQUALIFIED` have zero rows here; the vocabulary is defined for future refreshes that find superseded evidence.

## 9. Delta / next refresh

- Re-run the focused test after any fix/validation merge; bump `baseCommit`, the row statuses and the matrix counts together.
- When w388 merges (W384-F1), when the w391 TTL collector is wired (W373-F1), when the w386 adapter is wired (W378-G1), or when w350 wiring lands, flip only the affected rows after merged test evidence exists — do not mark them FIXED_VERIFIED from a branch or an unmerged worktree.
