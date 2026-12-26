#!/usr/bin/env node
// Reversible migration of mutable state out of the iCloud-synced source tree
// into the machine-local application-support directory.
//
// Safety properties:
// - legacy files are never modified or deleted;
// - source and target schema are validated before anything is published;
// - database, attachments, migrations and manifest are prepared in a private
//   staging directory, then published together (single directory rename when
//   the target is new; DB is published last for an existing target directory);
// - a target without a verified manifest/attachments is never reported as
//   successfully migrated.
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { resolveDataDir } from '../apps/local-runtime/src/brand.js';
import { openStore, migrate } from '@shall/shall-store';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..');
const argv = process.argv.slice(2);
const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const sourceDir = resolve(arg('--source') ?? join(repo, 'data'));
const targetDir = resolve(arg('--target') ?? resolveDataDir());
const applyMigrations = argv.includes('--migrate');
const sourceDb = join(sourceDir, 'shall-control-center.db');
const targetDb = join(targetDir, 'shall-control-center.db');
const manifestPath = join(targetDir, 'data-migration-manifest.json');
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

const REQUIRED_SCHEMA = {
  schema_migrations: ['version'],
  tenants: ['id', 'slug', 'name'],
  organizations: ['id', 'tenant_id', 'name'],
  workspaces: ['id', 'org_id', 'name'],
  projects: ['id', 'workspace_id', 'name', 'kind'],
  prompt_runs: ['id', 'project_id', 'prompt_text', 'status'],
  attachments: ['id', 'project_id', 'filename', 'path', 'sha256'],
  repositories: ['id', 'project_id', 'name', 'local_path'],
  providers: ['id', 'kind', 'auth_status'],
  work_items: ['id', 'project_id', 'stage'],
};

function validateSchema(db, label) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
  for (const [table, requiredColumns] of Object.entries(REQUIRED_SCHEMA)) {
    if (!tables.has(table)) throw new Error(`${label} schema is missing required table '${table}'`);
    const cols = new Set(db.prepare(`PRAGMA table_info("${table}")`).all().map((r) => r.name));
    for (const col of requiredColumns) {
      if (!cols.has(col)) throw new Error(`${label} schema table '${table}' is missing required column '${col}'`);
    }
  }
  if (db.prepare('SELECT COUNT(*) c FROM schema_migrations').get().c < 1) {
    throw new Error(`${label} schema has no applied migration records`);
  }
}

function tableCounts(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
    if (integrity.length !== 1 || integrity[0] !== 'ok') throw new Error(`integrity_check failed for ${dbPath}: ${integrity.join('; ')}`);
    validateSchema(db, dbPath);
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
    const counts = {};
    for (const name of names) counts[name] = db.prepare(`SELECT COUNT(*) c FROM "${name.replaceAll('"', '""')}"`).get().c;
    return { integrity: 'ok', counts };
  } finally { db.close(); }
}

function hashAttachmentTree(dir) {
  const hashes = {};
  let files = 0, bytes = 0;
  if (!existsSync(dir)) return { files, bytes, hashes };
  const rootStat = lstatSync(dir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error('refusing symlink or non-directory in attachment tree');
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const abs = join(current, entry.name);
      const rel = relative(dir, abs).replaceAll('\\', '/');
      if (entry.isSymbolicLink()) throw new Error(`refusing symlink in attachment tree: ${rel}`);
      if (entry.isDirectory()) visit(abs);
      else if (entry.isFile()) { hashes[rel] = sha256(abs); files++; bytes += statSync(abs).size; }
    }
  };
  visit(dir);
  return { files, bytes, hashes };
}

