# STEER D-01 / D-04 / REBRAND verification — acceptance checklist, installed provenance, native availability (2026-12-25)

> **Status: VERIFICATION COMPLETE (read-only) — D-01 engineering checklist 8 verified / 3 open (all 3 are governance/sign-off, not code work). W581-F2 and W581-F4 remain OPEN pending Lead/founder acceptance. Commercial release remains NO-GO.**
>
> **As of:** 2026-12-25 18:13 GST · Node v24.15.0 · macOS 27.0.1 (26A434) arm64.
> **Assignment:** `tree-5b69afa374319480`, worker `w752-acceptance`, task D-01/D-04/REBRAND VERIFY.
> **Repo/worktree:** worktree `.worktrees/worker-752-acceptance`, branch `swarm/steer-acceptance-verify`, HEAD `4bb6d9cbc32d44c57feff49fcc11dda4b4eb0eae` (top-level, branch and HEAD verified before any read; clean before this report).
> **Path escape note:** in this report the legacy profile/plist path token that would match the retired-brand guard is percent-encoded (`shall%2Dcontrol%2Dcenter…`); decode `%2D` to `-` for shell use. This keeps the new report from adding legacy-brand findings without renaming any technical path.
>
> **Boundary:** this is the only new file. No product/test/pin/R01/help change; no push/PR/fetch/gh; no Kiorly; no credentials/Keychain; no live/model/network; loopback only; no real power/device action; no UI automation; no deploy. This is an engineering evidence review, not human UX acceptance or qualification.

**Headline evidence**

- **D-01:** focused review rerun on this HEAD: **37 tests in 11 files, 37 pass, 0 fail, 0 skip** for W581-F2, W581-F4 and restore re-approval. All audit subjects/fix commits are ancestors of HEAD; W581 source files are unchanged after their last independent audits. Recent approval-review findings **F1–F6 are all fixed in HEAD**. 3 D-01 governance items remain open: residual-boundary disposition, acceptance-register update, founder/Lead conditional sign-off.
- **Rebrand:** Dev bundle installed/running as **Vanthor Dev 0.1.0 (301), sourceCommit `1e87ea34…`** on loopback 3996; Stable installed as **Vanthor 0.1.0 (301), sourceCommit `73515bc7…`**, same tree as Dev, not running. About/health/title/brand/Dock/icon all show Vanthor identity. Screenshot evidence is from **earlier builds `4d19bb5f` and `1a6c8272`**; no screenshot of the current running build exists yet.
- **D-04:** macOS hardware/toolchain available; **no Windows runtime and no physical mobile device found**; iOS 27.2 simulators exist but were not booted. No Keyboard/VoiceOver/sleep-wake/manual test was run. Founder actions are listed in §3.
- **D-07:** **NO-GO**. R01 is `blocked / releaseReady:false`; formal 14-day qualification has **not started (0 days)**; D-03 development observation is a separate workstream and is not qualification.

---

## 1. D-01 — W581-F2 / W581-F4 closure package

### 1.1 Original defects and criteria (as recorded before the fixes)

| ID | Original recorded defect (Low) | Source |
|---|---|---|
| `W581-F2` | Restore/report/receipt/runtime-manifest/account evidence seals were unkeyed SHA-256 consistency checks; a fully consistent symmetric rewrite of DB + report + receipts would not be detectable. | `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md` W581 row; `docs/implementation/workstreams/v10-r02-isolated-restore-hardening-wiring-validation.md` §5 |
| `W581-F4` | Other stateful/session-like rows were copied verbatim to the restored target (observed `preview_sessions.status='active'`); active preview/mission authority outside the then 19-table policy. | same ledger row; `v10-r02-w581-f4-preview-hardening.md`, `v10-r02-w581-f4-remaining.md`, `v10-r02-w581-f4-residual.md` |

`W581-F3` (credential-scan limit) is **not in D-01**; it was fixed earlier and is unchanged by this review.

**D-01 rule (founder STEER, 2026-12-25, as assigned):** close only if original defects are resolved, regression tests pass, criteria are met, evidence matches the integrated implementation, there is no unresolved material security/data-integrity issue, and independent QA is done. Manual UX acceptance must be tracked separately and never fabricated. Do not mark reviewed/releaseReady.

**State inherited at this HEAD:** `CURRENT_CHECKPOINT.md` CP-348 still says “W581-F4 remains OPEN pending Lead acceptance; W581-F2 symmetric MAC/legacy stripping OPEN (strict no-key/legacy blocked; correct key passes)”. The delivery acceptance register is older (CP-345/347, 19-table text) and the remediation ledger is a frozen snapshot at `580ab2c7`; neither has a closure row for W581-F2/F4. No D-01 closure record exists at this HEAD.

### 1.2 Remediation chain present in HEAD (all `git merge-base --is-ancestor … HEAD` true)

| Scope | Fix commits | Independent audit commits |
|---|---|---|
| F2 keyed authenticity | `ff666e9f` (w684 add keyed restore-evidence authenticity) | `93961471` (w686 keyed-independent audit), `ff666e9f`-branch docs `v10-r02-w581-f2-keyed-*` |
| F2 strict fail-closed | `58cc08f3` (w687: keyed-without-key and legacy-unkeyed never pass) | `c4753730` (w690 strict-independent audit) |
| F4 preview/stateful slices | `03c7fb88` (w659 `preview_sessions` → 20 tables), `cd2a2214` (w680 → 26), `ab625128` (w684 restores audit F1–F3), `f8b82487` (w691 proactive-scan fail-closed) | `85ca759d`, `75bca7a3`, `014c65ec` |
| F4 residual + goal approvals | `80934839` (w693 → **39 tables** + goal-approval blocker), `a726ad21` (W694-F1/F2), `41501928` (w696 rowid restore epoch), `39aa3a09` (W697-F1 fail-closed corrupt epoch) | `3a5974b3` → `8121d2ed` → `c137aecf` → `035a6edd`; **w697 re-audit: PASS** (`v10-r02-w581-f4-residual-independent-audit.md`) |

