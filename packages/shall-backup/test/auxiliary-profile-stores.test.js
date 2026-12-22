// V6.4 follow-up — auxiliary profile stores in backup/verify/restore.
//
// Covers the two allow-listed files next to the main DB:
//   <dataDir>/repair-audit.sqlite   (repair_audit + repair_ledger)
//   <dataDir>/plugin-connections.json (safe connection metadata only)
//
// Contract:
//   * present+vale => encrypted bytes + manifest entry (size, sha256, validation:
//     SQLite integrity + required table row counts / metadata envelope counts);
//   * missing => manifest entry present:false, no payload entry, backup succeeds;
//   * present but corrupt/unsafe (bad SQLite, missing ledger, invalid JSON,
//     credential-like field, symlink) => createBackup throws and leaves no archive;
//   * archive corruption or manifest/payload mismatch => verify/restore reject;
//   * restore writes the same bytes and refuses to overwrite a different existing file;
//   * archives made before the auxiliary fields existed still verify/restore.
//
// Synthetic mkdtemp profiles only — never a live owner data dir.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore, migrate } from '@shall/shall-store';
import {
  createBackup, verifyBackup, restoreBackup, encrypt, decrypt, AUXILIARY_STORE_DEFINITIONS,
} from '../src/index.js';
import {
  writeConnectionStoreFile, readConnectionStoreFile, CONNECTION_STORE_FORMAT,
  CONNECTION_STORE_VERSION, CONNECTION_STORE_FILENAME,
} from '../../shall-plugins/src/connection-store.js';

const PASS = 'correct horse battery staple — auxiliary stores';
const T0 = '2026-12-22T05:00:00.000Z';
const T1 = '2026-12-22T05:20:00.000Z';
const REPAIR_MARKER = 'SYNTHETIC_REPAIR_AUDIT_MARKER_AUX';
const CONNECTION_MARKER = 'PLAIN_CONNECTION_METADATA_MARKER';
const SECRET_CANARY = 'SYNTHETIC_ACCESS_TOKEN_CANARY_DO_NOT_BACKUP';
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

function probeThrow(fn) {
  try { fn(); return { rejected: false, error: null }; }
  catch (error) { return { rejected: true, error: String(error?.message ?? error) }; }
}

