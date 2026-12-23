# V10 R02 / C4 — restore evidence contract (SW-372/R02)

**Status:** `BUILT` · `FIXTURE_TESTED` · `VERIFIED_TEST` — one real synthetic isolated restore (67-schema temp SQLite + temp dataDir) now maps through the new additive `restoreEvidenceAdapter` into the merged pure `restoreDrill` evaluator: **verdict `blocked`, 3 honest blockers instead of 27** (`account_manifest_missing` ×2, `runtime_manifest_missing` ×1). All other checks (isolation, backup, restore steps, space, schema, data with sanctioned exclusions, files, audit, path exclusions, measured recovery/data-loss) pass on actual receipts. **No restoreDrill pass is claimed and no R02 qualification is recorded.**
**Branch:** `swarm/v10-r02-restore-evidence-contract` · **Base:** `64aa793` · **Worktree:** `.worktrees/worker-372-restore-contract`
**Task:** `SW-372/R02` · **Timeline:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
**Inputs:** W367 evidence/doc (`v10-r02-restore-drill-real-receipts.md`, blockers 27), `apps/local-runtime/src/isolatedRestoreService.js` (w358), `packages/shall-product/src/restoreDrill.js` (w314), `v10-r02-isolated-restore.md`, `v10-r02-restore-drill.md`.

## 1. Scope files

| File | Change |
|---|---|
| `apps/local-runtime/src/isolatedRestoreService.js` | Modified — W367-G6 fix (`report.schema` id, `report.schemaResult` evidence) + actual ordered steps, statfs space observation, security snapshot, explicit sanctioned row-exclusion categories/accounting, honest unsealed runtime snapshot; new `ERR_RESTORE_INSUFFICIENT_SPACE` refusal from the real space check |
| `apps/local-runtime/src/restoreEvidenceAdapter.js` | **NEW** — collects actual DB/file manifests and maps real report/receipts/verified-backup evidence into restoreDrill input; no fabricated fields |
| `packages/shall-product/src/restoreDrill.js` | Modified **additively** — sanctioned row-exclusion categories (`requiredRowExclusionCategories`, `excludedData`), intentional/unintended data-loss breakdown + understatement checks; existing contract unchanged and all 42 existing tests still pass |
| `apps/local-runtime/test/v10-r02-restore-evidence-contract.test.js` | **NEW** — real restore → adapter → restoreDrill drill: 27→3 blockers, tamper/unknown/pending still blocked |
| `apps/local-runtime/test/v10-r02-isolated-restore.test.js` | Modified minimally — two stale `report.schema.pending/verified` assertions now read `report.schemaResult`, plus report-schema id assertion (W367-G6 fix) |
| `apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js` | Modified minimally — stale W367-G6 schema assertions + evidence shape note + G6 finding text |
| `docs/implementation/workstreams/v10-r02-restore-evidence-contract.md` | **NEW** — this handoff |

No `app.js`, UI, route, migration, dependency, manifest, `index.js` or registry edit. The service is still not runtime-wired. No new evidence JSON was added; the W367 evidence file was left untouched (re-run into a temporary path only).

## 2. Reproduce

```bash
cd .worktrees/worker-372-restore-contract

node --test --test-reporter=spec apps/local-runtime/test/v10-r02-restore-evidence-contract.test.js
# -> tests 1 · pass 1 · fail 0 · baseline restoreDrill verdict blocked (3)

node --test apps/local-runtime/test/v10-r02-isolated-restore.test.js
node --test packages/shall-product/test/restoreDrill.test.js
SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1 \
  SHALL_V10_R02_RESTORE_DRILL_RECEIPTS_EVIDENCE=w367-rerun-evidence.json \
  node --test --test-reporter=spec apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js
rm -f w367-rerun-evidence.json
```

The W367 opt-in drill still passes and still reports its deliberately old mapping as blocked **27** — it does not use the new adapter or new fields.

## 3. W367-G6 fixed

