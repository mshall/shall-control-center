# V10 HIGH/MEDIUM findings remediation ledger — refreshed status (SW-465 / P0-12; originally SW-397 / R07 / R08)

**Status:** **REFRESHED AT MERGED BASE — documentation + evidence + deterministic test only. No source edits.**
**Branch:** `swarm/v7-high-findings-ledger-refresh` · **Base commit:** `20ae087a6b10ef4b3cbe23b787e5f1c824ea4f45` · **Task:** SW-465 / P0-12 (refresh of SW-397 / R07 / R08)
**As of:** 2026-12-23T10:05:00+04:00 (Asia/Dubai) · **Rows:** 69 (High 25, Medium 42, Low 2)
**Machine-readable companion:** `reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json`
**Focused test:** `apps/local-runtime/test/v10-high-findings-ledger.test.js`
**Previous snapshot:** `06d181573e567105c9bb357153fc1527756cef0a` (53 rows). This refresh re-evaluates every previous row and adds the High/Medium findings raised by the independent validations merged between that snapshot and `20ae087a`.

## 1. What this ledger is

One evidence-backed register of the HIGH and MEDIUM findings raised by the independent validation /
audit workstreams. The original snapshot (w350, w353, w356, w357, w359/w366, w362, w370, w371
revalidated by w392, w373, w374, w376, w378, w382, w384, w386, w387, w392) is kept row-for-row; its
statuses are re-evaluated from merged work at `20ae087a`. The post-snapshot independent validations
**w395, w396, w414, w417, w435, w436, w440, w447, w452** add 16 High/Medium rows. It records the
original finding, the merged fix (commit + doc) where one exists, the verification test/doc
reference, and the remaining limitation. It does **not** edit source, change tests outside the
ledger consistency test, or promote any gate / qualification flag.

Status vocabulary (each row carries exactly one):

| Status | Meaning |
|---|---|
| `FIXED_VERIFIED` | The fix commit is an ancestor of `20ae087a` and merged test evidence exists and exercises the fixed behaviour. An independent re-audit is cited where one exists; rows say when only fix-commit regression tests exist. Fixture-tested, not production-verified unless the row says so. |
| `PARTIAL` | Only an additive / often unwired remediation exists; the original finding is not fully fixed. |
| `OPEN` | No merged fix at `20ae087a`; the cited validation/audit evidence reproduces the gap. |
| `STALE_EVIDENCE` | The cited evidence predates relevant changes and was not revalidated; no current claim. |
| `UNQUALIFIED` | The claim cannot be qualified from the available evidence. |

The last two are part of the vocabulary but no row needed them at this snapshot.

## 2. Headline

- **69 rows** tracked: **High 25**, **Medium 42**, plus **2 legacy low** rows that SW-397 explicitly names as resolved (kept so the named "resolved" list is complete).
- **49 FIXED_VERIFIED**, **12 PARTIAL**, **8 OPEN**, **0 STALE_EVIDENCE**, **0 UNQUALIFIED**.
- **Open High (2):** `W350-R02-RESIDUAL`; `W378-G2`.
- **Partial High (7):** the six w350 High findings (`V10-R02-F01/F02/F03/F04/F06/F08`) — only the additive, **unwired** `isolatedRestoreService` + `restoreEvidenceAdapter` exist — plus `W378-G1` (route + UI wired with honest Unknown, but installed/running/build/artifact/signing facts are absent).
- **Open Medium (6):** `SW-357-F2`, `W374-F2`, `W374-O1`, `W378-G3`, `W378-G4`, `SW-452-F1`; **Partial Medium (5):** `V10-R02-F07/F09/F10`, `SW-395-F01`, `SW-396-F1`.
- **Flips since 06d1815 (17 original rows to FIXED_VERIFIED):** W373-F1/F2/F3; W376-F1; W384-F1/F2/F3; W392-A11Y-003; W387-F1/F2/F3/F4/F9; W386-V1; SW-382-F1; SW-382-F2; V10-R02-F05. **W378-G1 moved OPEN → PARTIAL** (route w428 + UI w439 wired; G1 explicitly not fully closed).
- **16 new post-snapshot rows:** 1 High (`G-W436-1`, fixed-verified) and 15 Medium. 13 are FIXED_VERIFIED, 2 PARTIAL (`SW-395-F01`, `SW-396-F1`), 1 OPEN (`SW-452-F1`).
- **Kept honest — not closed:** **W350 restore** still blocked with exactly **2** `account_manifest_missing` blockers (w398 resolved `runtime_manifest_missing`; w411 confirms no consent/revocation epoch model); **W378-G2 update signing gate still OPEN**; **W454-F1 Low nested-report forgery still OPEN**; **R05 strict faultLab verdict still FAIL (3/9 scenarios pass, 20/31 criteria missing, 6/9 blocked, 40 blocking blockers after w442)**; **0 real qualification days** (all windows are fixture arithmetic); **Help: 18 critical articles still pending independent review, coverage gate RED, benchmark unreviewed**; **5/40 plugins live-verified**.
- **Two special notes:** **W359-G1 (w366 G1) is opt-in only — default OFF**; **w350 findings have only an additive, unwired service**.
- **Wired-vs-fixed caveat:** the Context Quality route (w438), project health route (w445) and release provenance route/UI (w428/w439) are wired; the **plugin-health route handler (w432) and project-graph route handler (w433/w450) remain UNWIRED** — their library fixes do not create reachable HTTP surfaces.

## 3. Matrix — counts match `matrix` in the evidence JSON

| Severity | FIXED_VERIFIED | PARTIAL | OPEN | STALE_EVIDENCE | UNQUALIFIED | Total |
|---|---:|---:|---:|---:|---:|---:|
| High | 16 | 7 | 2 | 0 | 0 | 25 |
| Medium | 31 | 5 | 6 | 0 | 0 | 42 |
| Low | 2 | 0 | 0 | 0 | 0 | 2 |
| **Total** | **49** | **12** | **8** | **0** | **0** | **69** |

Rows by source workstream: w350=11 · w353=3 · w356=4 · w357=2 · w362=2 · w359=3 · w370=2 · w374=3 · w373=3 · w376=1 · w378=4 · w382=2 · w384=3 · w386=1 · w387=5 · w392=1 · w371=3 · w395=1 · w396=3 · w414=1 · w417=1 · w435=1 · w436=1 · w440=4 · w447=3 · w452=1.

