import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { resolveDataDir } from '../../../apps/local-runtime/src/brand.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const SCRIPT_PATH = join(REPO_ROOT, 'scripts', 'migrate-data-dir.mjs');
const MIGRATIONS_DIR = join(REPO_ROOT, 'packages', 'shall-store', 'migrations');

const ALL_MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((file) => file.endsWith('.sql'))
  .sort()
  .map((file) => file.slice(0, -4));
// The legacy fixture deliberately stops before 0011_safe_execution so the
// migration run has real, additive migrations to apply.
const LEGACY_MIGRATION_COUNT = 10;
const LEGACY_MIGRATIONS = ALL_MIGRATIONS.slice(0, LEGACY_MIGRATION_COUNT);
const EXPECTED_APPLIED_MIGRATIONS = ALL_MIGRATIONS.slice(LEGACY_MIGRATION_COUNT);
const NEW_TABLES = [
  'execution_contexts',
  'worktrees',
  'agent_integrations',
  'project_agent_availability',
  'agent_handoffs',
];

const tempDirs = [];

function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function assertInsideTmpRoot(path) {
  const base = resolve(tmpdir());
  const candidate = resolve(path);
  const rel = relative(base, candidate);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`refusing operation outside the temp directory: ${candidate}`);
  }
  return candidate;
}

function removeInTemp(path) {
  rmSync(assertInsideTmpRoot(path), { recursive: true, force: true });
}

after(() => {
  const failures = [];
  for (const dir of tempDirs.splice(0)) {
    try {
      removeInTemp(dir);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];
});

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function hashFile(path) {
  return sha256(readFileSync(path));
}

function snapshotTree(rootDir) {
  const snapshot = {};
  const visit = (dir) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const path = join(dir, entry.name);
      const rel = relative(rootDir, path);
      if (entry.isSymbolicLink()) {
        snapshot[rel] = { type: 'symlink', target: readlinkSync(path) };
      } else if (entry.isDirectory()) {
        snapshot[rel] = { type: 'directory' };
        visit(path);
      } else {
        const stat = statSync(path);
        snapshot[rel] = { type: 'file', sha256: hashFile(path), size: stat.size };
      }
    }
  };
  visit(rootDir);
  return snapshot;
}

function plain(rows) {
  return rows.map((row) => ({ ...row }));
}

function inspectOpenDb(db) {
  const integrity = db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]);
  const names = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => row.name);
  const counts = {};
  for (const name of names) {
    counts[name] = db.prepare(`SELECT COUNT(*) AS c FROM "${name.replaceAll('"', '""')}"`).get().c;
  }
  return { integrity, counts };
}

function inspectDb(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return inspectOpenDb(db);
  } finally {
    db.close();
  }
}

function columnNames(dbPath, table) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare(`PRAGMA table_info("${table}")`).all().map((row) => row.name);
  } finally {
    db.close();
  }
}

function schemaVersions(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db
      .prepare('SELECT version FROM schema_migrations ORDER BY version')
      .all()
      .map((row) => row.version);
  } finally {
    db.close();
  }
}

function readPreservedRowsFromDb(db) {
  return {
    projects: plain(
      db
        .prepare('SELECT id, workspace_id, name, kind, status, created_at FROM projects ORDER BY id')
        .all(),
    ),
    promptRuns: plain(
      db
        .prepare(
          'SELECT id, project_id, work_item_id, prompt_text, priority, status, steps_json, output_text, position, created_at, started_at, completed_at FROM prompt_runs ORDER BY id',
        )
        .all(),
    ),
    attachments: plain(
      db
        .prepare(
          'SELECT id, project_id, initiative_id, filename, mime, size_bytes, sha256, path, created_at FROM attachments ORDER BY id',
        )
        .all(),
    ),
  };
}

function readPreservedRows(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return readPreservedRowsFromDb(db);
  } finally {
    db.close();
  }
}