Before: `reportBase` had `schema: ISOLATED_RESTORE_REPORT_SCHEMA` and later `schema: schemaEvidence`, so the evidence object won and `recovery-report.json` had no readable report-schema id.

Now:

- `report.schema === 'shall.isolated-full-restore.recovery-report.v1'` (`ISOLATED_RESTORE_REPORT_SCHEMA`)
- `report.schemaResult === <schema verification evidence>` — same field name as the receipt's schema evidence
- the report bytes are still hashed into receipt 2 `artifacts.recoveryReport`; `verifyRestoreAuditChain` still binds report bytes and chain
- `restored.schema` in the service return value is unchanged

The existing isolated-restore test's two stale `report.schema.pending/verified` assertions were updated to `report.schemaResult.*`; W367's stale schema assertions were updated accordingly. `report.version` stays `1` (the intended field semantics were restored).

## 4. Service report: new actual evidence

All fields are in the report written to `restore-audit/recovery-report.json` (and returned as `restored.report`); receipt hashing still covers the complete report bytes.

### 4.1 Ordered execution steps — `report.steps`

Recorded at the moment each real sub-operation completed; no outcome is back-filled from the final result:

| Order | `name` | Source / meaning |
|---:|---|---|
| 1 | `decrypt` | `decryptEncryptedBackup` authenticated decrypt inside `verifyArchiveInternal` |
| 2 | `verify_archive` | meta/manifest checks, archived DB integrity/summary-mismatch checks |
| 3 | `check_space` | actual statfs observation before the target is created (`ok`, `unknown` or `blocked`) |
| 4 | `check_schema` | restored schema before migration equals archived schema_migrations chain |
| 5 | `migrate` | migrations ran (`ok`; detail lists applied ids) or `skipped` when `migrateOnRestore === false` |
| 6 | `write` | profile files + final DB written into the brand-new isolated target |
| 7 | `verify_restored` | post-restore integrity/schema/data comparison + profile hash/mode checks passed |

Each entry is `{ name, outcome, detail? }`. On a successful 67→67 restore all seven are `ok`; a pending restore records `migrate: skipped` honestly. The evaluator accepts success outcomes `ok|passed` and blocks `skipped`/`failed`/`interrupted`/missing. `steps` is chronological; the evaluator does not require a specific order.

### 4.2 Space observation — `report.space`

Taken after archive verification and **before** target creation from `fs.statfsSync(parentDir)`:

```json
{
  "status": "sufficient | insufficient | unknown",
  "availableBytes": 123456789,
  "requiredBytes": 3381054,
  "headroomBytes": 120075735,
  "path": "<target parent directory>",
  "method": "fs.statfsSync(parentDir): bavail * bsize",
  "observedAt": "<ISO derived from monotonic elapsed>",
  "observedBeforeTargetCreation": true,
  "error": "<only when unknown>"
}
```

`requiredBytes` = actual archived DB bytes (`internal.dbBytes.length`) + actual archived profile file bytes. `availableBytes` = `bavail * bsize`, a safe non-negative integer; invalid/unavailable statfs leaves `unknown` (the evaluator blocks `space_unknown`). If `availableBytes < requiredBytes`, the service now records `check_space: blocked` and throws `ERR_RESTORE_INSUFFICIENT_SPACE` **before** creating the target (new additive error code).

### 4.3 Sanctioned row-exclusion categories / row accounting — `report.dataExclusions`

```json
{
  "policy": "shall.isolated-full-restore.excluded-table-policy.v1",
  "categories": { "identityAndSession": ["..."], "accountDependent": ["..."] },
  "tables": [ { "name": "sessions", "existed": true, "rowsRemoved": 1, "bytesRemoved": 42, "category": "identityAndSession" } ],
  "rows": 15,
  "bytes": 3417
}
```

