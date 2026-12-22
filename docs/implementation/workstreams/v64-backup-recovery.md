# V6.4 Backup & Recovery — migration 0064, emergency runtime tables, excluded stores

**Worker:** `w106-backup-recovery` · **Branch:** `swarm/v64-backup-recovery` · **Base:** `816cf38`
**Worktree:** `.worktrees/worker-106-backup-recovery`
**Timeline:** tree `tree-4f4d64d567ae884a` · task `v64-backup-recovery`
**Date:** 2026-12-22 (Asia/Dubai)
**Status:** **VERIFIED_TEST (synthetic mkdtemp profile only)** — not merged, not a live/off-device restore.

## Scope (only these files changed)

- `scripts/verify-backup-roundtrip.mjs` — additive fixture: creates the runtime emergency schema, seeds
  its four tables, and reads them back in the critical-state comparison.
- `apps/local-runtime/test/v64-backup-recovery.test.js` — new focused test + evidence writer.
- `reports/evidence/v64-backup-recovery-2026-12-22.json` — committed evidence (36/36 checks).
- `docs/implementation/workstreams/v64-backup-recovery.md` — this handoff.

No change to `packages/shall-backup/src/index.js`, `scripts/backup.mjs`, `app.js`, `v3-client.js`, any
migration, package.json or the owner DB. No live owner profile was opened; all state was under
`mkdtemp(os.tmpdir())` and removed in `finally`.

## Verdict

A fresh synthetic profile migrated through **all 64 migrations**, seeded with **169 non-empty tables /
264 rows**, backed up, verified, restored and compared table-by-table passed **36/36 checks**:

| Result | Value |
|---|---|
| Migrations in manifest and restored DB | **64** (`0001` … `0064_v64_resource_shares`) |
| Tables (manifest = source = restored) | **169** (165 migration tables + 4 emergency runtime tables) |
| Rows compared (row count + all-column content SHA-256) | **264**, all 169 tables match |
| `PRAGMA integrity_check` / `PRAGMA foreign_key_check` | `ok` / **0** violations |
| Restored DB SHA-256 = backup `dbSha256` | `a987e67aee728f75a56c00aecd91728416482a85fd6b3ef1755d561001e8133b` |
| Archive | `bkp_…shallbak`, 3,227,880 bytes, AES-256-GCM |
| Encrypted attachment files | 1 (`at_syn_1_synthetic-note.txt`), restored |
| Manifest | 8 keys: `app, counts, createdAt, format, foundation, runtimes, schema, version`; **no row values or canaries** |
| Pre-V6.4 backup (61 migrations) | verifies, restores at 61 (`ok`), then migrates 0062/0063/0064 → 64 with the tenant preserved |
| Negative probes | wrong passphrase, ciphertext bit-flip, header corruption, truncation, inner payload-hash mismatch, validly re-encrypted corrupted SQLite DB and manifest migration-count mismatch all rejected without publishing a DB |

Evidence file: `reports/evidence/v64-backup-recovery-2026-12-22.json`
(`generatedAt 2026-12-22T01:06:51.206Z`, `verdict: verified`, `checksPassed: 36`, `checksTotal: 36`).

## What was added to the shared full-state roundtrip

`seedFullApplicationState()` now calls `ensureEmergencySchema(db)` (imported from
`packages/shall-product/src/emergencyControl.js`) after seeding the migration tables, then inserts
representative rows so the existing "every table non-empty" invariant covers the runtime schema:

- `emergency_stops` — 1 (`pause_workspace`, scope `workspace:w_syn`, status `resumed`)
- `emergency_freeze_scopes` — 1 (`workspace:w_syn`)
- `emergency_stop_targets` — 1 (`prompt_run:pr_syn_1`, effect `cancelled`)
- `emergency_stop_events` — 2 (`requested`, `resumed`)

The stop is `resumed` on purpose: its dispatch-freeze triggers must not block the restored app's boot.
`readCriticalState()` now also returns these four row sets (guarded by `sqlite_master` so it still works
on a pre-V6.4 or never-booted DB). The full-state evidence's stale hard-coded "58 tables" defect title
now uses the observed table count.

Verification after this change: `node --test packages/shall-backup/test/app-state-roundtrip.test.js`
→ **11/11 sub-tests pass**, and the seed invariant now covers **169 non-empty tables**.
`node --test packages/shall-backup/test/*.test.js` → **34/34 pass**.

## Coverage matrix

