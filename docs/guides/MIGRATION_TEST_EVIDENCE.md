# Local Data Migration Test Evidence

> **Status:** `FIXTURE_TESTED` for the legacy fixtures and baseline copy path; `UNVERIFIED` for the fixed-script reject paths until the lead's script fix and this test branch are merged and the command below is rerun on the integration branch. The worktree branch `swarm/data-migration-tests` is based on `3768321` and still carries the pre-fix `scripts/migrate-data-dir.mjs`.

## Scope

The new regression file is `packages/shall-backup/test/data-migration.test.js`. It tests `scripts/migrate-data-dir.mjs` and `resolveDataDir` from `apps/local-runtime/src/brand.js` using only temporary directories and Node's built-in `node:sqlite`.

No test reads or writes real app-support or legacy application data:

- Every fixture is created with `mkdtempSync(join(tmpdir(), 'shall-data-migration-'))`.
- Cleanup verifies that a path resolves inside `tmpdir()` before calling recursive `rmSync`.
- Child processes always receive an explicit `--target` inside the fixture, or, for the resolver integration test, an explicit temp `SHALL_DATA_DIR`. `SHALL_DATA_DIR` is deleted from the child environment otherwise.
- The resolver unit test injects env objects and never creates the default path it asserts.

## Synthetic legacy fixture

The fixture builds a closed, valid SQLite database with the schema from migrations `0001_init` through `0010_prompt_runs` and records those ten versions in `schema_migrations`. It seeds:

- 2 projects;
- 2 prompt runs (one completed with steps/output, one queued);
- 3 attachment rows and the matching `attachments/` tree: `nested/notes.txt`, `blob.bin`, and a zero-byte `empty.bin` (3 files, 54 bytes total);
- the tenants/user/organization/workspace/work-item parent rows needed by the foreign keys.

Before `--migrate`, `prompt_runs.mode` and `attachments.prompt_run_id` do not exist. The test expects `--migrate` to apply `0011_safe_execution` and `0012_agent_discovery_handoff` (derived from the migration directory after the first ten).

## Coverage

| Required coverage | Test(s) and assertions |
|---|---|
| 1. Successful reversible copy and migration | **legacy migration copies database and attachments, applies migrations, and preserves legacy data** — exit 0; target integrity ok; pre-existing table counts preserved; `schema_migrations` has all versions; new columns default to `ask` / `cancel_requested=0` / `attempts=0`; new tables exist; legacy rows unchanged; attachment tree and bytes identical; manifest source/target hashes and counts; full legacy source tree and DB hash unchanged. |
| 1. Second run idempotence | **a second run reports alreadyMigrated and does not overwrite DB, manifest, or attachments** — `alreadyMigrated:true`, `integrity:ok`, manifest path reported; target DB main file, WAL file, manifest text, and attachment tree are byte-identical before/after; source unchanged. |
| 2. Corrupt legacy DB | **a corrupt legacy database fails non-zero and publishes no target database or manifest** — non-zero exit; no target DB, manifest, or attachments; freshly created target directory has no files; source bytes unchanged. |
| 2. Wrong-shaped legacy DB | **a wrong-shaped legacy DB with a malformed projects table is rejected before publish** — fixture is a valid SQLite database (`integrity_check=ok`) with `projects.id/name` but no required `workspace_id`; expects non-zero, no published target DB/manifest/files, source unchanged. **a valid SQLite DB with no legacy schema is rejected before publish** uses only an unrelated table and expects the same. |
| 3. Source attachment symlink | **a source attachment symlink is refused and outside bytes are not copied** — non-zero; symlink error; no target DB/manifest; no target link; outside file unchanged; source unchanged. |
| 3. Target attachment symlink escape | **a target attachment path through an outside symlink is refused and outside stays empty** — pre-creates `target/attachments/nested` as a symlink to an outside dir; expects non-zero, no target DB/manifest, outside dir completely unchanged/empty, source unchanged. |
| 3. Existing target byte conflict | **an existing target attachment with different bytes fails without overwriting it or publishing DB/manifest** — expects non-zero, conflicting bytes preserved, no target DB/manifest, source unchanged. |
| 4. Manifest and rollback | **rollback manifest points at the untouched source and a verified pre-migration backup** — manifest is reversible, rollback text names `SHALL_DATA_DIR` and the backup; backup DB exists under the reported dir, passes integrity, has legacy counts and ten versions; resolving the manifest source via `resolveDataDir` points at the untouched legacy dir, which still has the old schema, counts, and rows. **manifest records a SHA-256 for every migrated attachment file** verifies the new `attachments.hashes` map against independently computed hashes and the target files. |
| 4. Already-migrated target validation | **an existing target DB without a valid manifest is rejected and preserved**; **an already-migrated target with a missing attachment is rejected and preserved**; **an already-migrated target with modified attachment bytes is rejected and preserved** — all expect non-zero, preserve the existing target DB and manifest, and never overwrite tampered/missing target state. |
| 5. Committed WAL rows | **committed rows in a live WAL are included in the snapshot without rewriting live legacy files** — keeps a writer connection open with `wal_autocheckpoint=0`, checkpoints first, commits a new prompt run into the WAL, then runs the migration. Expects the row in target/manifest counts, target schema migrated, and live source main DB hash, WAL hash, and attachment tree unchanged while the writer remains open. Closing the writer afterward is the normal SQLite checkpoint. |
| App-support resolver | **resolveDataDir honors SHALL_DATA_DIR and keeps the platform default outside the checkout** — absolute override wins over platform env; relative override resolves to an absolute path; empty override falls through to the current platform default. Asserts the Darwin `Library/Application Support/shall-control-center/data` path, plus the Windows `LOCALAPPDATA` and XDG branches when run on those platforms, and asserts the default is outside the checkout. **the script resolves its default --target from SHALL_DATA_DIR** runs the script without `--target`, points `SHALL_DATA_DIR` at a temp dir, and verifies target DB, manifest paths, and summary target there. |