function createLegacyFixture() {
  const root = makeTempDir('shall-data-migration-');
  const sourceDir = join(root, 'legacy', 'data');
  const targetDir = join(root, 'application-support', 'data');
  const sourceDb = join(sourceDir, 'shall-control-center.db');
  const targetDb = join(targetDir, 'shall-control-center.db');
  const manifestPath = join(targetDir, 'data-migration-manifest.json');
  const attachmentsDir = join(sourceDir, 'attachments');

  mkdirSync(join(attachmentsDir, 'nested'), { recursive: true });
  const attachmentBytes = {
    'nested/notes.txt': Buffer.from('legacy attachment — preserved byte-for-byte\n', 'utf8'),
    'blob.bin': Buffer.from([0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff, 0x10, 0x20]),
    'empty.bin': Buffer.alloc(0),
  };
  for (const [rel, bytes] of Object.entries(attachmentBytes)) {
    writeFileSync(join(attachmentsDir, rel), bytes);
  }
  const totalAttachmentBytes = Object.values(attachmentBytes).reduce((sum, bytes) => sum + bytes.length, 0);

  let legacyCounts;
  let legacyRows;
  let legacyColumns;
  let legacyIntegrity;
  let legacyVersions;
  const db = new DatabaseSync(sourceDb);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec(`CREATE TABLE schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );`);
    for (const name of LEGACY_MIGRATIONS) {
      db.exec(readFileSync(join(MIGRATIONS_DIR, `${name}.sql`), 'utf8'));
      db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(name);
    }

    db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?, ?, ?)').run('t1', 'personal', 'Personal');
    db.prepare(
      'INSERT INTO users (id, tenant_id, email, display_name, role) VALUES (?, ?, ?, ?, ?)',
    ).run('u1', 't1', 'owner@example.test', 'Legacy Owner', 'platform_admin');
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run('o1', 't1', 'Legacy Org');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)').run('w1', 'o1', 'Legacy Workspace');
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind) VALUES (?, ?, ?, ?)').run(
      'p1',
      'w1',
      'Legacy Project One',
      'existing',
    );
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind) VALUES (?, ?, ?, ?)').run(
      'p2',
      'w1',
      'Legacy Project Two',
      'greenfield',
    );
    db.prepare('INSERT INTO work_items (id, project_id, kind, title) VALUES (?, ?, ?, ?)').run(
      'wi1',
      'p1',
      'task',
      'Legacy work item',
    );
    db.prepare(
      'INSERT INTO prompt_runs (id, project_id, work_item_id, prompt_text, status, steps_json, output_text) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('pr1', 'p1', 'wi1', 'first legacy prompt', 'completed', '[{"step":"done"}]', 'legacy answer');
    db.prepare(
      'INSERT INTO prompt_runs (id, project_id, work_item_id, prompt_text, status, steps_json) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('pr2', 'p1', null, 'second legacy prompt', 'queued', '[]');

    const insertAttachment = db.prepare(
      'INSERT INTO attachments (id, project_id, initiative_id, filename, mime, size_bytes, sha256, path) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertAttachment.run(
      'a1',
      'p1',
      'wi1',
      'notes.txt',
      'text/plain',
      attachmentBytes['nested/notes.txt'].length,
      sha256(attachmentBytes['nested/notes.txt']),
      'nested/notes.txt',
    );
    insertAttachment.run(
      'a2',
      'p2',
      null,
      'blob.bin',
      'application/octet-stream',
      attachmentBytes['blob.bin'].length,
      sha256(attachmentBytes['blob.bin']),
      'blob.bin',
    );
    insertAttachment.run(
      'a3',
      'p1',
      null,
      'empty.bin',
      'application/octet-stream',
      0,
      sha256(Buffer.alloc(0)),
      'empty.bin',
    );

    const inspected = inspectOpenDb(db);
    legacyIntegrity = inspected.integrity;
    legacyCounts = inspected.counts;
    legacyRows = readPreservedRowsFromDb(db);
    legacyColumns = {
      promptRuns: db.prepare('PRAGMA table_info("prompt_runs")').all().map((row) => row.name),
      attachments: db.prepare('PRAGMA table_info("attachments")').all().map((row) => row.name),
    };
    legacyVersions = db
      .prepare('SELECT version FROM schema_migrations ORDER BY version')
      .all()
      .map((row) => row.version);
  } finally {
    db.close();
  }

  const sourceSnapshot = snapshotTree(sourceDir);
  const sourceDbHash = hashFile(sourceDb);
  return {
    root,
    sourceDir,
    targetDir,
    sourceDb,
    targetDb,
    manifestPath,
    attachmentsDir,
    attachmentBytes,
    totalAttachmentBytes,
    legacyCounts,
    legacyRows,
    legacyColumns,
    legacyIntegrity,
    legacyVersions,
    sourceSnapshot,
    sourceDbHash,
  };
}