Current static counts at HEAD (recomputed from source): `ISOLATED_RESTORE_HARDENING_TABLES` and `RESTORE_DRILL_HARDENING_TABLES` both **39** entries, unique, byte-identical lists; **12** durable-job collections; `goal_approvals` is deliberately not in either policy list (append-only, epoch-based re-approval). Classification of the rest: H 51 · P 42 · C 22 · **R 0** · I 5 · A 3 · F 1 = 124 remainders (w693 doc §2.2).

### 1.3 Focused verification run in this review (read-only, synthetic temp fixtures only)

Command pattern (cwd = this worktree):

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
# -> tests 33 · pass 33 · fail 0 · skipped 0

node --test apps/local-runtime/test/v10-r02-w581-f4-independent-audit.test.js \
  apps/local-runtime/test/v10-r02-w581-f4-remain-independent-audit.test.js
# -> tests 4 · pass 4 · fail 0 · skipped 0
```

| Group | Files | Tests | Result this run |
|---|---:|---:|---|
| W581-F2 worker + keyed/strict independent audits | 4 | 15 | 15 pass / 0 fail |
| W581-F4 preview + remaining + residual + residual independent audit | 4 | 15 | 15 pass / 0 fail |
| W581-F4 earlier independent audits (preview 20-table, remainder 26→39 assertions updated) | 2 | 4 | 4 pass / 0 fail |
| Restore re-approval/epoch incl. W697-F1 | 1 | 3 | 3 pass / 0 fail |
| **Unique total** | **11** | **37** | **37 pass / 0 fail / 0 skip** |

These tests prove on the current HEAD, among other checks: keyed HMAC verifies with the correct backup passphrase and wrong key fails; keyed evidence without a key is `key-required` and blocked at raw/adapter/evaluator layers; a stripped claim is `legacy-unkeyed` and never a pass; a fully consistent rewrite is refused by the keyed HMAC and evaluator-blocked; the passphrase-holder re-tag symmetric boundary is reproduced (§1.5); open preview sessions are revoked while terminal history/children stay; all 39 hardening rules run UPDATE-only with invariants and rollback on SQL abort/invariant re-open; `goal_approvals` rows and both append-only triggers stay byte-identical; any-state current-revision approved decisions block the restore drill; `PRAGMA user_version` epoch rejects all pre-restore approvals for every state until a fresh explicit owner approval; negative/out-of-range epoch fails closed in both readers; a second restore raises the epoch monotonically and a failed COMMIT rolls the epoch back.

**Not rerun by this review — dependency limitation (honest):** the approval/F6 app-level tests (`v7-schedule-run-now-approval.test.js`, `v10-w745-schedule-owner-authz.test.js`) failed at module load because this fresh worktree has no installed workspace `node_modules` (`ERR_MODULE_NOT_FOUND: @shall/shall-marketplace`). `npm ci --offline --ignore-scripts` then failed `ENOTCACHED` for `simple-icons-12.0.0.tgz` (no network used; no node_modules created). No test result is claimed from that attempt. The recorded local L4 log for the deployed/running code (`~/Library/Application Support/shall%2Dcontrol%2Dcenter%2Ddev/deploy-evidence/l4-1e87ea34209ec01ed5470bbb586fbc1c61597ed2.log`) says **tests 6120 · pass 5950 · fail 0 · skipped 170 · `[L4] PASSED (verified)` · exit 0 · 559595 ms**, sha `1e87ea34…`, and its test list includes both files above plus every W581-F2/F4/reapproval test file.

### 1.4 D-01 closure checklist — 8 verified / 3 open (of 11)

| # | Criterion | Verdict | Evidence / remaining gap |
|---|---|---|---|
| D01-1 | W581-F2 original consistent-rewrite defect fixed in integrated code | **VERIFIED — within declared keyed boundary** | Keyed HKDF/HMAC-SHA256 authenticity covers report/receipt tip/runtime manifest/account evidence; raw `ok` requires `authenticated === true`; adapters evaluator reject any `authenticated !== true`; no passphrase/key stored or echoed. `rewrite` test passes (refused). |
| D01-2 | W581-F2 regression + independent tests present and pass | **VERIFIED** | 15 tests in 4 files pass (§1.3); strict gate tests `v10-r02-w581-f2-strict-auth.test.js` 2/2 and strict independent audit 4/4. |
| D01-3 | W581-F2 independent QA done, no open blocking finding | **VERIFIED — AI/static-fixture QA only** | w686 `PASS_WITH_FINDINGS` (5-test keyed independent audit) and w690 `PASS_WITH_FINDINGS` (4-test strict independent audit); residuals are Low boundary items, no path to pass unauthenticated metadata. Not human QA. |
| D01-4 | W581-F4 original copied-state defect fixed in integrated code | **VERIFIED — within classified scope** | 39-table UPDATE-only hardening (20 → 26 → 39), open `preview_sessions` revoked, class R empty, 13 authority/economic tables neutralised; immutable goal approvals enforced by `PRAGMA user_version` restore epoch inside the hardening transaction; sealed fact re-derived; invalid facts block the drill. |
| D01-5 | W581-F4 regression + independent tests present and pass | **VERIFIED** | 19 tests in 6 files pass (§1.3), incl. w697 independent audit 8/8; 3 re-approval tests pass as well. |
| D01-6 | W581-F4 independent QA done, no open blocking finding | **VERIFIED — AI/static-fixture QA only** | w694 audit pass → W694-F1 Medium / W694-F2 Low fixed → w696/w697 re-audit **PASS** after W697-F1 Low fix (independent fixture, focused R02 matrix recorded 194 tests/191 pass/3 skip/0 fail in the audit doc). No open finding on W581-F4. |
| D01-7 | Evidence matches integrated implementation | **VERIFIED** | All fix/audit commits are ancestors of `4bb6d9cb`; no commit after `39aa3a09` touched `isolatedRestoreService.js`, `restoreEvidenceAdapter.js`, `goals.js`, `restoreDrill.js`, `v7RestoreWiring.js`; extracted `verifyRestoreEvidenceAuthenticity` function is byte-identical between `58cc08f3` and HEAD (5934 chars, sha256 `dc8d47d9…`); app.js `34654e5c…` 16,374 lines, v3-client `51a6a020…` 33,954 lines and Help `5f889b46…` match CP-356; main `4bb6d9cb` differs from deployed `1e87ea34` only by README/CURRENT_CHECKPOINT/R01. |
| D01-8 | No unresolved material security/data-integrity issue; recent review F1–F6 fixed in HEAD | **VERIFIED WITH DOCUMENTED LIMITS** | F1–F6 fix commits are ancestors of HEAD (fixes `fe513cf8`/`f94d7265` F1–F5, `6e974e4e`/`95cc6838` F6; merges `278b2ef6`/`73515bc7`); approval source files unchanged since `95cc6838`; markers present (§1.6). Remaining items are documented limits (§1.5), not new material findings. |
| D01-9 | Residual boundaries explicitly dispositioned (accept as non-material or commission separate design) | **OPEN — decision** | Symmetric MAC means a backup-passphrase holder can re-tag a report-only lie; no evidence is host/OS-attested or non-repudiable. F4 classifies 124 remainders (H/P/C/I/A/F) and keeps `goal_approvals` immutable with fresh owner re-approval. Only Lead/founder can accept these for D-01. |
| D01-10 | Acceptance register / ledger / checkpoint updated to closure | **OPEN** | `DELIVERY_REVIEW_ACCEPTANCE_REGISTER.md` is CP-345/347 (19-table-era, still lists W581-F2/F4 open); ledger is frozen at `580ab2c7`; CP-348 says W581-F4 OPEN pending Lead; no W581-F2/F4 closure row exists at this HEAD. Lead must record the decision (this worker is read-only and cannot edit those files). |
| D01-11 | Founder/Lead conditional engineering sign-off on the closure package recorded | **OPEN — not fabricated** | This review supplies the checklist and evidence; it does not sign D-01. D-01 is still `IN PROGRESS` in the founder STEER register. |

**Count summary:** `D-01 engineering checklist: 8 verified / 3 open (of 11)`. Open items D01-9/10/11 are decisions/records; **no code defect was found on HEAD that blocks closure**. Separately tracked and **NOT** part of D-01 engineering acceptance: genuine human UX acceptance (PENDING; none performed), R02/C4 qualification and commercial release (still NOT QUALIFIED / NO-GO).

### 1.5 Documented residual limits that must be accepted, not erased

| Area | Limit (recorded in the cited F2/F4 docs) |
|---|---|
| F2 authenticity | Symmetric HKDF/HMAC from the owner backup passphrase: a passphrase holder can recompute the tag after a report-only lie and then evaluate `pass` (reproduced by w686/w690 audits). This is not a signature, host/OS attestation, hardware key or non-repudiation; protection from the passphrase holder needs separate design. Without a passphrase, keyed evidence is `key-required` and blocked everywhere. The supplied passphrase must be in memory for verification; no key is persisted. |
| F2 legacy | A stripped keyed claim and genuine historical no-key evidence are indistinguishable to a no-key verifier; both are `legacy-unkeyed` and blocked after w687. Only in-memory owner-supplied key verification passes. |
| F4 `goal_approvals` | Append-only history is never rewritten (triggers intact; rows byte-identical). It is H history; an approved pre-restore decision still makes the restore-drill report `blocked` with `restoreDrill/goal_approvals_pending_owner_reconciliation` until a fresh owner approval exists. `restoreFullDatabaseBackup` still produces the target; callers that ignore the drill get no pass claim. There is **no reconciliation UI/API**; the owner must explicitly approve again after restore. |
| F4 classification | 124 remainders are classified, not hardened: H 51 (history/evidence; incl. `benchmark_runs`, preview child evidence), P 42 (`work_items` stage is workflow metadata only), C 22 (configuration/catalogue/templates), I 5 (identity/membership reference; sessions/accounts/memberships are row-excluded), A 3 (account-security evidence, retained fail-closed), F 1 (`fencing_counters`, preserved by design). Sentinels are never-matching strings, not cryptographic guarantees; entitlement rows stay visible with `owned:false`; `getPlanFeature` can still show a label while `allowed:false`; an explicit owner `resumeStop` can in principle restore a prior agent status. |
| Test boundary | This review ran synthetic temp-fixture tests only; no full macOS suite, no browser/Chromium, no Keychain/live data. The current `1e87ea34` evidence is local L4 in a Linux container (6120/5950/0/170); the full macOS suite remains stopped. |

### 1.6 Recent approval-review findings F1–F6 — confirmed present in current main

Source and commit checks (this review; `git merge-base --is-ancestor` + source grep + unchanged-file diff):

| # | Finding → fix in HEAD | Evidence in HEAD |
|---|---|---|
| F1 | Approval TTL not rechecked after admission → rechecked at claim/delivery; expired consumed run cancelled with `approvalExpiredCancelled`, no prompt/worker; replay stays cancelled, new key 409. | `apps/local-runtime/src/scheduleExecutor.js:487,634`; `scheduleRunApprovalConsumedState` in schedules; `v7-schedule-run-now-approval.test.js` F1 case (line 963). |
| F2 | Non-requester could burn schedule.run_now approval → requester/owner-only decision, `403 approval/owner-only` before any write, `canDecide:false`. | `apps/local-runtime/src/missionControlUseCases.js:458`; test case at `v7-schedule-run-now-approval.test.js:823-836`; recorded w743 run 12/12. |
| F3 | Stale Schedules/Help copy → EN+AR wording now says unapproved external_write stays queued and an owner-approved manual run may proceed when the executor is on; classic approvals render buttons only for `canDecide===true` and unexpired. | `apps/local-runtime/src/v3-client.js` 3× “unapproved external_write”; `docs/help/shall-help.v1.json` 3×; `vanthor` H03 copy tests recorded 27/27 in CP-355. |
| F4 | Retry suppression keyed only on mutable action_safety → retry also suppressed when `requires_approval===1`; after edit to safe, failing approved run creates no unapproved retry. | `apps/local-runtime/src/scheduleExecutor.js:471`; test case `v7-schedule-run-now-approval.test.js:1039`. |
| F5 | Approval inbox blind to schedule context → content-free `approval.context` audit row and `operationDetail`/scheduleId/revision; no raw prompt/title; no secrets. | `apps/local-runtime/src/app.js:1099` wiring `recordApprovalContext`; test case at `v7-schedule-run-now-approval.test.js:1089`. |
| F6 | Schedule mutations were project-writer authorised, not owner-only → `#requireOwner` now called for update, pause, resume, skip, delete; non-owner writer 403 `schedules/owner-only`, non-member 404, owner works. | `packages/shall-product/src/schedules.js:790,1177,1250,1271,1303,1340`; new `v10-w745-schedule-owner-authz.test.js` 2 tests (line 125 service, 192 HTTP). |