function copyAttachments(src, dst) {
  if (!existsSync(src)) return { files: 0, bytes: 0, verified: true };
  if (existsSync(dst)) {
    const dstStat = lstatSync(dst);
    if (dstStat.isSymbolicLink() || !dstStat.isDirectory()) throw new Error(`refusing symlink or non-directory attachment target: ${dst}`);
  }
  mkdirSync(dst, { recursive: true });
  let files = 0, bytes = 0;
  const hashes = {};
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const from = join(dir, entry.name);
      const rel = relative(src, from);
      const to = join(dst, rel);
      if (entry.isSymbolicLink()) throw new Error(`refusing to migrate symlink attachment: ${rel}`);
      if (entry.isDirectory()) {
        if (existsSync(to)) {
          const toStat = lstatSync(to);
          if (toStat.isSymbolicLink() || !toStat.isDirectory()) throw new Error(`refusing symlink or non-directory attachment target: ${rel}`);
        }
        mkdirSync(to, { recursive: true });
        visit(from);
      }
      else if (entry.isFile()) {
        if (existsSync(to)) {
          const toStat = lstatSync(to);
          if (toStat.isSymbolicLink() || !toStat.isFile()) throw new Error(`refusing symlink or non-file attachment target: ${rel}`);
        }
        const fromHash = sha256(from), toHash = existsSync(to) ? sha256(to) : null;
        if (existsSync(to)) {
          if (toHash !== fromHash) throw new Error(`attachment target already exists with different bytes: ${rel}`);
        } else copyFileSync(from, to);
        if (sha256(to) !== fromHash) throw new Error(`attachment copy hash mismatch: ${rel}`);
        const relKey = rel.replaceAll('\\', '/');
        hashes[relKey] = fromHash;
        files++; bytes += statSync(to).size;
      }
    }
  };
  visit(src);
  return { files, bytes, verified: true, hashes };
}

if (!existsSync(sourceDb)) throw new Error(`legacy database not found: ${sourceDb}`);
if (sourceDir === targetDir) throw new Error('source and target data directories must differ');
mkdirSync(dirname(targetDir), { recursive: true });
if (existsSync(targetDir)) {
  const targetStat = lstatSync(targetDir);
  if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) throw new Error('refusing symlink or non-directory migration target');
}

