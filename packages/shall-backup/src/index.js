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
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync, existsSync, renameSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const MAGIC = 'SHALLBACKUP1';
const AUXILIARY_MAX_BYTES = 64 * 1024 * 1024;

/**
 * The ONLY profile files (besides attachments) that a backup may carry.
 * They are matched by exact name relative to the directory holding dbPath.
 * Anything else in that directory is deliberately not backed up.
 */
export const AUXILIARY_STORE_DEFINITIONS = Object.freeze([
  Object.freeze({ name: 'repair-audit.sqlite', kind: 'repair-audit-sqlite' }),
  Object.freeze({ name: 'plugin-connections.json', kind: 'plugin-connections-metadata' }),
]);
const REPAIR_AUDIT_REQUIRED_TABLES = Object.freeze(['repair_audit', 'repair_ledger']);
const CONNECTION_METADATA_FORMAT = 'shall.plugin-connections.metadata';
const CONNECTION_METADATA_VERSION = 1;
const SECRET_KEY_PARTS = new Set([
  'token', 'tokens', 'secret', 'secrets', 'password', 'passphrase', 'authorization',
  'cookie', 'cookies', 'verifier', 'nonce', 'apikey', 'privatekey', 'clientsecret',
]);

function sha256(buf) { return createHash('sha256').update(buf).digest('hex'); }

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function quoteSqliteIdentifier(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

function keyParts(key) {
  return String(key)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Reject credential-looking field names before they can enter an archive. */
function findSecretLikeKeys(value, path = '', found = []) {
  if (found.length >= 8) return found;
  if (Array.isArray(value)) {
    for (const item of value) {
      findSecretLikeKeys(item, path, found);
      if (found.length >= 8) break;
    }
    return found;
  }
  if (!isPlainObject(value)) return found;
  for (const [key, child] of Object.entries(value)) {
    const childPath = path ? `${path}.${key}` : key;
    if (keyParts(key).some((part) => SECRET_KEY_PARTS.has(part))) found.push(childPath);
    if (found.length >= 8) break;
    findSecretLikeKeys(child, childPath, found);
    if (found.length >= 8) break;
  }
  return found;
}

/** Validate a repair audit DB from the exact bytes that would be archived. */
function validateRepairAuditBytes(bytes) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-aux-audit-'));
  const path = join(dir, 'repair-audit.sqlite');
  let db = null;
  try {
    writeFileSync(path, bytes, { mode: 0o600 });
    try {
      db = new DatabaseSync(path, { readOnly: true });
      const integrity = db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]);
      if (integrity.length !== 1 || integrity[0] !== 'ok') {
        throw new Error(`repair-audit.sqlite integrity_check failed: ${integrity.join('; ')}`);
      }
      const names = db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      ).all().map((row) => row.name);
      for (const required of REPAIR_AUDIT_REQUIRED_TABLES) {
        if (!names.includes(required)) throw new Error(`repair-audit.sqlite is missing required table ${required}`);
      }
      const tables = names.map((name) => ({
        name, rows: db.prepare(`SELECT COUNT(*) AS c FROM ${quoteSqliteIdentifier(name)}`).get().c,
      }));
      return { integrity: 'ok', tables };
    } catch (error) {
      if (error instanceof Error && /^repair-audit\.sqlite (integrity_check failed|is missing required table)/.test(error.message)) {
        throw error;
      }
      throw new Error('repair-audit.sqlite is not a valid SQLite audit store');
    } finally {
      try { db?.close(); } catch { /* already closed */ }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Validate that plugin-connections.json is the allow-listed metadata envelope
 * and nothing credential-like. Credentials live only in the OS vault/keychain
 * and must never be copied into a backup.
 */
function validateConnectionMetadataBytes(bytes) {
  let doc;
  try { doc = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('plugin-connections.json is not valid JSON'); }
  if (!isPlainObject(doc)) throw new Error('plugin-connections.json must be a JSON object');
  if (doc.format !== CONNECTION_METADATA_FORMAT || doc.version !== CONNECTION_METADATA_VERSION) {
    throw new Error('plugin-connections.json has an unsupported metadata envelope');
  }
  const topKeys = new Set(['format', 'version', 'updatedAt', 'scopes', 'attempts']);
  for (const key of Object.keys(doc)) {
    if (!topKeys.has(key)) throw new Error(`plugin-connections.json has an unexpected field: ${key}`);
  }
  if (!Array.isArray(doc.scopes) || !Array.isArray(doc.attempts)) {
    throw new Error('plugin-connections.json scopes and attempts must be arrays');
  }
  const scopeKeys = new Set(['userKey', 'workspaceId', 'providerId', 'state']);
  const stateKeys = new Set(['version', 'connections', 'defaults', 'audit', 'attempts']);
  let connections = 0;
  let auditEntries = 0;
  for (const scope of doc.scopes) {
    if (!isPlainObject(scope) || !isPlainObject(scope.state)) {
      throw new Error('plugin-connections.json contains an invalid scope entry');
    }
    for (const key of Object.keys(scope)) {
      if (!scopeKeys.has(key)) throw new Error(`plugin-connections.json has an unexpected scope field: ${key}`);
    }
    for (const key of Object.keys(scope.state)) {
      if (!stateKeys.has(key)) throw new Error(`plugin-connections.json has an unexpected state field: ${key}`);
    }
    for (const field of ['connections', 'defaults', 'audit', 'attempts']) {
      if (scope.state[field] !== undefined && !Array.isArray(scope.state[field])) {
        throw new Error(`plugin-connections.json state.${field} must be an array`);
      }
    }
    connections += Array.isArray(scope.state.connections) ? scope.state.connections.length : 0;
    auditEntries += Array.isArray(scope.state.audit) ? scope.state.audit.length : 0;
  }
  const secretLikeKeys = findSecretLikeKeys(doc);
  if (secretLikeKeys.length) {
    throw new Error(`plugin-connections.json contains a credential-like field (${secretLikeKeys[0]}); refusing to back up non-metadata secrets`);
  }
  return {
    format: doc.format,
    version: doc.version,
    scopes: doc.scopes.length,
    attempts: doc.attempts.length,
    connections,
    auditEntries,
  };
}

function validateAuxiliaryBytes(def, bytes) {
  if (def.name === 'repair-audit.sqlite') return validateRepairAuditBytes(bytes);
  if (def.name === 'plugin-connections.json') return validateConnectionMetadataBytes(bytes);
  throw new Error(`unknown auxiliary profile store: ${def.name}`);
}

/**
 * Optional, allow-listed auxiliary stores next to the DB. Missing files are
 * recorded as present:false in the manifest. Present-but-invalid files fail
 * the backup (never silently dropped); symlinks and oversized files are refused.
 */
function collectAuxiliaryStores(dataDir) {
  const manifest = [];
  const payload = [];
  for (const def of AUXILIARY_STORE_DEFINITIONS) {
    const abs = join(dataDir, def.name);
    let stat;
    try { stat = lstatSync(abs); } catch (error) {
      if (error?.code === 'ENOENT') { manifest.push({ name: def.name, kind: def.kind, present: false }); continue; }
      throw error;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`refusing non-regular auxiliary profile store: ${def.name}`);
    }
    if (stat.size > AUXILIARY_MAX_BYTES) {
      throw new Error(`auxiliary profile store ${def.name} exceeds the ${AUXILIARY_MAX_BYTES} byte backup payload limit`);
    }
    const bytes = readFileSync(abs);
    if (bytes.length !== stat.size) throw new Error(`auxiliary profile store ${def.name} changed while reading`);
    const validation = validateAuxiliaryBytes(def, bytes);
    const entry = {
      name: def.name, kind: def.kind, present: true, bytes: bytes.length,
      sha256: sha256(bytes), validation,
    };
    manifest.push(entry);
    payload.push({ ...entry, base64: bytes.toString('base64') });
  }
  return { manifest, payload };
}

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
export function buildRecoveryManifest({ db, appVersion = '0.1.0', auxiliaryStores = [] }) {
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
    auxiliaryStores,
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

/**
 * Cross-check encrypted auxiliary-store bytes against the plaintext manifest
 * (the manifest has no base64). Old archives without `auxiliaryStores` verify
 * and restore exactly as before.
 */
function decodeAuxiliaryStores(parsed) {
  const manifestEntries = parsed?.manifest?.auxiliaryStores;
  const payloadEntries = parsed?.auxiliaryStores;
  if (manifestEntries === undefined && payloadEntries === undefined) return [];
  if (!Array.isArray(manifestEntries) || !Array.isArray(payloadEntries)) {
    throw new Error('backup auxiliary store manifest is invalid');
  }
  if (manifestEntries.length === 0 && payloadEntries.length === 0) return [];
  const definitions = new Map(AUXILIARY_STORE_DEFINITIONS.map((def) => [def.name, def]));
  if (manifestEntries.length !== definitions.size) throw new Error('backup auxiliary store manifest is incomplete');

  const payloadByName = new Map();
  for (const entry of payloadEntries) {
    if (!isPlainObject(entry)) throw new Error('backup auxiliary store payload entry is invalid');
    const def = definitions.get(entry.name);
    if (!def) throw new Error(`unknown auxiliary store in backup payload: ${String(entry.name)}`);
    if (payloadByName.has(entry.name)) throw new Error(`duplicate auxiliary store in backup payload: ${entry.name}`);
    if (entry.kind !== def.kind) throw new Error(`backup auxiliary store kind mismatch: ${entry.name}`);
    payloadByName.set(entry.name, entry);
  }

  const out = [];
  const seenManifest = new Set();
  for (const entry of manifestEntries) {
    if (!isPlainObject(entry)) throw new Error('backup auxiliary store manifest entry is invalid');
    const def = definitions.get(entry.name);
    if (!def) throw new Error(`unknown auxiliary store in manifest: ${String(entry.name)}`);
    if (seenManifest.has(entry.name)) throw new Error(`duplicate auxiliary store in manifest: ${entry.name}`);
    seenManifest.add(entry.name);
    if (entry.kind !== def.kind) throw new Error(`backup auxiliary store kind mismatch: ${entry.name}`);
    if (entry.present === false) {
      if (payloadByName.has(entry.name)) throw new Error(`backup payload includes auxiliary store marked absent: ${entry.name}`);
      continue;
    }
    if (entry.present !== true) throw new Error(`backup auxiliary store manifest entry is invalid: ${entry.name}`);
    const payloadEntry = payloadByName.get(entry.name);
    if (!payloadEntry) throw new Error(`backup payload is missing auxiliary store: ${entry.name}`);
    const bytes = Buffer.from(String(payloadEntry.base64 ?? ''), 'base64');
    if (bytes.length !== payloadEntry.bytes || sha256(bytes) !== payloadEntry.sha256) {
      throw new Error(`backup auxiliary store integrity failed: ${entry.name}`);
    }
    if (bytes.length !== entry.bytes || payloadEntry.sha256 !== entry.sha256) {
      throw new Error(`backup auxiliary store hash mismatch: ${entry.name}`);
    }
    if (!isDeepStrictEqual(payloadEntry.validation, entry.validation)) {
      throw new Error(`backup auxiliary store validation metadata mismatch: ${entry.name}`);
    }
    const validation = validateAuxiliaryBytes(def, bytes);
    if (!isDeepStrictEqual(validation, entry.validation)) {
      throw new Error(`backup auxiliary store validation mismatch: ${entry.name}`);
    }
    out.push({ name: entry.name, kind: entry.kind, bytes, sha256: entry.sha256, validation });
  }
  if (out.length !== payloadByName.size) {
    throw new Error('backup payload contains an auxiliary store not present in the manifest');
  }
  if (seenManifest.size !== definitions.size) throw new Error('backup auxiliary store manifest is incomplete');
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
    const auxiliary = collectAuxiliaryStores(dirname(dbPath));
    const manifest = buildRecoveryManifest({ db, auxiliaryStores: auxiliary.manifest });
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
      auxiliaryStores: auxiliary.payload,
    }));
    const archive = encrypt(payload, passphrase);
    const archivePath = join(outDir, `${id}.shallbak`);
    writeFileSync(archivePath, archive);
    result = {
      id, path: archivePath, bytes: archive.length, dbSha256: sha256(dbBytes), manifestCounts: manifest.counts,
      files: attachmentFiles.length, filesBytes: attachmentFiles.reduce((n, f) => n + f.size, 0),
      auxiliaryStores: auxiliary.manifest,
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

function readVerifiedArchive(archivePath, passphrase) {
  const payload = decrypt(readFileSync(archivePath), passphrase); // GCM tag verifies integrity
  const parsed = JSON.parse(payload.toString());
  const ok = sha256(Buffer.from(parsed.dbBase64, 'base64')) === parsed.dbSha256;
  if (!ok) throw new Error('backup payload hash mismatch');
  const files = decodeAttachmentFiles(parsed.files);
  const auxiliaryStores = decodeAuxiliaryStores(parsed);
  return { parsed, manifest: parsed.manifest, dbSha256: parsed.dbSha256, files, auxiliaryStores };
}

export function verifyBackup(archivePath, passphrase) {
  const verified = readVerifiedArchive(archivePath, passphrase);
  return {
    ok: true,
    manifest: verified.manifest,
    dbSha256: verified.dbSha256,
    fileCount: verified.files.length,
    auxiliaryFileCount: verified.auxiliaryStores.length,
    auxiliaryStores: verified.auxiliaryStores.map((store) => ({
      name: store.name, bytes: store.bytes.length, sha256: store.sha256, validation: store.validation,
    })),
  };
}

/** Restore a backup into a target directory. Returns the restored db path. */
export function restoreBackup(archivePath, passphrase, targetDir) {
  const { manifest, files, auxiliaryStores, parsed } = readVerifiedArchive(archivePath, passphrase);
  mkdirSync(targetDir, { recursive: true });
  const out = join(targetDir, 'shall-control-center.db');
  const tmp = join(targetDir, `.restore-${randomUUID()}.tmp`);
  writeFileSync(tmp, Buffer.from(parsed.dbBase64, 'base64'));
  let db = null;
  const createdFiles = [];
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
        createdFiles.push(outFile);
      }
    }
    for (const store of auxiliaryStores) {
      const outFile = join(targetDir, store.name);
      let existingStat = null;
      try { existingStat = lstatSync(outFile); } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
      if (existingStat) {
        if (existingStat.isSymbolicLink() || !existingStat.isFile()) {
          throw new Error(`refusing non-regular restore auxiliary store target: ${store.name}`);
        }
        if (sha256(readFileSync(outFile)) !== store.sha256) {
          throw new Error(`restore auxiliary store target exists with different bytes: ${store.name}`);
        }
        continue;
      }
      writeFileSync(outFile, store.bytes, { mode: 0o600 });
      createdFiles.push(outFile);
      if (sha256(readFileSync(outFile)) !== store.sha256) {
        throw new Error(`restored auxiliary store hash mismatch: ${store.name}`);
      }
    }
    renameSync(tmp, out);
    return {
      restored: out, migrations, manifestCounts: manifest.counts, filesRestored: files.length,
      auxiliaryStoresRestored: auxiliaryStores.length,
    };
  } catch (error) {
    try { db?.close(); } catch { /* already closed */ }
    try { rmSync(tmp, { force: true }); } catch { /* best effort */ }
    for (const file of createdFiles) { try { rmSync(file, { force: true }); } catch { /* best effort */ } }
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