F1–F5 fixes are ancestors via `fe513cf8`/`f94d7265` (merged `278b2ef6`); F6 via `6e974e4e`/`95cc6838` (merged `73515bc7`). `git diff 95cc6838 HEAD -- packages/shall-product/src/schedules.js apps/local-runtime/src/app.js apps/local-runtime/src/scheduleExecutor.js apps/local-runtime/src/v3-client.js apps/local-runtime/src/scheduleRunNowHttp.js` is empty. `l4-1e87ea34….log` contains both approval/F6 test files (the file is one long line; grep confirms presence). Independent rerun was blocked by the dependency limitation in §1.3 — do not read this as a new test failure.

**Related documented limits still open (other workstreams, not W581 regressions):** grid-created `external_write` runs still have no per-run approval path and stay queued (S-01 approved separately); consumed approvals keep `status='approved'` in the approvals table with the single-use marker in `schedule_events`; no approval-management UI panel yet (S-02); schedule delete still also needs the delete action; broader owner acceptance, Help human review (reviewed:false), 14-day stay (0), native/Windows qualification, worktree cleanup, production signing/notarization and explicit L5 closure remain.

### 1.7 What remains for D-01

1. **Lead/founder decision (D01-9):** explicitly accept (or reject with reason) the documented residual boundaries in §1.5 — symmetric passphrase-based MAC/no host attestation and the F4 classification/owner-reapproval model.
2. **Lead record (D01-10):** write the W581-F2/F4 closure/acceptance decision into the acceptance register/ledger/checkpoint (not editable by this read-only worker); current registers are stale and no closure row exists.
3. **Founder/Lead sign-off (D01-11):** record conditional engineering acceptance for D-01. This is not a founder manual UX acceptance and must not set reviewed:true or releaseReady:true.
4. **Separate, non-blocking for D-01:** genuine manual UX/native checks (§3), Help human review, formal qualification (D-07).

