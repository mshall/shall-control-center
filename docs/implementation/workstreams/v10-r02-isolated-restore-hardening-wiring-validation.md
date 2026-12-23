# V10 R02 — independent validation: isolated restore hardening + runtime/API/UI wiring (SW-581)

> **Status:** `INDEPENDENT_VALIDATION` · `VERIFIED_TEST` (targeted, keychain-free) — **6/6 new independent validation tests pass; 95/95 post-w582 targeted R02 matrix tests pass; secret scan clean; 0 product source edits; 0 blocking findings inside the declared w562/w574/w575/w582 claims.** Not an R02/R05 qualification, not independent acceptance of `W350-R02-RESIDUAL`, no release GO, no live/packaged qualification.

**Task:** `SW-581/R02/P0` · **Worker:** `w581-r02-restore-audit`
**Branch:** `swarm/v10-r02-isolated-restore-hardening-wiring-validation` · **Base:** `fc7e0b30d52cd3a20c6b12a1b28c25caf9081fe9` · **Validated main (w582):** `b0644ca58dd28fb1559114afacb4e43935a888ce`
**Worktree:** `.worktrees/worker-581-r02-restore-audit` · **Timeline:** tree `tree-5b69afa374319480`, task `SW-581/R02/P0`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0 · macOS arm64
**Evidence:** `reports/evidence/v10-r02-isolated-restore-hardening-wiring-validation-2026-12-23.json`

> **Follow-up 2026-12-23 — main `b0644ca5` (w582) merged into this branch (fast-forward).** w582 expanded the hardening policy from 9 to **19 tables**, with **12 sealed durable-job collections** and a new sealed `blockingControls` section. Metrics below are refreshed: **6/6 validation, 95/95 targeted matrix**. **W581-F1 is SUPERSEDED by w582**: the four formerly-residual job tables are now independently re-observed neutralised (`compute_leases` released, `task_leases` fenced, `game_build_jobs` cancelled, `autopilot_runs` stopped), and the sealed manifest now carries all 12 collections. W581-F2..F4 remain open (non-policy `preview_sessions.status='active'` and the JSON-column scan limit are preserved). Test-only fix: the loopback IdP now receives `clock: () => NOW`, the same frozen clock as `authNow`, eliminating the wall-clock `id_token_issued_in_future` failure without changing any auth check.

---

## 1. Result in one page

I independently re-exercised the merged w562 account ledger, w574 restore-target hardening/outbox follow-up and w575 owner-only restore runtime/API/UI wiring **with my own fixtures** — a real temp `createApp` runtime (temp SQLite file + temp dataDir + gated loopback synthetic IdP owner + linked non-owner), a real targeted backup and the real owner-only HTTP routes, plus coordinator/service-level negative cases. No product or existing-test source was edited.

