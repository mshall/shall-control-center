#!/usr/bin/env node
// Reversible migration of mutable state out of the iCloud-synced source tree
// into the machine-local application-support directory.
//
// The legacy files are never deleted or modified. A consistent SQLite snapshot
// is taken with VACUUM INTO, both databases are integrity-checked and their
// table counts compared before the target becomes live. Attachment bytes are
// copied and individually SHA-256 verified.
import {
  copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, relative, resolve } from 'node:path';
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
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

function tableCounts(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
    if (integrity.length !== 1 || integrity[0] !== 'ok') throw new Error(`integrity_check failed for ${dbPath}: ${integrity.join('; ')}`);
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
    const counts = {};
    for (const name of names) counts[name] = db.prepare(`SELECT COUNT(*) c FROM "${name.replaceAll('"', '""')}"`).get().c;
    return { integrity: 'ok', counts };
  } finally { db.close(); }
}

function copyAttachments(src, dst) {
  if (!existsSync(src)) return { files: 0, bytes: 0, verified: true };
  mkdirSync(dst, { recursive: true });
  let files = 0, bytes = 0;
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const from = join(dir, entry.name);
      const rel = relative(src, from);
      const to = join(dst, rel);
      if (entry.isDirectory()) { mkdirSync(to, { recursive: true }); visit(from); }
      else if (entry.isFile()) {
        const fromHash = sha256(from), toHash = existsSync(to) ? sha256(to) : null;
        if (existsSync(to)) {
          if (toHash !== fromHash) throw new Error(`attachment target already exists with different bytes: ${rel}`);
        } else copyFileSync(from, to);
        if (sha256(to) !== fromHash) throw new Error(`attachment copy hash mismatch: ${rel}`);
        files++; bytes += statSync(to).size;
      } else if (entry.isSymbolicLink()) {
        throw new Error(`refusing to migrate symlink attachment: ${rel}`);
      }
    }
  };
  visit(src);
  return { files, bytes, verified: true };
}

if (!existsSync(sourceDb)) throw new Error(`legacy database not found: ${sourceDb}`);
mkdirSync(targetDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupDir = join(dirname(targetDir), 'backups', `data-migration-${stamp}`);
mkdirSync(backupDir, { recursive: true });
const manifestPath = join(targetDir, 'data-migration-manifest.json');

if (existsSync(targetDb)) {
  const check = tableCounts(targetDb);
  const attachments = existsSync(join(targetDir, 'attachments')) ? readdirSync(join(targetDir, 'attachments')).length : 0;
  console.log(JSON.stringify({ target: targetDir, alreadyMigrated: true, integrity: check.integrity, tables: Object.keys(check.counts).length, attachmentTopLevelEntries: attachments, manifestPath: existsSync(manifestPath) ? manifestPath : null }, null, 2));
  process.exit(0);
}

// 1) Consistent snapshot + explicit backup copy in app-support backups.
const sdb = new DatabaseSync(sourceDb);
let before;
try {
  const check = sdb.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
  if (check.length !== 1 || check[0] !== 'ok') throw new Error(`legacy DB integrity_check failed: ${check.join('; ')}`);
  before = tableCounts(sourceDb);
  const backupDb = join(backupDir, 'legacy-consistent.sqlite');
  sdb.exec(`VACUUM INTO '${backupDb.replaceAll("'", "''")}'`);
  const tmpTarget = `${targetDb}.tmp-${process.pid}`;
  sdb.exec(`VACUUM INTO '${tmpTarget.replaceAll("'", "''")}'`);
  sdb.close();
  const targetCheck = tableCounts(tmpTarget);
  for (const [name, count] of Object.entries(before.counts)) {
    if (targetCheck.counts[name] !== count) throw new Error(`table count mismatch for ${name}: ${count} != ${targetCheck.counts[name]}`);
  }
  renameSync(tmpTarget, targetDb);
} catch (error) {
  try { sdb.close(); } catch { /* already closed */ }
  throw error;
}

// 2) Attachments: copy + hash verify (source is untouched).
const attachments = copyAttachments(join(sourceDir, 'attachments'), join(targetDir, 'attachments'));

// 3) Optionally apply versioned migrations to the target after the verified copy.
let migrationsApplied = [];
if (applyMigrations) {
  const db = openStore(targetDb);
  try { migrationsApplied = migrate(db); } finally { db.close(); }
}
const after = tableCounts(targetDb);
const manifest = {
  migratedAt: new Date().toISOString(),
  source: { dataDir: sourceDir, db: sourceDb, dbSha256: sha256(sourceDb), counts: before.counts, untouched: true },
  target: { dataDir: targetDir, db: targetDb, dbSha256: sha256(targetDb), counts: after.counts },
  backup: { dir: backupDir, db: join(backupDir, 'legacy-consistent.sqlite'), notes: 'Pre-existing pre-change backup is also retained separately.' },
  attachments,
  migrationsApplied,
  reversible: true,
  rollback: 'Stop Shall, set SHALL_DATA_DIR to the source data directory (or restore the backup), and restart. Source files were not modified or deleted.',
};
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
console.log(JSON.stringify({ target: targetDir, alreadyMigrated: false, integrityBefore: before.integrity, integrityAfter: after.integrity, tables: Object.keys(after.counts).length, attachments, migrationsApplied, backupDir, manifestPath }, null, 2));