- Categories come from the service's frozen exports: `EXCLUDED_IDENTITY_AND_SESSION_TABLES` (12 tables) and `EXCLUDED_ACCOUNT_DEPENDENT_TABLES` (2 tables) — 14 explicit tables in total.
- `tables` lists the actually existing excluded tables with per-table rows/bytes removed by `applyExcludedTablePolicy`; `rows`/`bytes` equal the service's measured `dataLoss.intentionalRows/Bytes`.
- `dataComparison.dataLoss` also carries `intentionalRows`, `intentionalBytes`, `unintendedRows`, `unintendedBytes`, `includesIntentionalPolicyExclusions`.

### 4.4 Security (consent + revocation epoch) snapshot — `report.securitySnapshot`

```json
{
  "source": "caller-supplied shall-backup security metadata, normalized by normalizeSecurityMetadata",
  "backup": { "epochs": { "access": 3, "device": 4, "publication": 5 }, "revoked": [ { "id": "device:d1", "subject": "d1" } ], "published": [] },
  "current": { ...normalized currentSecurity... } | null,
  "currentChecked": true,
  "revocationDomains": ["access", "device", "publication"],
  "revokedIds": ["device:d1"],
  "accountId": null,
  "consentEpoch": null,
  "revocationEpoch": null,
  "unavailableFields": { "accountId": "...", "consentEpoch": "...", "revocationEpoch": "..." }
}
```

This is the **actual** shall-backup ledger passed to create/restore (with the normalizing/evaluation of `currentSecurity` that the service already performs). The three restoreDrill account fields have no honest product source and stay **typed null** with reasons — no value is invented. Not available: an account id (isolated archives are deliberately not account-bound and `verifyArchiveInternal` rejects an accountId), a consent epoch (no product model), a single revocationEpoch (the product has three domain epochs). Consequently the adapter **omits** `account` on both manifests and restoreDrill still reports `account_manifest_missing` ×2.

### 4.5 Runtime snapshot — `report.runtimeSnapshot`

```json
{
  "sealed": false,
  "reason": "isolatedRestoreService restores SQLite data faithfully and does not implement restoreDrill runtime sealing (schedules/devices/approvals/inFlightWrites); no sealed runtime manifest is claimed",
  "restoredTableRows": { "schedules": 0, "devices": 1, "approvals": 0, "inFlightWrites": null }
}
```

The service does **not** seal runtime collections. This is an honest negative observation (actual restored table row counts, `inFlightWrites` has no product table). The adapter does not supply `targetAfter.runtime`, so restoreDrill still reports `runtime_manifest_missing` ×1. Treat this as an open product gap (w350 F05 unaddressed).

## 5. restoreDrill additive contract (no weakening)

The evaluator gained an explicit, sealed row-exclusion model and a loss breakdown; existing evidence behavior is unchanged (42/42 existing unit tests pass).

**New export** `RESTORE_DRILL_ROW_EXCLUSION_CATEGORIES = ['identityAndSession', 'accountDependent']`.

**Plan** — optional input `requiredRowExclusionCategories` (default `[]`, included in the sealed plan digest via `canonicalJson`). A category is only sanctioned if the sealed plan names it. New plan field is validated as a unique subset of the export.

**Manifests** — optional `excludedData: { identityAndSession: [tableNames], accountDependent: [tableNames] }` on `sourceBefore` and on `backup` (coverage proof). Unknown categories/shape/table names are `*_invalid` blockers.

**Semantics (in `checkData`, plan + manifests now consulted):**

- For each required category the source list and backup list must both be arrays (`row_exclusion_manifest_missing`) and every source-listed table must be covered by the backup list (`row_exclusion_not_covered`).
- Source rows in a sanctioned table are counted as **intentional** (`summary.rows.intentional`, `summary.bytes.intentional`, `checks.data.intentionalExclusions`, top-level `intentionalExclusions`), not as missing rows. They are never silently dropped: the source manifest still contains every actual row.
- The restored sanctioned table must still exist (missing table is still `data_table_missing`) and must contain **zero** rows; any restored row adds `row_exclusion_content_restored` (plus `diff.data.excludedRowsRestored`). A sanctioned exclusion is never used to excuse restored content.
- Any missing row outside the sanctioned tables stays `data_row_missing` exactly as before; unexpected rows/tables and changed hashes/bytes still block.
- Unlisted/unknown categories, tables declared only in a manifest and not sanctioned by the plan, etc. are invalid or simply not excused.