| Fact | Result |
|---|---|
| New independent validation file | **6 tests · 6 pass · 0 fail · 0 skipped** (`v10-r02-isolated-restore-hardening-wiring-validation.test.js`) |
| Targeted keychain-free matrix (14 existing files from the w582 list + new file) | **95 tests · 95 pass · 0 fail · 0 skipped** (both R02 opt-in envs set) |
| Real createApp E2E apply (genuine granted product-db ledger) | **`verdict:'pass'` · 0 blockers · `accountEvidence.status:'verified'` · provenance `product-db/present`** |
| Verification checks on that apply | all **12** true: isolation, backup, restore, space, schema, data, files, audit, security, runtime, exclusions, measured |
| Hardening actually applied to the restored target (w582) | **19-table policy**; this fixture: **13 tables / 20 rows** changed, 18 invariants checked (lazy watchdog table absent), 3 credential columns scrubbed; 19 transformation entries |
| Restored target actual rows | schedules paused (active has pause reason/revision), queued+running runs and occurrences cancelled, devices revoked, pending+approved approvals invalidated, active permission/spending grants revoked, worker tokens scrubbed, outbox entries pending/needs_reconcile, leases/tokens NULL; **w582:** compute_leases released, task_leases fenced, game_build_jobs cancelled, autopilot_runs stopped |
| Outbox after restore | counts `entries:2, pending:2, inflight:0, leased:0, dispatchable:0`; real `OfflineOutboxService.dispatchNext()` → `dispatched:false`, **0 executor calls**, no lease token DB bytes |
| Account evidence | independently re-verified from target + live source DB (`verifyRestoreAccountEvidence().ok=true`); source/target consent epoch 1; ledger digest equals apply response |
| Live source DB/rows | **logical fingerprint identical before/after** (181 tables, 293 rows in this fixture); brand file hash unchanged; live active schedule/token/inflight outbox row stay as they were |
| Runtime not started | `restoredRuntimeStarted:false`, `autoRun:false`, `liveDataReplaced:false`; `scheduleTickTimer` and `v7WatchdogTimer` stay `null`; live source gained no schedule run |
| Recovery time / data loss (this run) | recovery **80 ms** (single sample, not a benchmark); data loss measured: **20 rows / 8,252 bytes intentional, 0 rows / 0 bytes unintended** |
| API gates | 401 anon, 403 nonowner (readiness/preview/apply), 405 owner wrong method + `allow`, 400 invalid body/unknown field, 409 confirm/preview/digest fail-closed |
| Legacy no-ledger archive | restore succeeds but verdict **`blocked`**, blockers **exactly 2 × `account_manifest_missing`**, `accountEvidence.status:'missing'`, hardening still applied, no ledger row fabricated |
| Account ledger gates | 7/7 fail closed (409), target absent, live source unchanged: not_recorded, withdrawn, revoked, epoch regressed, wrong account scope, corrupt ledger, missing ledger |
| Archive negatives | 9/9 fail closed (400), target absent: wrong passphrase, tampered byte, truncated, empty, garbage, 2 partial-missing-entry, 2 corrupt |
| Target-exists / isolation | existing target never overwritten (sentinel intact), target appearing after preview refused, target inside live refused, missing parent refused |
| Interrupted migration | partial schema write + throw → `ERR_RESTORE_MIGRATION_FAILED`, **target removed**; clean retry at the same path → **pass**, no probe table |
| Post-seal tamper | target row change → `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED`; receipt change → `ERR_RESTORE_AUDIT_TAMPERED` |
| Residual limits (open, documented) | **W581-F1 superseded by w582** (former job-table residual now neutralised); still open: stateful non-policy tables copied (e.g. `preview_sessions.status='active'`), JSON-column secret-shaped value survives, seals are unkeyed SHA-256 |
| Secret scan | `node scripts/secret-scan.mjs` → **0 findings** (2,171 tracked text files, current tree only) |
| Source edits by this validation | **0** (3 new files only: this doc, the test, the evidence JSON) |

**Verdict:** the declared w562/w574/w575/w582 claims are **independently reproduced** on synthetic temp fixtures under the targeted keychain-free scope. No blocking defect found. **W581-F1 is superseded/fixed by w582**; W581-F2..F4 remain open and are **not** closed by this validation.

---

## 2. Scope — files (new only)

| File | Purpose |
|---|---|
| `apps/local-runtime/test/v10-r02-isolated-restore-hardening-wiring-validation.test.js` | **NEW** — 6 independent validation tests, own fixtures/negatives; no existing test helper is imported. |
| `docs/implementation/workstreams/v10-r02-isolated-restore-hardening-wiring-validation.md` | **NEW** — this handoff. |
| `reports/evidence/v10-r02-isolated-restore-hardening-wiring-validation-2026-12-23.json` | **NEW** — machine-readable result, codes, measurements, findings. |

**Not touched:** every product/source file, every existing test, migration, help content, UI, package manifest. The original validation commit added the three files above; this follow-up commit (after fast-forwarding to main `b0644ca5`) updates only those same three validation files for w582 expectations and the IdP clock seam. Opt-in evidence JSONs regenerated by the existing R02 tests during the matrix run were reverted before commit.

### Inputs read

Docs/tests: `v10-r02-account-security-model.md` + test, `v10-r02-isolated-restore-hardening.md` + test, `v10-r02-isolated-restore-wiring.md` + wiring/UI tests, `v10-r02-disposable-restore-rehearsal.md` + test, `v10-r02-restore-durable-jobs-hardening.md` + test (w582).
Source exercised: `apps/local-runtime/src/v7RestoreWiring.js`, `isolatedRestoreService.js`, `restoreEvidenceAdapter.js`, `app.js` (route registration + createApp seams), `packages/shall-product/src/accountSecurity.js`, `restoreDrill.js`, `packages/shall-backup/src/encryptedBackup.js`.