### Test setup note

SQLite read-only opens of a WAL-mode database create `-wal`/`-shm` sidecars in the writable database directory. Tests therefore snapshot the legacy source tree before any post-run SQLite inspection, and avoid reading the source with a helper between the fixture snapshot and the migration run. Fixture counts, rows, and columns are collected on the writer connection before it closes. This is a test-isolation detail, not application data.

## Recorded run on this worktree (pre-fix script)

Environment: Node `v24.15.0`, macOS, 2026-12-21, worktree base `3768321`.

```bash
node --test packages/shall-backup/test/data-migration.test.js
```

Recorded result: **16 tests, 7 pass, 9 fail, 0 skipped, 0 todo**.

The 7 passing tests cover the legacy copy, idempotent second run, rollback/backup, live WAL snapshot, corrupt DB refusal, `resolveDataDir`, and the script's resolved default target. The 9 failures are all fixed-contract assertions against the pre-fix script in this worktree:

1. **manifest records a SHA-256 for every migrated attachment file** — base manifest has no `attachments.hashes`.
2. **a wrong-shaped legacy DB with a malformed projects table is rejected before publish** — base script exits 0 and publishes.
3. **a valid SQLite DB with no legacy schema is rejected before publish** — base script exits 0 and invents a schema.
4. **a source attachment symlink is refused and outside bytes are not copied** — base script exits 1 for the symlink but has already published the target DB.
5. **a target attachment path through an outside symlink is refused and outside stays empty** — base script exits 0 and writes through the target symlink.
6. **an existing target attachment with different bytes fails without overwriting it or publishing DB/manifest** — base script exits 1 for the byte conflict but has already published the target DB.
7. **an existing target DB without a valid manifest is rejected and preserved** — base script exits 0 with `alreadyMigrated:true`, `manifestPath:null`.
8. **an already-migrated target with a missing attachment is rejected and preserved** — base script exits 0 `alreadyMigrated:true`.
9. **an already-migrated target with modified attachment bytes is rejected and preserved** — base script exits 0 `alreadyMigrated:true`.

These failures are expected per the lead's fixed-contract note. They are not weakened, skipped, or marked todo; they become the acceptance tests for the merged fix. Fixed behavior is `UNVERIFIED` on this branch until the lead merges the script fix with these tests and reruns them.

## Base-script safety findings and fixes

The following findings were reproduced against `scripts/migrate-data-dir.mjs` at base `3768321`. The lead reported fixing them on the integration line; this worktree does not contain that script revision.

### 1. No validation of the legacy schema

The base script checks file existence, SQLite integrity, and before/after table counts but never checks required tables or columns.

