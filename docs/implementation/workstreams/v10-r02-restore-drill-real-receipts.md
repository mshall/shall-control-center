# V10 R02 / C4 — restoreDrill evaluation against real isolated-restore receipts

**Status:** `VALIDATION_ONLY` · `VERIFIED_TEST` — opt-in synthetic temp drill **1/1 test, 9/9 internal gates PASS**. The real `isolatedRestoreService` create → verify → isolated restore succeeds and its own receipts/tamper controls pass; the merged pure `restoreDrill` evaluator returns **blocked, 27 blockers** for the honest receipt-only mapping (4 evidence-shape gaps). A low-severity report-shape defect was also observed (`recovery-report.json` has no readable report-schema id). **No source edits, not runtime-wired, not a release qualification.**
**Branch:** `swarm/v10-r02-restore-drill-real-receipts` · **Base:** `bc526c8` · **Worktree:** `.worktrees/worker-367-restore-drill-eval`
**Task:** `SW-367/R02` · **Timeline:** `tree-5b69afa374319480`
**As of:** 2026-12-23 (Asia/Dubai) · Node v24.15.0
**Inputs:** `apps/local-runtime/src/isolatedRestoreService.js` (w358), `packages/shall-product/src/restoreDrill.js` (w314), `docs/implementation/workstreams/v10-r02-isolated-restore.md`, `docs/implementation/workstreams/v10-r02-restore-drill.md`, `docs/implementation/workstreams/v10-r02-backup-restore-runtime.md` (w350 findings F01–F12).

## 1. Scope files (all NEW; no existing file touched)

| File | Change |
|---|---|
| `apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js` | NEW — opt-in temp drill: real isolated full-DB backup/verify/restore, on-disk restore-audit receipts/recovery report, honest restoreDrill plan/evaluation, tamper + negative controls, independent 66→67 migration and honest-pending fixture |
| `docs/implementation/workstreams/v10-r02-restore-drill-real-receipts.md` | NEW — this handoff |
| `reports/evidence/v10-r02-restore-drill-real-receipts-2026-12-23.json` | NEW — the single recorded run (all timings, receipts, mapping, blockers, negative controls) |

No source, existing test, fixture, manifest, route, migration or dependency was changed. The drill imports the additive service and evaluator directly.

## 2. Reproduce

```bash
# opt-in recorded run (~1-25 s on a loaded host):
SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1 node --test --test-reporter=spec \
  apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js
# -> tests 1 · pass 1 · fail 0 · skipped 0

# default (shipped) behaviour, no env set:
node --test apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js
# -> tests 1 · pass 0 · fail 0 · skipped 1 (opt-in gate)
```

`SHALL_V10_R02_RESTORE_DRILL_RECEIPTS_EVIDENCE` can override the evidence path. The test writes its evidence in `finally`, including on failure.

Run after commit from this worktree: full local-runtime suite, repo-wide `npm test`, `node scripts/secret-scan.mjs` (results in §8).

## 3. What actually ran (synthetic temp state only)

- Temp SQLite DB through all **67** real `shall-store` migrations: **168 data tables, 28 rows, 5,450 JSON bytes** (schema_migrations tracked separately). Synthetic rows include 2 audit events, a device, projects/settings, and rows in all 14 explicitly excluded tables.
- Temp `dataDir` with **8 allow-listed profile files** (distinct modes 0640/0600/0644/0604, DB mode 0640), **4 secret-named paths** (`.env`, `credentials.json`, `attachments/.env`, `attachments/credentials.json`), a further unlisted `secrets/private.txt` and a symlink to an outside file.
- Security epochs `{access:3, device:4, publication:5}` supplied to create and `currentSecurity` at restore; a stale access epoch is refused in the negative controls.
- Real `createFullDatabaseBackup` → `verifyFullDatabaseBackup` → `preflightIsolatedRestoreTarget` → `restoreFullDatabaseBackup` into a brand-new sibling `live-data-isolated-restore` target; actual `restore-audit/receipts.jsonl` + `restore-audit/recovery-report.json` read from disk; `verifyRestoreAuditChain` re-verified.
- Honest `createRestoreDrillPlan` / `evaluateRestoreRehearsal` from actual DB rows + actual file stat/hashes and the report/receipt fields. **Wholly new evidence was never synthesized**; omitted evaluator fields stay omitted and the evaluator blocks (see §5).
- Negative controls: wrong passphrase, tampered archive, non-isolated in-tree target, symlink-alias into live, existing live target, missing confirm, stale security epoch; receipt/report/chain-link tamper; corrupted evaluator receipts.
- A separate fresh fixture at migration 66 → real restore applies `0067_v66_schedules` to 67; a second restore with `migrateOnRestore:false` records honest pending.