| Area | Where it lives | Backed up by `shall-backup`? | Verified here |
|---|---|---|---|
| All 64 migrations / schema_migrations | main DB | **Yes** | Manifest list = source list = restored list; count 64; restore validates manifest count |
| `shall_resource_shares` + `shall_resource_share_audit` (0064) | main DB | **Yes** | 1 + 1 rows; digest (rows/columns/content hash) match |
| V6.4 identity tables (0062) and V65 goals tables (0063) | main DB | **Yes** (already in shared fixture) | Included in all-table digest comparison |
| `emergency_stops`, `emergency_freeze_scopes`, `emergency_stop_targets`, `emergency_stop_events` | main DB, created lazily by `ensureEmergencySchema()` — **not a migration** | **Yes, if present before the backup** | 1/1/1/2 rows; digest match; specific reason/summary/share fields read back |
| `<dataDir>/attachments/**` | files | **Yes**, encrypted in the payload with per-file SHA-256 | 1 file; metadata + bytes restored |
| `<dataDir>/repair-audit.sqlite` (`repair_audit` + `repair_ledger`) | separate SQLite DB | **NO** | Present in source with synthetic rows; absent from payload files, manifest, and restored dir |
| `<dataDir>/plugin-connections.json` | separate 0600 JSON metadata store | **NO** | Present in source with synthetic metadata; absent from payload files, manifest, and restored dir |
| OS keychain / vault credentials | external to profile | **NO (intentional)** | Out of scope |

## Gaps (reported, not fixed in this workstream)

1. **`repair-audit.sqlite` is not backed up (medium).** `shall-backup` snapshots only the main `dbPath`
   plus regular files under `<dataDir>/attachments`. The repair audit/ledger DB is a sibling of the owner
   DB, so after restore the append-only repair audit trail and idempotency ledger are gone. This confirms
   the open question in `docs/implementation/workstreams/v64-repair-api.md` (Integration note 5).
   Suggested follow-up: an explicit auxiliary-store allow-list in `shall-backup` (with per-file hash in
   the encrypted payload and a named `stores`/`files` section in the manifest), or fold the repair audit
   tables into the main DB via a migration.
2. **`plugin-connections.json` is not backed up (medium).** It is connection *metadata* (not secrets) in
   the profile data dir, outside `attachments/`. After restore, connected-account metadata and the
   pending-attempt index disappear and a Keychain item can be orphaned. Suggested fix: include it in the
   same explicit auxiliary-store allow-list (hash + restored mode 0600). Credentials remain in the OS
   vault and should stay out.
3. **Emergency schema is not migration-versioned (low).** `ensureEmergencySchema()` creates the four
   tables/triggers at boot. A backup of a profile that never booted (or never called it) lacks them; the
   64-row `schema_migrations` count and manifest don't describe this runtime DDL. Backups after any
   boot do include them (proved). Consider promoting them to a migration or recording runtime schema
   versions in the manifest.
4. **`BACKUP-DEF-04` remains (low).** The manifest lists all 169 table names and 64 migration names but
   `counts` still has only the hard-coded 9 tables, and there is no per-file manifest in the plaintext
   manifest (attachment hashes are checked inside the encrypted payload).
5. **Other lazily-created main-DB tables are not exercised by the shared fixture** (e.g.
   `cloud_connections`, `reality_receipts`). If they exist they are inside the main DB snapshot and
   therefore backed up, but this run does not assert their rows.
6. **Pre-V6.4 compatibility is synthetic.** A DB at migrations 0001–0061 was built with the current
   migration runner (not an actual historical `.shallbak`); it verifies/restores and upgrades forward
   cleanly. Current `shall-backup` code was unchanged, so the archive format is unaffected.

## Negative probes covered by the new test

- wrong passphrase (verify + restore; target dir not created)
- ciphertext bit-flip, archive-header corruption, truncation (`verifyBackup` rejects)
- valid-GCM payload whose `dbBase64` was changed without updating `dbSha256` → `backup payload hash mismatch`
- valid-GCM **and recomputed `dbSha256`** but corrupted SQLite header → `verifyBackup` returns ok;
  `restoreBackup` rejects via the DB open/`integrity_check`, leaves no published DB and no `.restore-*.tmp`
- valid-GCM DB + manifest migration count reduced to 63 → `verifyBackup` returns ok; `restoreBackup`
  rejects `restored database migration count 64 does not match backup manifest 63`, no DB published

## Reproduce

```bash
cd .worktrees/worker-106-backup-recovery

# focused test (default: no repo writes)
node --test apps/local-runtime/test/v64-backup-recovery.test.js

# regenerate committed evidence
SHALL_V64_BACKUP_RECOVERY_EVIDENCE=1 \
  node --test apps/local-runtime/test/v64-backup-recovery.test.js

# shared full-state roundtrip + backup package suite
node --test packages/shall-backup/test/app-state-roundtrip.test.js
node --test packages/shall-backup/test/*.test.js
```

The focused test accepts `SHALL_V64_BACKUP_RECOVERY_EVIDENCE=<absolute path>` to write elsewhere;
without the env var it writes nothing. It never reads or writes a live profile.

## Integration notes

- Only additive script/test/doc/evidence changes; no library semantics to merge.
- The pre-existing `reports/evidence/backup-restore-full-state-2026-12-21.json` is a 13-migration report
  and is intentionally untouched (outside this worker's file scope). The main runner can be re-run by
  the integrator to refresh it; after this change its fixture has 169 tables and includes emergency rows.
- Branch not merged/pushed; integrator owns merge order.