## 4. Open / partial High findings — what still blocks a claim

| ID | Status | One-line state | What remains |
|---|---|---|---|
| `W350-R02-RESIDUAL` | OPEN | Additive full-DB restore service + evidence adapter are unwired; restoreDrill is **blocked with exactly 2 blockers (`account_manifest_missing` ×2)**. | Wire a route/UI to the isolated restore path; supply real account consent/revocation epoch proof (w411: product has no such model); rerun the real-receipt drill. No R02/C4 qualification. |
| `W378-G2` | OPEN | Update routes have no signature/notarization/provenance gate; the update manifest schema rejects `signing`. | Add a real update signature/provenance gate. The w428/w439 read-only provenance route/UI is not an update gate and the content updater is unchanged. |
| `W378-G1` | PARTIAL | Owner route `/api/v1/v7/release/provenance` (w428) + Settings About UI (w439) wired; source checkout stays Unknown, `verified:false`; w435 found SW-435-F1/F2 fixed by w443 and revalidated by w449; w454 UI pass with 1 open low. | G1 explicitly **not fully closed**: no installed/running/build/commit/channel/artifact/manifest/signing/test-receipt facts are observed for a source checkout. G3/G4 remain OPEN. |
| `V10-R02-F01/F02/F03/F04/F06/F08` | PARTIAL | Six w350 High findings; only additive, unwired `isolatedRestoreService` + `restoreEvidenceAdapter` exist. | Wire the isolated restore path; no R02 qualification; account consent/revocation proof absent. |
| `V10-R02-F05` | FIXED_VERIFIED | Sealed restored-runtime manifest (w398), independently validated by w414, hardened by w420. | In the additive path only; not runtime-wired; restoreDrill still blocked (2 account blockers). |

Open Medium (6): `SW-357-F2` (pure QA/qualification cores still unwired), `W374-F2` (execute-deny also blocks permission-admin revoke), `W374-O1` (egress approvals not consume-once), `W378-G3` (no signer/team identity), `W378-G4` (no runtime build/commit/channel/artifact observation; beta unsupported), `SW-452-F1` (HTTP `/api/v1/outbox` synchronous 500 under SQLITE_FULL). Partial Medium (5): `V10-R02-F07/F09/F10`, `SW-395-F01`, `SW-396-F1`.

## 5. Resolved and verified — what changed since the previous snapshot

Original rows flipped to FIXED_VERIFIED (17), with fix commit and independent validation:

| ID(s) | Fix (merged at 20ae087a) | Independent verification |
|---|---|---|
| `W373-F1/F2/F3` | w401 `eb4da531` — live host facts TTL/real observedAt; budget limit grounded; egress required for unattended | w410 `fdfd2ff1` revalidated F1–F3; w409 history + w423 `9c2aaed1` + w430 `4260440e` cover persisted readiness history (low SW-423-G1 open) |
| `W376-F1` | w381 `bdfcb8b5` — readiness re-evaluated at every time-advancing mutation; interruption + resume gate | w376 defect assertions flipped and passing; **0 real qualification days** |
| `W384-F1/F2/F3`, `W392-A11Y-003` | w388 `ebe27d19` — in-modal refusal alert/focus, focus after repaint, goal-button containment | w405 `74093d35` real-Chromium refresh: 140/140 Stop Control, full page 233/227/6 with only low 44px advisories |
| `W387-F1/F2/F3/F4/F9` | w406 `9c9c7bac` — DESIGN_TOKENS bridge embedded in v3-style.css; status/spacing/RTL/touch drift fixed | w422 `abd0af56` independent real-Chromium audit on merged main: 0 core mismatches (73/75 rows; 2 non-core explained) |
| `W386-V1` | w389 `e3e85d2b` — package metadata version derives from runtime source (0.1.0; explicit mismatch rejected) | w415 `998faff2` temp-package validation: all present version facts 0.1.0, zero contradictions; status still Unknown |
| `SW-382-F1` | w399 `8982727e` — providerError sanitized before response/audit/persist, legacy hydration re-sanitized | w382 defect probe flipped in v7-p106-plugin-health-runtime.test.js; no separate independent post-fix re-audit located |
| `SW-382-F2` | w408 `0fa51b7a` + w412 `e9053b72` + w424 `90269d90` — canonical connection state, evaluator alignment, v3-client Health Center | w437 `a5aeae05` independent real-Chromium audit: expired/revoked/reauth/missing-expiry never Verified; 5/40 separate |
| `V10-R02-F05` | w398 `a5fb23f4` — sealed restored-runtime manifest (schema, tables, profile/runtime collections) | w414 `cbab13ff` independent validation; w420 `b1cfe77e` hardened verifier (W414-F1/F2/F3 fixed) |

New post-snapshot rows flipped to FIXED_VERIFIED (13): `SW-396-F2`, `SW-396-F3` (w407 `4934803a`); `W414-F1` (w420 `b1cfe77e`; no separate re-audit); `G-W417-5` (w425 `3fe28ff0`, independently validated w434 `30bc15a0`); `SW-435-F1` (w443 `4b6e8cbf`, independently revalidated w449 `9652f521`); `G-W436-1` (w442 `76517dc4`, independent w452 `8dc7ff47`); `SW-440-F1..F4` (w450 `747d0227`, handler-level only — route still UNWIRED, no separate re-audit); `SW-447-F1/F2/F4` (w455 `00c08480`, wired route, no separate re-audit).

Still FIXED_VERIFIED from the previous snapshot (unchanged): W353-D1, W353-F1, W353-R1; W356-D1..D4; SW-357-F1; W362-F1/F2; W359-F1/G1 (G1 opt-in default OFF), W359-F2 (legacy low); W370-F1, W370-F2 (legacy low); W374-D1; W371-A11Y-002/003-SIZE/009. `W371-A11Y-003-SIZE` keeps its size fix; the separate containment defect `W392-A11Y-003` is now fixed.

## 6. Full register — all 69 rows

