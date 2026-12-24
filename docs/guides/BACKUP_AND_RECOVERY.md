# Backup, Data Migration and Recovery

## Before coding (this mission)

Backups were written under `~/Library/Application Support/shall-control-center/backups/pre-maturation-2026-12-21T064500Z/`:

- `source-snapshot/` — rsync snapshot excluding `.git`, `vendor`, `node_modules`.
- `shall-control-center-consistent.sqlite` — SQLite `VACUUM INTO` snapshot; `quick_check` ok.
- `head.txt`, `refs.txt`, `recent-history.txt`, `git-status.txt`, `vendor-cezar-uncommitted.patch`.
- A full `git bundle` attempt was killed after hanging; refs/history metadata remain; remote Git history holds the baseline. Do not rely on a bundle file in this backup.

## Live data migration (executed and verified)

`node scripts/migrate-data-dir.mjs --migrate` copied legacy `data/` into `~/Library/Application Support/shall-control-center/data/`:

- SQLite `integrity_check` ok on source and target; identical table counts before migration; 56 tables.
- 33 attachment files (7,984 bytes) copied and SHA-256 verified.
- Applied migration `0011_safe_execution`; target manifest at `.../data/data-migration-manifest.json`.
- Legacy source files were not modified or deleted. Rollback: stop runtime and point the data directory at the legacy data dir — CLI runs use canonical `VANTHOR_DATA_DIR` (legacy fallback `SHALL_DATA_DIR`); a directly launched server uses `SHALL_DATA_DIR` — or restore the verified snapshot, then restart.
- Pre-0012 snapshot saved at `.../backups/pre-maturation-2026-12-21T064500Z/shall-control-center-before-0012.sqlite`.
- Idempotent workspace script then applied `0012_agent_discovery_handoff` to the target.

## Existing backup/recovery tests

The repository's AES-256-GCM backup → verify → restore suite passes within the 474-test integrated suite. `createBackup` now validates passphrases before filesystem writes, cleans plaintext snapshots in `finally`, closes DB handles, encrypts regular files under `<dataDir>/attachments`, and `restoreBackup` checks payload hash, per-file attachment hashes, integrity/foreign keys/manifest migration count before publishing. The full synthetic drill recorded 37/37 checks, 59/59 tables, 95 rows, encrypted attachments restored; see `docs/implementation/BACKUP_RESTORE_EVIDENCE.md`. It is not a live production restore or off-device disaster-recovery drill.

## Not completed

Encrypted backup of the live migrated DB, off-device restore drill, restore-in-place/rollback, self-update rollback, launchd installer and menu-bar operations remain backlog/future work. The recovery manifest still lists counts for only nine tables and no per-file manifest (headline drill verifies all tables independently).
