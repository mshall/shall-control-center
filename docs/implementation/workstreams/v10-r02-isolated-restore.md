# V10 R02 / C4 — SAFE isolated full-database restore service

**Status:** `BUILT` · `FIXTURE_TESTED` (synthetic temp dirs only) — additive library API, **not runtime-wired**. No HTTP route, no `app.js`/`v3-client`/migration edit, no live dataDir, owner DB or real secret touched.
**Branch:** `swarm/v10-r02-isolated-full-db-restore` · **Base:** `8a0a2f1` · **Worktree:** `.worktrees/worker-358-isolated-restore`
**Task:** `SW-358/R02/C4` · **As of:** 2026-12-23 (Asia/Dubai), Node v24.15.0
**Input evidence:** `v10-r02-backup-restore-runtime.md` (w350), findings `V10-R02-F01`–`F12`; legacy `packages/shall-backup/src/index.js`; V7 pure `packages/shall-backup/src/encryptedBackup.js`.

## 1. Scope — three NEW files only

| File | Purpose |
|---|---|
| `apps/local-runtime/src/isolatedRestoreService.js` | NEW additive service: encrypted full-SQLite snapshot, row/path exclusions, archive verify, isolated-target preflight, gated restore, real migrations, mode-preserving profile restore, receipt hash chain and measured comparison report |
| `apps/local-runtime/test/v10-r02-isolated-restore.test.js` | NEW focused tests (4 top-level tests) using real `shall-store` migrations and real `encryptedBackup`; temp dirs only; synthetic rows/files/secrets |
| `docs/implementation/workstreams/v10-r02-isolated-restore.md` | This handoff |

No existing file is modified. In particular, the legacy `createBackup`/`verifyBackup`/`restoreBackup` implementation is **not** called or changed: its full-DB path lacks secret-path exclusion, isolated-target enforcement, mode preservation and audit evidence. The new service calls the safer V7 encrypted-backup pure functions (`createEncryptedBackup`, `decryptEncryptedBackup`, `evaluateRestoreSecurityGate`, `applySecretExclusions`) and the canonical `migrate` runner directly.

## 2. Public API (additive; direct import until a later integration)

```js
import {
  createFullDatabaseBackup,
  verifyFullDatabaseBackup,
  preflightIsolatedRestoreTarget,
  restoreFullDatabaseBackup,
  verifyRestoreAuditChain,
  EXCLUDED_IDENTITY_AND_SESSION_TABLES,
  EXCLUDED_ACCOUNT_DEPENDENT_TABLES,
  EXCLUDED_TABLE_ROWS,
  DEFAULT_PROFILE_ROOT_FILES,
  DEFAULT_PROFILE_DIRECTORIES,
  ISOLATED_RESTORE_ERROR_CODES,
  IsolatedRestoreError,
} from './apps/local-runtime/src/isolatedRestoreService.js';

const created = createFullDatabaseBackup({
  dbPath,              // inside dataDir; regular non-symlink SQLite file (default <dataDir>/shall-control-center.db)
  dataDir,             // live/source directory; read-only use
  outDir,              // existing or one-level-new directory outside dataDir
  passphrase,          // ≥12 chars; never stored or returned (shall-backup checks depth/leak)
  security,            // optional shall-backup security { epochs:{access,device,publication}, revoked, published }
  now, maxBytes,       // optional injectable clock / shall-backup payload cap
});

const verified = verifyFullDatabaseBackup({ archivePath, passphrase });
const pre = preflightIsolatedRestoreTarget({ targetDir, liveDataDir }); // read-only, target must not exist
const restored = restoreFullDatabaseBackup({
  archivePath, passphrase, targetDir, liveDataDir,
  confirm: true,       // mandatory literal true; anything else is refused before target creation
  currentSecurity,     // optional; if supplied, existing epoch/revocation gate is fail-closed
  migrateOnRestore: true, // default; false records an honest pending result, never claims migrated
  migrations,          // optional sync runner override; default canonical @shall/shall-store migrate(db)
  now,
});
const chain = verifyRestoreAuditChain({ targetDir });
```