**New blocker codes:** `row_exclusion_manifest_missing`, `row_exclusion_manifest_invalid`, `row_exclusion_not_covered`, `row_exclusion_content_restored`, plus `data_loss_intentional_unknown`.

**Data-loss breakdown** — `receipts.dataLoss` now optionally carries all four of `intentionalRows`, `intentionalBytes`, `unintendedRows`, `unintendedBytes` (all non-negative safe integers) in addition to `rows`/`bytes`. When supplied they must be complete and sum to the measured total, else `data_loss_invalid`. When sanctioned exclusions removed source rows the breakdown is required (`data_loss_intentional_unknown`). `data_loss_understated` is checked against the observed **unintended** missing rows/bytes when the breakdown is valid (and the old total check remains). The evaluator never derives the split from the manifest. Report `dataLoss` exposes the split; absent breakdown remains `null` fields.

## 6. Adapter (`apps/local-runtime/src/restoreEvidenceAdapter.js`)

Exports (direct import; no index re-export):

- `collectRestoreDrillDataManifest(dbPath)`, `collectRestoreDrillSchemaManifest(dbPath)`, `collectRestoreDrillAuditManifest(dbPath)`
- `collectRestoreDrillFileEntry(rootDir, rel)`, `collectRestoreDrillFilesManifest(rootDir, paths)`, `collectRestoreDrillManifest({profileId, profilePath, dbPath, rootDir, filePaths, ...optional})`
- `mapServiceExcludedFiles(excludedFiles)` → the four evaluator path categories (default secret-path rules → `tokens`, rule `device-secret` → `deviceSecrets`; `externalProjects`/`binaries` stay `[]` honestly)
- `mapServiceRowExclusions(report)` → `{identityAndSession, accountDependent}` table lists from `report.dataExclusions` or `null` if absent
- `mapServiceRestoreToDrillPlan({report, sourceProfileId, targetProfileId, planId, expectedSchema, limits}, options)` → sealed plan; requires all four path categories and both row-exclusion categories, uses actual `report.target.liveDataDir`, `report.target.canonicalPath`, `report.archive.backupId/archiveSha256`
- `mapServiceRestoreToDrillInput({report, receipts, verifiedBackup, sourceBefore, sourceAfter, targetBefore, targetAfter, targetProfileId})` → evaluator input
- `evaluateServiceRestoreEvidence({...same + sourceProfileId, planId, expectedSchema}, {now})` → `{plan, input, report}`

Mapping (actual evidence → evaluator field):

| restoreDrill input | Actual service evidence |
|---|---|
| `backup.id/archiveSha256` | `report.archive.backupId/archiveSha256` |
| `backup.outcome` | `'ok'` **only when** `verifiedBackup.ok === true` and its `archiveSha256` + `backupId` match the report; otherwise `'unverified'` (caller must pass the real `verifyFullDatabaseBackup` result) |
| `backup.excluded` / `sourceBefore.excluded` | `report.archive.excludedFiles` mapped by rule to path categories |
| `sourceBefore/targetAfter.excludedData`, `backup.excludedData` | `report.dataExclusions.tables` mapped by category (absent report field → omitted → blockers) |
| `restore.attemptId` | delivered receipt chain tip `receiptHash` (real hash of receipt 2) |
| `restore.outcome` | `'completed'` iff `report.outcome === 'restored_and_schema_verified'`; any other outcome passed through unchanged |
| `restore.target` | `{profileId: targetProfileId, path: report.target.canonicalPath}` |
| `restore.steps` | `report.steps` directly (name/outcome only) |
| `restore.space` | `report.space` directly (actual statfs observation) |
| `restore.overwroteExisting/promoted` | `false` from actual `report.target.createdNew===true` / `isolated===true` |
| `receipts.recovery` | `report.recoveryTime.startedAt/finishedAt` only when `status === 'measured'` |
| `receipts.dataLoss` | `report.dataComparison.dataLoss` rows/bytes + intentional/unintended breakdown only when measured and integer |
| `sourceBefore/sourceAfter.data,schema,files,audit` | caller-collected actual DB rows, schema_migrations, file stat/hash, audit row digests (`collectRestoreDrillManifest`) |