---

## 3. What was independently exercised

The new test file builds its **own** fixtures (own ids `w581*`, own rows, own mutations) and never imports the existing w56x/w57x test helpers.

### 3.1 Real temp createApp + loopback synthetic IdP owner/nonowner

- Temp SQLite file directly inside a temp dataDir; `createApp({ autoStartScheduler:false, v7WatchdogTickMs:0, authTestIdp, v7Now, authNow, scheduleNow, v7HostResourceFacts })` frozen clocks.
- Two linked identities via the real `AccountMigrationService` (loopback test IdP): the instance owner and a linked non-owner user/account. Both get real `shall_accounts` + `shall_account_security_state` rows by `ensureAccountForUser`; owner consent is an **explicit** `grantAccountConsent` transition (epoch 1), never inferred.
- Real `createFullDatabaseBackup` of the temp DB/dataDir with a synthetic passphrase.
- Real owner-only HTTP calls (`app.request`): readiness, preview, apply.
- The loopback IdP is started with `clock: () => NOW`, the same frozen clock as the runtime's `authNow`. This makes authorization-code expiry and ID-token `iat`/`exp` deterministic. Without it, a wall clock past `NOW` produces `iat*1000 > now` and the auth callback fails closed with `id_token_issued_in_future` (observed after the merge); the fix does not relax any auth claim check.

**Auth/method/body/digest gates (HTTP status + body code):**

| Case | Observed |
|---|---|
| signed-out readiness / preview | `401` `auth/not-signed-in` |
| signed-in non-owner readiness / preview / apply | `403` `authz/route-not-wired` |
| owner `GET` preview / `GET` apply / `POST` readiness | `405` `restore/method-not-allowed` + `allow` |
| invalid JSON body | `400` `restore/invalid-body` |
| unknown body field / missing passphrase | `400` `restore/invalid-input` |
| preview with query-string spoof (`targetDir`, `archivePath`, `passphrase`) | query ignored; body values used; no spoof target; no spoof path/secret in response |
| apply without confirm | `409` `restore/confirmation-required` (string `confirm:'true'` also refused) |
| apply with missing / wrong digest | `409` `restore/preview-required` |
| apply with changed targetDir or changed accountId | `409` `restore/preview-mismatch` |
| multi-account runtime without `accountId` (preview 200 → apply) | `409` `ERR_RESTORE_ACCOUNT_SECURITY_SCOPE_REQUIRED`, target absent |
| apply after a successful apply (replay of consumed digest) | `409` `restore/preview-required` |
| preview again at the now-existing target | `409` `ERR_RESTORE_TARGET_EXISTS` |

The preview itself is read-only: `recoveryTime.status:'not_measured'`, `accountEvidence.status:'not_evaluated'`, no target created, response has no absolute path/passphrase. None of the refused apply attempts above consumed the valid preview or created a target. The successful apply echoed no passphrase/path.

### 3.2 Restored target — actual rows, not only the manifest

After the successful apply: target DB opens; report `hardening.applied=true`, `transactional=true`; the hardening policy now spans **19 tables** (w582). In this fixture 13 tables had rows to change (20 rows); the table below lists the 9 original w574 tables plus the 4 w582-covered tables that were seeded active here. All 19 transformation entries are reported (lazily-absent `watchdog_recovery_checkpoints` has `present:false`, `changedCount:0`; the other 6 new tables have `changedCount:0` and remain in the sealed 12-collection manifest):

