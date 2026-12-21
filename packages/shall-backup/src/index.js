// shall-backup — spec §142–§145.
// - Consistent SQLite snapshots (VACUUM INTO inside a transaction-safe path).
// - AES-256-GCM encrypted archives (scrypt-derived key from a passphrase).
// - Key management: the passphrase/recovery key is NEVER written to disk by
//   this package — the sole key must not live on the backed-up machine (§144).
// - Integrity: SHA-256 over manifest + payload; verified on every restore.
// - Portable recovery manifest (§145): versions, schema, runtimes, counts.
// - Backups never include plain credentials (§143): the device-agent state
//   dir and any *.pem/secret files are excluded by construction (we back up
//   the canonical DB and whitelisted docs only).

import { createHash, randomBytes, scryptSync, createCipheriv, createDecipheriv } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync, existsSync, renameSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

const MAGIC = 'SHALLBACKUP1';

function sha256(buf) { return createHash('sha256').update(buf).digest('hex'); }

export function deriveKey(passphrase, salt) {
  assertPassphrase(passphrase);
  return scryptSync(passphrase, salt, 32);
}

export function assertPassphrase(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < 12) throw new Error('backup passphrase must be at least 12 characters (and must be stored off-device)');
}

export function encrypt(payload, passphrase) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = deriveKey(passphrase, salt);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(payload), cipher.final()]);
  return Buffer.concat([Buffer.from(MAGIC), salt, iv, cipher.getAuthTag(), encrypted]);
}

export function decrypt(archive, passphrase) {
  if (archive.subarray(0, MAGIC.length).toString() !== MAGIC) throw new Error('not a shall backup archive');
  const off = MAGIC.length;
  const salt = archive.subarray(off, off + 16);
  const iv = archive.subarray(off + 16, off + 28);
  const tag = archive.subarray(off + 28, off + 44);
  const data = archive.subarray(off + 44);
  const key = deriveKey(passphrase, salt);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]); // throws on tamper
}

/** §145 portable recovery manifest, computed from real state only. */
export function buildRecoveryManifest({ db, appVersion = '0.1.0' }) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((r) => r.name);
  const migrations = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
  const counts = {};
  for (const t of ['projects', 'repositories', 'work_items', 'devices', 'models', 'knowledge_records', 'checkpoints', 'approvals', 'audit_events']) {
    counts[t] = tables.includes(t) ? db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c : 0;
  }
  return {
    format: 'shall-recovery-manifest', version: 1,
    app: { name: 'Shall Control Center', version: appVersion },
    foundation: { cezar: { version: '0.21.0', sha: 'c5385ca4e242e452e0c80e5a6f2e047d4c390f1d' } },
    runtimes: { node: process.version, sqlite: 'node:sqlite' },
    schema: { migrations, tables },
    counts,
    createdAt: new Date().toISOString(),
  };
}

/** Collect attachment bytes for the encrypted payload. Symlinks are refused. */
function collectAttachmentFiles(root, { maxTotalBytes = 1024 * 1024 * 1024 } = {}) {
  if (!existsSync(root)) return [];
  const rootStat = lstatSync(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error('refusing symlink or non-directory attachments root');
  const files = [];
  let total = 0;
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = join(dir, entry.name);
      const rel = abs.slice(root.length + 1).split('\\').join('/');
      if (entry.isSymbolicLink()) throw new Error(`refusing symlink attachment: ${rel}`);
      if (entry.isDirectory()) { visit(abs); continue; }
      if (!entry.isFile()) continue;
      const st = lstatSync(abs);
      if (st.isSymbolicLink() || !st.isFile()) throw new Error(`refusing non-regular attachment: ${rel}`);
      if (total + st.size > maxTotalBytes) throw new Error(`attachments exceed the ${maxTotalBytes} byte backup payload limit`);
      const bytes = readFileSync(abs);
      files.push({ path: rel, size: bytes.length, sha256: sha256(bytes), base64: bytes.toString('base64') });
      total += bytes.length;
    }
  };
  visit(root);
  return files;
}

function decodeAttachmentFiles(files) {
  if (files == null) return [];
  if (!Array.isArray(files)) throw new Error('backup attachment manifest is invalid');
  const out = [];
  for (const item of files) {
    if (!item || typeof item !== 'object') throw new Error('backup attachment entry is invalid');
    const rel = item.path;
    if (typeof rel !== 'string' || !rel || rel.startsWith('/') || rel.includes('\\') || rel.includes('\0')
      || rel.split('/').some((part) => part === '' || part === '.' || part === '..')) {
      throw new Error(`backup attachment path is unsafe: ${String(rel)}`);
    }
    const buf = Buffer.from(String(item.base64 ?? ''), 'base64');
    if (buf.length !== item.size || sha256(buf) !== item.sha256) throw new Error(`backup attachment integrity failed: ${rel}`);
    out.push({ path: rel, bytes: buf });
  }
  return out;
}