ID | Severity | Source | Status | Fix commit (short) | Verification anchor (basenames; full paths in JSON) | Remaining limitation
---|---|---|---|---|---|---
| `V10-R02-F01` | High | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | Only the additive isolatedRestoreService (w358) + restoreEvidenceAdapter (w372) address a new path, and both are NOT runtime-wired. At 20ae087a restoreDrill reports blocked with exactly 2 account_manifest_missing blockers (runtime_manifest_missing resolved by w398); the V7 runtime route is unchanged. No R02 qualification. |
| `V10-R02-F02` | High | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | Isolated-target preflight exists only in the additive unwired service. The V7 runtime restore-dir remains inside dataDir and createRestoreDrillPlan refuses it (restoreDrill/target_not_isolated). Not wired. |
| `V10-R02-F03` | High | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | Canonical migrate now runs only in the additive unwired restore service. The V7 runtime restore path is unchanged; no R02 qualification. |
| `V10-R02-F04` | High | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | Receipt hash chain exists only in the additive unwired service; the account consent/revocation epoch proof is still absent (account_manifest_missing x2). Evaluator remains blocked. |
| `V10-R02-F05` | Medium | w350 | **FIXED_VERIFIED** | a5fb23f | v10-r02-runtime-manifest-proof.md<br>v10-r02-runtime-manifest-validation.md<br>v10-r02-authoritative-restore-verifier.md<br>v10-r02-runtime-manifest-proof.test.js<br>v10-r02-runtime-manifest-validation.test.js | Resolved only in the additive isolated-restore path (still NOT runtime-wired; W350-R02-RESIDUAL stays OPEN). Real restoreDrill stays blocked with exactly 2 account_manifest_missing blockers; not R02/C4 qualification. |
| `V10-R02-F06` | High | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | Table/row exclusions exist only in the additive unwired service; the V7 snapshot behavior is unchanged. Not wired. |
| `V10-R02-F07` | Medium | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | Explicit sanctioned exclusion categories/accounting were added only in the additive unwired restore evidence contract; the V7 snapshot path is unchanged. |
| `V10-R02-F08` | High | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | V7 secret/path exclusion helpers are used only by the new additive full-DB service (unwired). Legacy createBackup/restoreBackup is unchanged and remains un-gated. |
| `V10-R02-F09` | Medium | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | Mode-preserving restore exists only in the additive unwired service; the legacy path is unchanged. |
| `V10-R02-F10` | Medium | w350 | **PARTIAL** | 1061078, d7cd440 | v10-r02-isolated-restore.md<br>v10-r02-restore-evidence-contract.md<br>v10-r02-isolated-restore.test.js<br>v10-r02-restore-evidence-contract.test.js | Preview/space/security gates exist only in the additive unwired service; the legacy path is unchanged; the w398 sealed runtime manifest now closes the original runtime-sealing gap (F05 fixed-verified) but is still not wired. |
| `W350-R02-RESIDUAL` | High | w350 | **OPEN** | — | v10-r02-restore-evidence-contract.md<br>v10-r02-restore-evidence-contract.test.js | No HTTP route, UI or app.js wiring for isolatedRestoreService/restoreEvidenceAdapter at 20ae087a. The sealed runtime manifest (w398) resolved runtime_manifest_missing; the real restoreDrill verdict is blocked with exactly 2 blockers: account_manifest_missing x2 (w411 confirms the product has no consent/revocation epoch model). R02/C4 is NOT qualified. |
| `W353-D1` | High | w353 | **FIXED_VERIFIED** | 89d2c86 | v7-boundary-independent-validation.md<br>v7-boundary-bootstrap.md<br>v7-boundary-independent-validation.test.js<br>v7-boundary-curated-knowledge.test.js<br>v7-bootstrap-policy-scope.test.js | Resolved only behind SHALL_V7_BOUNDARY_FACADE=1 / createApp({v7BoundaryFacade:true}) which stays default OFF; fixture-tested, not production/live-provider verified. |
| `W353-F1` | High | w353 | **FIXED_VERIFIED** | 89d2c86 | v7-boundary-independent-validation.md<br>v7-boundary-bootstrap.md<br>v7-boundary-independent-validation.test.js<br>v7-boundary-curated-knowledge.test.js<br>v7-bootstrap-policy-scope.test.js | Resolved only behind the default-OFF boundary facade; fixture-tested; P0-03/P0-11 is not complete. |
| `W353-R1` | High | w353 | **FIXED_VERIFIED** | 25e5feb | v7-boundary-independent-validation.md<br>v7-model-runtime-boundary.md<br>v7-boundary-independent-validation.test.js<br>v7-model-runtime-boundary.test.js | Resolved only behind the default-OFF boundary facade. w375 records other unwrapped siblings still open: routing/team policy writes, the opt-in hardware idle-unload path, and broad route inventory. No full P0-03/P0-11 coverage claim. |
| `W356-D1` | High | w356 | **FIXED_VERIFIED** | 2660399 | v7-p009-stop-independent-validation.md<br>v7-p009-stop-fixes.md<br>v7-p009-stop-independent-validation.test.js<br>v7-p009-stop-fixes.test.js | Fixture-tested against a temp SQLite (67 migrations) only; no production/live scheduler verification. |
| `W356-D2` | High | w356 | **FIXED_VERIFIED** | 2660399 | v7-p009-stop-independent-validation.md<br>v7-p009-stop-fixes.md<br>v7-p009-stop-independent-validation.test.js<br>v7-p009-stop-fixes.test.js | Fixture-tested only (fresh legacy runtime normalization path); no production/live verification. |
| `W356-D3` | High | w356 | **FIXED_VERIFIED** | 2660399 | v7-p009-stop-independent-validation.md<br>v7-p009-stop-fixes.md<br>v7-p009-stop-independent-validation.test.js<br>v7-p009-stop-fixes.test.js | Fixture-tested only; identifier semantics covered by regression tests, not live account data. |
| `W356-D4` | Medium | w356 | **FIXED_VERIFIED** | 2660399 | v7-p009-stop-independent-validation.md<br>v7-p009-stop-fixes.md<br>v7-p009-stop-independent-validation.test.js<br>v7-p009-stop-fixes.test.js | Fixture-tested only; fail-closed ledger check at claim time, no production verification. |
| `SW-357-F1` | High | w357 | **FIXED_VERIFIED** | 89d2c86 | v7-boundary-independent-validation.md<br>v7-boundary-bootstrap.md<br>v7-boundary-independent-validation.test.js<br>v7-bootstrap-policy-scope.test.js | Fixed behind the default-OFF boundary facade; facade OFF remains the old ungated path; fixture-tested only. |
| `SW-357-F2` | Medium | w357 | **OPEN** | — | v10-r05-synthetic-runtime-journey.md<br>v10-r05-synthetic-runtime-journey.test.js | Still unwired at 20ae087a: app.js import scan has 0 references to evidenceGate, verificationDossier, permissionRehearsal, ownerReadinessReport and lifecycleEvidenceAdapter (faultLab still pure/unwired too). QA-01/R04/R05/R07 and release status stay Deferred/LIMITED; R05 strict report is still fail. No fix merged. |
| `W362-F1` | High | w362 | **FIXED_VERIFIED** | f9c7081 | v7-schedules-executor-independent.md<br>v7-schedules-defect-fixes.md<br>v7-schedules-executor-independent.test.js<br>v7-schedules-defect-fixes.test.js | Fixture-tested only; retryMax=1 and failurePolicy=pause cases covered. W362-F3 (low, catch-up precedence) remains documented, not changed. |
| `W362-F2` | Medium | w362 | **FIXED_VERIFIED** | f9c7081 | v7-schedules-executor-independent.md<br>v7-schedules-defect-fixes.md<br>v7-schedules-executor-independent.test.js<br>v7-schedules-defect-fixes.test.js | Fixture-tested only; fail-open when the current rule is not checkable is documented; no production run. |
| `W359-F1` | Medium | w359 | **FIXED_VERIFIED** | 03832f5 | v7-p005-integration-queue-runtime.md<br>v7-p005-integration-fixes.md<br>v7-p005-integration-queue-runtime.test.js<br>v7-p005-integration-fixes.test.js | P0-05 local git integration slice only; no push/rollback; fixture-tested only. |
| `W359-F2` | Low | w359 | **FIXED_VERIFIED** | 03832f5 | v7-p005-integration-queue-runtime.md<br>v7-p005-integration-fixes.md<br>v7-p005-integration-queue-runtime.test.js<br>v7-p005-integration-fixes.test.js | Low severity (kept because SW-397 names w366 F2 as resolved); local git only; fixture-tested only. |
| `W359-G1` | Medium | w359 | **FIXED_VERIFIED** | 03832f5 | v7-p005-integration-queue-runtime.md<br>v7-p005-integration-fixes.md<br>v7-p005-integration-queue-runtime.test.js<br>v7-p005-integration-fixes.test.js | OPT-IN ONLY: enforced only with SHALL_V7_INTEGRATION_REQUIRE_APPROVAL=1 or createApp({v7RequireIntegrationApproval:true}); DEFAULT OFF. No UI/v3-client collects approvals; enabling it changes the caller contract. |
| `W370-F1` | High | w370 | **FIXED_VERIFIED** | fa22e04 | v7-p004-unified-spending-independent.md<br>v7-direct-execute-spending.md<br>v7-p004-unified-spending-independent.test.js<br>v7-direct-execute-spending.test.js | Fixture-tested only (injected runner, temp SQLite); no live provider spend or production verification. |
| `W370-F2` | Low | w370 | **FIXED_VERIFIED** | fa22e04 | v7-p004-unified-spending-independent.md<br>v7-direct-execute-spending.md<br>v7-p004-unified-spending-independent.test.js<br>v7-direct-execute-spending.test.js | Low severity (kept because SW-397 names w370 F2 as resolved); fixture-tested only. |
| `W374-D1` | High | w374 | **FIXED_VERIFIED** | fa22e04 | v7-p003-runtime-permission-matrix.md<br>v7-direct-execute-spending.md<br>v7-p003-runtime-permission-matrix.test.js<br>v7-direct-execute-spending.test.js | Fixture-tested only; cooperative AbortSignal cancellation (no OS process kill); no production verification. |
| `W374-F2` | Medium | w374 | **OPEN** | — | v7-p003-runtime-permission-matrix.md<br>v10-r04-scenario-evidence-traceability.md<br>v7-p003-runtime-permission-matrix.test.js | Still open at 20ae087a (w390 GAP-12 recorded it; no fix commit since). No source change. |
| `W374-O1` | Medium | w374 | **OPEN** | — | v7-p003-runtime-permission-matrix.md<br>v10-r04-scenario-evidence-traceability.md<br>v7-p003-runtime-permission-matrix.test.js | Still open at 20ae087a (w390 GAP-12 recorded it; no fix commit since). No source change. |
| `W373-F1` | High | w373 | **FIXED_VERIFIED** | eb4da53 | v7-p007-readiness-independent.md<br>v7-p007-readiness-fixes.md<br>v7-p007-readiness-fixes-independent.md<br>v7-p007-readiness-independent.test.js<br>v7-p007-readiness-fixes.test.js | Fixed by w401 and independently revalidated by w410 (live-OS statfs boundary + injected clock); no production/live scheduler verification and no real qualification day. Readiness history is persisted (w409) but w423 recorded a low delete-replay gap. |
| `W373-F2` | Medium | w373 | **FIXED_VERIFIED** | eb4da53 | v7-p007-readiness-independent.md<br>v7-p007-readiness-fixes.md<br>v7-p007-readiness-fixes-independent.md<br>v7-p007-readiness-independent.test.js<br>v7-p007-readiness-fixes.test.js | Fixed by w401 and independently revalidated by w410. Fixture + real temp SQLite routes; no production verification. |
| `W373-F3` | Medium | w373 | **FIXED_VERIFIED** | eb4da53 | v7-p007-readiness-independent.md<br>v7-p007-readiness-fixes.md<br>v7-p007-readiness-fixes-independent.md<br>v7-p007-readiness-independent.test.js<br>v7-p007-readiness-fixes.test.js | Fixed by w401 and independently revalidated by w410. Fixture + real temp SQLite routes; no production verification. |
| `W376-F1` | High | w376 | **FIXED_VERIFIED** | bdfcb8b | v7-p012-qualification-runtime-independent.md<br>v7-p012-qualification-fixes.md<br>v7-p012-qualification-runtime-independent.test.js<br>v7-p012-qualification-fixes.test.js | Fixture arithmetic on an injected clock only: 0 real qualification days exist. No separate independent post-fix re-audit; the validator's own defect probe was flipped. F2/F3 lows were fixed in the same commit. |
| `W378-G1` | High | w378 | **PARTIAL** | 01607a0, 56e8206 | v7-p010-release-provenance-runtime.md<br>v7-p010-release-provenance-adapter.md<br>v7-p010-release-route-independent.md<br>v7-p010-release-route-failclosed-independent.md<br>v7-p010-release-provenance-ui-validation.md | PARTIAL: route + UI are wired at 20ae087a and stay honest (source checkout Unknown, verified:false), but G1 is NOT fully closed: no installed/running/build/commit/channel/artifact/signing/test-receipt facts are observed (source checkout). W454-F1 (low, nested report forgery accepted) is open. G2/G3/G4 remain OPEN. |
| `W378-G2` | High | w378 | **OPEN** | — | v7-p010-release-provenance-runtime.md<br>v7-p010-release-provenance-adapter.md<br>v7-p010-release-provenance-runtime.test.js | Still open at 20ae087a: the w386 adapter is not an update gate; content updater unchanged (signed_app_bundle_updater required only); the w428/w439 provenance route/UI is read-only and does not gate updates. No signature/notarization/provenance gate merged. |
| `W378-G3` | Medium | w378 | **OPEN** | — | v7-p010-release-provenance-runtime.md<br>v7-p010-release-provenance-runtime.test.js | Still open at 20ae087a: the w386 adapter carries signing claims as metadata/attestation only (no team identity, no codesign/notarytool). No fix merged. |
| `W378-G4` | Medium | w378 | **OPEN** | — | v7-p010-release-provenance-runtime.md<br>v7-p010-release-provenance-adapter.md<br>v7-p010-release-provenance-runtime.test.js | Still open at 20ae087a: the w428 route/w439 UI expose honest Unknown source-checkout facts; no runtime build/commit/channel/artifact observation exists yet and beta is still channel_unsupported in the pure evaluator. No fix merged. |
| `SW-382-F1` | Medium | w382 | **FIXED_VERIFIED** | 8982727 | v7-p106-plugin-health-runtime.md<br>v7-p106-plugin-oauth-error-redaction.md<br>v7-p106-plugin-health-runtime.test.js<br>v7-p106-plugin-oauth-error-redaction.test.js | Merged fix + regression tests, but no separate independent post-fix re-audit of the OAuth callback path was located. The plugin-health owner route handler (w432) remains unwired. |
| `SW-382-F2` | Medium | w382 | **FIXED_VERIFIED** | 0fa51b7, e9053b7 | v7-p106-plugin-health-runtime.md<br>v7-p106-plugin-health-ui-canonical.md<br>v10-p106-plugin-health-canonical-browser.md<br>v7-p106-plugin-health-adapter-validation.md<br>v7-p106-plugin-health-runtime.test.js | Client uses a marked mirror of derivePluginConnectionState (differential parity test) because no app.js route serves the module; the w432 plugin-health owner route handler is still unwired, so no aggregate HTTP health API exists. Fixture-only, no live vendor verification. |
| `W384-F1` | High | w384 | **FIXED_VERIFIED** | ebe27d1 | v10-stop-control-ui-a11y.md<br>v10-h05-full-a11y-reaudit-refresh.md<br>v10-stop-control-ui-help.md<br>v10-h05-stop-and-ui-a11y-refresh.md<br>v10-stop-control-ui-a11y.test.js | Automated Chromium DOM/computed-style evidence only (no screen-reader/WCAG certification). w388 also fixed the w384 lows; the 44px advisory low remains. No production verification. |
| `W384-F2` | Medium | w384 | **FIXED_VERIFIED** | ebe27d1 | v10-stop-control-ui-a11y.md<br>v10-h05-full-a11y-reaudit-refresh.md<br>v10-stop-control-ui-help.md<br>v10-h05-stop-and-ui-a11y-refresh.md<br>v10-stop-control-ui-a11y.test.js | Automated Chromium DOM evidence only; opt-in browser fixture; 44px advisory low remains. No production verification. |
| `W384-F3` | Medium | w384 | **FIXED_VERIFIED** | ebe27d1 | v10-stop-control-ui-a11y.md<br>v10-h05-full-a11y-reaudit-refresh.md<br>v10-stop-control-ui-help.md<br>v10-h05-stop-and-ui-a11y-refresh.md<br>v10-stop-control-ui-a11y.test.js | Automated Chromium DOM evidence only; opt-in browser fixture. No production verification. |
| `W386-V1` | Medium | w386 | **FIXED_VERIFIED** | e3e85d2 | v7-p010-release-provenance-adapter.md<br>v10-r01-package-version-alignment.md<br>v10-r01-packaged-release-adapter-validation.md<br>v7-p010-release-provenance-adapter.test.js<br>v10-r01-package-version-alignment.test.js | Version alignment fixed and verified only on a disposable Development package; overall release provenance stays Unknown (signing ad-hoc). Real release signing/notarization and W378-G2/G3/G4 remain open. |
| `W387-F1` | High | w387 | **FIXED_VERIFIED** | 9c9c7ba | v10-p101-design-token-conformance.md<br>v10-p101-token-integration.md<br>v10-p101-token-integration-independent-audit.md<br>v10-p101-design-token-conformance.test.js<br>v10-p101-token-integration.test.js | Wired via the generated DESIGN_TOKENS bridge embedded in v3-style.css. Verified on the w387 sampled surfaces, not a screen-reader/WCAG certification. Low drift W387-F6 (partial), F7 (open), F8 (partial) remains; P1-01 is not called complete. |
| `W387-F2` | Medium | w387 | **FIXED_VERIFIED** | 9c9c7ba | v10-p101-design-token-conformance.md<br>v10-p101-token-integration.md<br>v10-p101-token-integration-independent-audit.md<br>v10-p101-design-token-conformance.test.js<br>v10-p101-token-integration.test.js | Fixed on the audited surfaces. paused/failed/cancelled/verifying verified only by synthetic CSS probe; categoryOf() still folds some runtime categories (not a regression). |
| `W387-F3` | Medium | w387 | **FIXED_VERIFIED** | 9c9c7ba | v10-p101-design-token-conformance.md<br>v10-p101-token-integration.md<br>v10-p101-token-integration-independent-audit.md<br>v10-p101-design-token-conformance.test.js<br>v10-p101-token-integration.test.js | Fixed on the sampled selectors only; not an exhaustive stylesheet census. |
| `W387-F4` | Medium | w387 | **FIXED_VERIFIED** | 9c9c7ba | v10-p101-design-token-conformance.md<br>v10-p101-token-integration.md<br>v10-p101-token-integration-independent-audit.md<br>v10-p101-design-token-conformance.test.js<br>v10-p101-token-integration.test.js | Fixed for the W387 lexical categories; w422 records a broader physical-inset/translateX residual outside those categories (observation, not counted as a regression). |
| `W387-F9` | Medium | w387 | **FIXED_VERIFIED** | 9c9c7ba | v10-p101-design-token-conformance.md<br>v10-p101-token-integration.md<br>v10-p101-token-integration-independent-audit.md<br>v10-p101-design-token-conformance.test.js<br>v10-p101-token-integration.test.js | Fixed and independently revalidated; 44px advisory remains widely unmet (not a 24px failure, out of matrix). |
| `W392-A11Y-003` | Medium | w392 | **FIXED_VERIFIED** | ebe27d1 | v10-h05-full-a11y-reaudit-refresh.md<br>v10-stop-control-ui-help.md<br>v10-h05-stop-and-ui-a11y-refresh.md<br>v10-h05-accessibility-audit.test.js | Containment fixed by w388 and independently revalidated by w405. Only 6 low 44px advisories remain (out of matrix); automated Chromium evidence only. |
| `W371-A11Y-002` | High | w371 | **FIXED_VERIFIED** | 13768be | v10-h05-full-a11y-reaudit-refresh.md<br>v10-h05-full-a11y-reaudit.md<br>v10-h05-accessibility-audit.test.js<br>v10-h05-a11y-residual.test.js | Fixed by w368 (13768be) and revalidated in real Chromium by w392; opt-in browser fixture only, no production verification. |
| `W371-A11Y-003-SIZE` | Medium | w371 | **FIXED_VERIFIED** | 13768be | v10-h05-full-a11y-reaudit-refresh.md<br>v10-h05-full-a11y-reaudit.md<br>v10-h05-accessibility-audit.test.js<br>v10-h05-a11y-residual.test.js | Size fixed and verified; the same control still overflows the composer row at 390 (new W392-A11Y-003, OPEN). |
| `W371-A11Y-009` | Medium | w371 | **FIXED_VERIFIED** | 13768be | v10-h05-full-a11y-reaudit-refresh.md<br>v10-h05-full-a11y-reaudit.md<br>v10-h05-accessibility-audit.test.js<br>v10-h05-a11y-residual.test.js | Fixed by w368 (13768be) and revalidated in real Chromium by w392; opt-in browser fixture only, no production verification. |
| `SW-395-F01` | Medium | w395 | **PARTIAL** | 23ec53b, a1d4079 | v7-p011-egress-channel-coverage-audit.md<br>v7-p011-plugin-action-egress.md<br>v7-plugin-action-boundary.md<br>v7-p011-egress-channel-coverage-audit.test.js<br>pluginEgressClassification.test.js | Additive only: the w402 pure egress classifier (19 tests) and the w418 plugin-action boundary composition helper (13 tests) are NOT imported by app.js; the plugin action route is unchanged. No egress final decision, no P0-11 closure. |
| `SW-396-F1` | Medium | w396 | **PARTIAL** | cce00d0 | v7-p108-context-quality-runtime.md<br>v71-p108-context-quality-route-wired.md<br>v71-p108-context-quality-route-validation.md<br>v7-p108-context-quality-route-wired.test.js<br>v7-p108-context-quality-route-validation.test.js | PARTIAL: the owner-only GET /api/v1/v7/context/quality route is wired (w438) and independently validated by w446, but UI F1 is only partially closed - v3-client.js still has no Context Quality surface. The wired route is persisted-state-only (w446-F2). |
| `SW-396-F2` | Medium | w396 | **FIXED_VERIFIED** | 4934803 | v71-p108-context-quality-hints-fix.md<br>v7-p108-context-quality-runtime.md<br>v7-p108-context-quality-hints-fix.test.js<br>v7-p108-context-quality-runtime.test.js | Fixed in the adapter hint mapping with real-route regression tests. No separate independent post-fix re-audit of the hint mapping was located; independent w446 subsequently validated the wired route (low-only findings). |
| `SW-396-F3` | Medium | w396 | **FIXED_VERIFIED** | 4934803 | v71-p108-context-quality-hints-fix.md<br>v7-p108-context-quality-runtime.md<br>v7-p108-context-quality-hints-fix.test.js<br>v7-p108-context-quality-runtime.test.js | Fixed in the adapter hint mapping with real-route regression tests. No separate independent post-fix re-audit of the hint mapping was located; independent w446 subsequently validated the wired route (low-only findings). |
| `W414-F1` | Medium | w414 | **FIXED_VERIFIED** | b1cfe77 | v10-r02-runtime-manifest-validation.md<br>v10-r02-authoritative-restore-verifier.md<br>v10-r02-runtime-manifest-validation.test.js<br>v10-r02-authoritative-restore-verifier.test.js | Fixed by w420 with regression tests; no separate post-fix independent re-audit located. The real restoreDrill verdict remains blocked with exactly 2 account_manifest_missing blockers; not R02 qualification. Low-medium W414-F2 and low W414-F3 were fixed in the same commit. |
| `G-W417-5` | Medium | w417 | **FIXED_VERIFIED** | 3fe28ff | v10-r05-additional-fault-evidence.md<br>v10-r05-watchdog-quota-validation.md<br>runWatchdog.quotaRetry.test.js<br>v10-r05-additional-fault-evidence.test.js<br>v10-r05-watchdog-quota-validation.test.js | Independently validated (w434). This closes one policy mismatch only: R05 strict faultLab verdict remains fail (3/9 scenarios pass after w442, 20/31 criteria missing, 6/9 blocked). Pure fixtures, no live provider/worker run. |
| `SW-435-F1` | Medium | w435 | **FIXED_VERIFIED** | 4b6e8cb | v7-p010-release-route-independent.md<br>v7-p010-release-route-failclosed.md<br>v7-p010-release-route-failclosed-independent.md<br>v7-p010-release-route-independent.test.js<br>v7-p010-release-route-failclosed.test.js | Independently revalidated by w449. A valid source checkout still returns Unknown (no real packaged candidate, no signature verification); release remains unqualified. |
| `G-W436-1` | High | w436 | **FIXED_VERIFIED** | 76517dc | v10-r05-remaining-fault-scenarios.md<br>v7-offline-outbox-disk-pressure-retry.md<br>v7-offline-outbox-disk-pressure-validation.md<br>v7-offline-outbox-disk-pressure-retry.test.js<br>v7-offline-outbox-disk-pressure-validation.test.js | Fixed for prompt-create and OfflineOutboxService.enqueueWithDiskPressureRetry; independent w452 pass. POST /api/v1/outbox is still synchronous 500 on SQLITE_FULL (SW-452-F1, OPEN). R05 strict faultLab report remains fail: 3/9 scenarios pass, 20/31 criteria missing, 6/9 blocked. Fixture only (PRAGMA max_page_count). |
| `SW-440-F1` | Medium | w440 | **FIXED_VERIFIED** | 747d022 | v71-p108-project-graph-route-validation.md<br>v71-p108-project-graph-route-fixes.md<br>v7-p108-project-graph-route-validation.test.js<br>v7-p108-project-graph-route-fixes.test.js | Fixed with regression tests and updated w440 defect probes; no separate post-fix independent re-audit. Route remains UNWIRED (no app.js import). |
| `SW-440-F2` | Medium | w440 | **FIXED_VERIFIED** | 747d022 | v71-p108-project-graph-route-validation.md<br>v71-p108-project-graph-route-fixes.md<br>v7-p108-project-graph-route-validation.test.js<br>v7-p108-project-graph-route-fixes.test.js | Fixed with regression tests and updated w440 defect probes; no separate post-fix independent re-audit. Defense-in-depth: requires a buggy/compromised injected reader. Route remains UNWIRED. |
| `SW-440-F3` | Medium | w440 | **FIXED_VERIFIED** | 747d022 | v71-p108-project-graph-route-validation.md<br>v71-p108-project-graph-route-fixes.md<br>v7-p108-project-graph-route-validation.test.js<br>v7-p108-project-graph-route-fixes.test.js | Fixed with an optional injected expectedProjectScope anchor; no wiring supplies it yet and a self-consistent tampered projects.workspace_id link is accepted without it. Route remains UNWIRED; no separate post-fix independent re-audit. |
| `SW-440-F4` | Medium | w440 | **FIXED_VERIFIED** | 747d022 | v71-p108-project-graph-route-validation.md<br>v71-p108-project-graph-route-fixes.md<br>v7-p108-project-graph-route-validation.test.js<br>v7-p108-project-graph-route-fixes.test.js | Fixed with regression tests and updated w440 defect probes; no separate post-fix independent re-audit. Route remains UNWIRED. |
| `SW-447-F1` | Medium | w447 | **FIXED_VERIFIED** | 00c0848 | v71-p108-project-health-route-audit.md<br>v71-p108-project-health-route-fixes.md<br>v7-p108-project-health-route-validation.test.js<br>v7-p108-project-health-route-fixes.test.js | Fixed with 5 regression tests + updated w447 probes; no separate post-fix independent re-audit. Route is wired (w445) with no UI; fix-commit tests use real temp SQLite. |
| `SW-447-F2` | Medium | w447 | **FIXED_VERIFIED** | 00c0848 | v71-p108-project-health-route-audit.md<br>v71-p108-project-health-route-fixes.md<br>v7-p108-project-health-route-validation.test.js<br>v7-p108-project-health-route-fixes.test.js | Fixed with 5 regression tests + updated w447 probes; no separate post-fix independent re-audit. Route is wired (w445) with no UI; fix-commit tests use real temp SQLite. |
| `SW-447-F4` | Medium | w447 | **FIXED_VERIFIED** | 00c0848 | v71-p108-project-health-route-audit.md<br>v71-p108-project-health-route-fixes.md<br>v7-p108-project-health-route-validation.test.js<br>v7-p108-project-health-route-fixes.test.js | Fixed with 5 regression tests + updated w447 probes; no separate post-fix independent re-audit. Route is wired (w445) with no UI; fix-commit tests use real temp SQLite. |
| `SW-452-F1` | Medium | w452 | **OPEN** | — | — | OPEN at 20ae087a: w442 fixed prompt-create + OfflineOutboxService.enqueueWithDiskPressureRetry but the HTTP outbox route is unchanged. No fix merged; the bounded SQLITE_FULL retry is not uniform across write routes. |