function runMigration({ source, target, migrate = true, env = {} }) {
  const args = [SCRIPT_PATH, '--source', source];
  if (target !== undefined) args.push('--target', target);
  if (migrate) args.push('--migrate');
  const childEnv = { ...process.env };
  delete childEnv.SHALL_DATA_DIR;
  Object.assign(childEnv, env);
  const result = spawnSync(process.execPath, args, {
    cwd: REPO_ROOT,
    env: childEnv,
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function describeRun(run) {
  return `status=${run.status} signal=${run.signal}\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`;
}

function assertRunFailed(run) {
  assert.equal(run.signal, null, `migration was terminated by a signal\n${describeRun(run)}`);
  assert.notEqual(run.status, 0, `migration unexpectedly succeeded\n${describeRun(run)}`);
}

function assertNoPublishedTarget(fx) {
  assert.equal(existsSync(fx.targetDb), false, 'the target DB must not be published');
  assert.equal(existsSync(fx.manifestPath), false, 'the target manifest must not be written');
  if (existsSync(fx.targetDir)) {
    assert.deepEqual(
      readdirSync(fx.targetDir),
      [],
      'a failed migration into a fresh target must not leave published files behind',
    );
  }
}

function snapshotMigratedTarget(fx) {
  const walPath = `${fx.targetDb}-wal`;
  return {
    db: hashFile(fx.targetDb),
    wal: existsSync(walPath) ? hashFile(walPath) : null,
    manifest: readFileSync(fx.manifestPath, 'utf8'),
    attachments: snapshotTree(join(fx.targetDir, 'attachments')),
  };
}

function targetColumns(dbPath, table) {
  return columnNames(dbPath, table);
}

test('legacy migration copies database and attachments, applies migrations, and preserves legacy data', () => {
  const fx = createLegacyFixture();
  assert.deepEqual(fx.legacyIntegrity, ['ok']);
  assert.deepEqual(fx.legacyVersions, LEGACY_MIGRATIONS);
  assert.equal(fx.legacyColumns.promptRuns.includes('mode'), false);
  assert.equal(fx.legacyColumns.attachments.includes('prompt_run_id'), false);
  assert.ok(EXPECTED_APPLIED_MIGRATIONS.includes('0011_safe_execution'));
  assert.ok(EXPECTED_APPLIED_MIGRATIONS.includes('0012_agent_discovery_handoff'));

  const run = runMigration({ source: fx.sourceDir, target: fx.targetDir });
  assert.equal(run.signal, null, describeRun(run));
  assert.equal(run.status, 0, describeRun(run));
  const summary = JSON.parse(run.stdout);
  const fileCount = Object.keys(fx.attachmentBytes).length;
  assert.equal(summary.target, fx.targetDir);
  assert.equal(summary.alreadyMigrated, false);
  assert.equal(summary.integrityBefore, 'ok');
  assert.equal(summary.integrityAfter, 'ok');
  assert.equal(summary.attachments.files, fileCount);
  assert.equal(summary.attachments.bytes, fx.totalAttachmentBytes);
  assert.equal(summary.attachments.verified, true);
  assert.deepEqual(summary.migrationsApplied, EXPECTED_APPLIED_MIGRATIONS);
  assert.equal(summary.manifestPath, fx.manifestPath);
  assert.ok(typeof summary.backupDir === 'string' && summary.backupDir.startsWith(fx.root));

  assert.equal(existsSync(fx.targetDb), true, 'target DB must exist');
  assert.equal(existsSync(fx.manifestPath), true, 'manifest must exist');
  const target = inspectDb(fx.targetDb);
  assert.deepEqual(target.integrity, ['ok']);
  assert.equal(summary.tables, Object.keys(target.counts).length);
  for (const [table, count] of Object.entries(fx.legacyCounts)) {
    if (table === 'schema_migrations') continue;
    assert.equal(target.counts[table], count, `row count changed for ${table}`);
  }
  assert.equal(target.counts.schema_migrations, ALL_MIGRATIONS.length);
  for (const table of NEW_TABLES) {
    assert.ok(Object.hasOwn(target.counts, table), `migration-created table missing: ${table}`);
  }
  assert.deepEqual(schemaVersions(fx.targetDb), ALL_MIGRATIONS);
  assert.deepEqual(readPreservedRows(fx.targetDb), fx.legacyRows, 'legacy rows changed during migration');
  assert.ok(targetColumns(fx.targetDb, 'prompt_runs').includes('mode'));
  assert.ok(targetColumns(fx.targetDb, 'attachments').includes('prompt_run_id'));

  const targetDb = new DatabaseSync(fx.targetDb, { readOnly: true });
  try {
    const promptRun = {
      ...targetDb
        .prepare('SELECT mode, cancel_requested, attempts, lease_owner FROM prompt_runs WHERE id = ?')
        .get('pr1'),
    };
    assert.deepEqual(promptRun, { mode: 'ask', cancel_requested: 0, attempts: 0, lease_owner: null });
    assert.equal(
      targetDb.prepare('SELECT prompt_run_id FROM attachments WHERE id = ?').get('a1').prompt_run_id,
      null,
    );
    assert.equal(
      targetDb.prepare('SELECT queue_last_dispatched_at FROM projects WHERE id = ?').get('p1')
        .queue_last_dispatched_at,
      null,
    );
  } finally {
    targetDb.close();
  }

  assert.deepEqual(
    snapshotTree(join(fx.targetDir, 'attachments')),
    snapshotTree(fx.attachmentsDir),
    'the target attachment tree must match the legacy tree',
  );
  for (const [rel, bytes] of Object.entries(fx.attachmentBytes)) {
    assert.deepEqual(readFileSync(join(fx.targetDir, 'attachments', rel)), bytes, `bytes changed: ${rel}`);
  }

  const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  assert.ok(Number.isFinite(Date.parse(manifest.migratedAt)));
  assert.equal(manifest.source.dataDir, fx.sourceDir);
  assert.equal(manifest.source.db, fx.sourceDb);
  assert.equal(manifest.source.dbSha256, fx.sourceDbHash);
  assert.deepEqual(manifest.source.counts, fx.legacyCounts);
  assert.equal(manifest.source.untouched, true);
  assert.equal(manifest.target.dataDir, fx.targetDir);
  assert.equal(manifest.target.db, fx.targetDb);
  assert.equal(manifest.target.dbSha256, hashFile(fx.targetDb));
  assert.deepEqual(manifest.target.counts, target.counts);
  assert.equal(manifest.attachments.files, fileCount);
  assert.equal(manifest.attachments.bytes, fx.totalAttachmentBytes);
  assert.equal(manifest.attachments.verified, true);
  assert.deepEqual(manifest.migrationsApplied, EXPECTED_APPLIED_MIGRATIONS);

  // Assert the full legacy tree before any read-only SQLite inspection below,
  // because opening a WAL database read-only creates -wal/-shm sidecar files.
  assert.deepEqual(snapshotTree(fx.sourceDir), fx.sourceSnapshot, 'legacy source files changed');
  assert.equal(hashFile(fx.sourceDb), fx.sourceDbHash);
  assert.deepEqual(schemaVersions(fx.sourceDb), LEGACY_MIGRATIONS);
  assert.equal(columnNames(fx.sourceDb, 'prompt_runs').includes('mode'), false);
});

test('a second run reports alreadyMigrated and does not overwrite DB, manifest, or attachments', () => {
  const fx = createLegacyFixture();
  const first = runMigration({ source: fx.sourceDir, target: fx.targetDir });
  assert.equal(first.status, 0, describeRun(first));
  const firstSummary = JSON.parse(first.stdout);
  assert.equal(firstSummary.alreadyMigrated, false);

  const beforeRerun = snapshotMigratedTarget(fx);
  const second = runMigration({ source: fx.sourceDir, target: fx.targetDir });
  assert.equal(second.signal, null, describeRun(second));
  assert.equal(second.status, 0, describeRun(second));
  const secondSummary = JSON.parse(second.stdout);
  assert.equal(secondSummary.target, fx.targetDir);
  assert.equal(secondSummary.alreadyMigrated, true);
  assert.equal(secondSummary.integrity, 'ok');
  assert.equal(secondSummary.manifestPath, fx.manifestPath);

  assert.deepEqual(
    snapshotMigratedTarget(fx),
    beforeRerun,
    'the already-migrated run overwrote the target DB, manifest, or attachments',
  );
  assert.deepEqual(schemaVersions(fx.targetDb), ALL_MIGRATIONS);
  assert.deepEqual(readPreservedRows(fx.targetDb), fx.legacyRows);
  assert.deepEqual(snapshotTree(fx.sourceDir), fx.sourceSnapshot, 'legacy source files changed');
});

test('rollback manifest points at the untouched source and a verified pre-migration backup', () => {
  const fx = createLegacyFixture();
  const run = runMigration({ source: fx.sourceDir, target: fx.targetDir });
  assert.equal(run.status, 0, describeRun(run));

  // Check the source tree before opening the legacy DB with any helper.
  assert.deepEqual(snapshotTree(fx.sourceDir), fx.sourceSnapshot);
  const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
  assert.equal(manifest.reversible, true);
  assert.equal(typeof manifest.rollback, 'string');
  assert.ok(manifest.rollback.length > 0);
  assert.match(manifest.rollback, /SHALL_DATA_DIR/);
  assert.match(manifest.rollback, /backup/i);

  assert.ok(manifest.backup.db.startsWith(manifest.backup.dir + sep));
  assert.ok(manifest.backup.dir.startsWith(fx.root));
  assert.equal(existsSync(manifest.backup.dir), true);
  assert.equal(existsSync(manifest.backup.db), true);
  const backup = inspectDb(manifest.backup.db);
  assert.deepEqual(backup.integrity, ['ok']);
  assert.deepEqual(backup.counts, fx.legacyCounts);
  assert.deepEqual(schemaVersions(manifest.backup.db), LEGACY_MIGRATIONS);

  // Switching SHALL_DATA_DIR to the manifest source is the documented rollback.
  assert.equal(
    resolveDataDir({ SHALL_DATA_DIR: manifest.source.dataDir }),
    fx.sourceDir,
    'rollback override must resolve to the legacy data directory',
  );
  const legacy = inspectDb(manifest.source.db);
  assert.deepEqual(legacy.integrity, ['ok']);
  assert.deepEqual(legacy.counts, fx.legacyCounts);
  assert.deepEqual(schemaVersions(manifest.source.db), LEGACY_MIGRATIONS);
  assert.deepEqual(readPreservedRows(manifest.source.db), fx.legacyRows);
});

test('manifest records a SHA-256 for every migrated attachment file', () => {
  const fx = createLegacyFixture();
  const run = runMigration({ source: fx.sourceDir, target: fx.targetDir });
  assert.equal(run.status, 0, describeRun(run));
  const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));

  assert.ok(
    manifest.attachments.hashes && typeof manifest.attachments.hashes === 'object',
    'manifest attachment hashes are required',
  );
  const normalize = (name) => name.split(sep).join('/');
  const recorded = Object.fromEntries(
    Object.entries(manifest.attachments.hashes).map(([name, digest]) => [normalize(name), digest]),
  );
  const expected = Object.fromEntries(
    Object.entries(fx.attachmentBytes).map(([rel, bytes]) => [rel, sha256(bytes)]),
  );
  assert.deepEqual(recorded, expected);
  for (const [rel, digest] of Object.entries(expected)) {
    assert.equal(hashFile(join(fx.targetDir, 'attachments', rel)), digest, `target file hash mismatch: ${rel}`);
  }
});

test('committed rows in a live WAL are included in the snapshot without rewriting live legacy files', () => {
  const fx = createLegacyFixture();
  const writer = new DatabaseSync(fx.sourceDb);
  try {
    writer.exec('PRAGMA wal_autocheckpoint = 0;');
    writer.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    writer
      .prepare(
        'INSERT INTO prompt_runs (id, project_id, prompt_text, status) VALUES (?, ?, ?, ?)',
      )
      .run('pr-wal', 'p1', 'committed in WAL before the snapshot', 'queued');
    const walPath = `${fx.sourceDb}-wal`;
    assert.equal(existsSync(walPath), true, 'fixture must leave committed data in a WAL');
    assert.ok(statSync(walPath).size > 0);

    const liveBefore = {
      db: hashFile(fx.sourceDb),
      wal: hashFile(walPath),
      attachments: snapshotTree(fx.attachmentsDir),
    };
    const run = runMigration({ source: fx.sourceDir, target: fx.targetDir });
    assert.equal(run.status, 0, describeRun(run));
    const liveAfter = {
      db: hashFile(fx.sourceDb),
      wal: hashFile(walPath),
      attachments: snapshotTree(fx.attachmentsDir),
    };
    assert.deepEqual(liveAfter, liveBefore, 'the script rewrote live legacy DB/WAL or attachments');

    const summary = JSON.parse(run.stdout);
    assert.equal(summary.alreadyMigrated, false);
    const manifest = JSON.parse(readFileSync(fx.manifestPath, 'utf8'));
    assert.equal(manifest.source.counts.prompt_runs, fx.legacyCounts.prompt_runs + 1);
    assert.equal(manifest.target.counts.prompt_runs, fx.legacyCounts.prompt_runs + 1);
    assert.equal(manifest.source.dbSha256, liveBefore.db);

    const targetDb = new DatabaseSync(fx.targetDb, { readOnly: true });
    try {
      const row = targetDb
        .prepare('SELECT prompt_text, status FROM prompt_runs WHERE id = ?')
        .get('pr-wal');
      assert.deepEqual({ ...row }, {
        prompt_text: 'committed in WAL before the snapshot',
        status: 'queued',
      });
    } finally {
      targetDb.close();
    }
    assert.deepEqual(schemaVersions(fx.targetDb), ALL_MIGRATIONS);
    assert.deepEqual(
      snapshotTree(join(fx.targetDir, 'attachments')),
      snapshotTree(fx.attachmentsDir),
    );
  } finally {
    writer.close();
  }

  // Closing our writer checkpoints its WAL into the legacy DB (normal SQLite
  // behaviour). The old schema and the committed row must still be there.
  assert.deepEqual(schemaVersions(fx.sourceDb), LEGACY_MIGRATIONS);
  assert.equal(inspectDb(fx.sourceDb).counts.prompt_runs, fx.legacyCounts.prompt_runs + 1);
});

test('a corrupt legacy database fails non-zero and publishes no target database or manifest', () => {
  const root = makeTempDir('shall-data-migration-corrupt-');
  const sourceDir = join(root, 'legacy', 'data');
  const targetDir = join(root, 'application-support', 'data');
  const sourceDb = join(sourceDir, 'shall-control-center.db');
  mkdirSync(sourceDir, { recursive: true });
  writeFileSync(sourceDb, Buffer.from('this is not a sqlite database\n'.repeat(200)));
  const before = snapshotTree(sourceDir);

  const run = runMigration({ source: sourceDir, target: targetDir });
  assertRunFailed(run);
  assert.equal(existsSync(join(targetDir, 'shall-control-center.db')), false);
  assert.equal(existsSync(join(targetDir, 'data-migration-manifest.json')), false);
  assert.equal(existsSync(join(targetDir, 'attachments')), false);
  if (existsSync(targetDir)) assert.deepEqual(readdirSync(targetDir), []);
  assert.deepEqual(snapshotTree(sourceDir), before, 'corrupt legacy source was changed');
});

test('a wrong-shaped legacy DB with a malformed projects table is rejected before publish', () => {
  const fx = createLegacyFixture();
  const db = new DatabaseSync(fx.sourceDb);
  let integrity;
  let projectColumns;
  try {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('DROP TABLE projects;');
    db.exec('CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL);');
    db.prepare('INSERT INTO projects (id, name) VALUES (?, ?)').run('p1', 'One');
    db.prepare('INSERT INTO projects (id, name) VALUES (?, ?)').run('p2', 'Two');
    integrity = db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]);
    projectColumns = db.prepare('PRAGMA table_info("projects")').all().map((row) => row.name);
  } finally {
    db.close();
  }
  assert.deepEqual(integrity, ['ok'], 'the malformed fixture must still be valid SQLite');
  assert.equal(projectColumns.includes('workspace_id'), false);
  const malformedSource = snapshotTree(fx.sourceDir);

  const run = runMigration({ source: fx.sourceDir, target: fx.targetDir });
  assertRunFailed(run);
  assertNoPublishedTarget(fx);
  assert.deepEqual(snapshotTree(fx.sourceDir), malformedSource, 'malformed legacy source was changed');
});