## 4. Service result — restore succeeds and proves what it emits

Recorded run (see evidence JSON for exact hashes/timings):

| Area | Observed |
|---|---|
| Backup | archive **3,381,054 bytes**, backupId `full_1797998400000_826f33b2-fbd8-4ed5-bde1-8de39c52b3b2`, archive sha256 `66803039165d1743777d2bd257bb77556eb11a72b63c38c92607a91c31cb82f7`; schema 67; security epochs match; 4 excluded secret paths; 14 excluded tables recorded |
| Verify | `ok:true`, same backupId/sha, schema 67, 8 profile files, 4 excluded paths |
| Restore | brand-new isolated target, `ok:true`, `complete:true`, `outcome:'restored_and_schema_verified'`, target `createdNew:true`, `isolated:true` |
| Data loss (measured) | source 28 rows / 5,450 B → restored 13 rows / 2,033 B; **intentional 15 rows / 3,417 B; unintended 0 rows / 0 B**; `commonTablesDigestMatched:true`; unintendedLoss `{rows:0,bytes:0,tablesMissing:[],digestMismatch:[]}`; every kept table byte-identical independently |
| Excluded table rows | all **14** `EXCLUDED_TABLE_ROWS` exist, all 14 empty in restored DB; 15 rows / 3,417 B counted per table; total equals `intentionalRows/Bytes` and `source.rowCount - restored.rowCount` |
| Profile files | 8 restored / 232 B; sha256, byte count, mode and stat owner/group preserved against actual source; 4 excluded secret paths absent; symlink refused (skipped); unlisted path absent; secret markers absent from restored tree/archive |
| Migrations (main) | `status:'up_to_date'`, `migrationsBefore/After:67`, `applied:[]`, schema verified; independent restored DB `schema_migrations` count 67, `integrity_check ok`, 0 FK violations |
| Migrations (66→67) | `status:'migrated'`, `applied:['0067_v66_schedules']`, before 66 → after 67; added tables `schedule_events`, `schedule_occurrences`, `schedule_runs`, `schedules`; unintended loss 0; restored schema_migrations 67; excluded tables still empty; chain verifies |
| Honest pending | `complete:false`, `outcome:'restored_schema_pending'`, `schema:{status:'pending',verified:false,pending:true,migrationsAfter:66}`, `schedules` absent, `schema_migrations` 66, audit chain verifies, unintended loss 0 |
| Restore-audit chain | 2 receipts: epoch 1 `backup-verified` (`previousHash:null`) → epoch 2 `isolated-restore` (`previousHash` = receipt 1 hash). `verifyRestoreAuditChain` `ok:true count:2 tipEpoch:2`; tip hash `e45f4734944b1c49dfb30b36c541e3a9cca002f8f4ff47ac77dd23e0da4158cf`; receipt 2 binds the report's sha256 `2ba069f4f5248de64474e8bfd1054fbe8be6bbc4ffb42967c534d2b50139bfaa` |
| Timings (one sample) | service recovery **1,627 ms** (`performance.now` monotonic, `startedAt 2026-12-23T05:00:00.000Z` → `finishedAt …01.627Z`, equals finished−started); harness create **2,703.952 ms**, verify **298.614 ms**, restore call **1,689.072 ms** (harness window covers the service window). Single loaded-host sample, not a guarantee |

### Tamper detection (real service receipts)

| Tamper | Result |
|---|---|
| Change receipt 2 `dataLoss.rows` by +1 | `verifyRestoreAuditChain` throws `ERR_RESTORE_AUDIT_TAMPERED` (receipt content hash mismatch) |
| Flip 1 byte of `recovery-report.json` | throws `ERR_RESTORE_AUDIT_TAMPERED` (receipt-bound artifact sha/size mismatch) |
| Break the `previousHash` link to receipt 1 and recompute that receipt's own `receiptHash` | still throws `ERR_RESTORE_AUDIT_TAMPERED` (epoch/previous-hash link check) |