## 7. Post-snapshot gate status and Low findings (not in the matrix)

### 7.1 Gate status at 20ae087a

| Gate | Status | Evidence / what is missing |
|---|---|---|
| R05 strict faultLab | **FAIL** | After w442: **3/9 scenarios pass**, **20/31 criteria missing**, **6/9 scenarios blocked**, 40 blocking blockers. w400 (0/9) → w417 (2/9) → w436 → w442 (3/9: duplicate_events, model_exhaustion, disk_pressure). Not an R05 pass, not live qualification. faultLab is still pure/unwired. |
| P0-12 qualification | **0 real days** | All 30m/8h/14d completions are injected-clock fixture arithmetic. w381 fix is fixture-tested only. No real qualification run. |
| R02/C4 restore | **Blocked, not qualified** | restoreDrill blocked with exactly 2 `account_manifest_missing` blockers after w398/w411/w420. The additive isolated-restore service is not runtime-wired. |
| Help (H01/H07/H08) | **Pending review** | 18 critical articles pending independent review; `reviewed=false`, coverage gate RED by design, benchmark unreviewed (packaged search 262/262 top-1/top-3 is provisional, not content review). |
| Plugin Health | **Partial** | 5/40 live-verified (dated snapshot) kept separate from canonical credential state; the w432 owner route handler is still UNWIRED (no `/api/v1/plugins/health` at runtime). |
| Project Graph | **Unwired** | w450 fixes are handler+adapter only; no app.js import / HTTP route. |
| Release provenance (P0-10 G1) | **Partial** | Route + UI wired; honest Unknown for source checkout; G2/G3/G4 open; W454-F1 low open. |
| Boundary facade / w366 G1 | **Default OFF / opt-in** | W353-D1/F1/R1 and SW-357-F1 apply only with `SHALL_V7_BOUNDARY_FACADE=1`; W359-G1 only with `SHALL_V7_INTEGRATION_REQUIRE_APPROVAL=1`. |

