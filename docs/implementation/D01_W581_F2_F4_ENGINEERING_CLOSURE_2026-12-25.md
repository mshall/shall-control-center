# D-01 — W581-F2 / W581-F4 engineering closure package (2026-12-25)

> **Status: CONDITIONAL ENGINEERING CLOSURE — verification complete at `778aec58`; D01-9 residual-boundary owner decision and D01-11 Lead/founder sign-off remain OPEN. No code blocker found.**
>
> **Task:** D-01-REGISTER · **Tree:** `tree-5b69afa374319480` · **Worker:** `w757-acceptance-register` · **Branch:** `swarm/acceptance-register-update` · **HEAD:** `778aec5816a60981e25d26f58a94c6975040662b` (verified `pwd` / `git rev-parse --show-toplevel` = `.worktrees/worker-757-acceptance-register`) · **As of:** 2026-12-25 18:31 GST.
> **Boundary:** docs/evidence only. No product, test, pin or R01 change; local only; no push, PR, fetch, gh, network, Kiorly, credentials/Keychain, live data or model call. This package does not sign for the founder or Lead, does not mark Help reviewed, and never sets `releaseReady:true` / claims commercial release or human UX acceptance.

**Result:** D-01 engineering checklist at current HEAD — **8 VERIFIED (D01-1…8) · 1 RECORDED by this change (D01-10) · 2 OPEN (D01-9 residual owner decision; D01-11 Lead/founder sign-off)**. W581-F2 and W581-F4 are engineering-verified at `778aec58` within the declared boundaries in §5; **no open W581 code defect was found**. This record closes the documentation gap w752 left (D01-10); D-01 stays conditional until D01-9 and D01-11 are recorded by the authorized owner/Lead.

Companion records: `docs/implementation/DELIVERY_REVIEW_ACCEPTANCE_REGISTER.md` addendum 2026-12-25; `docs/implementation/CURRENT_CHECKPOINT.md` CP-2026-12-25-357; `reports/evidence/d01-w581-f2-f4-engineering-closure-2026-12-25.json`.

## 1. What changed since w752 verified at `4bb6d9cb`

- w752 (`STEER_ACCEPTANCE_REBRAND_NATIVE_STATUS_2026-12-25.md`) verified D01-1…8 at `4bb6d9cb` (37 focused tests) and left D01-9, D01-10 and D01-11 open.
- Since then HEAD integrated S-01 per-run approval (`f18d665b`, merge `70243e40`), S-02 approvals UI (`babf51a0`, merge `b8cc43f3`), D-02 Help prep, D-03 observation, D-06 hygiene, the D-04 macOS lane report and fixture fixes. These touched `app.js`, `scheduleExecutor.js`, `scheduleRunNowHttp.js`, `schedules.js`, `scheduleApproval.js`, `v3-client.js` and the Help source; w752's app.js/v3-client hashes and its "approval sources unchanged since `95cc6838`" line are **historical**, not current.
- **W581/F2/F4 source scope is unchanged since `39aa3a09`** (`git diff 39aa3a09..HEAD` empty for the five files below). The focused W581 suite was rerun at HEAD: **37/37 pass**. No post-w752 commit touched the approval sources after `70243e40`.

## 2. Current implementation status at `778aec58`