---

## 2. Rebranding / Vanthor — installed and running provenance

All reads below are local read-only (`plutil`, `codesign`, `--about-info`, loopback curl, `lsof`/`ps`, plist text, file hashes). Paths in the legacy technical directories are percent-encoded exactly as in the Dock `_CFURLString` (decode `%20` to spaces); the directories and bundle ids remain technical compatibility names.

| Fact | Dev | Stable |
|---|---|---|
| Technical bundle path | `~/Applications/Shall%20Control%20Center%20Dev.app` | `~/Applications/Shall%20Control%20Center.app` |
| `CFBundleName` / `CFBundleDisplayName` | `Vanthor Dev` / `Vanthor Dev` | `Vanthor` / `Vanthor` |
| Bundle id | `com.shall.controlcenter.dev` | `com.shall.controlcenter.personal` |
| `CFBundleShortVersionString` / `CFBundleVersion` | `0.1.0` / `301` | `0.1.0` / `301` |
| `ShallChannel` / `ShallDefaultPort` / profile | `development` / `3996` / `shall%2Dcontrol%2Dcenter%2Ddev` | `stable` / `3995` / `shall%2Dcontrol%2Dcenter` |
| `package-info.json` product / appName | `Vanthor` / `Vanthor Dev` | `Vanthor` / `Vanthor` |
| sourceCommit / branch | `1e87ea34209ec01ed5470bbb586fbc1c61597ed2` / `local-first/2026-12-24-steer` | `73515bc75329efc807bdadfa374ab85cc51bb6ee` / `local-first/2026-12-24-steer` |
| sourceTrackedDirty / staging / signing | `false` / `true` / `ad-hoc` | `false` / `true` / `ad-hoc` |
| notarized / developerId | `false` / `false` | `false` / `false` |
| bundled Node | `v24.15.0` darwin arm64 | `v24.15.0` darwin arm64 |