Originals are restored after each check and verify `ok:true` again. Also tested: a rehashed receipt with a forged link fails.

## 5. Honest restoreDrill mapping and verdict: **BLOCKED (27 blockers)**

Mapping rule: use the actual restore report/receipts and actual source/restored state; map only semantic equivalents; **omit evaluator inputs the service does not emit** instead of back-filling them from outcome or code reading.

| restoreDrill input | Mapping from actual evidence | Check result |
|---|---|---|
| plan/source/target | harness profile ids bind the actual canonical `dataDir` and preflight-returned target path; isolated target is outside/not containing source | plan created, digest sealed |
| isolation/backup | sourceBefore built from actual pre-restore DB/files; sourceAfter re-read after restore and identical digest; targetBefore = absent/empty isolated target; targetAfter = actual restored DB/files; backup outcome `ok`, id + archive sha match | **ok** |
| schema | actual `schema_migrations` rows: 67 names, source == restored == plan expected chain | **ok** |
| data | actual all-table/all-row manifest (id column or deterministic sorted-row key; sha256 + byte length of actual row JSON); source includes 15 rows in 14 policy-excluded tables, restored has those tables empty | **fail — 15 `data_row_missing`** |
| files | actual 8 allow-listed profile files; sha256/bytes/mode and actual `stat.uid/gid` owner/group; source vs restored | **ok** |
| audit | harness structural digest: sha256 of each actual `audit_events` row, sequence by `(ts,id)`, `prevHash` omitted (store has none). **Not a product chain** | **ok — structural only** |
| restore steps | **omitted** — report/receipts have no ordered per-step outcome list | **fail — `restore_steps_missing` ×1 + `restore_step_missing` ×7** |
| restore space | **omitted** — no available-space observation is emitted (w350 F10 still true) | **fail — `space_unknown` ×1** |
| account/security | **omitted** — service has only shall-backup epochs `{access,device,publication}`; no `accountId`, `consentEpoch`, `revocationEpoch` | **fail — `account_manifest_missing` ×2** |
| runtime | **omitted** — no sealed runtime collection manifest; DB `devices` rows are ordinary restored data (w350 F05 not addressed) | **fail — `runtime_manifest_missing` ×1** |
| exclusions | plan `requiredExclusionCategories: []`, empty four-category arrays; service path-level denylist exclusions were asserted separately (`verified.manifest.excluded`, restored absence) — not claimed in the evaluator's categories | **ok — vacuous for evaluator categories** |
| measured | recovery from report `recoveryTime.startedAt/finishedAt` → measured 1,627 ms; dataLoss total from report `{rows:15,bytes:3417}` (intentional + unintended; unintended 0 separately proven) | **ok** |

**Verdict: `blocked`, `ok:false`, 27 blockers:**

| Blocker | Count |
|---|---:|
| `restoreDrill/data_row_missing` (the 15 intentional policy-excluded rows) | 15 |
| `restoreDrill/restore_step_missing` (all 7 required steps) | 7 |
| `restoreDrill/account_manifest_missing` (sourceBefore + targetAfter) | 2 |
| `restoreDrill/restore_steps_missing` | 1 |
| `restoreDrill/runtime_manifest_missing` | 1 |
| `restoreDrill/space_unknown` | 1 |
| **Total** | **27** |

Checks: `isolation/backup/schema/files/audit/exclusions/measured` ok; `data/restore/space/security/runtime` not ok. `diff.identical:false`.
Even if step outcomes and disk space were derived from code/outcome (not accepted here), **18 blockers remain** (15 excluded rows + 2 account + 1 runtime): passing would need the service to emit evaluator-shaped ordered steps, space evidence, account consent/revocation epoch evidence, a sealed runtime manifest, and a data-row-exclusion model or adapter that the evaluator can verify.

**This blocked verdict is a contract/evidence-shape result, not a failed restore and not a claim the archive or restored bytes are corrupt.** The real service restored the full DB correctly in this drill.

### Negative evaluator receipt controls (on the same honest input)

| Corrupted receipt | Observed |
|---|---|
| `receipts.recovery.finishedAt` set 1 ms before `startedAt` | `blocked`; `measured.ok:false`; `restoreDrill/recovery_time_invalid` added; `recoveryTime.status:'unknown'` (+ `recovery_time_unknown`; +2 blockers) |
| `receipts.dataLoss` rows/bytes set to 0 | `blocked`; `measured.ok:false`; `restoreDrill/data_loss_understated` added; `dataLoss.status:'measured'` rows 0 (+1 blocker) |