Error codes are in `ISOLATED_RESTORE_ERROR_CODES` (`ERR_RESTORE_*`). Weak key, wrong passphrase and tamper keep shall-backup's typed `ERR_BACKUP_WEAK_KEY` / `ERR_BACKUP_AUTH_FAILED` (wrong key and tamper are cryptographically indistinguishable). Calls reject synchronously (no async/Promise API). `createFullDatabaseBackup` returns `{ ok, archivePath, archiveSha256, backupId, createdAt, bytes, manifest, meta, summary, security, schema, excludedTables, intentionalExclusions }`; `restoreFullDatabaseBackup` returns `{ ok, outcome, complete, targetDir, schema, recoveryTime, dataLoss, dataComparison, profileFiles, report, receipts, manifest }`.

## 3. What the service does

### 3.1 Snapshot and row exclusions

1. `resolveLiveSource` requires `dataDir` to exist, `dbPath` to be a regular non-symlink file **inside** `dataDir`, and the source to be quiescent: a non-empty `-wal` or `-journal` is refused with `ERR_RESTORE_SOURCE_NOT_AT_REST`. It does **not** claim online hot-WAL backup.
2. The live DB is opened only as a read-only SQLite URI with `immutable=1`; `VACUUM INTO` writes a snapshot into a private `0700` temp dir. This avoids SQLite creating `-wal`/`-shm` in the live dataDir (observed with a normal readOnly open of a WAL-mode DB). The live DB bytes/modes are unchanged.
3. On the **temp snapshot only**, the explicit table set below is emptied with `PRAGMA secure_delete = ON`; triggers on those tables are dropped and recreated so append-only audit/share triggers do not block the surgical delete, and schema is preserved. A `VACUUM` rebuilds the file so deleted row bytes are not left in free pages. `foreign_key_check` must be empty. The temp DB is read, the raw snapshot file removed, and only the sanitized bytes go into the archive.
4. Sanitized row counts/bytes and per-table SHA-256 summary are stored in an encrypted meta entry. The source summary in the meta keeps only counts/bytes (no hashes of excluded rows); no row content is in a plaintext manifest.

**Explicitly excluded row tables** (`EXCLUDED_IDENTITY_AND_SESSION_TABLES`):

`sessions`, `invites`, `pairing_tokens`, `remote_sessions`, `shall_accounts`, `shall_account_identities`, `shall_account_memberships`, `shall_account_membership_roles`, `shall_account_sessions`, `shall_account_owner_proofs`, `shall_account_migration_claims`, `shall_account_migration_audit`

Plus the explicit dependency set (`EXCLUDED_ACCOUNT_DEPENDENT_TABLES`): `shall_resource_shares`, `shall_resource_share_audit`. Those 0064 rows have foreign keys to `shall_accounts`; keeping them after removing accounts would leave dangling authorization subjects. They are declared intentional loss, not silently cascaded.

**Preserved local required rows — chosen safe approach:** the legacy local `users` rows are kept (and are encrypted inside the archive; the restored DB is normal plaintext SQLite). They are the ownership/actor key referenced by projects, devices, schedules and many retained tables; deleting them would either fail foreign keys or destroy retained data. `users.email` / `display_name` are therefore **not** removed by this slice (synthetic fixture values in tests; no real PII used). The normalized account/identity/session/claim/proof tables are excluded, so no external issuer/subject linkage or session token hash is restored. A later runtime must re-link external identities (fresh proof/consent) and may call its existing `ensureAccountForUser` path to recreate local account/membership rows from `users`; that wiring is not added here.

### 3.2 Profile files and secret paths