| Scope | Status | Evidence |
|---|---|---|
| W581-F2 keyed authenticity | **VERIFIED — within the declared keyed boundary** | Keyed HKDF/HMAC-SHA256 covers report, receipt tip, runtime manifest and account evidence; raw `ok` requires `authenticated === true`; adapters/evaluator reject any `authenticated !== true`; correct passphrase passes with 0 blockers; no key stored or echoed. `ff666e9f` + w686 independent audit `93961471`. |
| W581-F2 strict fail-closed | **VERIFIED** | Keyed evidence without a key is `key-required` and blocked at raw/adapter/evaluator; a stripped keyed claim is `legacy-unkeyed` and never a pass; fully consistent rewrite refused (keyed HMAC). `58cc08f3` + w690 independent audit `c4753730`. |
| W581-F4 39-table hardening | **VERIFIED — within the classified scope** | Both policy lists have 39 unique equal tables; 12 durable-job collections; class R = 0; 124 remainders classified H 51 · P 42 · C 22 · I 5 · A 3 · F 1. UPDATE-only rules with invariants/rollback; open preview sessions revoked; 13 former-R authority/economic tables neutralised. `03c7fb88` → `cd2a2214` → `ab625128`/`f8b82487` → `80934839`; audits through w697. |
| W581-F4 `goal_approvals` epoch / fresh re-approval | **VERIFIED** | `goal_approvals` is not in either policy list; append-only triggers and byte-identical history retained. `PRAGMA user_version` restore epoch ignores all pre-restore approvals for any goal state until a fresh explicit owner approval; negative/out-of-range/corrupt epoch fails closed in both readers; a second restore raises the epoch monotonically; a failed COMMIT rolls it back. `41501928` + `39aa3a09`. |
| F1–F6 approval review fixes | **INCLUDED at HEAD** | Fix commits are ancestors; markers rechecked at HEAD (§4). Approval sources changed after w752 via S-01; S-01's doc records the approval group (113 pass / 0 fail) and security group (64 pass / 0 fail) after its final changes. |
| Focused W581 suite at HEAD | **37 pass / 0 fail / 0 skip (11 files)** | This worker, 2026-12-25: 33 tests in 9 files plus 4 tests in 2 earlier independent-audit files (§3). |
| Full local L4 at HEAD | **NOT RUN — recorded gap** | Last local L4 remains `1e87ea34`: 6120 tests / 5950 pass / 0 fail / 170 skip / 559595 ms, PASSED (verified), Linux container. It predates HEAD and the S-01/S-02 merges — Lead must run a batched local L4 on the integrated HEAD before calling D-01 closure final. |
| Independent QA | **DONE — AI/static-fixture only** | w686 (F2 keyed) PASS_WITH_FINDINGS; w690 (F2 strict) PASS_WITH_FINDINGS; w694 audit → W694-F1/F2 fixed → w696/w697 re-audit **PASS** after W697-F1 fix; w752 independent verification at `4bb6d9cb`. Not human QA. |
| Pins / R01 | **STALE after post-w752 merges — Lead refresh pending** | No pins/R01 refresh commit after S-01/S-02. Current `app.js` 16,374 lines / 1,015,229 B / `2cc09eb1…`; `v3-client.js` 34,805 / 2,937,681 B / `5c9922dd…`; Help source 624,421 B / `0258c2a9…`. Pin tests still expect pre-S-01 hashes (§6). |
| Residual boundaries (D01-9) | **OPEN — owner decision required** | §5 lists the documented limits; this record does not accept them for the founder. |
| Lead/founder sign-off (D01-11) | **OPEN — not fabricated** | Exact line to record is in §7. |

## 3. Verification run at HEAD (2026-12-25, Node v24.15.0)

```bash
node --test apps/local-runtime/test/v10-r02-w581-f2-keyed-authenticity.test.js \
  apps/local-runtime/test/v10-r02-w581-f2-keyed-independent-audit.test.js \
  apps/local-runtime/test/v10-r02-w581-f2-strict-auth.test.js \
  apps/local-runtime/test/v10-r02-w581-f2-strict-independent-audit.test.js \
  apps/local-runtime/test/v10-r02-w581-f4-preview-hardening.test.js \
  apps/local-runtime/test/v10-r02-w581-f4-remaining-hardening.test.js \
  apps/local-runtime/test/v10-r02-w581-f4-residual-hardening.test.js \
  apps/local-runtime/test/v10-r02-w581-f4-residual-independent-audit.test.js \
  apps/local-runtime/test/v10-r02-restore-reapproval.test.js
# tests 33 · pass 33 · fail 0 · skipped 0

node --test apps/local-runtime/test/v10-r02-w581-f4-independent-audit.test.js \
  apps/local-runtime/test/v10-r02-w581-f4-remain-independent-audit.test.js
# tests 4 · pass 4 · fail 0 · skipped 0
```