| Table | changed rows / observed after |
|---|---|
| `schedules` | 1 → the active schedule is `paused`, `paused_at` set, `pause_reason='isolated restore: pending owner reconciliation'`, `paused_by=NULL`, `revision=2`; prior paused schedule keeps its `owner_pause` reason; 0 active |
| `schedule_runs` | 2 → previous queued/running rows are `cancelled` with `finished_at` + error; succeeded row stays; 0 queued/running |
| `schedule_occurrences` | 2 → queued/running `cancelled` + `completed_at`; **pending stays pending** (documented design); succeeded stays; 0 queued/running |
| `devices` | 3 → all 4 devices end `revoked` with `revoked_at`; 0 non-revoked/missing timestamp |
| `approvals` | 2 → pending/approved become `invalidated`; rejected/expired unchanged; 0 pending/approved |
| `permission_grants` | 1 → active row `revoked_at` set + reconciliation reason; prior revocation reason (`W581_PRIOR_REVOKE`) preserved; 0 active |
| `spending_authorizations` | 1 → active row revoked; previous revocation preserved; 0 active |
| `compute_nodes` | 2 → `worker_token_hash` + `worker_token_issued_at` NULL on every node (status preserved); token markers absent from target DB bytes |
| `shall_offline_outbox` | 2 → both rows `pending`, `needs_reconcile=1`, `next_attempt_at=NULL`, `lease_token=NULL`, `lease_expires_at=NULL`; 0 inflight/leased; lease marker absent from DB bytes |
| `compute_leases` (w582) | 1 → was `active`, now `released`; 0 active |
| `task_leases` (w582) | 1 → was `held`, now `fenced`; `fencing_token` preserved (1, monotonic); 0 held |
| `game_build_jobs` (w582) | 1 → was `queued`, now `cancelled` with error + `completed_at`; 0 queued/running |
| `autopilot_runs` (w582) | 1 → was `open`, now `stopped` with `stopped_reason`; 0 active statuses |

`report.hardening.totals = {tablesInPolicy:19, tablesChanged:13, rowsChanged:20, invariantsChecked:18, credentialColumnsScrubbed:3}`; `transformations.length = 19`. `credentialScan.scrubbedColumns` includes `shall_offline_outbox.lease_token`.

Sealed runtime manifest: `runtime.outbox.present=true`, `sealed=true`, counts `entries:2, pending:2, inflight:0, leased:0, dispatchable:0`; `runtime.durableJobs.counts` now has all **12** w582 collections — `{schedule_runs:3, schedule_occurrences:4, prompt_runs:0, goals:0, compute_leases:1, task_leases:1, game_build_jobs:1, autopilot_runs:1, agent_assignments:0, handoff_packages:0, worktrees:0, watchdog_recovery_checkpoints:0}`; every durableJob record `state:'pending_reconciliation'`, `active:false`, `inFlight:false`, `replayable:false`. The new sealed `runtime.blockingControls` is `sealed:true`, `preserved:true` (this fixture has 0 emergency stops/gates).

Outbox non-dispatchable independently: opening the restored target DB with the real `OfflineOutboxService` and `dispatchNext({executor})` returned `dispatched:false` with **0 executor calls** and no inflight/lease rows afterward.

Account evidence independently verified from actual DBs: `verifyRestoreAccountEvidence({targetDir}).ok=true`, same `accountId` + `ledgerDigest` as the apply response; target ledger state `granted / consent_epoch 1 / revocation_epoch 0 / active`; 1 audit row; source ledger identical. `verifyRestoreAuditChain` + `verifyRestoreRuntimeManifest` also ok; receipts `count=2, tipEpoch=2`.

Live source before/after: **logical DB fingerprint (sha256 of every table's sorted row JSON) equal** — 181 tables, 293 rows in this fixture; brand file hash unchanged; live active schedule, worker token and inflight outbox row unchanged; the live source gained no schedule run. (The test pins `authNow` to the frozen clock so the authenticated requests' normal `shall_account_sessions.last_seen_at/idle_expires_at` sliding is a no-op; this is a measurement technique, not a product change.)

Runtime not started: response `restoredRuntimeStarted:false`, `autoRun:false`, `liveDataReplaced:false`; `runtime.scheduleTickTimer === null` and `runtime.v7WatchdogTimer === null` before and after; no new live schedule run.

Measured (single run): `recoveryTime:{status:'measured', elapsedMs:80}`; `dataLoss:{status:'measured', rows:20, bytes:8252, intentionalRows:20, intentionalBytes:8252, unintendedRows:0, unintendedBytes:0}`. The intentional exclusions are the policy-excluded identity/session/account tables.

### 3.3 Legacy no-ledger archive — blocked with exactly two blockers