### 7.2 Low findings raised after the snapshot (not matrix rows)

| ID | Severity | Status | Note |
|---|---|---|---|
| `W454-F1` | Low | **OPEN** | Nested evaluator-report-only forgery on a source checkout is accepted and paints report Verified (top-level KPI stays Unknown). w454 `fe3df28a` real-Chromium audit; no source fix. |
| `SW-453-F1` | Low | **OPEN** | Plugin-health route `buildPluginHealthWireResponse` does not scrub `scope.workspaceId` and top-level `asOf` (non-ISO from injected builder). |
| `SW-435-F2` | Low | FIXED_VERIFIED | w443 `4b6e8cbf`; independently revalidated w449 `9652f521`. |
| `W414-F2` | Low-medium | FIXED_VERIFIED | w420 `b1cfe77e` — same-length post-emission DB content change now fails closed (fix tests only). |
| `W414-F3` | Low | FIXED_VERIFIED | w420 `b1cfe77e` — extra unlisted target file / generatedAt cross-check. |
| `SW-447-F3` | Low | FIXED_VERIFIED | w455 `00c08480` — out-of-range clock → 500 invalid_configuration. |
| `W456-F1` | Low | FIXED_VERIFIED | w459 `7e35e6f6` cleared expired run.backoff on terminal blocked escalation; independently validated w463 `1454406c` (14 tests). |
| `W434-O1`, `W434-O2` | Low | FIXED_VERIFIED | w448 `c81f31af`; independently validated w456 `9ab52ff0`. |
| `SW-446-F1` | Low | FIXED_VERIFIED | w444 `42131c5b` (corrupt state → 503 state_corrupt); independently revalidated w451 `3a1e1a9d`. |
| `SW-446-F2` | Low | documented limit | Wired route is persisted-state-only; a real prompt requirement is not observed. |
| `SW-446-F3` | Low | confirmed (doc) | `x-workspace-id` alone is ignored (200); residual doc-accuracy wording in older w438 handoff. |
| `SW-396-F4` | Low | FIXED_VERIFIED | w407 `4934803a` — override reason review hint is fail-closed not-supported. |
| `SW-396-F5` | Low | PARTIAL | w407 `4934803a` — runId preserved; ownerId still not recorded in prompt metadata. |
| `W419-F1..F6` | Low | FIXED_VERIFIED | w427 `4588488a` — scope filter, selection parity, provider mapping, canonical reason, receipt redaction, provider flow ids. |
| `W421-F1..F3` | Low | OPEN | scorecard SQLite adapter lows (caller-freeze, redacted runId binding, BLOB integration value); adapter unwired. |
| `SW-423-G1`/`L1`/`L2` | Low | OPEN / documented | Delete-replay of readiness history reissues checkNumber; unkeyed digest; limit not stored. |
| `SW-395-F-02/03/04` | Low | OPEN / unverified | Auth/provider-login outbound unledgered; night-shift/schedule and mobile-originate egress both-flags tests not directly covered. |
| `SW-400-G6/G7`, `SW-417-G-W417-7` | Low | OPEN | Non-critical criterion branch unreachable; reference resolution test-only; local synthetic accounting. |
| `W387-F6/F7/F8` | Low | partial / open / partial | Independently confirmed by w422; out-of-contract themes and residual hex/typography drift. |
| remaining 44px advisories | Low | OPEN / advisory | w405: 1 low Stop Control advisory, 6 low full-page 44px advisories; w388 turned the named Low F4–F10 fixed. |