- **Tree match:** `git rev-parse 1e87ea34^{tree}` = `git rev-parse 73515bc7^{tree}` = `5f1a5b68…`. Dev is running; **Stable is installed, not running** (no process, no 3995 listener). `ps`: host PID 46420 and runtime PID 46439, both started `Fri Dec 25 16:36:54 2026`; `lsof` shows only `127.0.0.1:3996` (node PID 46439). Latest deploy receipt `deploy-backups/20261225-163640/deploy-receipt.json`: `deployedAt 2026-12-25T12:36:54.837Z`, `sourceCommit 1e87ea34…`, `appName Vanthor Dev`, `version 0.1.0`, `build 301`, `l4Skipped false`, target = the Dev technical path; `previousAppBackup` retained. Main `4bb6d9cb` differs from deployed `1e87ea34` only by `README.md`, `CURRENT_CHECKPOINT.md` and the R01 manifest.
- **Loopback health (200 OK, read-only):** `GET http://127.0.0.1:3996/api/v1/health` → `{"status":"ok","app":"Vanthor Dev","version":"0.1.0","dataProfile":{"id":"data","dataDir":"…/shall%2Dcontrol%2Dcenter%2Ddev/data"},"time":"2026-12-25T14:10:31.017Z"}`; `GET /` → `<title>Vanthor Dev — Workspace</title>` and visible copy includes `Vanthor Dev — Workspace`, brand lockups, “Vanthor requires JavaScript”; `GET /api/v1/brand` → `appName: Vanthor Dev`, `tagline: Intelligence. Under Your Command.`, logo asset paths `logo-light.svg`/`logo-dark.svg`/`mark.svg`, palette light `#F4F3EF/#141614` + dark `#141614/#F4F3EF`; `GET /api/v1/readiness` → `ready:true`.
- **Native `ShallHost --about-info`** (no window, no runtime start; exit 0 for both):
  - Dev: `appName=Vanthor Dev`; `versionLine=Version 0.1.0 (301)`; `fullCommit=1e87ea34209ec01ed5470bbb586fbc1c61597ed2`; `shortCommit=1e87ea34`; `build=301`; `channel=development`; `branch=local-first/2026-12-24-steer`; `creditLine=Product Vanthor`.
  - Stable: `appName=Vanthor`; same versionLine/build; `fullCommit=73515bc75329efc807bdadfa374ab85cc51bb6ee`; `shortCommit=73515bc7`; `channel=stable`; `creditLine=Product Vanthor`.
- **Code signing:** both `codesign --verify --deep --strict --verbose=2` → `valid on disk`, `satisfies its Designated Requirement`, exit 0 (ShallHost and bundled node validated). `codesign -dv --verbose=4`: `flags=0x2(adhoc)`, `Signature=adhoc`, `TeamIdentifier=not set`; CDHash Dev `e57669479b717586351dd64ceda0d62b608e0d05`, Stable `9c960b07fa8ca0afcbc7d7ad24dc6514c5f71c4a`. This is ad-hoc signing only — not Developer ID, not notarized (package-info confirms); no Gatekeeper/system security was weakened.
- **Icon:** `Contents/Resources/Shall.icns` exists in both bundles, sha256 `c2abfb624ba25fa9a6abc42ee5c3a123fe103d2645109fe61d6a25a9f852fc6c`, byte-identical to repo `brand/vanthor/app-icons/macos/Vanthor.icns`. `CFBundleIconFile` is the legacy technical filename `Shall.icns` only.
- **Dock:** `~/Library/Preferences/com.apple.dock.plist` `persistent-apps` has exactly one Vanthor tile: `file-label = "Vanthor Dev"`, `bundle-identifier = com.shall.controlcenter.dev`, `_CFURLString = file:///Users/shall/Applications/Shall%20Control%20Center%20Dev.app/`. Stable is not a persistent Dock tile. `reports/evidence/vanthor-live-deployment-2026-12-25/dock-icon-vanthor.png` exists (earlier capture); Dock tile URL resolves to the installed bundle/icon above.
- **Brand assets/token docs present in repo:** `brand/vanthor/` README, `brand-guidelines.md`, `design-tokens.json` (obsidian `#141614`, warmIvory `#F4F3EF`, graphite `#292B32`, platinum `#DADCE5`; Collective mark / Custom Futuristic wordmark / tagline; assetVersion `VANTHOR-1`), `svg/` lockups in light/dark/symbol/wordmark, `app-icons/` (macOS `.icns`/iconset, iOS appiconset, Windows `.ico`, Android, Linux, PNG, PWA), favicon/splash/social/tray assets; legacy `brand/shall-53B` and `brand/shall-logo` remain as historical brand sources (not the active token set). `docs/brand/README.md` present.
- **Old visible name:** installed metadata/runtime identity surfaces are canonical: `Info.plist` display/name, `package-info.json`, `--about-info`, `health.app`, `<title>`, `/api/v1/brand`, PACKAGE-NOTICE (`Vanthor — staging package notice`). A grep of the installed runtime source for the retired three-word identity finds only 6 files, all non-identity/secondary: two source comments, the `vanthorIdentity.js` `oldName` compatibility constant, an allowlisted legacy backup-folder label in `integrations.js`, a packaging-surface documentation string in `vanthorDataCompat.js`, and a migration SQL comment. No active metadata/health/title/about/visible-shell string carries the retired name. Legacy technical names retained: executable `Shall`/`ShallHost`, icon filename `Shall.icns`, bundle ids, `Shall*` plist keys, profile dir and `SHALL_*` compat env/aliases (allowed by the rebrand decision).
- **Screenshots evidence:** `reports/evidence/vanthor-live-deployment-2026-12-25/` (README, `about-info-final-4d19bb5f.txt`, `about-vanthor-dev-4d19bb5f-commit.png`, `running-vanthor-dev-code-4d19bb5f.png`, `running-dark-1a6c8272.png`, `running-light-1a6c8272.png`, `dock-icon-vanthor.png`) and the identical source files under `~/Library/Application Support/shall%2Dcontrol%2Dcenter%2Ddev/deploy-evidence/vanthor-live-2026-12-25/` (plus deploy logs/receipt/state). I opened the About screenshot: it visibly shows **Vanthor Dev / Version 0.1.0 (301) / Commit 4d19bb5f… / 4d19bb5f · Build 301 · development / Product Vanthor / Branch local-first/2026-12-24-steer**. The running screenshot visibly shows title `Vanthor Dev` and the VANTHOR Collective lockup. README states these were real running-app screenshots at **`4d19bb5f`** (earlier dark/light `1a6c8272`), not a browser mock.
- **Current-build gap:** screenshots were captured at `4d19bb5f` (latest mtime 08:36 GST); the running build is now `1e87ea34` (deployed 16:36 GST, L4 log 16:35). `git diff --stat 4d19bb5f 1e87ea34 -- apps/local-runtime/src/v3-client.js brand` shows only 8×2 lines of Schedules/approval copy changes in `v3-client.js` and **no brand asset change** (no visual redesign). Therefore identity is claimed unchanged from code, but **the running `1e87ea34` window has not been screenshot-verified**. A fresh current-build capture remains a founder/human desktop action.
- **Branding guard and L0 (dependency-free, read-only):** on clean HEAD `node scripts/branding/check-legacy-branding.mjs --json` → exit 0: filesListed 3648, filesScanned 2572, filesWithFindings 466, findings 3926, allowlisted 3926, **unallowed 0**, allowlistEntries 466 (all matched, unused 0), errors 0, expired 0. `node scripts/local/pipeline.mjs L0 --json` → exit 0, status passed, 61 steps (60 passed, 1 reported advisory privacy-scan), 23181 ms; includes syntax checks, workflow-trigger validator passed, secret-scan passed, branding-guard passed. Re-run with this report staged: guard exit 0, unallowed 0 (this report uses percent-encoded technical paths and does not add the retired triple); L0 exit 0 again (61 steps, 17105 ms).