function makeProfile(t) {
  const root = mkdtempSync(join(tmpdir(), 'shall-aux-stores-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  const dbPath = join(dataDir, 'shall-control-center.db');
  const db = openStore(dbPath);
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name, created_at) VALUES ('t_syn','synthetic','Synthetic',?)").run(T0);
  db.close();
  return {
    root, dataDir, dbPath,
    outDir: join(root, 'backups'), restoreDir: join(root, 'restored'),
    repairAuditPath: join(dataDir, 'repair-audit.sqlite'),
    connectionPath: join(dataDir, CONNECTION_STORE_FILENAME),
  };
}

const REPAIR_AUDIT_DDL = `
  CREATE TABLE IF NOT EXISTS repair_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    plan_fingerprint TEXT,
    status TEXT NOT NULL,
    code TEXT,
    record_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS repair_ledger (
    idempotency_key TEXT PRIMARY KEY,
    plan_fingerprint TEXT NOT NULL,
    action_kind TEXT NOT NULL,
    target_root TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    backup_relative_path TEXT,
    applied_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS repair_audit_fingerprint ON repair_audit(plan_fingerprint);
`;

function writeRepairAudit(dataDir, { auditRows = 2, ledgerRows = 3, ledgerTable = true } = {}) {
  const path = join(dataDir, 'repair-audit.sqlite');
  const db = new DatabaseSync(path);
  try {
    db.exec(ledgerTable ? REPAIR_AUDIT_DDL : REPAIR_AUDIT_DDL.split('CREATE TABLE IF NOT EXISTS repair_ledger')[0]);
    for (let i = 1; i <= auditRows; i++) {
      db.prepare('INSERT INTO repair_audit (at, plan_fingerprint, status, code, record_json) VALUES (?,?,?,?,?)')
        .run(T0, 'a'.repeat(64), 'applied', null, JSON.stringify({ i, marker: REPAIR_MARKER }));
    }
    if (ledgerTable) {
      for (let i = 1; i <= ledgerRows; i++) {
        db.prepare(
          'INSERT INTO repair_ledger (idempotency_key, plan_fingerprint, action_kind, target_root, relative_path, backup_relative_path, applied_at) VALUES (?,?,?,?,?,?,?)',
        ).run(`synthetic-key-${i}`, 'a'.repeat(64), 'remove-stale-lock', 'runDir', `runtime-${i}.lock`, null, T0);
      }
    }
  } finally { db.close(); }
  return path;
}

function connectionDocument({ secret = false, attempts = 1 } = {}) {
  const connection = {
    id: 'conn_syn_1', providerId: 'synthetic-provider', providerName: 'Synthetic Provider',
    status: 'Connected', credentialPresent: true, marker: CONNECTION_MARKER,
  };
  if (secret) connection.accessToken = SECRET_CANARY;
  return {
    format: CONNECTION_STORE_FORMAT,
    version: CONNECTION_STORE_VERSION,
    updatedAt: T0,
    scopes: [{
      userKey: 'u_syn', workspaceId: 'w_syn', providerId: 'synthetic-provider',
      state: {
        version: 1,
        connections: [connection],
        defaults: [{
          userKey: 'u_syn', workspaceId: 'w_syn', providerId: 'synthetic-provider', connectionId: 'conn_syn_1',
        }],
        audit: [
          { seq: 1, at: T0, type: 'connection_connected' },
          { seq: 2, at: T0, type: 'connection_connected' },
        ],
        attempts: [],
      },
    }],
    attempts: attempts > 0 ? [{
      attemptId: 'att_synthetic1', stateHash: 'a'.repeat(64), providerId: 'synthetic-provider',
      userKey: 'u_syn', workspaceId: 'w_syn', windowId: 'win_syn_1', route: '/connections',
      createdAt: T0, expiresAt: T1, bindingHash: 'b'.repeat(64), sessionId: null, accountId: null,
    }] : [],
  };
}

function writeConnections(dataDir, options = {}) {
  const path = join(dataDir, CONNECTION_STORE_FILENAME);
  writeConnectionStoreFile(path, connectionDocument(options));
  return path;
}

function mutateArchive(archivePath, targetPath, mutate) {
  const parsed = JSON.parse(decrypt(readFileSync(archivePath), PASS).toString('utf8'));
  mutate(parsed);
  writeFileSync(targetPath, encrypt(Buffer.from(JSON.stringify(parsed)), PASS));
  return targetPath;
}

test('auxiliary stores: encrypted, manifest-hashed, validated, and restored byte-identically', (t) => {
  const fx = makeProfile(t);
  writeRepairAudit(fx.dataDir);
  writeConnections(fx.dataDir);
  // Arbitrary credential sidecars in the profile must never be picked up by the
  // allow-listed auxiliary store collection.
  writeFileSync(join(fx.dataDir, 'vault-secrets.json'), JSON.stringify({ accessToken: SECRET_CANARY }));
  writeFileSync(join(fx.dataDir, '.env'), `ACCESS_TOKEN=${SECRET_CANARY}\n`);
  const repairBefore = readFileSync(fx.repairAuditPath);
  const connectionBefore = readFileSync(fx.connectionPath);

  const backup = createBackup({ dbPath: fx.dbPath, outDir: fx.outDir, passphrase: PASS });
  const verified = verifyBackup(backup.path, PASS);
  assert.equal(verified.ok, true);
  assert.equal(verified.auxiliaryFileCount, 2);
  assert.equal(backup.auxiliaryStores.length, 2);

  const entries = verified.manifest.auxiliaryStores;
  assert.equal(entries.length, 2);
  const repair = entries.find((e) => e.name === 'repair-audit.sqlite');
  const connections = entries.find((e) => e.name === 'plugin-connections.json');
  assert.equal(repair.present, true);
  assert.equal(repair.kind, 'repair-audit-sqlite');
  assert.equal(repair.bytes, repairBefore.length);
  assert.equal(repair.sha256, sha256(repairBefore));
  assert.deepEqual(repair.validation, {
    integrity: 'ok',
    tables: [{ name: 'repair_audit', rows: 2 }, { name: 'repair_ledger', rows: 3 }],
  });
  assert.equal(connections.present, true);
  assert.equal(connections.kind, 'plugin-connections-metadata');
  assert.equal(connections.bytes, connectionBefore.length);
  assert.equal(connections.sha256, sha256(connectionBefore));
  assert.deepEqual(connections.validation, {
    format: CONNECTION_STORE_FORMAT, version: CONNECTION_STORE_VERSION,
    scopes: 1, attempts: 1, connections: 1, auditEntries: 2,
  });

  // The manifest names/hashes stores but carries no file bytes, row content or markers.
  const manifestJson = JSON.stringify(verified.manifest);
  assert.equal(manifestJson.includes('base64'), false);
  assert.equal(manifestJson.includes(CONNECTION_MARKER), false);
  assert.equal(manifestJson.includes(REPAIR_MARKER), false);
  assert.equal(manifestJson.includes(SECRET_CANARY), false);
  assert.deepEqual(verified.auxiliaryStores.map((s) => s.name).sort(), ['plugin-connections.json', 'repair-audit.sqlite']);

  // Raw archive is encrypted; decrypted payload carries the exact bytes.
  const rawArchive = readFileSync(backup.path);
  assert.equal(rawArchive.includes(Buffer.from(CONNECTION_MARKER)), false);
  assert.equal(rawArchive.includes(Buffer.from(SQLITE_HEADER)), false);
  assert.equal(rawArchive.includes(Buffer.from(SECRET_CANARY)), false);
  const payload = JSON.parse(decrypt(rawArchive, PASS).toString('utf8'));
  assert.deepEqual(payload.auxiliaryStores.map((s) => s.name).sort(), ['plugin-connections.json', 'repair-audit.sqlite']);
  assert.equal(JSON.stringify(payload).includes(SECRET_CANARY), false);
  assert.equal(payload.auxiliaryStores.find((s) => s.name === 'repair-audit.sqlite').base64,
    repairBefore.toString('base64'));

  const restored = restoreBackup(backup.path, PASS, fx.restoreDir);
  assert.equal(restored.auxiliaryStoresRestored, 2);
  assert.equal(restored.filesRestored, 0);
  assert.equal(sha256(readFileSync(join(fx.restoreDir, 'repair-audit.sqlite'))), sha256(repairBefore));
  assert.equal(sha256(readFileSync(join(fx.restoreDir, 'plugin-connections.json'))), sha256(connectionBefore));
  assert.deepEqual(readFileSync(join(fx.restoreDir, 'repair-audit.sqlite')), repairBefore);
  assert.equal(readFileSync(join(fx.restoreDir, 'plugin-connections.json'), 'utf8'), connectionBefore.toString('utf8'));
  assert.equal(statSync(join(fx.restoreDir, 'plugin-connections.json')).mode & 0o777, 0o600);
  assert.equal(existsSync(join(fx.restoreDir, 'vault-secrets.json')), false);
  assert.equal(existsSync(join(fx.restoreDir, '.env')), false);

  const restoredAudit = new DatabaseSync(join(fx.restoreDir, 'repair-audit.sqlite'), { readOnly: true });
  try {
    assert.deepEqual(restoredAudit.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]), ['ok']);
    assert.equal(restoredAudit.prepare('SELECT COUNT(*) c FROM repair_audit').get().c, 2);
    assert.equal(restoredAudit.prepare('SELECT COUNT(*) c FROM repair_ledger').get().c, 3);
  } finally { restoredAudit.close(); }
  const readBack = readConnectionStoreFile(join(fx.restoreDir, 'plugin-connections.json'));
  assert.equal(readBack.ok, true);
  assert.equal(readBack.state.scopes.length, 1);
});