**Deliberately not mapped:** `sourceBefore.account` / `targetAfter.account` (not available — §4.4), `targetAfter.runtime` (service reports `sealed:false` — §4.5). They are omitted, never zero-filled, so the evaluator blocks both.

## 7. Real-receipt verdict: blocked, 3 blockers (was 27)

| Check | Result on real mapped evidence |
|---|---|
| isolation / backup / restore / space / schema / data / files / audit / exclusions / measured | **ok** |
| security | **not ok** — `account_manifest_missing` ×2 (sourceBefore + targetAfter) |
| runtime | **not ok** — `runtime_manifest_missing` ×1 |
| verdict | **blocked**, `blockers.length === 3` |
| `diff.identical` | false (because security/runtime checks are not ok) |

Measured evidence in this run: 15 intentional rows / 3,417 bytes removed from 14 sanctioned tables; `unintendedRows=0`, `unintendedBytes=0`; `checks.data.summary.rows.missing=0`; `checks.data.summary.rows.intentional=15`; `checks.data.intentionalExclusions.rows=15`; `dataLoss.rows=15`, `dataLoss.intentionalRows=15`, `dataLoss.unintendedRows=0`. `checks.exclusions` is no longer vacuous: real default-secret path entries are claimed under `tokens` (4 paths), backup covers them, restored has none. Space was observed sufficient; all 7 steps are recorded ok.

**Why these 3 remain:** the product has no account consent/revocation epoch model and no sealed runtime manifest; inventing them would be fabrication. A pass would need product evidence (or an explicitly accepted alternative contract) — not evaluator relaxation. This blocked verdict is an evidence-contract signal, not a failed restore or corrupt archive. R02/C4 qualification is **not** claimed.

## 8. Negative controls in the new test

| Control | Observed |
|---|---|
| Tamper a restored row sha256 | `blocked`; `data_row_hash_mismatch` |
| Tamper a step outcome (`verify_restored: failed`) | `blocked`; `restore_step_failed` |
| Delete `sourceBefore.excludedData` + `backup.excludedData` | `blocked`; `data_row_missing` ×15 back (plus `row_exclusion_manifest_missing`) |
| Put a row in a sanctioned excluded table (`sessions`) | `blocked`; `row_exclusion_content_restored` |
| Make loss breakdown not add up (`unintendedRows=1`) | `blocked`; `data_loss_invalid` |
| Omit the breakdown with exclusions present | `blocked`; `data_loss_intentional_unknown` |
| Change receipt `dataLoss.rows` on disk | `verifyRestoreAuditChain` throws `ERR_RESTORE_AUDIT_TAMPERED` |
| Flip a report byte on disk | `ERR_RESTORE_AUDIT_TAMPERED`; originals verify again after restore |
| Unknown: delete steps + space + recovery/data-loss receipts | `blocked`; `restore_steps_missing` 1, `restore_step_missing` 7, `space_unknown` 1, `recovery_time_unknown` 1, `data_loss_unknown` 1; statuses `unknown` |
| `backup.outcome='unverified'` + missing schema manifest | `blocked`; `backup_unverified`, `schema_manifest_missing` |
| **Early/pending**: real restore with `migrateOnRestore:false` | `blocked`, 5 blockers: `restore_incomplete` 1, `restore_step_skipped` 1, `account_manifest_missing` 2, `runtime_manifest_missing` 1; `restore.outcome='restored_schema_pending'`, `allRequiredStepsOk=false` |

No tamper or unknown path was turned into a pass.