- **Unique total: 11 files, 37 tests, 37 pass, 0 fail, 0 skip, 0 todo.**
- Static recompute at HEAD: `ISOLATED_RESTORE_HARDENING_TABLES` = 39 unique; `RESTORE_DRILL_HARDENING_TABLES` = 39 unique and equal in order; `ISOLATED_RESTORE_DURABLE_JOB_COLLECTIONS` = 12; `goal_approvals` absent from both policy lists; classification appendix = 124 rows (H 51 · P 42 · C 22 · I 5 · A 3 · F 1; class R 0).
- All F2/F4 fix and audit commits listed in w752 §1.2 (and in the evidence JSON `ancestry.checked`) are ancestors of `778aec58`; `git diff 39aa3a09..HEAD` is empty for `apps/local-runtime/src/isolatedRestoreService.js`, `apps/local-runtime/src/restoreEvidenceAdapter.js`, `apps/local-runtime/src/v7RestoreWiring.js`, `packages/shall-product/src/goals.js`, `packages/shall-product/src/restoreDrill.js`.
- **Honest limitation:** this fresh worktree has no installed workspace `node_modules` (as at w752; `npm ci --offline` previously failed `ENOTCACHED`). The approval/F6 app-level tests (`v7-schedule-run-now-approval.test.js`, `v10-w745-schedule-owner-authz.test.js`) fail at module load with `ERR_MODULE_NOT_FOUND` for `@shall/shall-marketplace` imported from `apps/local-runtime/src/marketplaceRoutes.js`. That is an environment gap, **not a product failure**; no pass/fail is claimed from that attempt. No full macOS suite, browser, Keychain or live data was used.

## 4. D-01 closure checklist at `778aec58`

| # | Criterion | Status | Evidence / remaining |
|---|---|---|---|
| D01-1 | W581-F2 original consistent-rewrite defect fixed in integrated code | **VERIFIED — keyed boundary** | Keyed HKDF/HMAC-SHA256 authenticity; raw `ok` requires `authenticated === true`; adapters/evaluator reject `authenticated !== true`; rewrite/relink/replay/extra-field/domain/cross-target variants fail; 37-test run §3. |
| D01-2 | W581-F2 regression + independent tests present and pass | **VERIFIED at HEAD** | 15 tests in 4 files pass (keyed, keyed independent audit, strict, strict independent audit). |
| D01-3 | W581-F2 independent QA done, no open blocking finding | **VERIFIED — AI/static-fixture QA only** | w686 PASS_WITH_FINDINGS; w690 PASS_WITH_FINDINGS; residuals are Low/declared boundary items. Not human QA. |
| D01-4 | W581-F4 original copied-state defect fixed in integrated code | **VERIFIED — classified scope** | 39-table UPDATE-only hardening (20 → 26 → 39), open preview sessions revoked, class R empty, 13 authority/economic tables neutralised; `goal_approvals` append-only with restore epoch. |
| D01-5 | W581-F4 regression + independent tests present and pass | **VERIFIED at HEAD** | 19 tests in 6 files pass, incl. w697 independent audit (8/8); 3 re-approval tests pass as well; all part of §3's 37. |
| D01-6 | W581-F4 independent QA done, no open blocking finding | **VERIFIED — AI/static-fixture QA only** | w694 audit → W694-F1 (Medium)/W694-F2 (Low) fixed → w696/w697 re-audit **PASS** after W697-F1 (Low) fix. |
| D01-7 | Evidence matches integrated implementation | **VERIFIED at HEAD for W581 scope** | W581/F2/F4 five source files unchanged since `39aa3a09`; all fix/audit commits ancestors of HEAD; focused suite passes at HEAD. w752's app.js/v3-client/pin hashes are historical after S-01/S-02; pin/R01 refresh is a separate Lead action (§6). |
| D01-8 | No unresolved material security/data-integrity issue; recent review F1–F6 fixed in HEAD | **VERIFIED WITH DOCUMENTED LIMITS** | F1–F6 markers rechecked at HEAD (table below §4); their fix commits are ancestors. Approval sources changed by S-01 after w752; S-01 doc records approval group 113 pass / 0 fail and security group 64 pass / 0 fail after final changes (incl. F1–F5 and F6 tests). Remaining items are §5 limits, not new material findings. |
| D01-9 | Residual boundaries explicitly dispositioned (accepted as non-material or separate design commissioned) | **OPEN — owner decision required** | §5: symmetric backup-passphrase MAC has no host/OS attestation; a passphrase holder can re-tag a report-only lie; stripped keyed evidence is `legacy-unkeyed` and blocked; F4 classification and fresh owner re-approval after restore. Only Lead/founder can accept these. |
| D01-10 | Acceptance register / ledger / checkpoint updated to closure | **RECORDED by this change** | New addendum in `DELIVERY_REVIEW_ACCEPTANCE_REGISTER.md`; CP-2026-12-25-357 in `CURRENT_CHECKPOINT.md`; this closure package; evidence JSON `reports/evidence/d01-w581-f2-f4-engineering-closure-2026-12-25.json`. Frozen ledger `580ab2c7` is **not** rewritten (historical snapshot); current status lives in the addendum. |
| D01-11 | Founder/Lead conditional engineering sign-off on the closure package recorded | **OPEN — not fabricated** | Exact line to complete: §7. The founder decision register still records D-01 IN PROGRESS; this worker does not sign or edit it. |