const SQLITE_HEADER = 'SQLite format 3';

test('missing auxiliary stores are recorded present:false and restore creates none', (t) => {
  const fx = makeProfile(t);
  const backup = createBackup({ dbPath: fx.dbPath, outDir: fx.outDir, passphrase: PASS });
  const verified = verifyBackup(backup.path, PASS);
  assert.equal(verified.auxiliaryFileCount, 0);
  assert.deepEqual(verified.manifest.auxiliaryStores, AUXILIARY_STORE_DEFINITIONS.map((d) => ({ ...d, present: false })));
  assert.equal(JSON.stringify(verified.manifest.auxiliaryStores).includes('sha256'), false);

  const restored = restoreBackup(backup.path, PASS, fx.restoreDir);
  assert.equal(restored.auxiliaryStoresRestored, 0);
  assert.deepEqual(readdirSync(fx.restoreDir), ['shall-control-center.db']);
  assert.equal(existsSync(join(fx.restoreDir, 'repair-audit.sqlite')), false);
  assert.equal(existsSync(join(fx.restoreDir, 'plugin-connections.json')), false);
});

test('one present, one missing: only the present store is carried and restored', (t) => {
  const fx = makeProfile(t);
  writeConnections(fx.dataDir);
  const connectionBefore = readFileSync(fx.connectionPath);
  const backup = createBackup({ dbPath: fx.dbPath, outDir: fx.outDir, passphrase: PASS });
  const entries = verifyBackup(backup.path, PASS).manifest.auxiliaryStores;
  assert.equal(entries.find((e) => e.name === 'repair-audit.sqlite').present, false);
  assert.equal(entries.find((e) => e.name === 'plugin-connections.json').present, true);
  const restored = restoreBackup(backup.path, PASS, fx.restoreDir);
  assert.equal(restored.auxiliaryStoresRestored, 1);
  assert.equal(existsSync(join(fx.restoreDir, 'repair-audit.sqlite')), false);
  assert.deepEqual(readFileSync(join(fx.restoreDir, 'plugin-connections.json')), connectionBefore);
});