/** Create an encrypted backup: consistent DB snapshot + manifest → one archive file. */
export function createBackup({ dbPath, outDir, passphrase, keepLast = 10 }) {
  // Validate before touching the filesystem. A failed passphrase check must
  // never leave a plaintext SQLite snapshot behind in the output directory.
  assertPassphrase(passphrase);
  mkdirSync(outDir, { recursive: true });
  const id = `bkp_${new Date().toISOString().replace(/[:.]/g, '-')}_${randomUUID().slice(0, 6)}`;
  const snapshot = join(outDir, `${id}.snapshot.db`);
  let src = null, db = null;
  let result;
  try {
    // Consistent snapshot without reading the live file mid-write.
    src = new DatabaseSync(dbPath);
    src.exec(`VACUUM INTO '${snapshot.replace(/'/g, "''")}'`);
    src.close();
    src = null;
    const dbBytes = readFileSync(snapshot);
    db = new DatabaseSync(snapshot);
    const manifest = buildRecoveryManifest({ db });
    db.close();
    db = null;
    // Attachments live next to the DB under the runtime data directory. They
    // are encrypted inside the same archive so restore does not silently lose
    // uploaded evidence. Only regular files under <dataDir>/attachments are read.
    const attachmentFiles = collectAttachmentFiles(join(dirname(dbPath), 'attachments'));
    const payload = Buffer.from(JSON.stringify({
      manifest,
      dbSha256: sha256(dbBytes),
      dbBase64: dbBytes.toString('base64'),
      files: attachmentFiles,
    }));
    const archive = encrypt(payload, passphrase);
    const archivePath = join(outDir, `${id}.shallbak`);
    writeFileSync(archivePath, archive);
    result = {
      id, path: archivePath, bytes: archive.length, dbSha256: sha256(dbBytes), manifestCounts: manifest.counts,
      files: attachmentFiles.length, filesBytes: attachmentFiles.reduce((n, f) => n + f.size, 0),
    };
  } finally {
    try { src?.close(); } catch { /* already closed */ }
    try { db?.close(); } catch { /* already closed */ }
    // The plaintext snapshot is a temporary artifact only. Always remove it,
    // including when encryption or archive writing fails.
    try { if (existsSync(snapshot)) rmSync(snapshot, { force: true }); } catch { /* best effort */ }
  }
  applyRetention(outDir, keepLast);
  return result;
}

export function verifyBackup(archivePath, passphrase) {
  const payload = decrypt(readFileSync(archivePath), passphrase); // GCM tag verifies integrity
  const parsed = JSON.parse(payload.toString());
  const ok = sha256(Buffer.from(parsed.dbBase64, 'base64')) === parsed.dbSha256;
  if (!ok) throw new Error('backup payload hash mismatch');
  const files = decodeAttachmentFiles(parsed.files);
  return { ok: true, manifest: parsed.manifest, dbSha256: parsed.dbSha256, fileCount: files.length };
}

/** Restore a backup into a target directory. Returns the restored db path. */
export function restoreBackup(archivePath, passphrase, targetDir) {
  const { manifest } = verifyBackup(archivePath, passphrase);
  const parsed = JSON.parse(decrypt(readFileSync(archivePath), passphrase).toString());
  if (sha256(Buffer.from(parsed.dbBase64, 'base64')) !== parsed.dbSha256) throw new Error('backup payload hash mismatch');
  const files = decodeAttachmentFiles(parsed.files);
  mkdirSync(targetDir, { recursive: true });
  const out = join(targetDir, 'shall-control-center.db');
  const tmp = join(targetDir, `.restore-${randomUUID()}.tmp`);
  writeFileSync(tmp, Buffer.from(parsed.dbBase64, 'base64'));
  let db = null;
  const createdAttachments = [];
  try {
    // Validate the restored database before publishing the final filename.
    db = new DatabaseSync(tmp);
    const integrity = db.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
    if (integrity.length !== 1 || integrity[0] !== 'ok') throw new Error(`restored database integrity_check failed: ${integrity.join('; ')}`);
    const migrations = db.prepare('SELECT COUNT(*) c FROM schema_migrations').get().c;
    const expected = manifest?.schema?.migrations?.length;
    if (Number.isInteger(expected) && migrations !== expected) {
      throw new Error(`restored database migration count ${migrations} does not match backup manifest ${expected}`);
    }
    const foreignKeyIssues = db.prepare('PRAGMA foreign_key_check').all();
    if (foreignKeyIssues.length) throw new Error(`restored database has ${foreignKeyIssues.length} foreign-key violation(s)`);
    db.close();
    db = null;
    if (files.length) {
      const attachmentRoot = join(targetDir, 'attachments');
      if (existsSync(attachmentRoot)) {
        const st = lstatSync(attachmentRoot);
        if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('refusing symlink or non-directory restore attachments root');
      }
      mkdirSync(attachmentRoot, { recursive: true });
      for (const file of files) {
        const outFile = join(attachmentRoot, ...file.path.split('/'));
        if (existsSync(outFile)) {
          const existing = readFileSync(outFile);
          if (sha256(existing) !== file.sha256) throw new Error(`restore attachment target exists with different bytes: ${file.path}`);
          continue;
        }
        mkdirSync(dirname(outFile), { recursive: true });
        writeFileSync(outFile, file.bytes);
        createdAttachments.push(outFile);
      }
    }
    renameSync(tmp, out);
    return { restored: out, migrations, manifestCounts: manifest.counts, filesRestored: files.length };
  } catch (error) {
    try { db?.close(); } catch { /* already closed */ }
    try { rmSync(tmp, { force: true }); } catch { /* best effort */ }
    for (const file of createdAttachments) { try { rmSync(file, { force: true }); } catch { /* best effort */ } }
    throw error;
  }
}

export function applyRetention(outDir, keepLast) {
  const archives = readdirSync(outDir).filter((f) => f.endsWith('.shallbak')).sort();
  while (archives.length > keepLast) {
    const f = archives.shift();
    rmSync(join(outDir, f));
  }
}

export function listBackups(outDir) {
  if (!existsSync(outDir)) return [];
  return readdirSync(outDir).filter((f) => f.endsWith('.shallbak')).sort().map((f) => ({
    file: f, bytes: statSync(join(outDir, f)).size, createdAt: statSync(join(outDir, f)).birthtime,
  }));
}