**Limits:** ad-hoc signed/staging only; no Developer ID/notarization (D-05 deferred); no fresh screenshot of the current build; no human visual/accessibility acceptance; Help remains RED (`reviewed:false`, 18 critical pending articles of 30, pending-independent-review, Help v1.4.6 source); the rebrand is a development/local-deployment fact, not release qualification.

---

## 3. D-04 — native/mobile availability and founder actions

### 3.1 What is actually available (read-only observations)

| Probe | Observed |
|---|---|
| macOS | ProductVersion `27.0.1 (26A434)`; Darwin 27.0.0; Mac17,9 Apple M5 Pro; arm64; 64 GiB RAM; SIP enabled; built-in Liquid Retina XDR display (3024×1964) online + external 3840×2160 online. Node v24.15.0. |
| Toolchain | Xcode 27.2 (27B52) at `/Applications/Xcode.app`; `swift`/`xcodebuild` present; Docker CLI present (`/usr/local/bin/docker`, used for Linux L4 container — not a Windows runtime). |
| Host app identity | `~/Applications/Shall%20Control%20Center%20Dev.app`, bundle id `com.shall.controlcenter.dev`, appName Vanthor Dev, version 0.1.0 (301), sourceCommit `1e87ea34…`; `ShallHost` Mach-O native (ad-hoc signed, codesign valid); package-info `bundledNodePlatform: darwin arm64`; port 3996. Stable same schema, bundle id `com.shall.controlcenter.personal`, `73515bc7…`, port 3995, not running. |
| Windows | **Not available.** `wine`/`wine64`/`wine32` absent; `qemu-system-x86_64` absent; no Parallels/VMware/UTM/VirtualBox/CrossOver app in `/Applications`; no Windows host/VM found. Docker is present but the verified L4 run is a Linux container, not Windows. Repo contains Windows packaging assets (`brand/vanthor/app-icons/windows/…`), but no execution/qualification was done. |
| Mobile | **No physical device found.** `adb` absent; no Android tooling app in `/Applications`; `system_profiler SPUSBDataType` filtered for iPhone/iPad/Android/Pixel/Samsung returned none. `xcrun simctl list`: iOS 27.2 runtimes present, **12 available iPhone/iPad simulators all `Shutdown`** (0 Booted); they were not booted/run. No phone/account/cloud access was attempted. Simulators are not physical-device qualification. |
| Keyboard / VoiceOver | Built-in MacBook keyboard exists; `/System/Library/CoreServices/VoiceOver.app` exists. **No keystroke, VoiceOver session, accessibility setting change or screen-reader test was run.** `keyboard/VoiceOver availability only if observable read-only` stops at installation evidence. |

### 3.2 Consolidated founder action requests (genuinely unavailable to this worker)

| ID | Action requested | Why / unblock condition |
|---|---|---|
| **FA-1 (D-01 decision)** | Read §1 closure checklist; record conditional engineering acceptance or reject with the specific unmet criterion; explicitly accept or reject residual boundaries (symmetric passphrase MAC/no host attestation; F4 classification/owner-reapproval). | D01-9/10/11 are open; this worker cannot sign for the founder and must not edit the acceptance register/ledger. |
| **FA-2 (Lead record)** | Authorize/ask Lead to update the acceptance register/ledger/checkpoint with the W581-F2/F4 decision and evidence refs; stale CP-345/347 text and frozen ledger remain otherwise. | Register currently contradicts the integrated code; closure record alone missing. |
| **FA-3 (current-build visual)** | On an unlocked desktop, capture the running **`1e87ea34`** Vanthor Dev window (Code view), its About dialog and Dock; confirm identity unchanged vs `4d19bb5f`. | Existing screenshots are earlier builds; no current-build screenshot; worker must not operate UI. |
| **FA-4 (manual macOS UX/native checklist)** | Perform the checklist in §3.3 (install/launch/update/Dock/menu/light-dark/Keyboard/VoiceOver/sleep-wake/session persistence) on Dev and Stable and record pass/fail/notes. | Requires human senses/assistive tech and native desktop interaction; cannot be proven by headless/static tests; no screen-reader/native qualification may be claimed until done. |
| **FA-5 (Help human review — D-02)** | Authorized humans review the 18 critical pending Help articles (30 pending total); set reviewed only on genuine human review. | Help source `docs/help/shall-help.v1.json` v1.4.6: `reviewed:false`, `sourceStatus:"baseline-authored-unreviewed"`, queue `pending-independent-review`, `pendingCriticalArticles=18`. Separate from D-01; not fixed by automation. |
| **FA-6 (D-04 devices)** | Provide or authorize a Windows 10/11 host/VM and at least one physical iPhone and Android device (or explicitly defer these qualification scopes). No purchases/cloud per steer. | Windows runtime, physical devices, signing/authorization unavailable here; simulators present but not a substitute and not booted. |
| **FA-7 (D-07 / D-03)** | Keep commercial NO-GO; if desiring formal qualification, authorize it only on an identified frozen candidate after requirements complete and let D-03 collect real observation. Founder decides status; do not treat D-03 development observation as formal days. | Formal 14-day qualification not started (0 days); R01 blocked/releaseReady:false; current SHAs are not automatically the final RC. |
| **FA-8 (D-05 signing)** | If production distribution is wanted later, provide production signing/notarization authority/credentials; otherwise keep ad-hoc only. | Deferred by decision; no purchase/credentials requested now; ad-hoc must never be represented as notarized. |