test('present-but-corrupt or unsafe source stores fail the backup and leave no archive/snapshot', (t) => {
  const cases = [
    {
      name: 'invalid plugin JSON',
      setup: (fx) => writeFileSync(fx.connectionPath, '{not-json'),
      pattern: /not valid JSON/,
    },
    {
      name: 'credential-like metadata field',
      setup: (fx) => writeConnections(fx.dataDir, { secret: true }),
      pattern: /credential-like field.*accessToken/,
    },
    {
      name: 'unsupported metadata envelope',
      setup: (fx) => writeFileSync(fx.connectionPath,
        JSON.stringify({ format: 'shall.plugin-connections.metadata', version: 999, scopes: [], attempts: [] })),
      pattern: /unsupported metadata envelope/,
    },
    {
      name: 'not a SQLite audit store',
      setup: (fx) => writeFileSync(fx.repairAuditPath, 'not a sqlite database'),
      pattern: /not a valid SQLite audit store/,
    },
    {
      name: 'repair ledger table missing',
      setup: (fx) => writeRepairAudit(fx.dataDir, { ledgerTable: false }),
      pattern: /missing required table repair_ledger/,
    },
    {
      name: 'symlinked metadata file',
      setup: (fx) => {
        const real = join(fx.root, 'elsewhere-connections.json');
        writeFileSync(real, JSON.stringify(connectionDocument()));
        symlinkSync(real, fx.connectionPath);
      },
      pattern: /refusing non-regular auxiliary profile store/,
    },
  ];
  for (const c of cases) {
    const fx = makeProfile(t);
    c.setup(fx);
    const result = probeThrow(() => createBackup({ dbPath: fx.dbPath, outDir: fx.outDir, passphrase: PASS }));
    assert.equal(result.rejected, true, `${c.name} must fail`);
    assert.match(result.error ?? '', c.pattern, c.name);
    const leftovers = existsSync(fx.outDir)
      ? readdirSync(fx.outDir).filter((f) => f.endsWith('.shallbak') || f.endsWith('.snapshot.db'))
      : [];
    assert.deepEqual(leftovers, [], `${c.name} must not leave an archive or plaintext snapshot`);
    assert.equal(existsSync(join(fx.restoreDir, 'shall-control-center.db')), false, 'no restore was attempted');
  }
});

