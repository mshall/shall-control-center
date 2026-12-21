# Backup / Restore Evidence — full synthetic application state (2026-12-21)

**Status: `VERIFIED_TEST` for encrypted SQLite full-state backup → verify → isolated restore → app boot/query, on a synthetic fixture. Two material findings recorded, not fixed (source was outside this worker's scope).**

| Item | Value |
|---|---|
| Worktree / branch | `worker-13-backup-restore-verify` / `swarm/backup-restore-evidence` |
| Base commit | `f01ae33` (`f01ae33444e46459cc6af95e6d41ac59f9fd1a7c`) |
| Generated report (MD) | [backup-restore-full-state-2026-12-21.md](../../reports/evidence/backup-restore-full-state-2026-12-21.md) |
| Raw evidence (JSON) | [backup-restore-full-state-2026-12-21.json](../../reports/evidence/backup-restore-full-state-2026-12-21.json) |
| Reproducible runner | [scripts/verify-backup-roundtrip.mjs](../../scripts/verify-backup-roundtrip.mjs) |
| Automated test | [packages/shall-backup/test/app-state-roundtrip.test.js](../../packages/shall-backup/test/app-state-roundtrip.test.js) |
| Library under test (unmodified) | [packages/shall-backup/src/index.js](../../packages/shall-backup/src/index.js) |

> **Label boundary.** `VERIFIED_TEST` covers the *SQLite database + recovery manifest* round-trip on a synthetic, isolated temp fixture and in-process HTTP queries against a restored app. It is **not** `MERGED`, `DEPLOYED_TEST`, off-device, live-data, or rollback evidence. Attachment bytes are **not** in the archive (see gap below).

## What was exercised

`scripts/verify-backup-roundtrip.mjs` creates a fresh `mkdtemp` directory, generates a random 32-byte base64url passphrase **in memory only** (never written to the repo or evidence), and runs:

1. Seed a fresh DB with `openStore` + all **12 migrations** and synthetic data in **all 58 tables** (none empty), plus one real attachment file under `<dataDir>/attachments/`.
2. `createBackup({ dbPath, outDir, passphrase })` → encrypted `.shallbak` archive in a temp outDir.
3. `verifyBackup(archive, passphrase)` → manifest/schema/counts compared with source.
4. Negative probes on copies: wrong passphrase, ciphertext bit-flip, corrupt header, truncated archive, and a valid-GCM payload whose embedded `dbSha256` no longer matches `dbBase64`; wrong-passphrase and tampered restore targets; short-passphrase `createBackup`.
5. `restoreBackup(archive, passphrase, <isolated temp dir>)` → open restored DB read-only and compare against source, table-by-table: row count, column list, and SHA-256 over every row/all columns (order-independent). Also `PRAGMA integrity_check` and `PRAGMA foreign_key_check`.
6. `createApp({ dbPath: restoredDb, dataDir: restoredDataDir, autoStartScheduler: false })` from `@shall/local-runtime` and in-process `app.request()` queries for health, readiness, projects, prompt runs, workforce settings, agent integrations, handoffs, attachment fetch, state summary.
7. Retention: 5 backups with `keepLast: 3` in a separate temp outDir → 3 newest `.shallbak` remain, newest still verifies.

The synthetic state covers: tenants/users/orgs/workspaces, two projects, repositories/worktrees, sessions/invites/devices/telemetry, providers/models/scores/installations/benchmarks, agent definitions/assignments, work items (epic → child task, blocked bug, soft-deleted task, second-project story), dependencies, stage transitions with evidence, spending/approvals/audit/notifications, checkpoints (changed files + summary JSON), knowledge records, context packages, task leases/fencing/routing, workforce catalogue/settings (`active_project`, `concurrency`, `automation`, and a custom marker setting), prompt runs with multi-step `steps_json` + `output_text` + context/capacity JSON, execution contexts with `conversation_id`/`session_id`/`context_hash`, attachment metadata, agent integrations (selected+enabled, selected+disabled, unselected), project availability, and ready/imported handoffs.

There is **no separate `conversations` table** in the 12-migration schema at this base. Conversation state is represented by `prompt_runs` (`steps_json`, `output_text`, `context_json`) and `execution_contexts` (`conversation_id`, `session_id`, `context_hash`); both were seeded, restored, and compared.

## Actual results (run of 2026-12-21T03:34:34.971Z)

| Check | Observed |
|---|---|
| Runner verdict | **`verified`**, **37/37** checks passed, `failedChecks: []` |
| Tables compared | **58/58** matched: row count + column list + full-table content SHA-256; **93 rows** total; `mismatchedTables: []` |
| Migrations | 12; manifest, restored DB and `readiness` all report the same 12 versions |
| Restore byte identity | restored `shall-control-center.db` size **667,648 B**, SHA-256 `d9dcc959c3edf9cd8f3dce47798e524ea664ecddb9c3b982e9b9404ea0da4e2c`; equals the archive's `dbSha256` and `verifyBackup().dbSha256` |
| Restore integrity | `PRAGMA integrity_check` = `ok`; `PRAGMA foreign_key_check` = 0 violations |
| Archive | **892,023 B**; magic `SHALLBACKUP1`; no plaintext markers for DB header/project/prompt/setting found in archive bytes; archive SHA-256 `0728c6de6b416d762303b735396312c83f6c69898760165e70ad3ba282821c07` |
| Critical domain row sets | **16/16** matched (source DB vs raw restored DB), including prompts/conversations, settings, approvals/audit, integrations/handoffs, attachments metadata, checkpoints/knowledge/evidence |
| Negative probes | 8/8 rejected for the expected reason; wrong-passphrase and tampered restores wrote **no** DB and did not create the target dir; original archive hash unchanged after probes |
| Restored app | `createApp` instantiated (30.97 ms); `GET /api/v1/health` 200/`ok`; `/api/v1/readiness` 200/`ready:true`; `/api/v1/projects` 200, 2 projects, active `p_alpha`; `/api/v1/prompts?projectId=p_alpha` 200, 1 run, 4 steps + output + attachment metadata match; `/api/v1/workforce` 200 with restored `concurrency`/`automation`; `/api/v1/agent-integrations` 200 selection flags match; `/api/v1/handoffs?projectId=p_alpha` 200 ready+imported; `/api/v1/state/summary` 200 projects=2, workItems=4 (5 total incl. 1 soft-deleted) |
| Attachment fetch after restore | `GET /api/v1/attachments/at_syn_1/file?projectId=p_alpha` → **410** `file bytes missing on disk` (gap, see below) |
| Retention | 5 created with `keepLast: 3` → 3 remain; `listBackups` = 3; newest verifies; no `.snapshot.db` leftovers |
| Timings (single run, ms) | seed 58.85 · backup 50.824 · verify 36.148 · restore 72.87 · app boot 30.97 · retention 277.914 · total 933.185 |

`verifyBackup` manifest: 58 tables + 12 migrations; `counts` keys are only the 9 hard-coded tables — `projects 2, repositories 2, work_items 5, devices 2, models 1, knowledge_records 1, checkpoints 1, approvals 2, audit_events 1` — all match the source DB. The manifest does **not** enumerate the other 49 tables' counts or any attachment files (DEF-04).

The source DB file hash before backup (`157d3187…a936`) is not expected to equal the archive DB hash: `createBackup` uses `VACUUM INTO`, so the snapshot is a rewritten SQLite file. The restored file is byte-identical to that snapshot (`d9dcc959…4e2c`), which is what the manifest/`verifyBackup` hash commits to.

### Negative probes (observed error strings)

| Probe | Result |
|---|---|
| `verifyBackup` with wrong passphrase | rejected — `Unsupported state or unable to authenticate data` |
| Ciphertext bit-flip (last-10 byte) | rejected — `Unsupported state or unable to authenticate data` |
| Corrupt magic/header byte | rejected — `not a shall backup archive` |
| Archive truncated to 60 bytes | rejected — `Unsupported state or unable to authenticate data` |
| Valid GCM re-encryption with `dbBase64` altered, `dbSha256` not updated | rejected — `backup payload hash mismatch` |
| `restoreBackup` with wrong passphrase (fresh target) | rejected; `wroteDatabase:false`, `createdTargetDir:false` |
| `restoreBackup` with tampered archive (fresh target) | rejected; `wroteDatabase:false`, `createdTargetDir:false` |
| `createBackup` with short passphrase | rejected — `backup passphrase must be at least 12 characters …` (but leaves a plaintext snapshot; DEF-01) |

### Restored app notes

- `createApp` performs idempotent startup seeding, so boot is not read-only. It added rows in 7 tables: `agent_roles` +89, `departments` +10, `providers` +5, `routing_prefs` +22, `team_templates` +4, `workforce_settings` +7, `workload_targets` +5; no existing table content changed (`bootChangedTables: []`). The **raw** restored DB was hashed and content-compared to the source **before** boot.
- Queries used in-process Hono `app.request()` only; no browser/UI, no scheduler start, no port was opened.
- The restored custom setting `synthetic_backup_marker` = `{ token: "marker-42", note: "custom setting that must survive restore" }` and `active_project` = `{ id: "p_alpha" }` were read back from the booted app's DB; the projects API marked `p_alpha` active.

## Findings / defects (not fixed in this worker; source is out of scope)

### BACKUP-DEF-01 — HIGH — failed `createBackup` leaves a plaintext SQLite snapshot in `outDir`

On the short-passphrase refusal path, `createBackup` has already run `VACUUM INTO` and written `<id>.snapshot.db` into `outDir`; `encrypt()` then throws, and `rmSync(snapshot)` is never reached. The drill confirmed the leftover file starts with the SQLite header, opens read-only with `node:sqlite`, and contains the seeded project name `Synthetic Alpha Project`. With the default `scripts/backup.mjs` outDir (`backups/`), a failed attempt can leave a full **unencrypted** database copy on disk despite the "encrypted backup" intent. The existing `short passphrases are refused` test only asserts the throw and does not check cleanup.

- Source: [packages/shall-backup/src/index.js](../../packages/shall-backup/src/index.js) lines 69–91 — snapshot at line 75, `encrypt` at line 85, `rmSync(snapshot)` only at line 88.
- Evidence: `negative.shortPassphrase` and `defects[0]` in the JSON.
- Suggested fix: reject a short/invalid passphrase **before** taking the snapshot, and remove the snapshot in a `finally`/`catch` on every failure path.

### BACKUP-DEF-02 — MEDIUM — attachment bytes (and all non-DB files) are not in a backup archive

The encrypted payload is only `{ manifest, dbSha256, dbBase64 }`. Attachment bytes live under `<dataDir>/attachments/` and are never read by `createBackup`. In the drill, attachment **metadata** (path, size, SHA-256, `prompt_run_id`, `initiative_id`) was restored and matched, but the file itself was absent from the isolated restore dir and the restored app's download route returned **410 `file bytes missing on disk`**.

- Source: [packages/shall-backup/src/index.js](../../packages/shall-backup/src/index.js) lines 80–87; attachment storage/route: [apps/local-runtime/src/app.js](../../apps/local-runtime/src/app.js) lines 588–622.
- Evidence: `attachments` and `defects[1]` in the JSON.
- Note: [scripts/migrate-data-dir.mjs](../../scripts/migrate-data-dir.mjs) is a *different* tool that does copy and hash-verify attachments for the one-time data-dir migration; it does not change what the backup library includes. Do not claim "full data directory backup" from this evidence.

### BACKUP-DEF-03 — LOW — `createBackup` never closes the source `DatabaseSync` handle

`const src = new DatabaseSync(dbPath); src.exec('VACUUM INTO …')` has no `src.close()`. No functional failure was observed on macOS in this run; this is a code-inspection resource-leak finding.

### BACKUP-DEF-04 — LOW — recovery manifest counts cover only 9 of 58 tables; no file manifest

`buildRecoveryManifest` hard-codes counts for `projects, repositories, work_items, devices, models, knowledge_records, checkpoints, approvals, audit_events`. The drill independently verified all 58 tables, but a manifest-only check would miss corruption/loss in the other 49 tables and gives no attachment file list or hashes.

### BACKUP-DEF-05 — LOW (hardening) — restore verification is shallow

`verifyBackup` relies on AES-GCM + `dbSha256`; `restoreBackup` only counts `schema_migrations` rows and does not run `PRAGMA integrity_check`/`PRAGMA foreign_key_check` or cross-check manifest tables/migrations/counts. The drill adds those checks independently and they passed; the library itself does not enforce them.

## Verified capabilities vs gaps / not claimed

| Claim | Evidence in this drill | Label |
|---|---|---|
| Encrypted archive of the complete canonical SQLite DB (all 58 tables) | 58/58 content hashes + rows matched; restored file equals archive DB SHA-256; archive hides plaintext markers | `VERIFIED_TEST` (synthetic) |
| Wrong passphrase / tampering rejected | 8/8 negative probes rejected; no DB written on failed restore | `VERIFIED_TEST` (synthetic) |
| Restore is byte-identical and integrity-clean | SHA-256 equality; `integrity_check` ok; 0 FK violations; 12 migrations | `VERIFIED_TEST` (synthetic) |
| Restored app boots and serves the synthetic state | createApp + health/readiness/projects/prompts/workforce/agent-integrations/handoffs/state-summary all 200 with matching data | `VERIFIED_TEST` (synthetic, in-process) |
| Retention keeps newest N archives | 5 backups → 3 kept, newest verifies, no snapshots left | `VERIFIED_TEST` (synthetic) |
| Attachment bytes restored | **NOT included**; metadata restored; download returns 410 | **GAP (DEF-02)** |
| Safe failure cleanup of an invalid backup attempt | **FAILS** — plaintext snapshot left behind | **DEFECT (DEF-01, high)** |
| Off-device backup / remote retention / disaster-recovery drill | not exercised; archive stayed in same temp filesystem | NOT CLAIMED |
| Live production restore, restore-in-place, rollback | not exercised | NOT CLAIMED |
| Passphrase/key recovery or storage | random in-memory passphrase only | NOT CLAIMED |
| Backup consistency during concurrent live writes | source DB closed after WAL checkpoint before backup | NOT CLAIMED |
| UI end-to-end / scheduler behavior after restore | no browser, no scheduler started | NOT CLAIMED |

## Tests run

```bash
node scripts/verify-backup-roundtrip.mjs --out reports/evidence/backup-restore-full-state-2026-12-21.json
# exit 0 · verdict=verified checks=37/37 tables=58/58 rows=93 archiveBytes=892023 defects=5

node --test packages/shall-backup/test/app-state-roundtrip.test.js
# pass 11 · fail 0 · exit 0

node --test packages/shall-backup/test/*.test.js
# pass 32 · fail 0 · exit 0 (21 pre-existing + 11 new subtests)
```

## Files added (only)

- `packages/shall-backup/test/app-state-roundtrip.test.js` — new test (asserts the evidence).
- `scripts/verify-backup-roundtrip.mjs` — self-contained drill + evidence JSON/MD writer; exports seed/digest/critical-state helpers used by the test.
- `docs/implementation/BACKUP_RESTORE_EVIDENCE.md` — this document.
- `reports/evidence/backup-restore-full-state-2026-12-21.json` — raw evidence (per-table hashes, critical values, probe results, defects, timings, sizes).
- `reports/evidence/backup-restore-full-state-2026-12-21.md` — generated human-readable report.

No source files or existing tests were modified. The drill never touches `data/`, the real application data dir, the network, or another worktree.

## Reproduce

```bash
node scripts/verify-backup-roundtrip.mjs --out reports/evidence/backup-restore-full-state-2026-12-21.json
node --test packages/shall-backup/test/app-state-roundtrip.test.js
node --test packages/shall-backup/test/*.test.js
```

The runner refuses `--out` paths outside the repository, generates a new random passphrase per run, writes only inside a `mkdtemp` temp dir plus the chosen evidence path, and removes all temp state before exit (unless `--keep-temp`). Re-running changes timestamps/timings and random backup ids; stable facts (table/row/migration counts, archive DB hash for the fixed fixture, 37 checks) should remain unless the schema or library changes.