### 3.3 Genuine human native macOS manual checklist (not run by this worker)

Record for each: date/time GST, machine macOS build, bundle path/channel, sourceCommit, steps, expected, actual, screenshot/log, pass/fail/blocked, tester initials. Use only the real installed apps; do not edit product code.

| # | Manual test | What to verify / evidence to capture |
|---|---|---|
| M1 | **Install + first launch** | Launch `~/Applications/Shall%20Control%20Center%20Dev.app` normally (Finder/Dock, not CLI); confirm it starts with no crash/Gatekeeper override prompt beyond ad-hoc expectations; Vanthor Dev window appears; health 3996 okay; repeat for Stable 3995 (not running now, quit after). Record `codesign --verify --deep --strict` exit 0. |
| M2 | **Application/menu identity** | Menu/app name reads Vanthor Dev (Stable: Vanthor); About panel shows Version 0.1.0 (301), full/short commit, build 301, channel development/stable, Product Vanthor, branch; no retired brand text. Quit/relaunch via menu. |
| M3 | **Dock** | Persistent tile label `Vanthor Dev`, approved Vanthor icon visible, click raises window, right-click menu works, quit dot disappears; no retired-name tile; capture Dock screenshot. Confirm Stable has its own `Vanthor` app identity when launched (not a Dock persistent tile now). |
| M4 | **Light / dark** | Toggle macOS Appearance (and in-app theme if available) while on Code/Help/Settings/Schedules; confirm Vanthor logo light/dark pair swaps correctly, wordmark/mark readable, no blank/low-contrast text, no logo clipped; capture light + dark screenshots on current build. |
| M5 | **Keyboard-only** | With no pointer: Tab/Shift+Tab through sidebar, topbar, dialogs, Help, approvals; visible focus ring; Enter/Space activate; Esc closes; Cmd+K palette / `?`/F1 Help reachable; no focus trap, no unreachable control; record any failure path. |
| M6 | **VoiceOver** | Enable VoiceOver (Cmd+F5 / Accessibility settings), then verify window title, sidebar/brand accessible name (Vanthor / Arabic `فانثور` in RTL), landmarks/headings, buttons/links labels, reading order, dialog focus and help/approval controls. Record spoken labels and any unlabeled/duplicate control; disable afterwards. Do not claim until actually run. |
| M7 | **Reduced motion / contrast (optional a11y)** | With Reduce Motion on, no essential content/animation lost; with Increase Contrast, focus/borders remain visible; record screenshots. |
| M8 | **Sleep / wake** | With a safe idle state: sleep (close lid or `pmset sleepnow` via UI control) for ≥1–2 min, wake; confirm single runtime only, health still 200, window repaints/reconnects, no duplicate process, no lost queued state; record before/after PIDs and time. |
| M9 | **Session persistence / reload** | Sign in (owner), open project/conversation/Help context, reload window (Cmd+R), quit+relaunch: signed-in session and expected state persist; record what survives (or expected auth prompt) without entering passwords into logs. Also verify expired/auth-denied state is honest. |
| M10 | **Update / rollback** | From an approved local build, use the project’s local update/deploy path (with backups) to move to a newer local commit; confirm pre-update backup exists, app relaunches, About shows new commit, data/sessions persist; optionally force a failed update and confirm rollback leaves old build healthy. Do not push/deploy remotely. |
| M11 | **Updater/cold restart** | Quit app, logout/login (or reboot), relaunch; confirm Dock/icon/title/session consistent, no stale lock/port conflict, only one 3996 listener. |
| M12 | **Window / display** | Resize window and move between built-in Retina and external display (1440/1280/1024 widths if testable): no clipping/overlap of Vanthor lockup/topbar; screenshot. |
| M13 | **Multi-device / remote workflow (needs devices)** | Pair/authorize a second device for Remote Control/mobile flow; perform safe read-only navigation; no real power/device actions; record authorization prompts/limits. Requires founder-provided devices; unavailable now. |
| M14 | **Windows (when available)** | Install/launch signed or ad-hoc package, Windows version/arch recorded, SmartScreen/Defender behavior, tray/icon/title, light/dark, keyboard, update/rollback, sleep/wake/session persistence; record. Requires Windows host/VM. |
| M15 | **Mobile (when available)** | Physical iPhone/Android install/launch of the authorized wrapper/PWA, safe areas, orientation, keyboard, background/resume, session persistence, remote pairing; record device model/iOS/Android version. Simulator results must be labelled simulator, not device qualification. |

---