- Only an explicit allowlist is read: root files `brand.json`, `capture-settings.json`, `resource-profile-state.json`, `repair-audit.sqlite`, `plugin-connections.json`; directories `attachments`, `previews`, `game-projects` (recursive, regular files only). Unknown root files and directories are never read.
- Every candidate path goes through shall-backup's default secret-path denylist **before bytes are read**. Root `.env`/`credentials.json` are added as placeholders so the encrypted manifest's `excluded` report is honest; `.env` and `credentials*` inside allowlisted dirs are excluded likewise. Exclusion reports contain only `path`, `reason`, `rule` — never content. Symlinks are never followed and are listed as skipped paths.
- Files are added to the existing AES-256-GCM / scrypt `createEncryptedBackup` envelope with per-file SHA-256, mode and mtime. The passphrase/derived key is never written to archive/meta/result/error; shall-backup's weak-key and key-leak checks apply. The archive's plaintext-to-the-caller manifest contains only paths, sizes, hashes, modes, mtimes and path-only exclusions; the encrypted meta contains summaries, not rows.
- Archive outDir must be a real directory outside `dataDir`; archive files are written with flag `wx`, mode `0600`; an existing file is never overwritten. No plaintext snapshot remains in outDir (temp only, private).

### 3.3 Verify before any target write

`verifyFullDatabaseBackup` performs authenticated decrypt + per-file SHA-256 verification, then verifies: archive meta format; DB bytes vs meta hash and size; envelope schema/exclusions vs meta; no account-bound archive; no archive path matching the default secret denylist or reserved restore/audit paths; profile entries match meta hashes/sizes/modes; DB `integrity_check == ok`; zero `foreign_key_check`; `schema_migrations` equals the encrypted schema; all excluded tables are empty; full deterministic per-table row summary equals the encrypted snapshot. It never writes to a target. `restoreFullDatabaseBackup` uses the same verification before target creation.

### 3.4 Isolated target preflight (read-only)

`preflightIsolatedRestoreTarget` refuses unless:

- `targetDir` does not exist — checked with `lstat`, so a dangling symlink also counts as existing; existing files, directories and symlinks are never merged or overwritten;
- its parent exists and is a directory (the service creates only the brand-new leaf, then owns cleanup);
- canonical target (`realpath(parent)/leaf`) is not inside or equal to canonical `liveDataDir`, and is not an ancestor of it. Containment is `path.relative` segment-aware, so a safe sibling such as `live-data-isolated-restore` is allowed although it shares a string prefix, while `live-data/…` is refused;
- a symlinked parent alias that resolves into the live tree is refused by the realpath containment check (e.g. `<root>/live-data-alias/restore-child`).

Restore also re-checks `lstat(target)` immediately before `mkdir(0700)`; any failure after creation removes the target directory it created (never a pre-existing one). Tests cover live, in-tree, `..` traversal, symlink alias, dangling symlink target, existing target and missing parent, with live/existing target fingerprints unchanged.

### 3.5 Explicit gates and real migrations

- Restore requires literal `confirm: true` and a valid passphrase (shall-backup asserts ≥12 chars) before target creation. If `currentSecurity` is supplied, shall-backup's `evaluateRestoreSecurityGate` is called before target creation; any current epoch greater than the backup epoch, or an unknown current revocation, is refused (`ERR_RESTORE_SECURITY_EPOCH_STALE`). There is no override flag.
- Profile files are written with flag `wx`, exact archived permission bits via `chmod`, and mtime when archived. The DB is written to a temp name, opened, checked (`integrity_check`, `foreign_key_check`), then the canonical `migrate(db)` runs by default. `schema_migrations` before must equal the encrypted archive; after, it must equal before + the returned applied list. Excluded-row cleanup runs again after migrations in case a migration backfills an excluded table (e.g. 0062 accounts from users); the DB is VACUUMed and journal-mode closed to a single file.
- `migrateOnRestore: false` never claims migration: `schema.status = 'pending'`, `schema.verified = false`, `complete = false`, `outcome = 'restored_schema_pending'`, and the pending flag/reason is in the report and receipt.
- After final rename, a read-only reopen verifies health, schema and deterministic per-table row summary. All retained tables must equal the archived snapshot; tables added by a migration are allowed. A retained-table row/count/digest mismatch (or unexpected extra table when migrations are disabled) fails the restore and removes the new target.