**Count:** 8 VERIFIED · 1 RECORDED (D01-10) · 2 OPEN (D01-9, D01-11). **No code blocker found on HEAD.**

### F1–F6 review fixes at HEAD (rechecked after S-01)

| # | Fixed behavior | HEAD marker / provenance |
|---|---|---|
| F1 | TTL rechecked at claim/delivery; expired consumed run cancelled with `approvalExpiredCancelled`, no prompt/worker; replay stays cancelled; new key 409. | `apps/local-runtime/src/scheduleExecutor.js:492` (and stale-cancel path ~501); `fe513cf8` / `f94d7265`; `v7-schedule-run-now-approval.test.js`. |
| F2 | Non-requester cannot burn schedule.run_now approval; owner-only decision, 403 `approval/owner-only`, `canDecide:false`. | `apps/local-runtime/src/missionControlUseCases.js:458`. |
| F3 | EN+AR Schedules/Help copy says unapproved external_write stays queued and an owner-approved manual run may proceed when the executor is on; classic approvals buttons only when `canDecide===true` and unexpired. | 3× `unapproved external_write` in `v3-client.js` and `docs/help/shall-help.v1.json`; H03 tests. |
| F4 | Retry suppression also when `requires_approval===1`; no unapproved retry after an edit to safe. | `scheduleExecutor.js:477` (`requires_approval===1` eligibility guard). |
| F5 | Content-free approval context audit row + inbox `operationDetail`/scheduleId/revision, no raw prompt/title. | `recordApprovalContext` wiring at `app.js:1099`. |
| F6 | Schedule mutations are schedule-owner-only: update/pause/resume/skip/delete call `#requireOwner`; non-member 404; non-owner 403 `schedules/owner-only`. | `packages/shall-product/src/schedules.js` `#requireOwner` calls at 1183/1256/1277/1309/1346; `6e974e4e`/`95cc6838`; `v10-w745-schedule-owner-authz.test.js`. |

Ancestors: F1–F5 fix commits `fe513cf8`/`f94d7265` merge `278b2ef6`; F6 `6e974e4e`/`95cc6838` merge `73515bc7`. After w752, S-01 (`f18d665b` → `70243e40`) changed these approval files; no commit after `70243e40` touched them. S-01's recorded rerun: approval group **113 pass / 0 fail** (includes `v7-schedule-run-now-approval`, `v10-w745-schedule-owner-authz`), security group **64 pass / 0 fail** (includes `v10-r02-restore-reapproval`). This w757 worktree could not rerun the app-level suites (§3 limitation); the 113/0 + 64/0 is the S-01 worker-doc result, not a w757 rerun.