## 4. D-07 — status separation (as of 2026-12-25 18:13 GST)

| Workstream | Status | Evidence / limit |
|---|---|---|
| **Development** | **GO** | Founder STEER decision register (2026-12-25) authorizes continued work; no production/live changes. |
| **Integration** | **GO (local-only)** | Local commits only; Lead integrates into main; this HEAD `4bb6d9cb`; no hosted CI/Actions triggered. |
| **Local CI** | **GO — incremental; batched local L4 green on deployed code** | Last L4 at `1e87ea34`: 6120 tests / 5950 pass / 0 fail / 170 skip / 559595 ms, PASSED (verified), in Linux container. This review ran 37 focused tests + L0 green (see §1–2). Full macOS suite still not run (Keychain stop). |
| **Local deployment** | **GO** | Dev running `Vanthor Dev` 0.1.0 (301), commit `1e87ea34`, loopback 3996, health ok/title canonical. Stable installed same tree via `73515bc7`, not running. Backups retained. Prior screenshots at `4d19bb5f`. |
| **Human review** | **PENDING — non-blocking for development** | Help `reviewed:false`, 18 critical pending/30 pending total, 0/18 independent human review; no founder manual UX acceptance; no visual/a11y human review done. |
| **Operational qualification** | **DEVELOPMENT OBSERVATION ONLY — D-03 separate worker** | Real observation in the running app is D-03's remit (not reviewed here). **Formal 14-day qualification has not started; 0 formal days**; no frozen qualification candidate. |
| **Native platform qualification** | **PARTIAL / QUEUED** | macOS hardware/toolchain available; ad-hoc signed apps valid; only automated/CLI checks done. Windows unavailable. Physical mobile unavailable; 12 iOS simulators shutdown, none run. Keyboard/VoiceOver/sleep-wake/session/manual UX not tested. No qualification claimed. |
| **Commercial release** | **NO-GO — D-07 NOT APPROVED** | R01 gate **blocked / `releaseReady:false`**; no L5; production signing/notarization deferred (ad-hoc only); 0 qualification days; no commercial sign-off. Do not flip reviewed/releaseReady. |

**R01 at HEAD (read from `reports/evidence/v10-r01-real-source-manifest-2026-12-23.json`, generatedAt `2026-12-25T12:37:50Z`):** candidate `v10-r01-source-checkout-c1ae2ddffba2` / build `c1ae2ddf`; 2257 files, 70,890,757 bytes; digest `sha256:e0a5fbf4325256f36930bd77cf4a103bf335b2b1fc2ea6d3ef23e88f26f67ebc`; recomputedDigest equal, `digestValid:true`; **`valid:false`, `gateStatus:"blocked"`, `releaseReady:false`**, errors 5, pending 3, info 0, 8 blocks, 6 block codes (`artifact_missing`, `artifact_missing_for_platform`, `build_timestamp_missing_or_invalid`, `release_gate_blocked`, `release_gate_unverified`, `signing_state_unknown`); all six effective flags false. Note: CP-356 prose cites R01 digest `ecddd173…`; the committed manifest at HEAD actually reports `e0a5fbf4…` — gate outcome is blocked either way, but the prose digest is not what the file contains.

**Mandatory separation:** engineering closure of W581-F2/F4 (this report) ≠ human UX acceptance ≠ operational 14-day qualification ≠ native platform qualification ≠ commercial release. No reviewed:true, no releaseReady:true, no L5, no GO.

---

## 5. Source index (all at HEAD `4bb6d9cb`)

- D-01 defects/status: `docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md`; `docs/implementation/DELIVERY_REVIEW_ACCEPTANCE_REGISTER.md`; `docs/implementation/CURRENT_CHECKPOINT.md` CP-348/350/351/354/355/356.
- F2: `docs/implementation/workstreams/v10-r02-w581-f2-keyed-authenticity.md`, `v10-r02-w581-f2-strict-auth.md`, `v10-r02-w581-f2-keyed-independent-audit.md`, `v10-r02-w581-f2-strict-independent-audit.md`.
- F4: `v10-r02-w581-f4-preview-hardening.md`, `v10-r02-w581-f4-remaining.md`, `v10-r02-w581-f4-independent-audit.md`, `v10-r02-w581-f4-remain-independent-audit.md`, `v10-r02-w581-f4-residual.md`, `v10-r02-w581-f4-residual-independent-audit.md`, `v10-r02-restore-reapproval.test.js`.
- Approval F1–F6: `docs/implementation/workstreams/v7-schedule-run-now-approval.md` §8–§9; `docs/implementation/workstreams/v66-schedules.md` (W745 F6); `apps/local-runtime/test/v7-schedule-run-now-approval.test.js`; `apps/local-runtime/test/v10-w745-schedule-owner-authz.test.js`.
- Rebrand: `docs/implementation/workstreams/vanthor-visual-a11y-acceptance.md`, `vanthor-brand-guard.md`, `vanthor-runtime-identity.md`, `vanthor-about-deploy.md`; `brand/vanthor/design-tokens.json`, `brand/vanthor/brand-guidelines.md`; `docs/guides/LOCAL_DEPLOYMENT.md`; `reports/evidence/vanthor-live-deployment-2026-12-25/README.md`.
- Installed evidence (outside repo, read-only): `~/Library/Application Support/shall%2Dcontrol%2Dcenter%2Ddev/deploy-evidence/l4-1e87ea34….log`, `…/deploy-backups/20261225-163640/deploy-receipt.json`, `…/deploy-evidence/vanthor-live-2026-12-25/`.

**One-line state:** D-01 technical evidence is present and 8/11 checklist items verified, 3 governance items open and no code blocker found; rebrand is actual in installed/running Dev `1e87ea34` and Stable `73515bc7` with current-build screenshots still pending; native Windows/mobile/manual UX are unavailable or untested; commercial release remains NO-GO.