// Idempotent path: only accept an already-published target if it is a coherent
// verified migration, not a half-published directory from an interrupted run.
if (existsSync(targetDb)) {
  const check = tableCounts(targetDb);
  if (!existsSync(manifestPath)) throw new Error(`target database exists without migration manifest: ${manifestPath}; refusing to report success`);
  let manifest;
  try { manifest = JSON.parse(readFileSync(manifestPath, 'utf8')); }
  catch { throw new Error('migration manifest is unreadable or invalid JSON'); }
  if (manifest?.reversible !== true || manifest?.target?.dataDir !== targetDir) throw new Error('migration manifest does not describe this target');
  const actual = hashAttachmentTree(join(targetDir, 'attachments'));
  const actualFiles = actual.files;
  const expectedFiles = Number(manifest.attachments?.files ?? 0);
  if (actualFiles < expectedFiles) throw new Error(`migration manifest expects ${expectedFiles} attachments but only ${actualFiles} exist`);
  if (manifest.attachments && Object.hasOwn(manifest.attachments, 'hashes')) {
    for (const [rel, hash] of Object.entries(manifest.attachments.hashes)) {
      if (actual.hashes[rel] !== hash) throw new Error(`migrated attachment is missing or changed: ${rel}`);
    }
  } else if (expectedFiles > 0) {
    // Backward compatibility for manifests written before per-file hashes were
    // added: verify against the untouched source attachment tree.
    if (!existsSync(join(sourceDir, 'attachments'))) {
      throw new Error('cannot verify legacy migration manifest: no per-file hashes and source attachments are unavailable');
    }
    const sourceTree = hashAttachmentTree(join(sourceDir, 'attachments'));
    if (sourceTree.files < expectedFiles) throw new Error('legacy source attachments are fewer than the migration manifest recorded');
    for (const [rel, hash] of Object.entries(sourceTree.hashes)) {
      if (actual.hashes[rel] !== hash) throw new Error(`migrated attachment differs from preserved source: ${rel}`);
    }
  }
  console.log(JSON.stringify({
    target: targetDir, alreadyMigrated: true, integrity: check.integrity, tables: Object.keys(check.counts).length,
    attachmentFiles: actualFiles, manifestPath,
  }, null, 2));
  process.exit(0);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupDir = join(dirname(targetDir), 'backups', `data-migration-${stamp}`);
const stageDir = join(dirname(targetDir), `.${basename(targetDir)}.stage-${process.pid}-${randomUUID().slice(0, 8)}`);
const stageDb = join(stageDir, 'shall-control-center.db');
const stageAttachments = join(stageDir, 'attachments');
const stageManifest = join(stageDir, 'data-migration-manifest.json');
let published = false;

try {
  // 1) Validate and snapshot the source before creating any target artifacts.
  const sdb = new DatabaseSync(sourceDb);
  let before;
  try {
    const check = sdb.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
    if (check.length !== 1 || check[0] !== 'ok') throw new Error(`legacy DB integrity_check failed: ${check.join('; ')}`);
    validateSchema(sdb, 'legacy DB');
    before = tableCounts(sourceDb);
    mkdirSync(backupDir, { recursive: true });
    mkdirSync(stageDir, { recursive: true });
    const backupDb = join(backupDir, 'legacy-consistent.sqlite');
    sdb.exec(`VACUUM INTO '${backupDb.replaceAll("'", "''")}'`);
    sdb.exec(`VACUUM INTO '${stageDb.replaceAll("'", "''")}'`);
  } finally { try { sdb.close(); } catch { /* already closed */ } }

  const stagedCheck = tableCounts(stageDb);
  for (const [name, count] of Object.entries(before.counts)) {
    if (stagedCheck.counts[name] !== count) throw new Error(`table count mismatch for ${name}: ${count} != ${stagedCheck.counts[name]}`);
  }

  // 2) Attachments are copied into staging and hash-verified; a symlink or
  // conflicting existing target fails before anything is published.
  const attachments = copyAttachments(join(sourceDir, 'attachments'), stageAttachments);

  // 3) Apply versioned migrations to the staged DB only.
  let migrationsApplied = [];
  if (applyMigrations) {
    const db = openStore(stageDb);
    try { migrationsApplied = migrate(db); } finally { db.close(); }
  }
  const after = tableCounts(stageDb);
  const manifest = {
    migratedAt: new Date().toISOString(),
    source: { dataDir: sourceDir, db: sourceDb, dbSha256: sha256(sourceDb), counts: before.counts, untouched: true },
    target: { dataDir: targetDir, db: targetDb, dbSha256: sha256(stageDb), counts: after.counts },
    backup: { dir: backupDir, db: join(backupDir, 'legacy-consistent.sqlite'), notes: 'A pre-change backup is retained separately.' },
    attachments,
    migrationsApplied,
    reversible: true,
    rollback: 'Stop Vanthor, set SHALL_DATA_DIR to the source data directory (or restore the backup), and restart. Source files were not modified or deleted.',
  };
  writeFileSync(stageManifest, JSON.stringify(manifest, null, 2));

  // 4) Publish. New target: one atomic directory rename. Existing non-empty
  // target directory: verify/copy attachments first, publish DB, then manifest;
  // remove the just-published DB if manifest publication fails.
  if (!existsSync(targetDir)) {
    renameSync(stageDir, targetDir);
    published = true;
  } else {
    if (existsSync(targetDb)) throw new Error('target database appeared during migration; refusing to overwrite');
    copyAttachments(stageAttachments, join(targetDir, 'attachments'));
    renameSync(stageDb, targetDb);
    try { renameSync(stageManifest, manifestPath); }
    catch (error) { rmSync(targetDb, { force: true }); throw error; }
    rmSync(stageDir, { recursive: true, force: true });
    published = true;
  }

  console.log(JSON.stringify({
    target: targetDir, alreadyMigrated: false, integrityBefore: before.integrity, integrityAfter: after.integrity,
    tables: Object.keys(after.counts).length, attachments, migrationsApplied, backupDir, manifestPath,
  }, null, 2));
} finally {
  if (!published && existsSync(stageDir)) {
    try { rmSync(stageDir, { recursive: true, force: true }); } catch { /* best-effort cleanup of our private staging dir */ }
  }
}