test('a valid SQLite DB with no legacy schema is rejected before publish', () => {
  const root = makeTempDir('shall-data-migration-empty-');
  const sourceDir = join(root, 'legacy', 'data');
  const targetDir = join(root, 'application-support', 'data');
  const sourceDb = join(sourceDir, 'shall-control-center.db');
  mkdirSync(sourceDir, { recursive: true });
  const db = new DatabaseSync(sourceDb);
  let integrity;
  try {
    db.exec('CREATE TABLE unrelated (id TEXT PRIMARY KEY);');
    db.prepare('INSERT INTO unrelated (id) VALUES (?)').run('x');
    integrity = db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]);
  } finally {
    db.close();
  }
  assert.deepEqual(integrity, ['ok'], 'the empty-schema fixture must be valid SQLite, not corrupt');
  const before = snapshotTree(sourceDir);

  const run = runMigration({ source: sourceDir, target: targetDir });
  assertRunFailed(run);
  assertNoPublishedTarget({
    targetDir,
    targetDb: join(targetDir, 'shall-control-center.db'),
    manifestPath: join(targetDir, 'data-migration-manifest.json'),
  });
  assert.deepEqual(snapshotTree(sourceDir), before, 'invalid legacy source was changed');
});

test('a source attachment symlink is refused and outside bytes are not copied', () => {
  const fx = createLegacyFixture();
  const outsideDir = join(fx.root, 'outside-source');
  mkdirSync(outsideDir);
  const outsideFile = join(outsideDir, 'outside-secret.txt');
  writeFileSync(outsideFile, 'outside bytes that must never be read or copied\n');
  const outsideBefore = snapshotTree(outsideDir);
  symlinkSync(outsideFile, join(fx.attachmentsDir, 'outside-link'));
  const sourceWithLink = snapshotTree(fx.sourceDir);

  const run = runMigration({ source: fx.sourceDir, target: fx.targetDir });
  assertRunFailed(run);
  assert.match(run.stderr + run.stdout, /symlink|symbolic link/i);
  assertNoPublishedTarget(fx);
  assert.equal(existsSync(join(fx.targetDir, 'attachments', 'outside-link')), false);
  assert.deepEqual(snapshotTree(outsideDir), outsideBefore, 'outside symlink target was modified');
  assert.deepEqual(snapshotTree(fx.sourceDir), sourceWithLink, 'legacy source files changed');
});