### 3.6 Audit receipt hash chain and epochs

The restored target gains `restore-audit/` (mode `0700`, files `0600`):

- `receipts.jsonl` — two chained receipts:
  1. `chainEpoch: 1`, `kind: 'backup-verified'`, `previousHash: null` — archive hash/id/size/createdAt, schema version, security epochs, manifest summary.
  2. `chainEpoch: 2`, `kind: 'isolated-restore'`, `previousHash: <receipt 1 hash>` — schema result, backup/current security epochs (with `currentChecked`), measured timing, measured data-loss object, profile counts, SHA-256/size of the report artifact.
- `recovery-report.json` — the measured comparison report described below.
- `receiptHash = sha256(canonicalJson(receipt without receiptHash))`; a later receipt's `previousHash` is the previous hash. `verifyRestoreAuditChain({ targetDir })` re-hashes every receipt, checks the epoch/previous link, and checks the referenced report's size/SHA-256. Modifying either receipt or report throws `ERR_RESTORE_AUDIT_TAMPERED`.
- “Epochs” here are both the monotonic receipt chain sequence and the shall-backup security epochs `{ access, device, publication }` recorded in the receipts. There is **no** consent epoch and the application `audit_events` table is not retroactively hash-chained. These receipts are restore evidence only.

### 3.7 Measured recovery timing / data-loss comparison report

`recovery-report.json` is written from actual observations of the restore call (not constants):

- `recoveryTime`: `{ status: 'measured', startedAt, finishedAt, elapsedMs, clock: 'performance.now (monotonic)', scope: 'archive authentication/verification, target preflight, profile restore, DB write/migration/verification; before audit file writes' }`. It is one sample, not a performance guarantee.
- `dataComparison` is an actual source ↔ archived-after-policy ↔ restored summary (table/row/JSON-byte counts). `intentionalExclusions` lists each excluded table and `rowsRemoved`/`bytesRemoved`; `dataLoss` includes `{ status:'measured', rows, bytes, intentionalRows, intentionalBytes, unintendedRows, unintendedBytes, includesIntentionalPolicyExclusions:true }`; retained common-table digest match, added-by-migration tables, and the schema/data separation are explicit.
- The report's `dataLoss.rows/bytes` intentionally include policy exclusions; they are not claimed as zero. `unintendedLoss` must be zero and digest match true for success. Row byte counts are UTF-8 lengths of deterministic sorted row JSON, the same measurement unit w350 used.

Observed focused-fixture diagnostic (single loaded-host sample; not a guarantee): `elapsedMs=2897`, source rows `28`, restored rows `13`, intentional rows `15` / bytes `3467`, unintended rows `0` / bytes `0`, restored profile files `8` / bytes `232`, 67 migrations, 168 user-data tables (schema_migrations tracked separately), 4 excluded paths (`.env`, `credentials.json`, `attachments/.env`, `attachments/credentials.json`), 14 excluded tables all emptied and VACUUMed. `recoveryTime` and `dataLoss` are also returned by the service and written to the report/receipts.

## 4. Verification

All commands run in the worker worktree, synthetic temp only.

| Command | Result |
|---|---|
| `node --test --test-reporter=spec apps/local-runtime/test/v10-r02-isolated-restore.test.js` | **4 tests, 4 pass, 0 fail**; covers create→verify→restore, wrong pass/tamper/confirm/epoch refusal, preflight attacks, 66→67 real migration, pending mode, receipt/report tamper |
| `node --test apps/local-runtime/test/*.test.js` | **tests 1567 · pass 1513 · fail 0 · skipped 54 · cancelled 0** (~164.8 s); unrelated timestamped evidence churn was reverted, not committed |
| `npm test` (all workspaces) | **tests 3572 · pass 3516 · fail 0 · skipped 56 · cancelled 0**, exit 0; the same unrelated timestamped evidence churn was reverted, not committed |
| `node scripts/secret-scan.mjs` | passed: **1604 tracked text files, 0 findings** (current tree only; run after staging the three files) |
| `git diff --check` | clean |

