# V10 R02 / V7 C4 — independent runtime encrypted-backup / restore drill

**Status:** `VALIDATION_ONLY` · `VERIFIED_TEST` — opt-in temp drill **1/1 test, 58/58 gates pass** · the merged pure `restoreDrill` evaluator **BLOCKS honest runtime evidence** (V7 path 191 blockers, legacy full-DB path 11 blockers) and the gaps below are recorded. **No source edits, not merged, not a release qualification.**
**Branch:** `swarm/v10-r02-backup-restore-runtime-drill` · **Base:** `89cc4c2` · **Worktree:** `.worktrees/worker-350-backup-restore-drill`
**Timeline:** tree `tree-5b69afa374319480` · task **SW-350 / R02 / C4**
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
**Task:** independent validation only. All state is synthetic and temp: a temp runtime, temp SQLite (67 migrations, 178 tables), temp dataDir and the loopback test IdP owner. No owner runtime, no real Kiorly data, no real account or network provider was touched.

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-r02-backup-restore-runtime.test.js` | NEW — opt-in (`SHALL_V10_R02_BACKUP_DRILL=1`, default skip) runtime drill: owner HTTP encrypted backup, verify/tamper, preview, stage, restore-dir + live commit, epoch gate, retention, legacy full-DB restore, pure restoreDrill evaluation, findings |
| `docs/implementation/workstreams/v10-r02-backup-restore-runtime.md` | NEW — this handoff |
| `reports/evidence/v10-r02-backup-restore-runtime-2026-12-23.json` | NEW — the single recorded run (58 evaluations, measurements, findings) |

The run did not edit `apps/local-runtime/src/**`, `packages/**`, `v10-r02-restore-drill.md`, the wiring/UI docs, tests, fixtures or any route.

## 2. Reproduce

```bash
# opt-in, one recorded run (~1.3 s):
SHALL_V10_R02_BACKUP_DRILL=1 node --test --test-reporter=spec \
  apps/local-runtime/test/v10-r02-backup-restore-runtime.test.js
# -> tests 1 · pass 1 · fail 0 · skipped 0 · evidence written to the path in §1

# default (shipped) behaviour, no env set:
node --test apps/local-runtime/test/v10-r02-backup-restore-runtime.test.js
# -> tests 1 · pass 0 · fail 0 · skipped 1 (opt-in gate)

# full local-runtime suite (default run) and repo secret scan:
node --test apps/local-runtime/test/*.test.js
node scripts/secret-scan.mjs
```

`SHALL_V10_R02_BACKUP_DRILL_EVIDENCE` can override the evidence output path.

### Verification runs (2026-12-23, this worktree)

| Command | Result |
|---|---|
| focus opt-in `SHALL_V10_R02_BACKUP_DRILL=1 node --test ...` | **1 test, 1 pass, 0 fail** (58/58 evaluations ok) |
| focus default `node --test apps/local-runtime/test/v10-r02-backup-restore-runtime.test.js` | **1 skipped, 0 fail**, exit 0 |
| `node --test apps/local-runtime/test/*.test.js` | **tests 1535 · pass 1482 · fail 0 · skipped 53 · cancelled 0** (~92 s) |
| `npm test` (all workspaces) | **tests 3499 · pass 3444 · fail 0 · skipped 55 · cancelled 0**, exit 0 |
| `node scripts/secret-scan.mjs` | passed: **1581 tracked text files, 0 findings** |

A full-suite run rewrites the unrelated timestamped `reports/evidence/v64-app-bundle-updater-2026-12-22.json`; that churn was reverted and is not part of this branch.

## 3. What ran

1. **Real temp runtime.** `createApp` on a temp SQLite file (67 migrations, 178 tables) and a temp `dataDir`; loopback test IdP owner identity linked through the real `AccountMigrationService`, then the real `start -> loopback authorize -> callback -> shall_web_session cookie` owner sign-in. Signed-out `GET /api/v1/v7/backups` is 401.
2. **Synthetic owner state.** Owner project via the real API; an approved context entry containing an email (server-redacted); 11 profile files across `settings` / `attachments` / `previews` / `game-projects` with distinct modes (0644/0640/0600, including `.env` and `credentials.json`); a `pairing_tokens` row; an inline-secret `workforce_settings` row; a synthetic `devices` row; two `audit_events` rows; a valid `plugin-connections.json` metadata envelope.
3. **V7 runtime HTTP backup (owner cookie).** `POST /api/v1/v7/backups` with all five server-owned sources (`settings`, `attachments`, `previews`, `game-projects`, `safe-snapshot`) and a passphrase: 201, archive 134,003 B, 10 manifest files, 2 excluded (`.env`, `credentials.json`). Verify right/wrong key; flip an archive byte; preview; stage; commit to restore-dir; post-backup live edits → conflict preview → stage → restore-dir commit; selective `replacePaths` + `target:'live', confirm:true`; advance persisted access epoch → old backup preview blocked; fresh backup → preview ok; retention plan/apply with `keepLast:1`.
4. **Legacy offline full-SQLite path.** `createBackup` / `verifyBackup` / `restoreBackup` from `packages/shall-backup/src/index.js` on the same temp DB, restoring into a **fresh isolated temp dir** outside `dataDir` (this API is not wired to the V7 HTTP routes).
5. **Pure `restoreDrill` evaluation of honest evidence.** Manifests are built from actual DB rows, actual source files, actual restored files and actual receipts, then passed to `createRestoreDrillPlan` + `evaluateRestoreRehearsal`. The resulting blocked verdicts are reported as findings, not hidden.

## 4. What passed (positive controls)

| Area | Observed |
|---|---|
| V7 create | 201; archive sha256 bound; 10 files include `profile/settings/*`, nested attachments, previews, game-projects, `snapshot/safe-profile.json`; `.env`/`credentials.json` excluded and reported path-only; `plugin-connections.json` not in the catalog; passphrase/plaintext not in archive or state |
| Verify | right passphrase 200 `verified.ok`; wrong passphrase 400 `ERR_BACKUP_AUTH_FAILED` (not echoed); flipped archive byte 409 `v7/backup/archive-integrity-failed` on verify and preview; archive restored byte-identically afterwards |
| Preview | clean preview `ok:true`, checks integrity `verified` + account/schema/space/security `ok`; all 9 profile files unchanged, the virtual `snapshot/safe-profile.json` is the only `add` |
| Stage | only the snapshot staged; staging dir 0700, `staging.json` 0600; live files untouched |
| Restore-dir | clean commit wrote only `snapshot/safe-profile.json`; after post-backup edits it wrote only the add paths (`profile/attachments/only-backup.txt`, `snapshot/safe-profile.json`); live files and stable SQLite data untouched |
| Conflict policy | newer live edits `keep-current` (`current-newer`); deleted file `add`; identical files `unchanged`; current-only files untouched |
| Live apply | `target:'live'` without confirm 409 `v7/backup/confirm-required`; with confirm + explicit `replacePaths` brand.json restored to backup bytes, only-backup.txt recreated, preserved original (newer edit) kept under `<restoreDir>/preserved/...`; unselected files and SQLite stable data unchanged |
| Mode (V7) | restored file byte/mode matches the backup manifest (e.g. 0640 preserved, snapshot 0600) |
| Epoch gate | persisted access epoch 0→1: old backup preview `ok:false` with `ERR_BACKUP_EPOCH_STALE`, stage 409; fresh backup previews ok |
| Retention | plan `keepLast:1` keeps the newest + lists old id without deleting; apply without confirm 409 and count stays 2; confirmed apply removes old archive + record; kept backup verifies and previews ok |
| SQLite health | source `PRAGMA integrity_check` ok, 0 FK violations, 67 migrations at the end |
| Legacy full-DB | verify ok; wrong passphrase and tamper throw; restored DB `integrity_check` ok; **all 178 tables / 247 rows byte-for-byte row-digest equal** to source; schema + audit row digests equal; attachments bytes equal |

## 5. Measured receipts (this run — single sample, not a performance guarantee)

| Measurement | Value |
|---|---|
| V7 create (HTTP) | 66.456 ms |
| V7 preview / stage / restore-dir commit (HTTP) | 36.848 / 48.363 / 17.098 ms |
| **V7 recovery window** (preview start → restore-dir commit response) | **102 ms** (`recoveryTime.status:"measured"`, caller receipt start/finish epoch ms) |
| **V7 data loss observed** | **245 rows / 97,656 bytes** missing across 177 source tables — because no SQLite DB is restored; `dataLoss.status:"measured"` |
| Legacy create / verify | 209.237 / 66.554 ms |
| **Legacy `restoreBackup` (isolated dir)** | **83 ms** (`recoveryTime.status:"measured"`) |
| **Legacy data loss** | **0 rows / 0 bytes** (`dataLoss.status:"measured"`, caller receipt) |
| Evaluator | V7 `blocked` with 191 blockers; legacy `blocked` with 11 blockers |

The numbers are the harness's actual wall/perf observations around the real calls; the runtime itself emits no timing/data-loss receipt (finding F12).

## 6. Findings — runtime vs pure `restoreDrill` promises

Severity is set from the observed fact. "High" = blocks a clean-profile data restore claim; "medium" = important contract/security defect or limit; "low" = evidence-model friction.

| ID | Sev | Finding | Key evidence |
|---|---|---|---|
| V10-R02-F01 | high | **V7 runtime encrypted backup cannot restore the live SQLite DB.** DB content exists only as a redacted JSON file (`snapshot/safe-profile.json`); restore-dir/live write files only. The isolated copy of the restore output has no SQLite DB; pure evaluator: 177 `data_table_missing`, 245 rows / 97,656 bytes missing. | `drillV7.report.dataSummary`, `drillV7.report.blockerCounts` |
| V10-R02-F02 | high | **No isolated-profile target; restore-dir is an overlay inside the source dataDir.** Clean backup wrote only the virtual snapshot (0 profile files); after edits only 2 add paths of 10; "unchanged"/"keep-current" files are absent from restore output. `<dataDir>/v7-backup-restore/<stg>/files` is inside source; `createRestoreDrillPlan` refuses it with `restoreDrill/target_not_isolated`. The isolated copy in this drill is a harness copy, not a product capability. | `drillV7.isolatedPaths`, `drillV7.productRestoreDirTargetError` |
| V10-R02-F03 | high | **No schema-migration step on restore.** Manifest carries `schema: {version:67}` only (no migration chain). Preview gates on the live migration count. Honest step map has `migrate: skipped` → `restoreDrill/restore_step_skipped`; target schema artifact absent → `schema_manifest_missing`. Legacy restoreBackup also only compares migration count. | `backup.schema`, `drillV7.steps`, `legacy.steps` |
| V10-R02-F04 | high | **No audit-history / hash-chain evidence and no consent-epoch model.** V7 manifest has no audit field; `audit_events` has no hash/prevHash columns (harness derived sha256(row) hashes and sequences). Evaluator: 2 `audit_missing`; V7 has no consent epoch (mapped 0) and only security ledger epochs access/device/publication. | `backup`, `drillV7.report.blockerCounts` |
| V10-R02-F05 | medium | **Runtime collections not captured/sealed.** `manifest.runtimeCounts` is zeros (`schedules,devices,approvals,inFlightWrites`) even though the DB has a synthetic device row. `runtimeInactive:true` / `requiresReconciliation:true` responses are vacuous for 0 records; the pure runtime-sealing check is not exercised. | `backup.runtimeCounts`, `seeded.deviceRowId` |
| V10-R02-F06 | high | **Safe snapshot excludes session token tables but still includes account/identity linkage rows.** `excludedTables` includes `sessions`, `shall_account_sessions`, `shall_account_owner_proofs`, `pairing_tokens`, `remote_sessions`, `invites`; `snapshot.tables` still has `shall_accounts`, `shall_account_identities` (issuer/subject present), `shall_account_memberships`, `shall_account_migration_audit`, `shall_account_migration_claims`. `users.email` is `[REDACTED:email]`. The "no live accounts" claim is not fully met. | `secrets` evaluations |
| V10-R02-F07 | medium | **Safe snapshot over-redacts by column-name heuristic and caps size.** 15 `excludedColumns` include non-secret columns (`resource_usage.tokens_input/tokens_output`, `design_tokens.token_type`, `execution_contexts.session_id`, `fencing_counters.next_token`, ...). Per-table 5000-row / 16 MiB caps code-path; this run `truncated:false`, `omittedTables:[]`. | `secrets` evaluations |
| V10-R02-F08 | high | **Legacy full-DB backup includes secret-named attachments and live session/account tables.** Encrypted payload files = `.env`, `credentials.json`, `deep/inner.txt`, `keep.txt`, `new-current-only.txt`, `notes.txt`, `only-backup.txt`, `to-replace.txt`; schema has `shall_account_sessions`, `sessions`, `pairing_tokens`, etc. (all live DB). No encryptedBackup-style secret-path denylist. AES-256-GCM at rest — this is a decrypts-to-secrets exposure, not a plaintext-at-rest leak. | `legacy.decryptedFiles`, `legacy.sessionTablesIncluded` |
| V10-R02-F09 | medium | **Legacy restoreBackup does not preserve file modes.** 8 files differ; e.g. `attachments/notes.txt` source 0640 → restored 0644; `plugin-connections.json` 0644 → 0600. Attachment bytes match. | `legacy.modeMismatchCount`, `legacy.modeMismatchSample` |
| V10-R02-F10 | medium | **Legacy full-DB restore has no preview/stage/security-epoch gate, no space precheck, no runtime collections.** Step map records `check_space: skipped`, `migrate: skipped`; runtime manifest missing. Pure evaluator blocks legacy while its data/schema/audit checks PASS. | `legacy.report.blockerCounts`, `legacy.steps` |
| V10-R02-F11 | low | **Source manifest is not naturally byte-stable across a driver run.** Authenticated V7 requests update `shall_account_sessions` liveness; create/stage/commit write `workforce_settings[v7.backup.state.v1]`. The harness excluded those two volatile sources to build stable before/after digests (`normalizedOut`); there is no runtime-provided canonical manifest. | isolation evaluation detail |
| V10-R02-F12 | low | **Runtime emits no recovery-time or data-loss receipt.** V7 responses have no timing/loss fields; the harness timed preview→stage→commit and computed loss from manifests; the pure evaluator's receipts are caller-supplied only. | `timing`, `drillV7.recoveryReceipt`, `drillV7.dataLossReceipt` |

## 7. `restoreDrill` evaluation at a glance

| Check | V7 runtime path | Legacy full-DB path |
|---|---|---|
| isolation / backup / space | ok | ok |
| restore steps | **fail** (`migrate: skipped`) | **fail** (`check_space`, `migrate` skipped) |
| schema | **fail** (no restored schema artifact) | ok |
| data | **fail** (177 tables / 245 rows missing) | **ok** (247 rows equal) |
| files | **fail** (9 missing, 1 unexpected `snapshot/safe-profile.json`) | **fail** (8 mode mismatches) |
| audit | **fail** (2 missing) | ok |
| security / exclusions | ok (harness-mapped epochs) | ok (no exclusions declared) |
| runtime | ok only because arrays are empty (vacuous) | **fail** (`runtime_manifest_missing`) |
| measured | ok (both measured: 102 ms / 245 rows 97,656 B; 83 ms / 0 rows 0 B) | ok |
| **verdict** | **blocked, 191 blockers** | **blocked, 11 blockers** |

Blockers by code — V7: `data_table_missing` 177, `file_missing` 9, `audit_missing` 2, `file_unexpected` 1, `restore_step_skipped` 1, `schema_manifest_missing` 1. Legacy: `file_mode_mismatch` 8, `restore_step_skipped` 2, `runtime_manifest_missing` 1.

**The blocked verdict is the designed outcome of this validation exercise, not a failed drill run.** The drill test asserts the runtime's real behaviour and records the gap; it does not pretend the pure restoreDrill promise is met. R02 / C4 must stay unqualified until these findings are resolved or explicitly accepted as scope limits.

## 8. Limits of the proof

- Synthetic **temp-only** drill: temp SQLite (67 migrations), temp dataDir, loopback test IdP owner, synthetic constants. No real account, owner runtime, Kiorly data, provider network or real secret.
- In-process `app.request` + loopback IdP only; no browser, OS-level firewall, packaged app or host-process restart.
- Single observed run; timings are one sample, not a performance guarantee.
- `restoreDrill` evidence is harness-built from actual receipts; audit "hashes" are sha256(row JSON) because `audit_events` has no hash columns; `consentEpoch` has no runtime counterpart (0); `revocationEpoch` mapped to `security.epochs.device`; the isolated profile for the V7 evaluation is a harness copy of `<dataDir>/v7-backup-restore/<stg>/files`.
- Source stable manifests exclude `shall_account_sessions` and `workforce_settings[v7.backup.state.v1]`; all other tables/rows were compared.
- Pure `restoreDrill` blocking is evidence of product/runtime contract gaps, **not** a claim that the encrypted backup archive is corrupt or that profile-file backup is unusable.
- Legacy full-DB path exercised directly through `packages/shall-backup/src/index.js`, **not** through V7 HTTP routes (it is not wired there).
- No source change; only the three NEW files in §1 exist on this branch.

## 9. Lead integration checklist

1. Treat these results as independent validation evidence for `SW-350 / R02 / C4`: **profile-file encrypted backup/restore + retention work**, but the clean-profile disaster-recovery promise is **BLOCKED** by F01–F04/F06 (DB restore, isolated target, migration, audit/account evidence, account rows in snapshot).
2. Decide scope explicitly: either keep V7 runtime backup as "profile files + redacted snapshot, not a DB restore" and stop calling it R02 recovery; or wire the existing legacy `restoreBackup` full-DB flow plus a real isolated-profile target and the missing gates.
3. Before any qualification claim, fix/accept: secret-path handling in legacy full-DB (`F08`), account/identity rows in the safe snapshot (`F06`), mode preservation (`F09`), runtime collection sealing (`F05`), and the source-manifest/receipt adapters (`F11`, `F12`).
4. Re-run this opt-in test and the regular local-runtime suite on the integrated candidate; keep `v10-r02-restore-drill.md`'s "pure evaluator, no real restore" statement intact until that happens.