## 6. Service refusals — all leave zero target and live dataDir unchanged

| Case | Code |
|---|---|
| `verifyFullDatabaseBackup` wrong passphrase | `ERR_BACKUP_AUTH_FAILED` |
| `restoreFullDatabaseBackup` wrong passphrase (target absent) | `ERR_BACKUP_AUTH_FAILED` |
| verify tampered archive copy | `ERR_BACKUP_AUTH_FAILED` |
| restore tampered archive (target absent) | `ERR_BACKUP_AUTH_FAILED` |
| target inside live dataDir | `ERR_RESTORE_TARGET_NOT_ISOLATED` |
| target via symlinked parent alias into live | `ERR_RESTORE_TARGET_NOT_ISOLATED` |
| existing live target dir | `ERR_RESTORE_TARGET_EXISTS` |
| missing `confirm:true` | `ERR_RESTORE_CONFIRM_REQUIRED` |
| stale `currentSecurity.access` epoch | `ERR_RESTORE_SECURITY_EPOCH_STALE` |

After all refusals: target paths absent; live `dataDir` tree fingerprint byte/mode identical; original archive bytes unchanged; outDir still has only the original encrypted archive; restore-audit chain still verifies.

## 7. Findings (test-only; no fix attempted)

| ID | Severity | Finding | Evidence |
|---|---|---|---|
| W367-G1 | gap | Recovery report/receipts emit no restoreDrill ordered step records and no available-space observation | `evaluation.blockerCounts.restore_step_missing=7`, `restore_steps_missing=1`, `space_unknown=1` |
| W367-G2 | gap | No `accountId`/`consentEpoch`/`revocationEpoch` evidence and no sealed runtime manifest; only shall-backup security epochs are recorded | `account_manifest_missing=2`, `runtime_manifest_missing=1`; w350 F04/F05 not addressed by the additive path |
| W367-G3 | gap | Intentional policy row removal (14 account/session/share tables, 15 rows / 3,417 B) has no sanctioned representation in restoreDrill; source-vs-restored manifests yield 15 `data_row_missing` despite unintended loss 0 | `evaluation.blockerCounts.data_row_missing=15`, `restore.dataLoss.unintendedRows=0` |
| W367-G4 | gap | Exclusion and audit models differ: service uses path-level secret denylist; app `audit_events` has no hash chain. Evaluator exclusions are vacuous (required categories not claimed); evaluator audit ok is a harness structural digest, while the real restore-audit receipt chain is verified separately | `mapping`, `restoreAudit`, `evaluation.auditCheck` |
| W367-G6 | low (observed report-shape defect) | **`recovery-report.json` has no report-schema id**: `reportBase` sets `schema: ISOLATED_RESTORE_REPORT_SCHEMA` then later overwrites the same key with `schema` evidence (service lines 1345 and 1373). On disk `report.schema` is an object; `report.version` is 1 and receipt `schema` is present | evidence `restore.reportShape` (`reportSchemaMarkerPresent:false`, deep-equals schema evidence true) |
| W367-G5 | limit | Blocked evaluator verdict is not a failed restore/corrupt archive | §4 service restore + independent checks pass |

