# Backup / Restore Evidence — full synthetic application state (2026-12-21)

**Status: `VERIFIED_TEST` (synthetic, single run after hardening).** Not a live production restore, off-device drill, or UI/browser backup workflow.

- Runner: [scripts/verify-backup-roundtrip.mjs](../../scripts/verify-backup-roundtrip.mjs)
- Test: [packages/shall-backup/test/app-state-roundtrip.test.js](../../packages/shall-backup/test/app-state-roundtrip.test.js) (11 tests)
- Generated report: [backup-restore-full-state-2026-12-21.md](../../reports/evidence/backup-restore-full-state-2026-12-21.md)
- Raw evidence: [backup-restore-full-state-2026-12-21.json](../../reports/evidence/backup-restore-full-state-2026-12-21.json)

## What ran

A fresh isolated SQLite database was migrated through **all 13 migrations** and seeded with synthetic non-empty data in **all 59 tables** (95 rows), including two projects, work items/tasks, prompt runs (conversation outputs/steps), execution contexts, settings, approvals/audit, agent integrations, DeepSeek handoffs (ready/imported), checkpoints, knowledge records and knowledge version history. One synthetic attachment file was placed in `<dataDir>/attachments/`.

Commands:

```bash
node scripts/verify-backup-roundtrip.mjs \
  --out reports/evidence/backup-restore-full-state-2026-12-21.json
node --test packages/shall-backup/test/app-state-roundtrip.test.js
```

Recorded generated report result: **verdict=verified, checks=37/37, tables=59/59, rows=95, archiveBytes=930307, restoreMs≈81, remaining defects=2**. Exact values/timings are in the generated JSON; single-run numbers are not performance guarantees.

## Verified

- `createBackup` produces an AES-256-GCM `.shallbak`; archive bytes contain no plaintext DB header/project/prompt/setting markers.
- `verifyBackup` rejects wrong passphrase, ciphertext/header tamper, truncation and payload-hash mismatch.
- Restore into an isolated temp dir is byte-identical to the archive DB, `PRAGMA integrity_check=ok`, zero FK violations, 13 migrations match.
- All 59 tables matched row count, columns and full-table content SHA-256 before boot; critical rows/settings/conversations/handoffs/checkpoints matched.
- Restored app booted in-process (`createApp`), health/readiness/projects/prompts/workforce/agent integrations/handoffs/state endpoints returned synthetic state; boot-time idempotent seed additions are recorded separately.
- Retention kept newest 3 of 5 archives; newest still verified; no leftover plaintext snapshot files.

## Hardening applied on main after the first evidence run

- `createBackup` validates the passphrase **before** creating directories/snapshots and removes the temporary plaintext snapshot in a `finally` block; source/snapshot `DatabaseSync` handles are closed. A failed short-passphrase probe now leaves no snapshot/archive (`negative.shortPassphrase.residualFiles=[]`).
- `restoreBackup` writes to a temp filename, checks `PRAGMA integrity_check`, `PRAGMA foreign_key_check` and manifest migration count, then publishes the final DB; on failure it removes the temp DB.
- Added regression tests in `packages/shall-backup/test/backup.test.js` for short-passphrase residue and failed snapshot cleanup.

## Remaining defects / limits (recorded in evidence)

1. **BACKUP-DEF-02 (medium):** archive is DB-only; attachment bytes and other non-DB files are not in the archive. Metadata restores but actual attachment bytes do not (restored HTTP route returns 410 for the fixture). Do not claim full data-directory recovery.
2. **BACKUP-DEF-04 (low):** recovery manifest `counts` covers nine hard-coded tables and no per-file manifest; the independent drill verifies all tables, but a manifest-only check would not.
3. No off-device destination, restore-in-place/rollback, key recovery, live-scheduler concurrency, browser UI, or production data was exercised.
4. No separate `conversations` table exists; conversation evidence is represented by `prompt_runs` + `execution_contexts`.
5. The runner seeds every current table non-empty; future migrations adding tables must extend `seedFullApplicationState`.