The two legacy low rows `W359-F2` and `W370-F2` stay in the matrix (named resolved by SW-397). Low-only findings are **not** counted in the matrix.

## 8. Reproduce and verify

```bash
node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger.test.js
node --test apps/local-runtime/test/*.test.js
npm test
npm run secret-scan
```

The focused test is static and deterministic: it parses the JSON ledger, asserts schema + allowed
statuses/severities, checks every evidence path exists and every cited commit is a commit reachable
from `20ae087a` (ancestor check), recomputes the matrix from the rows, compares it with the JSON
matrix and the Markdown matrix, and pins the named open/partial/fixed statuses (including the
opt-in-only/w350-unwired caveats and the W454-F1 low-open note). It makes no network calls and uses
no clock, randomness or generated identifiers.

## 9. Limits and what this ledger does NOT claim

- **Evidence snapshot only.** It consolidates merged docs/tests/evidence at base `20ae087a6b10ef4b3cbe23b787e5f1c824ea4f45`; it does not re-run the independent validations or production.
- **FIXED_VERIFIED is not production verification.** The underlying suites are fixture/opt-in-browser tests on temp SQLite/dataDir/loopback IdP; the rows say so. Several post-snapshot fixes have merged regression tests only (no separate independent post-fix re-audit); this is stated in the row.
- **The boundary facade is default OFF.** W353-D1/F1/R1 and SW-357-F1 are fixed only when `SHALL_V7_BOUNDARY_FACADE=1`; with it OFF the old behaviour is unchanged.
- **w366 G1 is opt-in only** (`SHALL_V7_INTEGRATION_REQUIRE_APPROVAL=1`); no UI collects approvals and enabling it changes the caller contract.
- **w350 is not fixed.** The additive `isolatedRestoreService` / `restoreEvidenceAdapter` are not wired; the V7 runtime restore path is unchanged; R02/C4 stays unqualified and `restoreDrill` still reports blocked (2 account blockers).
- **R05 is not passed.** Strict faultLab verdict is fail: 3/9 scenarios pass, 20/31 criteria missing, 6/9 blocked. The faultLab module is pure/unwired.
- **Qualification is 0 real days.** Fixing the qualification gate (w381) does not create elapsed-time evidence.
- **Help is not reviewed.** 18 critical articles remain pending independent review; coverage is RED; benchmark is unreviewed.
- **Not all fixed code is reachable.** Plugin-health route handler (w432) and project-graph route handler (w433/w450) stay unwired; project-health, context-quality and release-provenance routes/UI are wired.
- **Low-only findings are not matrix rows.** W454-F1 (nested-report forgery) is OPEN; many lows remain recorded in their source docs.
- `STALE_EVIDENCE` / `UNQUALIFIED` have zero rows here; the vocabulary is defined for future refreshes that find superseded evidence.

## 10. Delta / next refresh

- Re-run the focused test after any fix/validation merge; bump `baseCommit`, the row statuses and the matrix counts together.
- Next flips need merged fix + test evidence (and an independent re-audit where possible): `W378-G2` (update signature gate), `W350-R02-RESIDUAL` (wire restore + real account consent/revocation proof), `SW-357-F2`, `W374-F2/O1`, `W378-G3/G4`, `SW-452-F1`, `SW-395-F01` (wire plugin-action egress helper), `SW-396-F1` (Context Quality UI), plus the unwired plugin-health and project-graph routes.
- Close `W454-F1` (nested evaluator-report forgery) and re-run the w454 Chromium audit.
- Do not claim R05 / P0-12 / R02 / Help completion until the gate table above changes with new merged evidence.