Focused coverage detail:

- Main fixture: real 67-migration DB, 28 source data rows → 13 restored kept rows, 15 intentionally excluded rows; 8 profile files with modes `0640/0600/0640/0644/0640/0604/0644/0644`; DB mode `0640`; byte/token/identity/share markers absent from archive, manifest, meta, receipts, report and restored tree; excluded dirs/files and symlink not restored; append-only triggers restored; audit chain verifies; live dataDir fingerprint unchanged before/after create+verify+restore.
- Negative test: wrong passphrase (`ERR_BACKUP_AUTH_FAILED`), tampered archive byte (`ERR_BACKUP_AUTH_FAILED`), short passphrase (`ERR_BACKUP_WEAK_KEY`), missing confirm (`ERR_RESTORE_CONFIRM_REQUIRED`), stale access epoch (`ERR_RESTORE_SECURITY_EPOCH_STALE`) all leave the target absent and live/archive directories byte/mode unchanged.
- Preflight test: live dir, in-tree child, `..` traversal, symlinked alias to live, dangling target symlink, existing target, missing parent refuse; sibling string-prefix path is allowed and untouched by read-only preflight; output inside live dataDir refuses; non-empty hot WAL source refuses; existing target sentinel unchanged.
- Migration test: archive created at migration 66; default restore applies real `0067_v66_schedules` → 67, adds schedule tables, verifies data; `migrateOnRestore:false` leaves 66 migrations and records `pending`/`verified:false`/`complete:false`; modifying a receipt or the report triggers `ERR_RESTORE_AUDIT_TAMPERED`.

## 5. Findings mapping (W350 F01–F12)

| Finding | Status for this additive path | Evidence / caveat |
|---|---|---|
| F01 no V7 SQLite DB restore; DB only redacted JSON | **ADDRESSED in new module; NOT WIRED** | encrypted full DB snapshot is archived and restored; not added to V7 HTTP routes |
| F02 no isolated target; restore overlay in dataDir | **ADDRESSED service-level** | `preflightIsolatedRestoreTarget` / `restore` require a brand-new target outside live dataDir with realpath containment; V7 overlay untouched |
| F03 no schema migration step / schema artifact | **ADDRESSED service-level** | real `migrate(db)` default; schema before+applied verified after; 66→67 test; `migrateOnRestore:false` honestly pending |
| F04 no audit-history/hash chain/consent epochs | **PARTIAL** | two receipt epochs with previousHash chain and backup/current security epochs in restored target; no consent epoch and `audit_events` is not hash-chained |
| F05 runtime collections not captured/sealed | **NOT ADDRESSED** | runtime collections/schedules/devices/approvals/inFlightWrites are not passed to the encrypted backup; no runtime sealing claim |
| F06 safe snapshot carries account/identity rows | **ADDRESSED for this path; local users retained** | 12 identity/session/account tables + dependent share tables row-excluded and VACUUMed; `users` local rows retained (required FK/owner keys; encrypted in archive, plaintext restored DB); V7 snapshot unchanged |
| F07 over-redaction/heuristic caps in V7 snapshot | **NOT ADDRESSED** | unrelated to new path; new path uses explicit table exclusions + allowlisted profile files |
| F08 legacy full DB includes secret files/session tables | **ADDRESSED in new path only** | legacy functions not called; allowlist + secret path denylist before read; sessions/accounts emptied; legacy `createBackup` itself remains unchanged |
| F09 legacy restore does not preserve modes | **ADDRESSED in new path only** | profile modes and DB mode restored via chmod and verified by post-restore stat; legacy restore unchanged |
| F10 no preview/stage/security epoch/space/runtime | **PARTIAL** | preflight + confirm + passphrase + optional `currentSecurity` gate; no preview/stage, no disk-space precheck, no runtime collections |
| F11 source manifest not byte-stable across driver run | **PARTIAL/N-A** | snapshot requires quiescent source; deterministic summaries; volatile V7 backup-state/account-session tables are not special-cased; V7 path unchanged |
| F12 no runtime recovery-time/data-loss receipt | **ADDRESSED in new path** | actual `recoveryTime` and `dataLoss` measured/written in report + receipt hash chain; runtime HTTP responses still emit none |