Model C (all 68 migrations, no account ledger rows/accounts) preview+apply: `restored:true`, `ok:false`, `verdict:'blocked'`, blockers **exactly two** `account_manifest_missing` (sourceBefore + targetAfter), `accountEvidence:{status:'missing', verified:false}`, `verification.checks.security:false`, other non-account checks true, `report.accountEvidence:null`, target `shall_account_security_state`/`audit` counts 0, `report.hardening.applied:true`, receipt chain + runtime manifest verify, `recoveryTime`/`dataLoss` measured with 0 unintended. `readiness().lastOutcome` is blocked with 2 blockers.

### 3.4 Account-ledger gates (coordinator, own temp migrated DB per case)

All return `V7RestoreWiringError` status **409**, target directory absent, live DB logical fingerprint unchanged, archive sha unchanged, no `lastOutcome`, preview itself read-only:

| Case | Code |
|---|---|
| `not_recorded` consent state | `ERR_RESTORE_ACCOUNT_SECURITY_CONSENT_REQUIRED` |
| withdrawn consent | `ERR_RESTORE_ACCOUNT_SECURITY_CONSENT_REQUIRED` |
| revoked account | `ERR_RESTORE_ACCOUNT_SECURITY_REVOKED` |
| consent epoch regressed (withdraw→grant after backup) | `ERR_RESTORE_ACCOUNT_SECURITY_EPOCH_REGRESSED` |
| explicit wrong accountId | `ERR_RESTORE_ACCOUNT_SECURITY_SCOPE_MISMATCH` |
| corrupt ledger (audit chain broken) | `ERR_RESTORE_ACCOUNT_SECURITY_LEDGER_INVALID` |
| ledger state deleted after backup | `ERR_RESTORE_ACCOUNT_SECURITY_SCOPE_MISMATCH` |

### 3.5 Archive integrity / target preflight negatives

Each archive variant was built from the valid archive payload with `decryptEncryptedBackup` + `createEncryptedBackup` (own rebuild helper), then previewed:

| Variant | Code (HTTP 400) |
|---|---|
| wrong passphrase | `ERR_BACKUP_AUTH_FAILED` |
| last byte tampered | `ERR_BACKUP_AUTH_FAILED` |
| truncated half | `ERR_BACKUP_TRUNCATED` |
| empty file | `ERR_BACKUP_MALFORMED` |
| garbage bytes | `ERR_BACKUP_MALFORMED` |
| partial — missing `restore-meta/database.sqlite` | `ERR_RESTORE_ARCHIVE_NOT_FULL_DATABASE` |
| partial — missing `restore-meta/manifest.json` | `ERR_RESTORE_ARCHIVE_NOT_FULL_DATABASE` |
| corrupt DB payload (truncated payload inside valid envelope) | `ERR_RESTORE_ARCHIVE_META_MISMATCH` |
| corrupt meta JSON | `ERR_RESTORE_ARCHIVE_META_MISMATCH` |

Every case left no target, live rows identical, original archive bytes identical. Target preflight: existing target → `ERR_RESTORE_TARGET_EXISTS` (409) with sentinel untouched; target appearing after preview → `ERR_RESTORE_TARGET_EXISTS` on apply (409) with sentinel untouched; target inside live → `ERR_RESTORE_TARGET_NOT_ISOLATED` (400); missing parent → `ERR_RESTORE_TARGET_PARENT_INVALID` (400). After all negatives, a clean preview+apply into a path a negative had aimed at → **pass**, `verifyRestoreAuditChain`/`verifyRestoreRuntimeManifest`/`verifyRestoreAccountEvidence` all ok, live rows unchanged.

Post-seal tamper: a single target-row update after the clean retry → `verifyRestoreRuntimeManifest` throws `ERR_RESTORE_RUNTIME_MANIFEST_TAMPERED`; a mutated `receipts.jsonl` → `verifyRestoreAuditChain` throws `ERR_RESTORE_AUDIT_TAMPERED`.

### 3.6 Interrupted migration + clean retry