## 5. Residual boundaries recorded as OPEN risk (D01-9) — owner decision needed

| ID | Limit | Source / evidence | Disposition |
|---|---|---|---|
| D01-9-R1 | **Symmetric MAC.** Symmetric HKDF/HMAC from the owner backup passphrase: a passphrase holder can recompute a tag after a report-only lie and evaluate `pass`; no host/OS attestation, hardware key or non-repudiation. Without the passphrase, keyed evidence is `key-required` and blocked; the key stays in memory only; no key persisted/echoed. | w686/w690 audit boundary cases (reproduced); F2 docs | **OPEN — owner decision required.** Accept as non-material for D-01, or commission a separate design. |
| D01-9-R2 | **Legacy indistinguishable.** A stripped keyed claim and genuine historical no-key evidence look the same to a no-key verifier; both are `legacy-unkeyed` and blocked. Only in-memory owner-supplied key verification passes. | w687 strict docs; w690 audit | **OPEN — owner decision required.** |
| D01-9-R3 | **`goal_approvals` epoch / reconciliation.** Append-only history is never rewritten; a pre-restore-approved decision still makes the restore-drill report `blocked` with `restoreDrill/goal_approvals_pending_owner_reconciliation` until a fresh explicit owner approval exists. No reconciliation UI/API; `restoreFullDatabaseBackup` still produces the target and callers that ignore the drill get no pass claim. | F4 residual/epoch docs; w697 re-audit | **OPEN — owner decision required.** |
| D01-9-R4 | **Classification, not hardening.** 124 remaining tables are classified: H 51 · P 42 · C 22 · I 5 · A 3 · F 1 (R 0). Sentinels are never-matching strings, not cryptographic guarantees; entitlements stay visible with `owned:false`, `getPlanFeature` can show a label while `allowed:false`; explicit owner `resumeStop` can in principle restore a prior agent status. | w693 classification / w694–w697 audits | **OPEN — owner decision required.** |
| D01-9-R5 | **Test boundary.** Focused synthetic temp-fixture proof only; no full macOS suite, browser/Chromium, Keychain/live data. The last L4 (`1e87ea34`, 6120/5950/0/170) predates HEAD; no L4 at HEAD; app-level approval tests could not load in this fresh worktree. | This record §3; w752 §1.3 | **Conditional — Lead to run batched local L4 at HEAD.** |

## 6. What still has to happen (conditional items)

1. **Owner/Lead — D01-9:** record accept/reject for D01-9-R1…R4 in the decision register (this record does not accept them).
2. **Lead/founder — D01-11:** record the sign-off line in §7. Do not mark D-01 complete before it is actually signed.
3. **Lead — local CI at HEAD:** run batched local L4 on integrated HEAD (or the final docs commit). Last green is `1e87ea34` and predates S-01/S-02/S-01-S-02 merges. Then refresh pins/R01. Stale pin references observed: old `app.js` sha `34654e5c…` in 6 test files; old `v3-client` sha `51a6a020…` in 6 test files; older Help digest in 7 test files. Current R01 manifest file: `reports/evidence/v10-r01-real-source-manifest-2026-12-23.json`, generatedAt `2026-12-25T12:37:50Z`, digest `e0a5fbf4…`, candidate `c1ae2ddffba2`, **valid:false / gateStatus blocked / releaseReady:false**, 5 errors / 3 pending / 6 block codes; it predates HEAD and needs a refresh after the L4.
4. **Lead/owner — non-D-01 baseline:** at clean HEAD, `node scripts/branding/check-legacy-branding.mjs --json` exits 1 (25 unallowed findings in 9 files introduced by post-`4bb6d9cb` merges; w752 at `4bb6d9cb` had 0 unallowed). Needs path/rephrase or allowlist decision. Not changed by this D-01 record.

Not to be inferred from this package: human UX acceptance (none performed), Help human review (`reviewed:false`), native/Windows/mobile qualification, formal 14-day qualification (0 days), production signing/notarization, R02/C4 qualification, L5 closure, commercial release, or `releaseReady:true`. **R01 remains blocked/releaseReady:false.**