Not claimed: the source row digests, file ownership, or audit comparisons are authentic product proof. They are computed by the harness from actual rows/`stat`; the evaluator is an evidence checker, not an authenticator (see the restoreDrill doc's limits). The `audit` ok reported by the evaluator must not be read as a product-maintained hash chain; only the separate restore-audit receipts are a real chain.

## 8. Verification (this worktree, after the three files)

| Command | Result |
|---|---|
| opt-in focus `SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1 node --test --test-reporter=spec apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js` | **1 test, 1 pass, 0 fail, 9/9 internal gates**; restoreDrill verdict blocked 27 blockers |
| default focus `node --test apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js` | **1 skipped, 0 fail** (opt-in gate) |
| `node --test packages/shall-product/test/restoreDrill.test.js` | 42 pass / 0 fail (existing evaluator unit suite still green) |
| `node --test apps/local-runtime/test/*.test.js` | **tests 1620 · pass 1556 · fail 7 · skipped 57 · cancelled 0** (~314 s), exit 1. All 7 failures are outside this slice: 4 in `v7-boundary-independent-validation.test.js` (persistent; re-run alone = 16 pass / 4 fail), 2 in `v10-r03-synthetic-portfolio-rehearsal.test.js` (remaining same-prefix temp entry=1; re-run alone = 20/20 pass), 1 in `v63-runtime-profile.test.js` (duplicate-start process; re-run alone = 3/3 pass). |
| `npm test` (all workspaces) | **26 workspaces · tests 3642 · pass 3578 · fail 5 · skipped 59 · cancelled 0**, exit 1. local-runtime: tests 1620 · pass 1558 · fail 5 · skipped 57. Failures: the same 4 persistent `v7-boundary-independent-validation.test.js` (stale SW-353 expectations: payload now includes `scope`; model-install and knowledge writes now get `policy_denied` 403 where the old finding expected allow; non-owner gap) + 1 `v64-owner-migration.test.js` `fetch failed`/ECONNRESET (17.1 s, transient). |
| `node scripts/secret-scan.mjs` | passed: **1625 tracked text files, 0 findings** (current tree only) |
| `git diff --cached --check` / scoped `git show --stat` | clean; only the three NEW files, 3,025 insertions. Unrelated `v64-app-bundle-updater-2026-12-22.json` churn from the suite runs was reverted, not staged. |

Suite context: this worktree has **no tracked source edits** (only the three new files are added); the 4 `v7-boundary-independent-validation.test.js` failures reproduce with that file run alone and concern SW-353 expectations after later merged policy-scope fixes — not diagnosed or fixed in this validation slice. The `v10-r03`/`v63`/`v64-owner-migration` failures passed on isolated re-run and look like concurrent-suite/temp-prefix/transport flakiness (other workers were running suites on the same host). They are reported, not hidden.

## 9. Limits / not claimed

- Synthetic temp-only: temp SQLite DB (67 migrations), temp dataDir, synthetic rows/files/modes/security epochs; no owner runtime, Kiorly data, real account, network or real secret.
- The service is additive and **not runtime-wired**: direct import only (no HTTP route, UI, browser, packaged app or host restart).
- One sample: recovery time is the service's `performance.now` monotonic measurement; timings vary (1.6 s–2.5 s service recovery across runs) and are not a performance guarantee.
- `restoreDrill` is an evidence evaluator and cannot authenticate receipts or prove the host honoured isolation; its blocked verdict is a contract signal, not an R02/C4 qualification.
- Source-profile manifest uses the service allowlist (8 files). Secret-named paths and the symlink were checked through `verified.manifest.excluded` and restored-tree absence, not through restoreDrill's four-category exclusions.
- `owner`/`group` fields are harness-observed `stat.uid/gid`; the service manifest carries path/sha256/size/mode only.
- `audit` entries are harness row digests because `audit_events` has no sequence/hash columns; this is not an append-only product chain. The real restore-audit receipt chain (2 epochs) is a different artifact and is verified/tamper-checked separately.
- The dataLoss receipt passed to restoreDrill is the service total including intentional policy exclusions; unintended rows/bytes are 0 and independently recomputed.
- The 66→67 migration fixture is separate from the evaluated 67-schema fixture; a migration-added table would otherwise appear as an extra data table to the evaluator.
- R02/C4 qualification remains pending: wiring, an accepted evidence adapter and independent acceptance are outside this test-only slice.

## 10. Lead integration checklist

1. Treat the service restore evidence as **VALIDATION_ONLY / BUILT-FIXTURE_TESTED**: restore correctness, zero unintended loss, intentional-exclusion accounting, migration and tamper detection pass in this synthetic drill.
2. Do not record a restoreDrill `pass` or R02 qualification from these receipts. Either (a) extend the service to emit evaluator-shaped ordered steps, space evidence, account consent/revocation epochs and a sealed runtime manifest plus a sanctioned row-exclusion representation, or (b) add an explicitly accepted adapter that documents those derived semantics — the current drill deliberately does not back-fill them.
3. Report W367-G6 to the service owner: `recovery-report.json` report-schema id is overwritten by the schema evidence object (service lines 1345/1373); fix source separately, not in this validation slice.
4. Re-run the opt-in drill plus the full suites and secret scan on the integrated candidate; keep the `blocked` verdict and w350's F01–F12 status until resolved/accepted.