test('a target attachment path through an outside symlink is refused and outside stays empty', () => {
  const fx = createLegacyFixture();
  const outsideDir = join(fx.root, 'outside-target');
  mkdirSync(outsideDir);
  const outsideBefore = snapshotTree(outsideDir);
  mkdirSync(join(fx.targetDir, 'attachments'), { recursive: true });
  symlinkSync(outsideDir, join(fx.targetDir, 'attachments', 'nested'), 'dir');

  const run = runMigration({ source: fx.sourceDir, target: fx.targetDir });
  assertRunFailed(run);
  assert.equal(existsSync(fx.targetDb), false, 'target DB must not be published');
  assert.equal(existsSync(fx.manifestPath), false, 'manifest must not be written');
  assert.deepEqual(snapshotTree(outsideDir), outsideBefore, 'outside directory received migrated bytes');
  assert.equal(existsSync(join(outsideDir, 'notes.txt')), false);
  assert.deepEqual(snapshotTree(fx.sourceDir), fx.sourceSnapshot, 'legacy source files changed');
});

test('an existing target attachment with different bytes fails without overwriting it or publishing DB/manifest', () => {
  const fx = createLegacyFixture();
  const conflictingPath = join(fx.targetDir, 'attachments', 'nested', 'notes.txt');
  const conflictingBytes = Buffer.from('preexisting target bytes that must be preserved\n');
  mkdirSync(dirname(conflictingPath), { recursive: true });
  writeFileSync(conflictingPath, conflictingBytes);

  const run = runMigration({ source: fx.sourceDir, target: fx.targetDir });
  assertRunFailed(run);
  assert.equal(existsSync(fx.targetDb), false, 'target DB must not be published');
  assert.equal(existsSync(fx.manifestPath), false, 'manifest must not be written');
  assert.deepEqual(readFileSync(conflictingPath), conflictingBytes, 'conflicting target bytes were overwritten');
  assert.deepEqual(snapshotTree(fx.sourceDir), fx.sourceSnapshot, 'legacy source files changed');
});