test('tampered auxiliary payload or manifest is rejected before a restore target is created', (t) => {
  const fx = makeProfile(t);
  writeRepairAudit(fx.dataDir);
  writeConnections(fx.dataDir);
  const backup = createBackup({ dbPath: fx.dbPath, outDir: fx.outDir, passphrase: PASS });
  const negDir = join(fx.root, 'negative');
  mkdirSync(negDir, { recursive: true });

  const checkRejected = (name, mutate, pattern) => {
    const path = mutateArchive(backup.path, join(negDir, `${name}.shallbak`), mutate);
    const verify = probeThrow(() => verifyBackup(path, PASS));
    assert.equal(verify.rejected, true, `${name} verify must reject`);
    assert.match(verify.error ?? '', pattern, name);
    const target = join(negDir, `${name}-restore`);
    const restore = probeThrow(() => restoreBackup(path, PASS, target));
    assert.equal(restore.rejected, true, `${name} restore must reject`);
    assert.equal(existsSync(target), false, `${name} must fail before creating the restore target`);
  };

  checkRejected('payload-byte-tamper', (p) => {
    const entry = p.auxiliaryStores.find((e) => e.name === 'repair-audit.sqlite');
    const bytes = Buffer.from(entry.base64, 'base64');
    bytes[bytes.length - 1] ^= 0xff;
    entry.base64 = bytes.toString('base64');
  }, /backup auxiliary store integrity failed: repair-audit\.sqlite/);

  checkRejected('manifest-hash-tamper', (p) => {
    p.manifest.auxiliaryStores.find((e) => e.name === 'repair-audit.sqlite').sha256 = '0'.repeat(64);
  }, /backup auxiliary store hash mismatch: repair-audit\.sqlite/);

  checkRejected('missing-payload-store', (p) => {
    p.auxiliaryStores = p.auxiliaryStores.filter((e) => e.name !== 'repair-audit.sqlite');
  }, /backup payload is missing auxiliary store: repair-audit\.sqlite/);

  checkRejected('payload-store-marked-absent', (p) => {
    p.manifest.auxiliaryStores.find((e) => e.name === 'repair-audit.sqlite').present = false;
  }, /backup payload includes auxiliary store marked absent: repair-audit\.sqlite/);

  checkRejected('manifest-row-count-mismatch', (p) => {
    p.manifest.auxiliaryStores.find((e) => e.name === 'repair-audit.sqlite')
      .validation.tables.find((x) => x.name === 'repair_audit').rows = 99;
  }, /backup auxiliary store validation metadata mismatch: repair-audit\.sqlite/);

  checkRejected('invalid-sqlite-with-updated-hashes', (p) => {
    const manifestEntry = p.manifest.auxiliaryStores.find((e) => e.name === 'repair-audit.sqlite');
    const payloadEntry = p.auxiliaryStores.find((e) => e.name === 'repair-audit.sqlite');
    const bytes = Buffer.from('not a sqlite database');
    payloadEntry.base64 = bytes.toString('base64');
    payloadEntry.bytes = bytes.length;
    payloadEntry.sha256 = sha256(bytes);
    manifestEntry.bytes = bytes.length;
    manifestEntry.sha256 = sha256(bytes);
  }, /not a valid SQLite audit store/);

  checkRejected('actual-row-count-mismatch', (p) => {
    for (const list of [p.manifest.auxiliaryStores, p.auxiliaryStores]) {
      const repair = list.find((e) => e.name === 'repair-audit.sqlite');
      repair.validation.tables.find((x) => x.name === 'repair_audit').rows = 99;
    }
  }, /backup auxiliary store validation mismatch: repair-audit\.sqlite/);

  checkRejected('secret-injected-metadata', (p) => {
    const manifestEntry = p.manifest.auxiliaryStores.find((e) => e.name === 'plugin-connections.json');
    const payloadEntry = p.auxiliaryStores.find((e) => e.name === 'plugin-connections.json');
    const doc = JSON.parse(Buffer.from(payloadEntry.base64, 'base64').toString('utf8'));
    doc.scopes[0].state.connections[0].accessToken = SECRET_CANARY;
    const bytes = Buffer.from(JSON.stringify(doc));
    payloadEntry.base64 = bytes.toString('base64');
    payloadEntry.bytes = bytes.length;
    payloadEntry.sha256 = sha256(bytes);
    manifestEntry.bytes = bytes.length;
    manifestEntry.sha256 = sha256(bytes);
  }, /credential-like field/);
});