## 7. Exact remaining Lead/founder sign-off line (D01-11 — complete only when actually decided)

> **D-01 W581-F2/F4 — `[ACCEPT / REJECT: reason]` conditional engineering closure at integrated HEAD `778aec5816a60981e25d26f58a94c6975040662b`, including residual-boundary disposition D01-9 `[ACCEPT / REJECT: reason]`. This is conditional engineering acceptance only — not human UX acceptance, not R02/C4 qualification, and not a commercial release; `reviewed`/`releaseReady` remain unchanged (`releaseReady:false`). Signed: `[name / role]`, `[YYYY-MM-DD HH:MM GST]`.**

The bracketed fields are deliberately blank in this package; they are not filled or implied by w757.

## 8. Checks run by w757 and non-D-01 findings at HEAD

- `node scripts/secret-scan.mjs` → passed, 0 findings (current tree only; count in evidence JSON).
- `node scripts/branding/check-legacy-branding.mjs --json` → **exit 1 at clean HEAD** before any w757 edit: filesListed 3672, filesScanned 2596, findings 3951, allowlisted 3926, **unallowed 25 in 9 files** (w752 at `4bb6d9cb` had 0). Files: `docs/implementation/L4_SKIPPED_TEST_CLASSIFICATION_2026-12-25.md` (2), `docs/implementation/MACOS_NATIVE_SKIPPED_TEST_LANE_2026-12-25.md` (1), `docs/implementation/workstreams/d03-operational-observation-start.md` (4), `reports/evidence/d03-operational-observation-baseline-2026-12-25.json` (2), `reports/evidence/l4-skipped-test-classification-2026-12-25.json` (2), `reports/evidence/worktree-hygiene-2026-12-25.json` (4), `reports/evidence/worktree-hygiene-plan-2026-12-25.json` (4), `reports/help-review-prep-2026-12-25.md` (1), `scripts/local/operational-observation.mjs` (5). **Not fixed here (outside D-01 docs scope); Lead/owner decision needed.**
- This D-01 change adds no retired-brand token; re-run results after the edits are in the evidence JSON (`brandGuardAfter`, `secretScanAfter`).

## 9. Source index

- D-01 verification: `docs/implementation/STEER_ACCEPTANCE_REBRAND_NATIVE_STATUS_2026-12-25.md` (w752).
- Registers/ledger: `docs/implementation/DELIVERY_REVIEW_ACCEPTANCE_REGISTER.md` (addendum 2026-12-25); `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` (frozen `580ab2c7`, not rewritten); `docs/implementation/CURRENT_CHECKPOINT.md` CP-2026-12-25-357 and CP-2026-12-25-356 (prose digest correction).
- F2: `docs/implementation/workstreams/v10-r02-w581-f2-keyed-authenticity.md`, `v10-r02-w581-f2-strict-auth.md`, `v10-r02-w581-f2-keyed-independent-audit.md`, `v10-r02-w581-f2-strict-independent-audit.md`.
- F4: `v10-r02-w581-f4-preview-hardening.md`, `v10-r02-w581-f4-remaining.md`, `v10-r02-w581-f4-independent-audit.md`, `v10-r02-w581-f4-remain-independent-audit.md`, `v10-r02-w581-f4-residual.md`, `v10-r02-w581-f4-residual-independent-audit.md`.
- F1–F6: `docs/implementation/workstreams/v7-schedule-run-now-approval.md`; `docs/implementation/workstreams/v66-schedules.md` (W745 F6); `docs/implementation/workstreams/v7-schedule-grid-run-approval.md` (S-01 after w752).
- Evidence JSON: `reports/evidence/d01-w581-f2-f4-engineering-closure-2026-12-25.json`.

**One-line state:** D-01 engineering checklist at `778aec58`: 8 VERIFIED · 1 RECORDED (D01-10) · 2 OPEN (D01-9 residual owner decision, D01-11 Lead/founder sign-off); W581-F2/F4 verified within the declared boundaries, 37/37 focused tests pass; no release GO, no human UX acceptance.