test('an existing target DB without a valid manifest is rejected and preserved', () => {
  const fx = createLegacyFixture();
  mkdirSync(fx.targetDir, { recursive: true });
  copyFileSync(fx.sourceDb, fx.targetDb);
  const targetDbBefore = hashFile(fx.targetDb);

  const run = runMigration({ source: fx.sourceDir, target: fx.targetDir });
  assertRunFailed(run);
  assert.equal(existsSync(fx.manifestPath), false, 'a manifest must not be invented for the existing DB');
  assert.equal(hashFile(fx.targetDb), targetDbBefore, 'existing target DB was overwritten or removed');
  assert.deepEqual(snapshotTree(fx.sourceDir), fx.sourceSnapshot, 'legacy source files changed');
});

test('an already-migrated target with a missing attachment is rejected and preserved', () => {
  const fx = createLegacyFixture();
  const first = runMigration({ source: fx.sourceDir, target: fx.targetDir });
  assert.equal(first.status, 0, describeRun(first));
  const missing = join(fx.targetDir, 'attachments', 'blob.bin');
  removeInTemp(missing);
  const manifestBefore = readFileSync(fx.manifestPath, 'utf8');
  const targetDbBefore = hashFile(fx.targetDb);

  const run = runMigration({ source: fx.sourceDir, target: fx.targetDir });
  assertRunFailed(run);
  assert.equal(existsSync(missing), false, 'a missing target attachment must not be silently recreated');
  assert.equal(readFileSync(fx.manifestPath, 'utf8'), manifestBefore, 'manifest was changed');
  assert.equal(hashFile(fx.targetDb), targetDbBefore, 'target DB was changed');
  assert.deepEqual(snapshotTree(fx.sourceDir), fx.sourceSnapshot, 'legacy source files changed');
});