test('restore refuses to overwrite a different existing auxiliary file and cleans up partial writes', (t) => {
  const fx = makeProfile(t);
  writeRepairAudit(fx.dataDir);
  writeConnections(fx.dataDir);
  const backup = createBackup({ dbPath: fx.dbPath, outDir: fx.outDir, passphrase: PASS });
  const target = join(fx.root, 'conflict-target');
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, CONNECTION_STORE_FILENAME), '{"different":true}\n');

  const result = probeThrow(() => restoreBackup(backup.path, PASS, target));
  assert.equal(result.rejected, true);
  assert.match(result.error ?? '', /restore auxiliary store target exists with different bytes: plugin-connections\.json/);
  assert.equal(existsSync(join(target, 'shall-control-center.db')), false, 'a failed restore must not publish the DB');
  assert.equal(readFileSync(join(target, CONNECTION_STORE_FILENAME), 'utf8'), '{"different":true}\n',
    'the conflicting existing file must not be overwritten');
  assert.equal(existsSync(join(target, 'repair-audit.sqlite')), false,
    'an auxiliary file written before the conflict must be cleaned up');
  assert.deepEqual(readdirSync(target).filter((f) => f.startsWith('.restore-')), []);

  // A dangling symlink at an aux target path is detected with lstat (existsSync
  // would follow it) and must not be written through to the outside path.
  const symlinkTarget = join(fx.root, 'symlink-target');
  mkdirSync(symlinkTarget, { recursive: true });
  const outsidePath = join(fx.root, 'outside-should-not-exist.sqlite');
  symlinkSync(outsidePath, join(symlinkTarget, 'repair-audit.sqlite'));
  const linkResult = probeThrow(() => restoreBackup(backup.path, PASS, symlinkTarget));
  assert.equal(linkResult.rejected, true);
  assert.match(linkResult.error ?? '', /refusing non-regular restore auxiliary store target: repair-audit\.sqlite/);
  assert.equal(existsSync(outsidePath), false, 'restore must not write through a dangling symlink');
  assert.equal(existsSync(join(symlinkTarget, 'shall-control-center.db')), false);
});

test('archives without auxiliaryStores fields (legacy format) still verify and restore', (t) => {
  const fx = makeProfile(t);
  writeRepairAudit(fx.dataDir);
  writeConnections(fx.dataDir);
  const backup = createBackup({ dbPath: fx.dbPath, outDir: fx.outDir, passphrase: PASS });
  const legacyPath = join(fx.root, 'legacy-without-aux-fields.shallbak');
  mutateArchive(backup.path, legacyPath, (p) => {
    delete p.auxiliaryStores;
    delete p.manifest.auxiliaryStores;
  });

  const verified = verifyBackup(legacyPath, PASS);
  assert.equal(verified.ok, true);
  assert.equal(verified.auxiliaryFileCount, 0);
  assert.equal(verified.manifest.auxiliaryStores, undefined);
  const restored = restoreBackup(legacyPath, PASS, fx.restoreDir);
  assert.equal(restored.auxiliaryStoresRestored, 0);
  assert.deepEqual(readdirSync(fx.restoreDir), ['shall-control-center.db']);
  assert.equal(existsSync(join(fx.restoreDir, 'repair-audit.sqlite')), false);
  assert.equal(existsSync(join(fx.restoreDir, 'plugin-connections.json')), false);
});