- A valid SQLite database whose `projects` table is only `(id, name)` (with the other legacy tables present) exits 0 under `--migrate` and produces a hybrid database with 58 tables and a manifest.
- A valid SQLite database with only an unrelated table exits 0 and gets all migrations invented into it.

Reproduced by tests 2 and 3 in the failure list above. Suggested fix: validate the required legacy tables and columns after `integrity_check` and before snapshot/publish; fail non-zero without creating a target DB or manifest. Lead reports required-schema validation added.

### 2. Target DB is published before attachments, migrations, and manifest

The base script renames the snapshot into `targetDb` (line 98) before copying/verifying attachments (line 105), applying migrations (lines 109–112), and writing the manifest (line 124). Any later failure leaves a target DB with no manifest.

Exact reproductions on the base script:

- Add a symlink in source `attachments/` -> exit 1, `targetDb` exists, manifest absent; a second run exits 0 with `alreadyMigrated:true` and `manifestPath:null`.
- Put different bytes at a target attachment path -> exit 1, the conflicting file is preserved, but `targetDb` exists without a manifest.
- Give `attachments` an incompatible table shape so migration `0008_attachments` fails -> exit 1 after publish; rerun again exits 0 `alreadyMigrated:true`.

Reproduced by tests 4 and 6 above and by rerunning after those failures. Suggested fix: for a new target, stage a complete directory and atomically publish it only after DB, attachments, migrations, and manifest are verified; for an existing target, verify/copy attachments first, then publish the DB, then write the manifest last. Lead reports staging/publish ordering and atomic new-target rename added.

### 3. The already-migrated branch trusts any valid target DB

The base branch at lines 75–80 only runs `tableCounts(targetDb)` and counts top-level attachment entries. It never requires a valid manifest, never checks attachment completeness, and never verifies attachment bytes. Reproductions:

- Copy a valid legacy DB to `targetDb` with no manifest -> base exits 0 `alreadyMigrated:true`.
- After a successful migration, delete one target attachment -> rerun exits 0 `alreadyMigrated:true` with two top-level entries.
- After a successful migration, replace a target attachment with different same-count bytes -> rerun exits 0 `alreadyMigrated:true`.

Reproduced by tests 7–9 above. Suggested fix: require a valid manifest, the expected attachment count, and per-file SHA-256 verification on reruns. Lead reports new manifests include `attachments.hashes`; reruns verify recorded hashes/count and reject missing or changed files; legacy manifests without hashes are verified against the preserved source tree.

### 4. Target attachment symlinks are followed outside the target

`copyAttachments` rejects symlink entries in the **source** (line 59), but does not inspect existing target ancestors or entries. `existsSync`, `sha256`, and `copyFileSync` at lines 53–56 follow a target symlink.

Exact reproduction:

1. Valid legacy fixture has `source/attachments/nested/notes.txt`.
2. Create an empty `outside/` directory. Create `target/attachments/nested` as a symlink to `outside/`.
3. Run `node scripts/migrate-data-dir.mjs --source source --target target --migrate`.
4. Base script exits 0, reports attachments verified, writes the manifest, and writes `outside/notes.txt` with the migrated bytes.

Reproduced by test 5 above. Suggested fix: reject a symlinked `targetDir`, `targetDir/attachments` root, or any existing target directory/file/nested path before `mkdir`, hashing, or copying; verify resolved target paths stay under the target. Lead reports target symlink hardening added and publishes no target DB/manifest on failure.

### Minor observations (not asserted as fixed-contract failures)

- The base script creates `targetDir` and a timestamped backup directory before the already-migrated check (lines 69–72), so every rerun creates an empty `backups/data-migration-*` directory. Idempotence tests assert target content is not overwritten, not that no empty backup directory appears.
- In WAL mode `source.dbSha256` in the manifest hashes the main database file only; the committed rows still migrate correctly (covered by the live WAL test). Closing the last writer connection later checkpoints the WAL and changes the main file hash, which is normal SQLite behavior rather than the migration script editing rows.

## Integration acceptance

After the lead merges the fixed `scripts/migrate-data-dir.mjs` with `swarm/data-migration-tests`:

```bash
node --test packages/shall-backup/test/data-migration.test.js
npm test --workspace @shall/shall-backup
```

Acceptance: the scoped file reports **16/16 pass**, and the backup package suite (including `backup.test.js`) stays green. Replace this section's recorded pre-fix result/status with the integration run's actual output before marking the work `VERIFIED_TEST`.