test('an already-migrated target with modified attachment bytes is rejected and preserved', () => {
  const fx = createLegacyFixture();
  const first = runMigration({ source: fx.sourceDir, target: fx.targetDir });
  assert.equal(first.status, 0, describeRun(first));
  const tamperedPath = join(fx.targetDir, 'attachments', 'blob.bin');
  const tamperedBytes = Buffer.from('tampered target bytes with the same file count\n');
  writeFileSync(tamperedPath, tamperedBytes);
  const manifestBefore = readFileSync(fx.manifestPath, 'utf8');
  const targetDbBefore = hashFile(fx.targetDb);

  const run = runMigration({ source: fx.sourceDir, target: fx.targetDir });
  assertRunFailed(run);
  assert.deepEqual(readFileSync(tamperedPath), tamperedBytes, 'tampered target bytes were overwritten');
  assert.equal(readFileSync(fx.manifestPath, 'utf8'), manifestBefore, 'manifest was changed');
  assert.equal(hashFile(fx.targetDb), targetDbBefore, 'target DB was changed');
  assert.deepEqual(snapshotTree(fx.sourceDir), fx.sourceSnapshot, 'legacy source files changed');
});

test('resolveDataDir honors SHALL_DATA_DIR and keeps the platform default outside the checkout', () => {
  const root = makeTempDir('shall-data-dir-resolver-');
  const override = join(root, 'override-data');
  const platformEnv = {
    SHALL_DATA_DIR: override,
    XDG_DATA_HOME: join(root, 'xdg-data'),
    LOCALAPPDATA: join(root, 'local-app-data'),
  };
  assert.equal(resolveDataDir(platformEnv), override);
  assert.equal(resolveDataDir({ SHALL_DATA_DIR: 'relative-data' }), resolve('relative-data'));
  assert.equal(isAbsolute(resolveDataDir({ SHALL_DATA_DIR: 'relative-data' })), true);

  const home = homedir();
  let expectedDefault;
  if (process.platform === 'darwin') {
    expectedDefault = join(home, 'Library', 'Application Support', 'shall-control-center', 'data');
    assert.equal(resolveDataDir({}), expectedDefault);
    assert.equal(resolveDataDir({ SHALL_DATA_DIR: '' }), expectedDefault);
  } else if (process.platform === 'win32') {
    expectedDefault = join(home, 'AppData', 'Local', 'shall-control-center', 'data');
    assert.equal(resolveDataDir({}), expectedDefault);
    const localAppData = join(root, 'LocalAppData');
    assert.equal(
      resolveDataDir({ LOCALAPPDATA: localAppData }),
      join(localAppData, 'shall-control-center', 'data'),
    );
  } else {
    expectedDefault = join(home, '.local', 'share', 'shall-control-center', 'data');
    assert.equal(resolveDataDir({}), expectedDefault);
    const xdgDataHome = join(root, 'xdg-data');
    assert.equal(
      resolveDataDir({ XDG_DATA_HOME: xdgDataHome }),
      join(xdgDataHome, 'shall-control-center', 'data'),
    );
  }
  assert.equal(isAbsolute(expectedDefault), true);
  assert.equal(expectedDefault.endsWith(join('shall-control-center', 'data')), true);
  assert.equal(
    expectedDefault.startsWith(`${REPO_ROOT}${sep}`),
    false,
    'default mutable data must stay outside the source checkout',
  );
});

test('the script resolves its default --target from SHALL_DATA_DIR', () => {
  const fx = createLegacyFixture();
  const resolvedTarget = join(fx.root, 'isolated-app-support', 'data');
  const run = runMigration({
    source: fx.sourceDir,
    env: { SHALL_DATA_DIR: resolvedTarget },
  });
  assert.equal(run.signal, null, describeRun(run));
  assert.equal(run.status, 0, describeRun(run));
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.target, resolvedTarget);
  assert.equal(existsSync(join(resolvedTarget, 'shall-control-center.db')), true);
  assert.equal(existsSync(join(resolvedTarget, 'data-migration-manifest.json')), true);
  assert.equal(existsSync(fx.targetDb), false, 'the explicit fixture target must not be used');
  const manifest = JSON.parse(
    readFileSync(join(resolvedTarget, 'data-migration-manifest.json'), 'utf8'),
  );
  assert.equal(manifest.target.dataDir, resolvedTarget);
  assert.equal(manifest.target.db, join(resolvedTarget, 'shall-control-center.db'));
  assert.deepEqual(snapshotTree(fx.sourceDir), fx.sourceSnapshot, 'legacy source files changed');
});