Direct service call with a `migrations(db)` callback that creates a probe table, inserts a `schema_migrations` row, then throws → `ERR_RESTORE_MIGRATION_FAILED`; **target directory removed**; live fingerprint and archive sha unchanged. Clean coordinator preview+apply at the same (now absent) path → **pass**, target exists, probe table absent, receipt/runtime manifest verify, live unchanged.

### 3.7 Residual hardening scope after w582 (F1 superseded; other limits remain)

- w582 makes the hardening registry exactly **19 tables** (asserted exact list; `transformations.length=19`, `tablesInPolicy=19`) and seals **12 durable-job collections**. The four formerly-residual job tables this validation had observed are now neutralised (see §3.2): `compute_leases` released, `task_leases` fenced, `game_build_jobs` cancelled, `autopilot_runs` stopped. **W581-F1 is superseded by w582.** The other six new tables (`prompt_runs`, `goals`, `agent_assignments`, `handoff_packages`, `worktrees`, `watchdog_recovery_checkpoints`) are reported as zero-change/present-false here (the lazy watchdog table is absent); their behaviour is exercised by the w582 test in the 95-test matrix.
- A non-policy `preview_sessions.status='active'` row is still copied verbatim (not excluded, not in the 19-table list) — w582 §5/§7 explicitly leaves active preview sessions / mission execution state as workflow metadata. `device_policies`, `project_devices`, `goal_approvals` etc. remain outside the policy too (not individually exercised).
- A secret-shaped string placed inside `workforce_settings.value_json` still survives restore; `credentialScan.scrubbedColumns` does not include JSON columns. w582 §7 notes the scan remains column-name based.
- Seals are still unkeyed SHA-256 consistency checks. Post-seal single-row/receipt tamper is detected, but a fully consistent rewrite of DB + report + receipts would not be — not tested and not claimed as authenticated evidence.
- w582 preserves emergency stops / stop-control gates fail-closed and seals them in `runtime.blockingControls`; this validation's fixture has zero such rows, so only the section's sealed/preserved presence is asserted here (w582's own test covers the populated safety-control path).

---

## 4. Commands and exact results

Run from the worktree root (Node v24.15.0); **no full `npm test`; no Keychain/SecureStore/credentials test imported or run**.

```bash
# New independent validation test — 6 tests · 6 pass · 0 fail · 0 skipped (~5.2 s)
node --test --test-reporter=spec \
  apps/local-runtime/test/v10-r02-isolated-restore-hardening-wiring-validation.test.js

# Targeted keychain-free R02 matrix (14 existing files from the w582 list + the new file)
# 95 tests · 95 pass · 0 fail · 0 skipped (~9.0 s)
SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1 \
SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1 \
node --test --test-reporter=spec \
  apps/local-runtime/test/v10-r02-isolated-restore.test.js \
  apps/local-runtime/test/v10-r02-runtime-manifest-proof.test.js \
  apps/local-runtime/test/v10-r02-runtime-manifest-validation.test.js \
  apps/local-runtime/test/v10-r02-restore-evidence-contract.test.js \
  apps/local-runtime/test/v10-r02-account-manifest-proof.test.js \
  apps/local-runtime/test/v10-r02-authoritative-restore-verifier.test.js \
  apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js \
  apps/local-runtime/test/v10-r02-account-security-model.test.js \
  apps/local-runtime/test/v10-r02-disposable-restore-rehearsal.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-hardening.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-wiring.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-ui.test.js \
  apps/local-runtime/test/v10-r02-restore-durable-jobs-hardening.test.js \
  apps/local-runtime/test/v10-r02-isolated-restore-hardening-wiring-validation.test.js \
  packages/shall-product/test/restoreDrill.test.js

# Secret scan (clean; see evidence JSON for the exact scanned-file count at commit time)
node scripts/secret-scan.mjs
```

The two opt-in envs cause two existing tests to regenerate their own evidence JSONs; those regenerated files were reverted (`git checkout --`). The original validation commit added three new files only; the follow-up commit after the main fast-forward updates only those same three validation files.

Diagnostics from the final validation run:

```
W581 e2e measured: recoveryTimeMs 80; dataLoss rows 20 / bytes 8252 intentional,
unintended 0 / 0; hardeningTotals tablesInPolicy 19, tablesChanged 13, rowsChanged 20,
invariantsChecked 18, credentialColumnsScrubbed 3; durableJobCounts schedule_runs 3,
schedule_occurrences 4, compute_leases 1, task_leases 1, game_build_jobs 1, autopilot_runs 1,
other six 0; blockingControlCounts all 0; receipts ok count 2 tipEpoch 2;
accountEvidence verified, provenance product-db/present, consentEpoch 1;
source logical fingerprint tables 181 rows 293; targetSourceIdenticalAfterApply true.
```

---

## 5. Findings

No blocking finding within the declared w562/w574/w575/w582 claims. **W581-F1 is SUPERSEDED by w582** (independently re-verified); remaining open items W581-F2..F4:

| ID | Severity | Status | Finding | Recommendation |
|---|---|---|---|---|
| **W581-F1** | resolved-by-w582 | **SUPERSEDED by w582** (main `b0644ca5`) | Former residual: durable job tables were outside the 9-table policy. w582 expanded to 19 tables / 12 sealed collections; this validation now observes `compute_leases` released, `task_leases` fenced, `game_build_jobs` cancelled, `autopilot_runs` stopped and the 12-collection manifest. | No further W581 action; w582 test covers the other six new tables. |
| **W581-F2** | Low / claim boundary | OPEN | Restore/report/receipt/runtime-manifest/account seals are unkeyed SHA-256 consistency checks. Single-row/receipt post-seal tamper is caught (verified); a fully consistent rewrite of DB + report + receipts would not be. | Do not treat a pass as host-authenticated evidence; use signed/authenticated evidence if non-repudiation is required. |
| **W581-F3** | Low / documented limit | OPEN | Credential scrub is column-name based (`isSecretLikeFieldName`), not value scanning. A token-shaped string inside `workforce_settings.value_json` survived the restore unchanged; JSON config/settings columns are not scanned. | If JSON columns may hold credentials, add value-pattern scrub/reject or documented exclusion. |
| **W581-F4** | Low (non-activation slice) | OPEN | Hardening now covers 19 tables; other stateful/session-like rows are still copied verbatim. Observed in the target: `preview_sessions.status='active'` (not excluded, not in the 19) — w582 §5/§7 explicitly classifies active preview sessions / mission execution state as workflow metadata. `device_policies`, `project_devices`, `goal_approvals`, etc. are also outside the policy (not individually exercised). | Decide an explicit policy for these tables before restored-runtime activation/reconciliation; no claim is made today because the restored runtime is never started. |

Also observed (not findings): `corruptDatabasePayload` (truncated archived DB inside a valid envelope) reports `ERR_RESTORE_ARCHIVE_META_MISMATCH` and empty file reports `ERR_BACKUP_MALFORMED` rather than a dedicated code — both fail closed; preview honestly does not evaluate the account ledger (preview 200 can still be followed by a 409 apply for account reasons); pending occurrences stay `pending` by design; the loopback IdP must share the frozen test clock with `authNow` or its wall-clock `iat` eventually fails auth closed (`id_token_issued_in_future`).

---

## 6. What this validation does NOT establish

- It is **not** R02/R05 qualification, not independent acceptance of `W350-R02-RESIDUAL`, not release evidence and not a live/packaged restore test. The `restoreDrill pass` is on a synthetic granted ledger and would still be a pass only for that synthetic account (`accountId` generated by the temp runtime).
- It does not start or qualify a restored runtime, scheduler, executor, watchdog, server, job or timer; the restored target remains inactive evidence.
- It does not test live owner data, real credentials, Keychain/SecureStore, multi-host/sync, real account-consent UI, or the full `npm test` suite.
- It does not claim any residual item in §5 is fixed: **W581-F1 is fixed by w582 and verified here**, while W581-F2..F4 remain open. `time/data-loss` numbers are a single local sample, not a performance SLO.
- This validation independently seeded/asserted only the 4 new w582 tables that were its prior residual observations, plus the 19-table registry and 12-collection sealed manifest. The other 6 new tables (`prompt_runs`, `goals`, `agent_assignments`, `handoff_packages`, `worktrees`, `watchdog_recovery_checkpoints`) are covered by the w582 test in the 95-test matrix; populated emergency-stop/blocking-control hardening is also verified there, not here (this fixture has zero such rows).