## 9. Verification (this worktree)

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v10-r02-restore-evidence-contract.test.js` | **1 test, 1 pass, 0 fail**; diagnostic: blocked (3 blockers: `account_manifest_missing:2`, `runtime_manifest_missing:1`); intentional 15 rows / 3,417 bytes; unintended 0 / 0 |
| `node --test apps/local-runtime/test/v10-r02-isolated-restore.test.js` | 4 pass / 0 fail |
| `node --test apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js` (default, opt-in unset) | 1 skipped / 0 fail |
| `SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1` re-run of the W367 drill (evidence written to a temp path, removed) | 1 test pass; still blocked 27 from its old mapping (expected) |
| `node --test packages/shall-product/test/restoreDrill.test.js` | **42 pass / 0 fail** (existing evaluator suite unchanged) |
| `node --test apps/local-runtime/test/*.test.js` | **tests 1683 · pass 1626 · fail 0 · skipped 57 · cancelled 0**, exit 0 (~107 s) |
| `npm test` (all workspaces) | exit 1: local-runtime tests 1683 · pass 1625 · fail 1 · skipped 57. The single failure was `v64-owner-migration.test.js` (`fetch failed` / `ECONNRESET` after 15.6 s, a known transient); the same file re-run alone = **14 pass / 0 fail** (8.7 s). Other 25 workspaces: 26 pass / 0 fail. |
| `node scripts/secret-scan.mjs` | **passed: 1638 tracked text files, 0 findings** (current tree only) |
| `git diff --check` | clean |

Unrelated `reports/evidence/v64-app-bundle-updater-2026-12-22.json` churn produced by suite runs was reverted and is not staged.

## 10. Limits / not claimed

- Synthetic temp-only: temp SQLite DB through all 67 migrations, temp dataDir, synthetic rows/files/modes/security epochs. No owner runtime, Kiorly data, real account, network or real secret.
- The service is still additive and **not runtime-wired**; the adapter is direct-import only. No HTTP/UI/packaged app/host restart evidence.
- `restoreDrill` is an evidence evaluator and cannot authenticate receipts or prove isolation was honoured; the adapter trusts caller-supplied actual manifests and the real `verifyRestoreAuditChain` result must be checked separately (test does).
- W367's old drill is intentionally left on its old mapping (27 blockers); the new adapter/fields are exercised only by the new test.
- Account consent/revocation epoch evidence and a sealed runtime manifest remain **unavailable product proof**; the service records typed nulls/`sealed:false` and `runtimeSnapshot`, not invented proof. Both evaluator blockers remain.
- `audit` entries remain harness-computed digests of actual `audit_events` rows (the store has no hash chain); this is not a product-maintained append-only chain. The real restore-audit receipt chain is verified/tamper-checked separately.
- Sanctioned row exclusions depend on the plan explicitly naming the categories and on the manifest lists naming tables; the evaluator is an evidence checker (it cannot independently know a product's exclusion policy). Unknown/missing lists or rows outside them still block.
- The statfs space observation is a single point-in-time check (`bavail*bsize`); it is not a quota reservation and disk can change after it. The refusal for insufficient space throws before target creation.
- The new `npm test` full-suite run had one unrelated transient failure (details §9); local-runtime full suite passed 0 failures in the same worktree/run, and the failing file passed alone.

## 11. Lead integration checklist

1. Review `restoreDrill.js` additive contract (row exclusions + loss breakdown) and the adapter mapping; re-run `packages/shall-product/test/restoreDrill.test.js` and the new drill on the integrated candidate.
2. Keep the new report fields and adapter; W367-G6 is fixed and its stale schema assertions are updated.
3. Do **not** record a restoreDrill pass / R02 qualification yet: 3 honest blockers remain (account ×2, runtime ×1). Either add real product evidence (account consent/revocation epochs + sealed runtime manifest) or obtain an explicit acceptance of an alternative contract — do not zero-fill or drop checks.
4. Re-run full suites + secret scan after integration; the only full-suite failure here was the known `v64-owner-migration` ECONNRESET transient (passes alone).