## 6. Limits / not claimed

- **Not wired:** `app.js`, routes, V3 client, scheduler, UI, service exports/index and migrations are untouched. A later integrator must export/import this additive module and decide how to surface it; no runtime boot/owner flow was run on a restored DB.
- **No preview/stage/promotion, no disk-space precheck, no runtime collection sealing**, no live restore: target is an isolated brand-new directory only; nothing in the restored target is written back to the live dataDir.
- **Quiescent source only:** non-empty WAL/journal is refused; this is a read-only immutable snapshot of an at-rest temp/live DB, not an online concurrent writer backup. It also refuses DB basenames outside `[A-Za-z0-9][A-Za-z0-9._-]{0,127}` and requires the target parent to exist.
- **Row-level exclusion is explicit, not DLP:** other tables/columns (e.g. local `users.email`/`display_name`, arbitrary inline settings in retained `workforce_settings`, `compute_nodes.worker_token_hash`) are not scrubbed. They remain encrypted inside the archive and restored normally to the plaintext DB; this slice only claims the named session/account/identity tables + dependent shares and path-level `.env`/credentials exclusion. `plugin-connections.json`/`repair-audit.sqlite` are allowlisted metadata bytes, not revalidated here.
- **Profile scope is allowlisted:** unknown root files/directories, symlinks and directory modes are not preserved; file modes, sizes, hashes and mtimes are.
- **Audit scope:** new restore receipts are hash-chained (canonical JSON SHA-256, two epochs) and report-artifact-bound; this is not a replacement for a global append-only audit log, consent epoch or retroactive chain over `audit_events`. The chain is written after the restore; it cannot attest to a malicious pre-restore target (target is brand-new and verified absent).
- **Payload is in-memory** (existing shall-backup `maxBytes`, default 128 MiB, and whole-archive read); large production DB/files can exceed it. No streaming or package dependency was added; Node `node:sqlite` is required (Node ≥22.5).
- **Single host/fixture only:** no off-device/offline key, OS keychain, packaged app, encryption key rotation, restore of a pre-existing archive from another device, or real dataDir. Measurements are one sample on a loaded host.
- V7 runtime backup/restore findings F01–F04/F06/F07/F12 as documented in w350 are **not retroactively fixed**; this branch proves a separate additive service path. R02 qualification still needs integration/wiring and acceptance of the limits above.

## 7. Integrator checklist

1. Review/import `isolatedRestoreService.js`; keep its relative workspace imports intact (worktree copy of `packages/shall-backup/src/encryptedBackup.js` and `packages/shall-store/src/migrate.js`).
2. Add the runtime wiring/route separately: require explicit owner confirm + passphrase, never put passphrase in logs/responses; supply `currentSecurity` from the real persisted security ledger when available.
3. Decide policy for retained local `users` rows and whether to call `ensureAccountForUser` after restore; external identity links/sessions are intentionally absent and need fresh re-link.
4. Decide how to expose the `migrateOnRestore:false` pending state (do not mark a restore qualified/complete while pending), disk-space precheck and runtime-collection sealing before any R02 qualification claim.
5. Re-run focused + full local-runtime tests + all-workspace tests + secret scan on the integrated candidate; keep w350's BLOCKED verdict for the V7 runtime path until its own code is wired/tested.
