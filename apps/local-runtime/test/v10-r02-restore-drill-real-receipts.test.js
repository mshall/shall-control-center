// V10 R02 / C4 — independent validation: restoreDrill evaluator against real
// isolatedRestoreService create/verify/restore receipts.
//
// Opt-in only; the default run is skipped:
//
//   SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1 node --test --test-reporter=spec \
//     apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js
//
// SHALL_V10_R02_RESTORE_DRILL_RECEIPTS_EVIDENCE may override the evidence path.
//
// Validation only: NO source file is modified by this slice. Every byte of
// state is synthetic and created under the OS temp directory; no real dataDir,
// owner database, real account, network or secret is touched.
//
// What runs:
//   - a temp SQLite DB through every real shall-store migration, a temp
//     dataDir and synthetic profile files with distinct modes, secret-named
//     files, a symlink and a synthetic security epoch set;
//   - the real isolatedRestoreService: createFullDatabaseBackup,
//     verifyFullDatabaseBackup, preflightIsolatedRestoreTarget,
//     restoreFullDatabaseBackup (brand-new isolated target) and
//     verifyRestoreAuditChain;
//   - the actual restore-audit receipts.jsonl + recovery-report.json read back
//     from the target, with intent-preserving tamper checks;
//   - an honest restoreDrill plan/evaluation built from those outputs plus
//     actual DB rows and actual filesystem metadata. Evaluator inputs the
//     service does not emit are OMITTED, not synthesized: the resulting
//     verdict and blockers are recorded as evidence, not hidden;
//   - negative controls: corrupted evaluator receipts fail; wrong passphrase,
//     tampered archive, non-isolated target, missing confirm and stale security
//     epoch leave the target absent and the live dataDir unchanged;
//   - an independent pre-0069 -> current migration fixture (migrated and honest-pending).
//
// The restoreDrill verdict is expected to be `blocked` for this candidate: the
// isolated service's receipts are real but are not shaped like the evaluator's
// required evidence (ordered steps, space observation, account consent epochs,
// sealed runtime manifest, evaluator-level row exclusion model). The blocked
// verdict records that evidence-contract gap; it is NOT a claim that the
// archive or restored data is corrupt.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import {
  EXCLUDED_TABLE_ROWS,
  ISOLATED_RESTORE_ERROR_CODES as E,
  ISOLATED_RESTORE_RECEIPT_SCHEMA,
  ISOLATED_RESTORE_RECEIPTS_PATH,
  ISOLATED_RESTORE_REPORT_PATH,
  ISOLATED_RESTORE_REPORT_SCHEMA,
  ISOLATED_RESTORE_HARDENING_TABLES,
  createFullDatabaseBackup,
  preflightIsolatedRestoreTarget,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
  verifyRestoreAuditChain,
} from '../src/isolatedRestoreService.js';
import {
  createRestoreDrillPlan,
  evaluateRestoreRehearsal,
  canonicalJson,
} from '../../../packages/shall-product/src/restoreDrill.js';
import { verifyServiceRestoreHardening } from '../src/restoreEvidenceAdapter.js';
import { canonicalJson as backupCanonicalJson } from '../../../packages/shall-backup/src/encryptedBackup.js';

const RUN = process.env.SHALL_V10_R02_RESTORE_DRILL_RECEIPTS === '1';
const SKIP = RUN ? false
  : 'opt-in V10 R02 restoreDrill/real-receipts validation: set SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..', '..');
const EVIDENCE_RAW = process.env.SHALL_V10_R02_RESTORE_DRILL_RECEIPTS_EVIDENCE || '';
const EVIDENCE_PATH = EVIDENCE_RAW
  ? join(process.cwd(), EVIDENCE_RAW)
  : join(REPO_ROOT, 'reports', 'evidence', 'v10-r02-restore-drill-real-receipts-2026-12-23.json');

const WORKER = 'w367-restore-drill-eval';
const BRANCH = 'swarm/v10-r02-restore-drill-real-receipts';
const BASE_COMMIT = 'bc526c8';
const TIMELINE = Object.freeze({ treeId: 'tree-5b69afa374319480', task: 'SW-367/R02' });

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const MIGRATION_FILES = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
const EXPECTED_MIGRATIONS = MIGRATION_FILES.map((file) => file.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = EXPECTED_MIGRATIONS.length;
// The schema version is the count of applied migrations, not the filenames'
// highest number. The migration filenames have a gap at 0068, so the fixture
// must be pinned to 0069's index in the ACTUAL list: "count - 1" silently
// moved past 0069 (taking 0070 with it) once later migrations landed.
const PRE_0069_SCHEMA_VERSION = EXPECTED_MIGRATIONS.findIndex((version) => version.startsWith('0069_'));

const PASSPHRASE = 'synthetic-w367-restore-drill-passphrase';
const WRONG_PASSPHRASE = 'synthetic-w367-wrong-passphrase';
const AT = '2026-12-23T00:00:00.000Z';
const BACKUP_ISO = '2026-12-23T04:00:00.000Z';
const RESTORE_ISO = '2026-12-23T05:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-23T06:00:00.000Z');

const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 3, device: 4, publication: 5 }),
  revoked: Object.freeze([]),
  published: Object.freeze([]),
});

const PROFILE = Object.freeze([
  { path: 'brand.json', mode: 0o640, bytes: Buffer.from('{"name":"Synthetic Brand"}') },
  { path: 'capture-settings.json', mode: 0o600, bytes: Buffer.from('{"capture":false}') },
  { path: 'resource-profile-state.json', mode: 0o640, bytes: Buffer.from('{"synthetic":true}') },
  { path: 'plugin-connections.json', mode: 0o644, bytes: Buffer.from('{"format":"shall.plugin-connections.metadata","version":1,"scopes":[],"attempts":[]}') },
  { path: 'attachments/notes.txt', mode: 0o640, bytes: Buffer.from('synthetic attachment notes\n') },
  { path: 'attachments/nested/deep.txt', mode: 0o604, bytes: Buffer.from('synthetic nested attachment\n') },
  { path: 'previews/preview.bin', mode: 0o644, bytes: Buffer.from([0, 1, 2, 3, 255, 0]) },
  { path: 'game-projects/demo/index.html', mode: 0o644, bytes: Buffer.from('<h1>synthetic project</h1>') },
]);
const EXCLUDED_SECRET_PATHS = Object.freeze(['.env', 'attachments/.env', 'attachments/credentials.json', 'credentials.json']);
const SECRET_MARKERS = Object.freeze([
  'W367_ROOT_ENV_MARKER', 'W367_ROOT_CRED_MARKER', 'W367_ATTACH_ENV_MARKER', 'W367_ATTACH_CRED_MARKER',
  'W367_SESSION_MARKER', 'W367_PAIRING_MARKER', 'W367_INVITE_MARKER', 'W367_REMOTE_SESSION_MARKER',
  'W367_ACCOUNT_SESSION_MARKER', 'W367_OWNER_PROOF_MARKER', 'W367_ISSUER_MARKER', 'W367_SUBJECT_MARKER',
  'W367_AUDIT_DETAIL_MARKER', 'W367_SHARE_DETAIL_MARKER', 'W367_PRIVATE_MARKER', 'W367_SYMLINK_MARKER',
]);

const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');
const sha256Text = (text) => sha256Hex(Buffer.from(String(text), 'utf8'));
const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;
const round3 = (value) => Math.round(value * 1000) / 1000;
const sorted = (list) => [...list].sort();

function treeFingerprint(root) {
  if (!existsSync(root)) return null;
  const entries = [];
  const walk = (abs, rel) => {
    const stat = lstatSync(abs);
    const mode = stat.mode & 0o777;
    if (stat.isSymbolicLink()) {
      entries.push({ path: rel, type: 'symlink', link: readlinkSync(abs) });
      return;
    }
    if (stat.isDirectory()) {
      entries.push({ path: rel, type: 'dir', mode });
      for (const name of readdirSync(abs).sort()) walk(join(abs, name), rel ? `${rel}/${name}` : name);
      return;
    }
    entries.push({ path: rel, type: 'file', mode, size: stat.size, sha256: sha256Hex(readFileSync(abs)) });
  };
  walk(root, '');
  return entries;
}

function filesUnder(root) {
  const out = [];
  const walk = (abs, rel) => {
    for (const name of readdirSync(abs).sort()) {
      const childAbs = join(abs, name);
      const childRel = rel ? `${rel}/${name}` : name;
      const stat = lstatSync(childAbs);
      if (stat.isDirectory()) { walk(childAbs, childRel); continue; }
      if (stat.isFile()) out.push(childRel);
    }
  };
  walk(root, '');
  return out;
}

function migrateUpTo(db, limit) {
  const chosen = MIGRATION_FILES.slice(0, limit);
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );`);
  const done = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((row) => row.version));
  const ran = [];
  for (const file of chosen) {
    const version = file.replace(/\.sql$/, '');
    if (done.has(version)) continue;
    db.exec('BEGIN');
    try {
      db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
      db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(version);
      db.exec('COMMIT');
      ran.push(version);
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return ran;
}

function seedDatabase(db) {
  const insert = (sql, ...params) => db.prepare(sql).run(...params);
  db.exec('BEGIN');
  try {
    insert('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)', 't1', 'synthetic-tenant', 'Synthetic Tenant');
    insert('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)', 'o1', 't1', 'Synthetic Org');
    insert('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)', 'w1', 'o1', 'Synthetic Workspace');
    insert('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)',
      'u1', 't1', 'owner@example.invalid', 'Synthetic Owner', 'org_owner', 'active');
    insert('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)',
      'u2', 't1', 'other@example.invalid', 'Synthetic Other', 'engineer', 'active');
    insert('INSERT INTO org_members(org_id,user_id,org_role) VALUES (?,?,?)', 'o1', 'u1', 'org_owner');
    insert('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)', 'p1', 'w1', 'Synthetic Project', 'existing', 'active');
    insert('INSERT INTO devices(id,user_id,name) VALUES (?,?,?)', 'd1', 'u1', 'Synthetic Device');
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a1', AT, 't1', 'u1', 'synthetic.event', '{"n":1}');
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a2', AT, 't1', 'u1', 'synthetic.event', '{"n":2}');
    insert('INSERT INTO workforce_settings(key,value_json,updated_at) VALUES (?,?,?)',
      'synthetic.setting', '{"theme":"dark"}', AT);

    // Session/token rows: policy-excluded (intentional) by the service.
    insert('INSERT INTO sessions(id,user_id,expires_at) VALUES (?,?,?)', 's1', 'u1', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO pairing_tokens(id,user_id,token_hash,expires_at) VALUES (?,?,?,?)',
      'pt1', 'u1', 'W367_PAIRING_MARKER_000000000000000000000000000000000', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO invites(id,org_id,email,role,token_hash,expires_at,created_by) VALUES (?,?,?,?,?,?,?)',
      'i1', 'o1', 'invite@example.invalid', 'org_owner', 'W367_INVITE_MARKER_0000000000000000000000000000000000000', '2030-01-01T00:00:00.000Z', 'u1');
    insert('INSERT INTO remote_sessions(id,device_id,token_hash,expires_at) VALUES (?,?,?,?)',
      'rs1', 'd1', 'W367_REMOTE_SESSION_MARKER_000000000000000000000000000000000', '2030-01-01T00:00:00.000Z');

    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)', 'acc_u1', 'u1', 'active', AT, AT);
    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)', 'acc_u2', 'u2', 'active', AT, AT);
    insert('INSERT INTO shall_account_identities(id,account_id,issuer,subject,verified_at,created_at) VALUES (?,?,?,?,?,?)',
      'id1', 'acc_u1', 'W367_ISSUER_MARKER', 'W367_SUBJECT_MARKER', AT, AT);
    insert('INSERT INTO shall_account_memberships(id,account_id,organization_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      'accmem_o1_u1', 'acc_u1', 'o1', 'active', AT, AT);
    insert('INSERT INTO shall_account_membership_roles(membership_id,role,granted_at) VALUES (?,?,?)',
      'accmem_o1_u1', 'org_owner', AT);
    insert('INSERT INTO shall_account_sessions(id,account_id,token_hash,created_at,last_seen_at,idle_ttl_ms,idle_expires_at,absolute_expires_at) VALUES (?,?,?,?,?,?,?,?)',
      'as1', 'acc_u1', 'W367_ACCOUNT_SESSION_MARKER_00000000000000000000000000000000', AT, AT, 1000,
      '2030-01-01T00:00:00.000Z', '2030-01-02T00:00:00.000Z');
    insert('INSERT INTO shall_account_owner_proofs(id,owner_user_id,token_hash,issued_at,expires_at) VALUES (?,?,?,?,?)',
      'proof1', 'u1', 'W367_OWNER_PROOF_MARKER_0000000000000000000000000000000000', AT, '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO shall_account_migration_claims(id,legacy_user_id,account_id,issuer,subject,idempotency_key,status,identity_id,proof_token_hash,inventory_fingerprint,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      'claim1', 'u1', 'acc_u1', 'W367_ISSUER_MARKER', 'W367_SUBJECT_MARKER', 'idem-1', 'linked', 'id1',
      'W367_OWNER_PROOF_MARKER_0000000000000000000000000000000000', 'synthetic-fingerprint', AT, AT);
    insert('INSERT INTO shall_account_migration_audit(id,at,event,claim_id,actor_user_id,account_id,detail_json) VALUES (?,?,?,?,?,?,?)',
      'ma1', AT, 'link_committed', 'claim1', 'u1', 'acc_u1', '{"marker":"W367_AUDIT_DETAIL_MARKER"}');
    insert('INSERT INTO shall_resource_shares(id,tenant_id,account_id,resource_type,resource_id,actions_json,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)',
      'share1', 't1', 'acc_u1', 'project', 'p1', '["read"]', 'acc_u2', AT);
    insert('INSERT INTO shall_resource_share_audit(id,at,event,share_id,tenant_id,account_id,resource_type,resource_id,actor_account_id,detail_json) VALUES (?,?,?,?,?,?,?,?,?,?)',
      'sa1', AT, 'share_created', 'share1', 't1', 'acc_u1', 'project', 'p1', 'acc_u2', '{"marker":"W367_SHARE_DETAIL_MARKER"}');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function writeFixtureFile(root, relativePath, bytes, mode) {
  const absolute = join(root, relativePath);
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  writeFileSync(absolute, bytes, { mode });
  chmodSync(absolute, mode);
}

function seedProfile(live, root) {
  for (const file of PROFILE) writeFixtureFile(live, file.path, file.bytes, file.mode);
  writeFixtureFile(live, '.env', Buffer.from('W367_ROOT_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'credentials.json', Buffer.from('{"secret":"W367_ROOT_CRED_MARKER"}'), 0o600);
  writeFixtureFile(live, 'attachments/.env', Buffer.from('W367_ATTACH_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'attachments/credentials.json', Buffer.from('{"password":"W367_ATTACH_CRED_MARKER"}'), 0o600);
  writeFixtureFile(live, 'secrets/private.txt', Buffer.from('W367_PRIVATE_MARKER\n'), 0o600);
  writeFixtureFile(root, 'outside-secret.txt', Buffer.from('W367_SYMLINK_MARKER\n'), 0o600);
  symlinkSync(join(root, 'outside-secret.txt'), join(live, 'attachments/link-out.txt'));
}

function createFixture(t, { migrationsUpTo = EXPECTED_SCHEMA_VERSION } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w367-r02-drill-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const live = join(root, 'live-data');
  mkdirSync(live, { mode: 0o700 });
  const dbPath = join(live, 'shall-control-center.db');
  const db = openStore(dbPath);
  const ran = migrationsUpTo === EXPECTED_SCHEMA_VERSION ? migrate(db) : migrateUpTo(db, migrationsUpTo);
  assert.equal(ran.length, migrationsUpTo, 'fixture applied the requested number of migrations');
  seedDatabase(db);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  chmodSync(dbPath, 0o640);
  seedProfile(live, root);
  return { root, live, dbPath, migrationsUpTo, outDir: join(root, 'archives') };
}

function assertThrowsCode(fn, code) {
  assert.throws(fn, (error) => {
    assert.equal(error.code, code);
    return true;
  });
}

function captureThrow(fn) {
  try {
    fn();
    return { threw: false, code: null, name: null };
  } catch (error) {
    return {
      threw: true,
      code: error?.code ?? null,
      name: error?.name ?? null,
      message: String(error?.message ?? error).slice(0, 300),
    };
  }
}

function openImmutable(dbPath) {
  return new DatabaseSync(`${pathToFileURL(dbPath).href}?immutable=1`, { readOnly: true });
}

/**
 * Honest restoreDrill data manifest from ACTUAL DB rows. Every non-internal
 * table except `schema_migrations` (represented by the separate schema
 * manifest) is included, including rows the isolated service will later remove
 * by its explicit policy. Rows use a real `id` column where one exists; tables
 * without an id column get order-free, deterministic ids derived from the
 * sorted row JSON (a harness row key, not a DB primary key). The row hash is
 * sha256 of the actual serialized row. No row content is synthesized.
 */
function dataManifestFromDb(dbPath) {
  const db = openImmutable(dbPath);
  try {
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all().map((row) => row.name);
    const tables = [];
    let rowCount = 0;
    let byteCount = 0;
    for (const name of names) {
      if (name === 'schema_migrations') continue;
      const columns = db.prepare(`PRAGMA table_info(${quoteIdent(name)})`).all().map((col) => col.name);
      const raw = db.prepare(`SELECT * FROM ${quoteIdent(name)}`).all().map((row) => ({ ...row }));
      let mapped;
      if (columns.includes('id')) {
        mapped = raw.map((row) => ({ id: String(row.id), json: JSON.stringify(row) }));
        mapped.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      } else {
        mapped = raw.map((row) => JSON.stringify(row)).sort()
          .map((json, index) => ({ id: `row:${index}`, json }));
      }
      const rows = mapped.map((row) => ({
        id: row.id, sha256: sha256Text(row.json), bytes: Buffer.byteLength(row.json, 'utf8'),
      }));
      for (const row of rows) { rowCount += 1; byteCount += row.bytes; }
      tables.push({ name, rows });
    }
    return { tables, rowCount, byteCount };
  } finally {
    db.close();
  }
}

/** Schema from the ACTUAL schema_migrations rows (version text names). */
function schemaManifestFromDb(dbPath) {
  const db = openImmutable(dbPath);
  try {
    const migrations = db.prepare('SELECT version FROM schema_migrations ORDER BY rowid').all()
      .map((row) => String(row.version));
    return { version: migrations.length, migrations };
  } finally {
    db.close();
  }
}

/**
 * Structural audit manifest from ACTUAL audit_events rows. The store has no
 * hash/prevHash columns and no runtime-maintained chain: the sequence is the
 * row order (ts,id) and the hash is sha256 of the real row JSON. This is a
 * comparison digest, NOT a product hash chain; prevHash is intentionally
 * omitted because the store has no such value.
 */
function auditManifestFromDb(dbPath) {
  const db = openImmutable(dbPath);
  try {
    const rows = db.prepare('SELECT * FROM audit_events ORDER BY ts, id').all();
    return rows.map((row, index) => ({
      id: String(row.id),
      sequence: index + 1,
      hash: sha256Text(JSON.stringify({ ...row })),
    }));
  } finally {
    db.close();
  }
}

/** owner/group/mode are read from the actual source or restored file. */
function fileEntry(root, relativePath) {
  const absolute = join(root, ...relativePath.split('/'));
  const stat = statSync(absolute);
  const bytes = readFileSync(absolute);
  return {
    path: relativePath,
    sha256: sha256Hex(bytes),
    bytes: bytes.length,
    mode: stat.mode & 0o777,
    owner: String(stat.uid),
    group: String(stat.gid),
  };
}

function filesManifestFrom(root, relativePaths) {
  return sorted(relativePaths).map((relativePath) => fileEntry(root, relativePath));
}

function emptyEvaluatorExclusions() {
  return { externalProjects: [], binaries: [], tokens: [], deviceSecrets: [] };
}

function buildManifest({ profileId, profilePath, data, schema, files, audit }) {
  return {
    profile: { profileId, path: profilePath },
    data: { tables: data.tables },
    schema,
    files,
    audit,
    excluded: emptyEvaluatorExclusions(),
  };
}

function countBlockersByCode(report) {
  const counts = {};
  for (const blocker of report.blockers) {
    const suffix = String(blocker.code).replace(/^restoreDrill\//, '');
    counts[suffix] = (counts[suffix] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
}

function summarizeDrillReport(report) {
  const checks = {};
  for (const [key, value] of Object.entries(report.checks)) checks[key] = value.ok === true;
  return {
    schema: report.schema,
    version: report.version,
    planId: report.planId,
    planDigest: report.planDigest,
    checkedAt: report.checkedAt,
    checkedAtIso: report.checkedAtIso,
    verdict: report.verdict,
    ok: report.ok,
    blockerCount: report.blockers.length,
    blockerCounts: countBlockersByCode(report),
    checks,
    dataSummary: report.checks.data.summary,
    dataDigests: report.checks.data.digests,
    files: {
      ok: report.checks.files.ok,
      counts: report.checks.files.counts,
      bytes: report.checks.files.bytes,
      digests: report.checks.files.digests,
      added: report.checks.files.diff.added,
      removed: report.checks.files.diff.removed,
      changed: report.checks.files.diff.changed.slice(0, 20),
    },
    schemaCheck: {
      ok: report.checks.schema.ok,
      sourceVersion: report.checks.schema.sourceVersion,
      restoredVersion: report.checks.schema.restoredVersion,
      expectedVersion: report.checks.schema.expectedVersion,
      sourceMigrations: report.checks.schema.sourceMigrations?.length ?? null,
      restoredMigrations: report.checks.schema.restoredMigrations?.length ?? null,
      diff: report.checks.schema.diff,
    },
    auditCheck: {
      ok: report.checks.audit.ok,
      counts: report.checks.audit.counts,
      digests: report.checks.audit.digests,
      chainVerified: report.checks.audit.chainVerified,
      diff: report.checks.audit.diff,
    },
    securityCheck: { ok: report.checks.security.ok, diff: report.checks.security.diff },
    runtimeCheck: {
      ok: report.checks.runtime.ok,
      allInactive: report.checks.runtime.allInactive,
      counts: report.checks.runtime.counts,
      violations: report.checks.runtime.violations.length,
    },
    restoreCheck: {
      ok: report.checks.restore.ok,
      attemptId: report.checks.restore.attemptId,
      outcome: report.checks.restore.outcome,
      missingSteps: report.checks.restore.missingSteps,
      allRequiredStepsOk: report.checks.restore.allRequiredStepsOk,
    },
    backupCheck: {
      ok: report.checks.backup.ok,
      verified: report.checks.backup.verified,
      outcome: report.checks.backup.outcome,
      idMatches: report.checks.backup.idMatches,
      archiveMatches: report.checks.backup.archiveMatches,
    },
    exclusions: {
      ok: report.checks.exclusions.ok,
      counts: report.checks.exclusions.counts,
      backupCovered: report.checks.exclusions.backupCovered,
      restoredAny: report.checks.exclusions.restoredAny,
    },
    isolation: {
      ok: report.checks.isolation.ok,
      isolated: report.checks.isolation.isolated,
      targetWasEmpty: report.checks.isolation.targetWasEmpty,
      originalUnchanged: report.checks.isolation.originalUnchanged,
      promoted: report.checks.isolation.promoted,
    },
    space: report.checks.space,
    diffIdentical: report.diff.identical,
    recoveryTime: report.recoveryTime,
    dataLoss: report.dataLoss,
    recoveryEvidence: report.recoveryEvidence,
  };
}

// ---------------------------------------------------------------------------
// The opt-in drill
// ---------------------------------------------------------------------------

test('SW-367/R02 restoreDrill against real isolatedRestoreService receipts — temp DB/dataDir, real backup/verify/restore, honest evidence mapping, tamper and negative controls', {
  skip: SKIP,
  timeout: 300_000,
}, (t) => {
  const startedAt = new Date().toISOString();
  const gates = [];
  const gate = (group, name, ok, detail = null) => {
    gates.push({ group, name, ok: ok === true, detail });
    return ok === true;
  };

  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v10-r02-restore-drill-real-receipts-2026-12-23',
    kind: 'v10-r02-restore-drill-real-receipts-validation',
    workstream: 'V10 R02 / C4 — restoreDrill evaluator against real isolated restore service receipts',
    task: 'SW-367/R02',
    worker: WORKER,
    branch: BRANCH,
    worktree: '.worktrees/worker-367-restore-drill-eval',
    baseCommit: BASE_COMMIT,
    timeline: TIMELINE,
    generatedAt: null,
    startedAt,
    finishedAt: null,
    ok: false,
    optInEnv: 'SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1',
    command: 'SHALL_V10_R02_RESTORE_DRILL_RECEIPTS=1 node --test --test-reporter=spec apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js',
    scope: {
      newFiles: [
        'apps/local-runtime/test/v10-r02-restore-drill-real-receipts.test.js',
        'docs/implementation/workstreams/v10-r02-restore-drill-real-receipts.md',
        'reports/evidence/v10-r02-restore-drill-real-receipts-2026-12-23.json',
      ],
      existingFilesModified: false,
      sourceEdited: false,
      independentValidationOnly: true,
    },
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      release: process.release?.name ?? null,
    },
  };

  try {
    // -----------------------------------------------------------------------
    // 1. Main fixture: latest schema, synthetic rows/files/security epochs.
    // -----------------------------------------------------------------------
    const fixture = createFixture(t);
    const liveBefore = treeFingerprint(fixture.live);

    const createStart = performance.now();
    const created = createFullDatabaseBackup({
      dbPath: fixture.dbPath,
      dataDir: fixture.live,
      outDir: fixture.outDir,
      passphrase: PASSPHRASE,
      security: SECURITY,
      now: new Date(BACKUP_ISO),
    });
    const createMs = performance.now() - createStart;

    assert.equal(created.ok, true);
    assert.equal(existsSync(created.archivePath), true);
    assert.equal(statSync(created.archivePath).mode & 0o777, 0o600);
    assert.deepEqual(treeFingerprint(fixture.live), liveBefore, 'create did not change the live dataDir');
    assert.equal(created.security.epochs.access, SECURITY.epochs.access);
    assert.equal(created.security.epochs.device, SECURITY.epochs.device);
    assert.equal(created.security.epochs.publication, SECURITY.epochs.publication);

    const verifyStart = performance.now();
    const verified = verifyFullDatabaseBackup({ archivePath: created.archivePath, passphrase: PASSPHRASE });
    const verifyMs = performance.now() - verifyStart;
    assert.equal(verified.ok, true);
    assert.equal(verified.archiveSha256, created.archiveSha256);
    assert.equal(verified.backupId, created.backupId);
    assert.equal(verified.schema.version, EXPECTED_SCHEMA_VERSION);
    assert.equal(verified.summary.db.schemaVersion, EXPECTED_SCHEMA_VERSION);
    assert.equal(verified.summary.profileFileCount, PROFILE.length);
    assert.equal(verified.summary.excludedFileCount, EXCLUDED_SECRET_PATHS.length);
    assert.deepEqual(verified.security.epochs, SECURITY.epochs);
    assert.deepEqual(sorted(verified.manifest.excluded.map((entry) => entry.path)), sorted(EXCLUDED_SECRET_PATHS));

    const profilePaths = sorted(verified.meta.profile.files.map((file) => file.path));
    assert.deepEqual(profilePaths, sorted(PROFILE.map((file) => file.path)));

    // -----------------------------------------------------------------------
    // 2. Actual source state before restore -> restoreDrill manifest shape.
    // -----------------------------------------------------------------------
    const liveCanonical = realpathSync(fixture.live);
    const sourceBeforeData = dataManifestFromDb(fixture.dbPath);
    const sourceBeforeSchema = schemaManifestFromDb(fixture.dbPath);
    const sourceBeforeAudit = auditManifestFromDb(fixture.dbPath);
    const sourceBeforeFiles = filesManifestFrom(fixture.live, profilePaths);

    assert.equal(sourceBeforeData.tables.length, created.meta.source.tableCount);
    assert.equal(sourceBeforeData.rowCount, created.meta.source.rowCount);
    assert.equal(sourceBeforeData.byteCount, created.meta.source.byteCount);
    assert.equal(sourceBeforeSchema.version, EXPECTED_SCHEMA_VERSION);
    assert.deepEqual(sourceBeforeSchema.migrations, EXPECTED_MIGRATIONS);
    assert.equal(sourceBeforeAudit.length, 2);
    for (const metaFile of verified.meta.profile.files) {
      const actual = sourceBeforeFiles.find((file) => file.path === metaFile.path);
      assert.ok(actual, `source profile file ${metaFile.path} exists`);
      assert.equal(actual.sha256, metaFile.sha256, `source ${metaFile.path} sha matches meta`);
      assert.equal(actual.bytes, metaFile.size, `source ${metaFile.path} size matches meta`);
      assert.equal(actual.mode, metaFile.mode, `source ${metaFile.path} mode matches meta`);
    }

    // -----------------------------------------------------------------------
    // 3. Real restore into a brand-new isolated sibling target.
    // -----------------------------------------------------------------------
    const targetCandidate = join(fixture.root, 'live-data-isolated-restore');
    const pre = preflightIsolatedRestoreTarget({ targetDir: targetCandidate, liveDataDir: fixture.live });
    assert.equal(pre.ok, true);
    assert.equal(existsSync(pre.targetDir), false, 'preflight is read-only and the target is absent');
    const targetCanonical = pre.targetDir;

    const restoreStart = performance.now();
    const restored = restoreFullDatabaseBackup({
      archivePath: created.archivePath,
      passphrase: PASSPHRASE,
      targetDir: targetCandidate,
      liveDataDir: fixture.live,
      confirm: true,
      currentSecurity: SECURITY,
      now: new Date(RESTORE_ISO),
    });
    const restoreCallMs = performance.now() - restoreStart;

    assert.equal(restored.ok, true);
    assert.equal(restored.complete, true);
    assert.equal(restored.outcome, 'restored_and_schema_verified');
    assert.equal(restored.targetDir, targetCanonical);
    assert.equal(restored.report.target.isolated, true);
    assert.equal(restored.report.target.createdNew, true);
    assert.equal(restored.report.target.canonicalPath, targetCanonical);
    assert.equal(restored.schema.status, 'up_to_date');
    assert.equal(restored.schema.verified, true);
    assert.deepEqual(restored.schema.applied, []);
    assert.equal(restored.schema.migrationsBefore, EXPECTED_SCHEMA_VERSION);
    assert.equal(restored.schema.migrationsAfter, EXPECTED_SCHEMA_VERSION);
    assert.equal(restored.dataLoss.status, 'measured');
    assert.equal(restored.dataLoss.unintendedRows, 0);
    assert.equal(restored.dataLoss.unintendedBytes, 0);
    assert.ok(restored.dataLoss.intentionalRows > 0);
    assert.ok(restored.dataLoss.intentionalBytes > 0);
    assert.equal(restored.dataLoss.rows, restored.dataLoss.intentionalRows);
    assert.equal(restored.dataLoss.bytes, restored.dataLoss.intentionalBytes);
    assert.equal(restored.dataComparison.commonTablesDigestMatched, true);
    assert.equal(restored.dataComparison.unintendedLoss.rows, 0);
    assert.equal(restored.dataComparison.unintendedLoss.bytes, 0);
    assert.deepEqual(restored.dataComparison.unintendedLoss.tablesMissing, []);
    assert.deepEqual(restored.dataComparison.unintendedLoss.digestMismatch, []);

    // Read the actual on-disk restore-audit artifacts.
    const receiptsPath = join(restored.targetDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/'));
    const reportPath = join(restored.targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/'));
    const receiptsRaw = readFileSync(receiptsPath, 'utf8');
    const reportRaw = readFileSync(reportPath);
    const receipts = receiptsRaw.split('\n').filter((line) => line.length > 0).map((line) => JSON.parse(line));
    const reportOnDisk = JSON.parse(reportRaw.toString('utf8'));

    assert.equal(receipts.length, 2);
    assert.equal(receipts[0].schema, ISOLATED_RESTORE_RECEIPT_SCHEMA);
    assert.equal(receipts[0].chainEpoch, 1);
    assert.equal(receipts[0].kind, 'backup-verified');
    assert.equal(receipts[0].previousHash, null);
    assert.equal(receipts[1].schema, ISOLATED_RESTORE_RECEIPT_SCHEMA);
    assert.equal(receipts[1].chainEpoch, 2);
    assert.equal(receipts[1].kind, 'isolated-restore');
    assert.equal(receipts[1].previousHash, receipts[0].receiptHash);
    assert.equal(receipts[1].archive.sha256, created.archiveSha256);
    assert.equal(receipts[1].archive.backupId, created.backupId);
    assert.equal(receipts[1].schemaResult.status, 'up_to_date');
    assert.deepEqual(receipts[1].dataLoss, restored.dataLoss);
    assert.deepEqual(receipts[1].timing, {
      status: 'measured',
      startedAt: restored.recoveryTime.startedAt,
      finishedAt: restored.recoveryTime.finishedAt,
      elapsedMs: restored.recoveryTime.elapsedMs,
    });
    assert.equal(receipts[1].artifacts.recoveryReport.path, ISOLATED_RESTORE_REPORT_PATH);
    assert.equal(receipts[1].artifacts.recoveryReport.bytes, reportRaw.length);
    assert.equal(receipts[1].artifacts.recoveryReport.sha256, sha256Hex(reportRaw));

    // W367-G6 fixed in SW-372: `schema` is the report-schema id again and the
    // schema verification evidence lives in `schemaResult` (same field name as
    // the receipt's schema evidence).
    assert.equal(reportOnDisk.version, 1);
    assert.equal(reportOnDisk.schema, ISOLATED_RESTORE_REPORT_SCHEMA);
    assert.deepEqual(reportOnDisk.schemaResult, restored.schema);
    assert.deepEqual(reportOnDisk, restored.report);
    assert.equal(reportOnDisk.recoveryTime.status, 'measured');
    assert.equal(reportOnDisk.recoveryTime.startedAt, RESTORE_ISO);
    const reportElapsedMs = reportOnDisk.recoveryTime.elapsedMs;
    assert.ok(Number.isInteger(reportElapsedMs) && reportElapsedMs >= 0);
    assert.equal(Date.parse(reportOnDisk.recoveryTime.finishedAt) - Date.parse(reportOnDisk.recoveryTime.startedAt), reportElapsedMs);
    assert.ok(restoreCallMs + 1 >= reportElapsedMs, 'harness wall covers the service-reported recovery window');

    const chain = verifyRestoreAuditChain({ targetDir: restored.targetDir });
    assert.equal(chain.ok, true);
    assert.equal(chain.count, 2);
    assert.equal(chain.tipEpoch, 2);
    assert.equal(chain.tipHash, receipts[1].receiptHash);
    assert.equal(restored.receipts.tipHash, chain.tipHash);

    // -----------------------------------------------------------------------
    // 4. Actual restored state + independent data-loss accounting.
    // -----------------------------------------------------------------------
    const restoredDbPath = join(restored.targetDir, 'shall-control-center.db');
    assert.equal(statSync(restoredDbPath).mode & 0o777, 0o640, 'DB mode restored from source');
    const targetAfterData = dataManifestFromDb(restoredDbPath);
    const targetAfterSchema = schemaManifestFromDb(restoredDbPath);
    const targetAfterAudit = auditManifestFromDb(restoredDbPath);
    const targetAfterFiles = filesManifestFrom(restored.targetDir, profilePaths);

    assert.equal(targetAfterData.tables.length, reportOnDisk.dataComparison.restored.tableCount);
    assert.equal(targetAfterData.rowCount, reportOnDisk.dataComparison.restored.rowCount);
    assert.equal(targetAfterData.byteCount, reportOnDisk.dataComparison.restored.byteCount);
    assert.equal(targetAfterSchema.version, EXPECTED_SCHEMA_VERSION);
    assert.deepEqual(targetAfterSchema.migrations, EXPECTED_MIGRATIONS);
    assert.equal(targetAfterFiles.length, PROFILE.length);

    const sourceDataTable = new Map(sourceBeforeData.tables.map((table) => [table.name, table]));
    const restoredDataTable = new Map(targetAfterData.tables.map((table) => [table.name, table]));
    let independentlyRemovedRows = 0;
    let independentlyRemovedBytes = 0;
    for (const name of EXCLUDED_TABLE_ROWS) {
      const before = sourceDataTable.get(name);
      const after = restoredDataTable.get(name);
      assert.ok(before, `source table ${name} exists`);
      assert.ok(after, `restored table ${name} exists`);
      assert.ok(before.rows.length > 0, `source table ${name} has synthetic rows`);
      assert.equal(after.rows.length, 0, `restored table ${name} is empty`);
      independentlyRemovedRows += before.rows.length;
      independentlyRemovedBytes += before.rows.reduce((sum, row) => sum + row.bytes, 0);
    }
    assert.equal(independentlyRemovedRows, restored.dataLoss.intentionalRows);
    assert.equal(independentlyRemovedBytes, restored.dataLoss.intentionalBytes);
    assert.equal(restored.dataLoss.intentionalRows, restored.dataComparison.source.rowCount - restored.dataComparison.restored.rowCount);
    assert.equal(restored.dataComparison.intentionalExclusions.rows, restored.dataLoss.intentionalRows);
    assert.equal(restored.dataComparison.intentionalExclusions.bytes, restored.dataLoss.intentionalBytes);
    assert.equal(restored.dataComparison.intentionalExclusions.tables.length, EXCLUDED_TABLE_ROWS.length);
    for (const name of EXCLUDED_TABLE_ROWS) {
      const entry = restored.dataComparison.intentionalExclusions.tables.find((table) => table.name === name);
      assert.ok(entry && entry.existed && entry.rowsRemoved > 0 && entry.bytesRemoved > 0, `${name} recorded as intentionally excluded`);
    }
    // Kept (non-excluded) rows are byte-for-byte identical, except for the
    // sanctioned hardening tables whose rows are physically neutralised (same
    // row count; the service report lists the changed row ids/digests).
    for (const table of sourceBeforeData.tables) {
      if (EXCLUDED_TABLE_ROWS.includes(table.name)) continue;
      if (ISOLATED_RESTORE_HARDENING_TABLES.includes(table.name)) {
        assert.equal(restoredDataTable.get(table.name).rows.length, table.rows.length,
          `hardening table ${table.name} keeps its row count`);
        continue;
      }
      assert.deepEqual(restoredDataTable.get(table.name), table, `kept table ${table.name} is identical`);
    }

    // The actual source profile files the service restores: bytes+modes preserved.
    for (const before of sourceBeforeFiles) {
      const after = targetAfterFiles.find((file) => file.path === before.path);
      assert.ok(after, `restored profile file ${before.path} exists`);
      assert.equal(after.sha256, before.sha256);
      assert.equal(after.bytes, before.bytes);
      assert.equal(after.mode, before.mode);
      assert.equal(after.owner, before.owner);
      assert.equal(after.group, before.group);
    }
    for (const excludedPath of EXCLUDED_SECRET_PATHS) {
      assert.equal(existsSync(join(restored.targetDir, ...excludedPath.split('/'))), false, `${excludedPath} was not restored`);
    }
    for (const absent of ['attachments/link-out.txt', 'secrets/private.txt']) {
      assert.equal(existsSync(join(restored.targetDir, ...absent.split('/'))), false, `${absent} was not restored`);
    }
    assert.deepEqual(sorted(filesUnder(restored.targetDir)), sorted([
      'shall-control-center.db',
      ...profilePaths,
      ISOLATED_RESTORE_RECEIPTS_PATH,
      ISOLATED_RESTORE_REPORT_PATH,
    ]));
    const restoredText = filesUnder(restored.targetDir).map((rel) => readFileSync(join(restored.targetDir, ...rel.split('/')))).reduce(
      (all, bytes) => Buffer.concat([all, bytes]), Buffer.alloc(0));
    for (const marker of SECRET_MARKERS) assert.equal(restoredText.includes(Buffer.from(marker)), false, `restored tree leaked ${marker}`);
    assert.equal(readFileSync(created.archivePath).includes(Buffer.from('W367_PAIRING_MARKER')), false, 'archive does not contain session plaintext');

    // Fresh AFTER reads of the original prove it did not change.
    const sourceAfterData = dataManifestFromDb(fixture.dbPath);
    const sourceAfterSchema = schemaManifestFromDb(fixture.dbPath);
    const sourceAfterAudit = auditManifestFromDb(fixture.dbPath);
    const sourceAfterFiles = filesManifestFrom(fixture.live, profilePaths);
    assert.deepEqual(treeFingerprint(fixture.live), liveBefore, 'create/verify/restore never changed the live dataDir');

    // -----------------------------------------------------------------------
    // 5. Honest restoreDrill mapping and evaluation.
    // -----------------------------------------------------------------------
    const SOURCE_PROFILE_ID = 'w367-r02-isolated-source-live';
    const TARGET_PROFILE_ID = 'w367-r02-isolated-target';
    const sourceBefore = buildManifest({
      profileId: SOURCE_PROFILE_ID, profilePath: liveCanonical,
      data: sourceBeforeData, schema: sourceBeforeSchema, files: sourceBeforeFiles, audit: sourceBeforeAudit,
    });
    const sourceAfter = buildManifest({
      profileId: SOURCE_PROFILE_ID, profilePath: liveCanonical,
      data: sourceAfterData, schema: sourceAfterSchema, files: sourceAfterFiles, audit: sourceAfterAudit,
    });
    const targetAfter = {
      ...buildManifest({
        profileId: TARGET_PROFILE_ID, profilePath: targetCanonical,
        data: targetAfterData, schema: targetAfterSchema, files: targetAfterFiles, audit: targetAfterAudit,
      }),
      isolated: restored.report.target.isolated === true,
    };
    const targetBefore = {
      profile: { profileId: TARGET_PROFILE_ID, path: targetCanonical },
      isolated: true, files: [], data: { tables: [] },
    };

    assert.equal(canonicalJson(sourceAfter), canonicalJson(sourceBefore), 'sourceBefore === sourceAfter manifest digest');
    assert.equal(restored.report.target.canonicalPath, targetAfter.profile.path);
    // The sanctioned target hardening is the only source→restored row change;
    // its digest-bound evidence is required for the evaluator to accept it.
    const verifiedHardening = verifyServiceRestoreHardening(reportOnDisk, { sourceBefore, targetAfter });
    assert.equal(verifiedHardening.ok, true, `hardening evidence verifies: ${verifiedHardening.problems.join(', ')}`);

    const plan = createRestoreDrillPlan({
      planId: 'w367-v10-r02-restore-drill-real-receipts',
      source: { profileId: SOURCE_PROFILE_ID, path: liveCanonical },
      target: { profileId: TARGET_PROFILE_ID, path: targetCanonical, isolated: true },
      backup: { id: created.backupId, archiveSha256: created.archiveSha256 },
      expectedSchema: {
        version: EXPECTED_SCHEMA_VERSION,
        supportedBackupVersions: [EXPECTED_SCHEMA_VERSION],
        migrations: EXPECTED_MIGRATIONS,
      },
      // Deliberately none: the service reports its own path-level secret
      // denylist, not restoreDrill's four exclusion categories. Actual service
      // exclusions are asserted separately from verified.manifest.excluded.
      requiredExclusionCategories: [],
    }, { now: EVAL_NOW });

    const evalInput = {
      plan,
      hardening: verifiedHardening.hardening,
      sourceBefore,
      sourceAfter,
      targetBefore,
      targetAfter,
      backup: {
        id: created.backupId,
        archiveSha256: created.archiveSha256,
        outcome: verified.ok === true ? 'ok' : 'failed',
        excluded: emptyEvaluatorExclusions(),
      },
      restore: {
        // The service has no attempt id: the real chain tip hash identifies it.
        attemptId: restored.receipts.tipHash,
        // Semantic equivalence: ok + complete + restored_and_schema_verified.
        outcome: restored.ok === true && restored.complete === true
          && restored.report.outcome === 'restored_and_schema_verified' ? 'completed' : restored.report.outcome,
        target: { profileId: TARGET_PROFILE_ID, path: restored.report.target.canonicalPath },
        // DELIBERATELY OMITTED (not emitted by the service):
        //   steps  -> restore_steps_missing + restore_step_missing x7
        //   space  -> space_unknown
        // These are not synthesized from outcome or code inspection.
      },
      receipts: {
        recovery: {
          startedAt: reportOnDisk.recoveryTime.startedAt,
          finishedAt: reportOnDisk.recoveryTime.finishedAt,
        },
        // The service's measured dataLoss total (intentional + unintended).
        // unintendedRows/Bytes are 0 and recorded separately in this evidence.
        dataLoss: {
          rows: reportOnDisk.dataComparison.dataLoss.rows,
          bytes: reportOnDisk.dataComparison.dataLoss.bytes,
        },
      },
      // DELIBERATELY OMITTED (not emitted by the service):
      //   sourceBefore.account / targetAfter.account -> account_manifest_missing x2
      //   targetAfter.runtime -> runtime_manifest_missing x1
    };

    const report = evaluateRestoreRehearsal(evalInput, { now: EVAL_NOW });
    const drillSummary = summarizeDrillReport(report);
    const blockerCounts = drillSummary.blockerCounts;
    const expectedBlockers = restored.dataLoss.intentionalRows + 7 + 1 + 1 + 2 + 1 + 1;

    assert.equal(report.verdict, 'blocked');
    assert.equal(report.ok, false);
    assert.equal(report.blockers.length, expectedBlockers);
    assert.deepEqual(blockerCounts, {
      data_row_missing: restored.dataLoss.intentionalRows,
      restore_step_missing: 7,
      restore_steps_missing: 1,
      space_unknown: 1,
      account_manifest_missing: 2,
      runtime_manifest_missing: 1,
      goal_approval_reconciliation_missing: 1,
    });
    assert.equal(report.checks.isolation.ok, true);
    assert.equal(report.checks.isolation.isolated, true);
    assert.equal(report.checks.isolation.targetWasEmpty, true);
    assert.equal(report.checks.isolation.originalUnchanged, true);
    assert.equal(report.checks.backup.ok, true);
    assert.equal(report.checks.restore.ok, false);
    assert.equal(report.checks.restore.allRequiredStepsOk, false);
    assert.deepEqual(report.checks.restore.missingSteps, [
      'verify_archive', 'decrypt', 'check_schema', 'check_space', 'migrate', 'write', 'verify_restored',
    ]);
    assert.equal(report.checks.space.ok, false);
    assert.equal(report.checks.space.status, 'unknown');
    assert.equal(report.checks.schema.ok, true);
    assert.equal(report.checks.schema.sourceVersion, EXPECTED_SCHEMA_VERSION);
    assert.equal(report.checks.schema.restoredVersion, EXPECTED_SCHEMA_VERSION);
    assert.equal(report.checks.data.ok, false);
    assert.equal(report.checks.data.summary.rows.missing, restored.dataLoss.intentionalRows);
    assert.equal(report.checks.data.summary.rows.unexpected, 0);
    assert.equal(report.checks.data.summary.bytes.missing, restored.dataLoss.intentionalBytes);
    assert.equal(report.checks.files.ok, true);
    assert.equal(report.checks.audit.ok, true);
    assert.equal(report.checks.security.ok, false);
    assert.equal(report.checks.runtime.ok, false);
    assert.equal(report.checks.runtime.allInactive, false);
    assert.equal(report.checks.exclusions.ok, true);
    assert.equal(report.checks.measured.ok, true);
    assert.equal(report.recoveryTime.status, 'measured');
    assert.equal(report.recoveryTime.elapsedMs, reportElapsedMs);
    assert.equal(report.recoveryTime.source, 'caller_receipt');
    assert.equal(report.dataLoss.status, 'measured');
    assert.equal(report.dataLoss.rows, restored.dataLoss.rows);
    assert.equal(report.dataLoss.bytes, restored.dataLoss.bytes);
    assert.equal(report.dataLoss.source, 'caller_receipt');
    assert.equal(report.diff.identical, false);

    // -----------------------------------------------------------------------
    // 6. Negative controls: corrupted evaluator receipts must fail.
    // -----------------------------------------------------------------------
    const corruptRecoveryInput = structuredClone(evalInput);
    corruptRecoveryInput.receipts.recovery.finishedAt = Date.parse(reportOnDisk.recoveryTime.startedAt) - 1;
    const corruptRecoveryReport = evaluateRestoreRehearsal(corruptRecoveryInput, { now: EVAL_NOW });
    assert.equal(corruptRecoveryReport.verdict, 'blocked');
    assert.equal(corruptRecoveryReport.checks.measured.ok, false);
    assert.ok(corruptRecoveryReport.blockers.some((blocker) => blocker.code === 'restoreDrill/recovery_time_invalid'));
    assert.equal(corruptRecoveryReport.recoveryTime.status, 'unknown');

    const corruptLossInput = structuredClone(evalInput);
    corruptLossInput.receipts.dataLoss.rows = 0;
    corruptLossInput.receipts.dataLoss.bytes = 0;
    const corruptLossReport = evaluateRestoreRehearsal(corruptLossInput, { now: EVAL_NOW });
    assert.equal(corruptLossReport.verdict, 'blocked');
    assert.equal(corruptLossReport.checks.measured.ok, false);
    assert.ok(corruptLossReport.blockers.some((blocker) => blocker.code === 'restoreDrill/data_loss_understated'));
    assert.equal(corruptLossReport.dataLoss.status, 'measured');
    assert.equal(corruptLossReport.dataLoss.rows, 0);

    // -----------------------------------------------------------------------
    // 7. Tamper detection on the real restore-audit hash chain.
    // -----------------------------------------------------------------------
    const tamper = {};

    // 7a. Change one receipt value (dataLoss.rows) -> content hash mismatch.
    {
      const changed = structuredClone(receipts);
      changed[1].dataLoss.rows += 1;
      writeFileSync(receiptsPath, `${changed.map((receipt) => JSON.stringify(receipt)).join('\n')}\n`);
      const caught = captureThrow(() => verifyRestoreAuditChain({ targetDir: restored.targetDir }));
      assert.equal(caught.threw, true);
      assert.equal(caught.code, E.AUDIT_TAMPERED);
      tamper.receiptContent = caught;
    }
    writeFileSync(receiptsPath, receiptsRaw);

    // 7b. Change the recovery report artifact -> report byte/hash mismatch.
    {
      const changed = Buffer.from(reportRaw);
      changed[changed.length - 1] ^= 0x01;
      writeFileSync(reportPath, changed);
      const caught = captureThrow(() => verifyRestoreAuditChain({ targetDir: restored.targetDir }));
      assert.equal(caught.threw, true);
      assert.equal(caught.code, E.AUDIT_TAMPERED);
      tamper.reportArtifact = caught;
    }
    writeFileSync(reportPath, reportRaw);

    // 7c. Break the chain link and recompute the receipt's own hash so a
    // self-consistent receipt still fails the previousHash link check.
    {
      const forged = structuredClone(receipts);
      forged[1].previousHash = '0'.repeat(64);
      const { receiptHash: ignored, ...unsigned } = forged[1];
      void ignored;
      forged[1].receiptHash = sha256Hex(Buffer.from(backupCanonicalJson(unsigned), 'utf8'));
      writeFileSync(receiptsPath, `${forged.map((receipt) => JSON.stringify(receipt)).join('\n')}\n`);
      const caught = captureThrow(() => verifyRestoreAuditChain({ targetDir: restored.targetDir }));
      assert.equal(caught.threw, true);
      assert.equal(caught.code, E.AUDIT_TAMPERED);
      tamper.chainLink = caught;
    }
    writeFileSync(receiptsPath, receiptsRaw);
    writeFileSync(reportPath, reportRaw);
    assert.equal(verifyRestoreAuditChain({ targetDir: restored.targetDir }).ok, true, 'originals verify again after tamper checks');

    // -----------------------------------------------------------------------
    // 8. Service negative controls: refusals leave zero target / live intact.
    // -----------------------------------------------------------------------
    const archiveBeforeNegatives = readFileSync(created.archivePath);
    const liveBeforeNegatives = treeFingerprint(fixture.live);
    const negative = {};

    negative.wrongPassVerify = captureThrow(() => verifyFullDatabaseBackup({
      archivePath: created.archivePath, passphrase: WRONG_PASSPHRASE,
    }));
    assert.equal(negative.wrongPassVerify.code, 'ERR_BACKUP_AUTH_FAILED');

    const wrongPassTarget = join(fixture.root, 'w367-wrong-pass-target');
    negative.wrongPassRestore = captureThrow(() => restoreFullDatabaseBackup({
      archivePath: created.archivePath, passphrase: WRONG_PASSPHRASE, targetDir: wrongPassTarget,
      liveDataDir: fixture.live, confirm: true,
    }));
    assert.equal(negative.wrongPassRestore.code, 'ERR_BACKUP_AUTH_FAILED');
    assert.equal(existsSync(wrongPassTarget), false, 'wrong passphrase left no target');

    const tamperedPath = join(fixture.root, 'w367-tampered.shallenc');
    const tamperedBytes = Buffer.from(archiveBeforeNegatives);
    tamperedBytes[Math.floor(tamperedBytes.length / 2)] ^= 0xff;
    writeFileSync(tamperedPath, tamperedBytes, { mode: 0o600 });
    chmodSync(tamperedPath, 0o600);
    negative.tamperedVerify = captureThrow(() => verifyFullDatabaseBackup({
      archivePath: tamperedPath, passphrase: PASSPHRASE,
    }));
    assert.equal(negative.tamperedVerify.code, 'ERR_BACKUP_AUTH_FAILED');
    const tamperedTarget = join(fixture.root, 'w367-tampered-target');
    negative.tamperedRestore = captureThrow(() => restoreFullDatabaseBackup({
      archivePath: tamperedPath, passphrase: PASSPHRASE, targetDir: tamperedTarget,
      liveDataDir: fixture.live, confirm: true,
    }));
    assert.equal(negative.tamperedRestore.code, 'ERR_BACKUP_AUTH_FAILED');
    assert.equal(existsSync(tamperedTarget), false, 'tampered archive left no target');

    const inTreeTarget = join(fixture.live, 'w367-restore-child');
    negative.nonIsolatedInTree = captureThrow(() => restoreFullDatabaseBackup({
      archivePath: created.archivePath, passphrase: PASSPHRASE, targetDir: inTreeTarget,
      liveDataDir: fixture.live, confirm: true,
    }));
    assert.equal(negative.nonIsolatedInTree.code, E.TARGET_NOT_ISOLATED);
    assert.equal(existsSync(inTreeTarget), false, 'in-tree non-isolated target was not created');

    const aliasPath = join(fixture.root, 'w367-live-alias');
    symlinkSync(fixture.live, aliasPath);
    const aliasTarget = join(aliasPath, 'w367-restore-child');
    negative.nonIsolatedAlias = captureThrow(() => restoreFullDatabaseBackup({
      archivePath: created.archivePath, passphrase: PASSPHRASE, targetDir: aliasTarget,
      liveDataDir: fixture.live, confirm: true,
    }));
    assert.equal(negative.nonIsolatedAlias.code, E.TARGET_NOT_ISOLATED);
    assert.equal(existsSync(join(fixture.live, 'w367-restore-child')), false, 'symlinked alias target was not created');

    negative.existingLiveTarget = captureThrow(() => restoreFullDatabaseBackup({
      archivePath: created.archivePath, passphrase: PASSPHRASE, targetDir: fixture.live,
      liveDataDir: fixture.live, confirm: true,
    }));
    assert.equal(negative.existingLiveTarget.code, E.TARGET_EXISTS);

    const noConfirmTarget = join(fixture.root, 'w367-no-confirm-target');
    negative.missingConfirm = captureThrow(() => restoreFullDatabaseBackup({
      archivePath: created.archivePath, passphrase: PASSPHRASE, targetDir: noConfirmTarget,
      liveDataDir: fixture.live,
    }));
    assert.equal(negative.missingConfirm.code, E.CONFIRM_REQUIRED);
    assert.equal(existsSync(noConfirmTarget), false, 'missing confirm left no target');

    const staleTarget = join(fixture.root, 'w367-stale-epoch-target');
    negative.staleSecurityEpoch = captureThrow(() => restoreFullDatabaseBackup({
      archivePath: created.archivePath, passphrase: PASSPHRASE, targetDir: staleTarget,
      liveDataDir: fixture.live, confirm: true,
      currentSecurity: { epochs: { ...SECURITY.epochs, access: SECURITY.epochs.access + 1 }, revoked: [], published: [] },
    }));
    assert.equal(negative.staleSecurityEpoch.code, E.SECURITY_EPOCH_STALE);
    assert.equal(existsSync(staleTarget), false, 'stale security epoch left no target');

    assert.deepEqual(readFileSync(created.archivePath), archiveBeforeNegatives, 'negative controls did not alter the archive');
    assert.deepEqual(treeFingerprint(fixture.live), liveBeforeNegatives, 'negative controls left the live dataDir byte/mode identical');
    assert.equal(readdirSync(fixture.outDir).length, 1, 'outDir still contains only the original encrypted archive');
    assert.equal(verifyRestoreAuditChain({ targetDir: restored.targetDir }).ok, true);

    // -----------------------------------------------------------------------
    // 9. Independent migration fixture: the real schema prefix before 0069
    //    (0067_v66_schedules is the last applied migration) -> current head.
    //    Derived from the actual migration list, NOT from "count - 1": the
    //    filenames have a gap at 0068, so count arithmetic skipped 0069.
    // -----------------------------------------------------------------------
    assert.ok(PRE_0069_SCHEMA_VERSION > 0, 'real migration list contains the 0069 account-security migration');
    const migrationFixture = createFixture(t, { migrationsUpTo: PRE_0069_SCHEMA_VERSION });
    const migrationLiveBefore = treeFingerprint(migrationFixture.live);
    const migrationCreated = createFullDatabaseBackup({
      dbPath: migrationFixture.dbPath, dataDir: migrationFixture.live, outDir: migrationFixture.outDir,
      passphrase: PASSPHRASE, security: SECURITY, now: new Date(BACKUP_ISO),
    });
    const migrationVerified = verifyFullDatabaseBackup({
      archivePath: migrationCreated.archivePath, passphrase: PASSPHRASE,
    });
    assert.equal(migrationVerified.schema.version, PRE_0069_SCHEMA_VERSION);
    const expectedApplied = EXPECTED_MIGRATIONS.slice(PRE_0069_SCHEMA_VERSION);
    assert.ok(expectedApplied[0].startsWith('0069_'), 'fixture is the prefix immediately before 0069');
    assert.ok(expectedApplied.length > 1, 'applied list covers 0069 plus every later migration, not just the last file');

    const migrationTarget = join(migrationFixture.root, 'w367-migrated-target');
    const migrated = restoreFullDatabaseBackup({
      archivePath: migrationCreated.archivePath, passphrase: PASSPHRASE, targetDir: migrationTarget,
      liveDataDir: migrationFixture.live, confirm: true, currentSecurity: SECURITY,
      now: new Date(RESTORE_ISO),
    });
    assert.equal(migrated.ok, true);
    assert.equal(migrated.complete, true);
    assert.equal(migrated.outcome, 'restored_and_schema_verified');
    assert.equal(migrated.schema.status, 'migrated');
    assert.equal(migrated.schema.verified, true);
    assert.deepEqual(migrated.schema.applied, expectedApplied);
    assert.equal(migrated.schema.migrationsBefore, PRE_0069_SCHEMA_VERSION);
    assert.equal(migrated.schema.migrationsAfter, EXPECTED_SCHEMA_VERSION);
    assert.equal(migrated.dataLoss.unintendedRows, 0);
    assert.equal(migrated.dataLoss.unintendedBytes, 0);
    for (const addedTable of ['shall_account_security_state', 'shall_account_revocation', 'shall_account_security_audit']) {
      assert.ok(migrated.dataComparison.tablesAddedByMigration.includes(addedTable), `${addedTable} added by migration 0069`);
    }

    const migrationDbPath = join(migrated.targetDir, 'shall-control-center.db');
    assert.equal(statSync(migrationDbPath).mode & 0o777, 0o640);
    const migrationDb = new DatabaseSync(migrationDbPath, { readOnly: true });
    let migratedDbChecks;
    let migratedTableNames = [];
    try {
      migratedTableNames = migrationDb.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      ).all().map((row) => row.name);
      migratedDbChecks = {
        integrityCheck: migrationDb.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]),
        foreignKeyViolations: migrationDb.prepare('PRAGMA foreign_key_check').all().length,
        schemaMigrations: migrationDb.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c,
        schedulesTablePresent: Boolean(migrationDb.prepare(
          "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'schedules'",
        ).get()),
        securityStateTablePresent: Boolean(migrationDb.prepare(
          "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'shall_account_security_state'",
        ).get()),
        excludedTablesEmpty: EXCLUDED_TABLE_ROWS.every((name) => migrationDb.prepare(
          `SELECT COUNT(*) AS c FROM ${quoteIdent(name)}`,
        ).get().c === 0),
      };
    } finally {
      migrationDb.close();
    }
    assert.deepEqual(migratedDbChecks.integrityCheck, ['ok']);
    assert.equal(migratedDbChecks.foreignKeyViolations, 0);
    assert.equal(migratedDbChecks.schemaMigrations, EXPECTED_SCHEMA_VERSION);
    assert.equal(migratedDbChecks.schedulesTablePresent, true);
    assert.equal(migratedDbChecks.securityStateTablePresent, true);
    assert.equal(migratedDbChecks.excludedTablesEmpty, true);

    // The reported migration-added tables must be exactly the tables the
    // applied migrations created — no missing table (e.g. a stale one-file
    // expectation after new migrations land) and no fabricated entry.
    // Immutable read: opening the live WAL database read-only would create
    // -wal/-shm sidecars and change the live dataDir fingerprint.
    const archivedDb = openImmutable(migrationFixture.dbPath);
    let archivedTableNames;
    try {
      archivedTableNames = new Set(archivedDb.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'",
      ).all().map((row) => row.name));
    } finally {
      archivedDb.close();
    }
    const actuallyAddedTables = sorted(migratedTableNames.filter(
      (name) => name !== 'schema_migrations' && !archivedTableNames.has(name),
    ));
    assert.deepEqual(sorted(migrated.dataComparison.tablesAddedByMigration), actuallyAddedTables,
      'tablesAddedByMigration equals the tables newly created by the applied migrations');
    for (const addedTable of ['marketplace_assets', 'marketplace_favorites', 'marketplace_collections', 'marketplace_collection_items']) {
      assert.ok(actuallyAddedTables.includes(addedTable), `${addedTable} added by the applied 0070/0071 migrations`);
    }

    const migrationReceipts = readFileSync(join(migrated.targetDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/')), 'utf8')
      .split('\n').filter(Boolean).map((line) => JSON.parse(line));
    assert.equal(migrationReceipts[1].schemaResult.status, 'migrated');
    assert.deepEqual(migrationReceipts[1].schemaResult.applied, expectedApplied);
    assert.equal(verifyRestoreAuditChain({ targetDir: migrated.targetDir }).ok, true);
    assert.deepEqual(treeFingerprint(migrationFixture.live), migrationLiveBefore, 'migration restore left its live dataDir unchanged');

    // Honest pending mode on the same previous-head archive.
    const pendingTarget = join(migrationFixture.root, 'w367-pending-target');
    const pending = restoreFullDatabaseBackup({
      archivePath: migrationCreated.archivePath, passphrase: PASSPHRASE, targetDir: pendingTarget,
      liveDataDir: migrationFixture.live, confirm: true, migrateOnRestore: false,
    });
    assert.equal(pending.complete, false);
    assert.equal(pending.outcome, 'restored_schema_pending');
    assert.equal(pending.schema.status, 'pending');
    assert.equal(pending.schema.verified, false);
    assert.equal(pending.schema.pending, true);
    assert.equal(pending.schema.migrationsAfter, PRE_0069_SCHEMA_VERSION);
    const pendingDb = new DatabaseSync(join(pending.targetDir, 'shall-control-center.db'), { readOnly: true });
    let pendingSecurityStatePresent;
    let pendingMigrationCount;
    try {
      pendingSecurityStatePresent = Boolean(pendingDb.prepare(
        "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'shall_account_security_state'",
      ).get());
      pendingMigrationCount = pendingDb.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c;
    } finally {
      pendingDb.close();
    }
    assert.equal(pendingSecurityStatePresent, false);
    assert.equal(pendingMigrationCount, PRE_0069_SCHEMA_VERSION);
    assert.equal(verifyRestoreAuditChain({ targetDir: pending.targetDir }).ok, true);
    assert.equal(pending.dataLoss.unintendedRows, 0);

    // -----------------------------------------------------------------------
    // 10. Evidence assembly.
    // -----------------------------------------------------------------------
    evidence.fixture = {
      migrations: EXPECTED_SCHEMA_VERSION,
      expectedLastMigration: EXPECTED_MIGRATIONS[EXPECTED_MIGRATIONS.length - 1],
      sourceTables: sourceBeforeData.tables.length,
      sourceRows: sourceBeforeData.rowCount,
      sourceBytes: sourceBeforeData.byteCount,
      sourceProfileFiles: sourceBeforeFiles.length,
      excludedProfilePaths: EXCLUDED_SECRET_PATHS,
      excludedTables: EXCLUDED_TABLE_ROWS.length,
      seededExcludedRows: independentlyRemovedRows,
      seededExcludedBytes: independentlyRemovedBytes,
      auditEvents: sourceBeforeAudit.length,
      securityEpochs: { ...SECURITY.epochs },
      ownerSource: 'statSync(uid/gid) of each actual source/restored profile file',
    };

    evidence.backup = {
      backupId: created.backupId,
      archiveSha256: created.archiveSha256,
      archiveBytes: created.bytes,
      createdAt: created.createdAt,
      schemaVersionAtBackup: created.schema.version,
      securityEpochs: created.security.epochs,
      summary: created.summary,
      excludedProfilePaths: verified.manifest.excluded,
      intentionallyExcludedTables: created.excludedTables,
      intentionalExclusions: created.intentionalExclusions,
      verified: {
        ok: verified.ok,
        archiveSha256: verified.archiveSha256,
        backupId: verified.backupId,
      },
    };

    evidence.restore = {
      ok: restored.ok,
      complete: restored.complete,
      outcome: restored.outcome,
      target: restored.report.target,
      schema: restored.schema,
      dataComparison: restored.dataComparison,
      dataLoss: restored.dataLoss,
      profileFiles: restored.profileFiles,
      recoveryTime: restored.recoveryTime,
      receipts: restored.receipts,
      reportShape: {
        reportVersion: reportOnDisk.version,
        reportSchemaId: reportOnDisk.schema,
        reportSchemaMarkerPresent: reportOnDisk.schema === ISOLATED_RESTORE_REPORT_SCHEMA,
        schemaResultDeepEqualsSchemaEvidence: canonicalJson(reportOnDisk.schemaResult) === canonicalJson(restored.schema),
        note: 'SW-372 fixed W367-G6: report.schema is the report-schema id; schema verification evidence moved to report.schemaResult (same field name as the receipt).',
      },
    };

    evidence.timing = {
      clock: 'performance.now() in this test process; single sample, not a guarantee',
      createMs: round3(createMs),
      verifyMs: round3(verifyMs),
      restoreCallMs: round3(restoreCallMs),
      serviceRecoveryElapsedMs: reportElapsedMs,
      serviceRecoveryStartedAt: reportOnDisk.recoveryTime.startedAt,
      serviceRecoveryFinishedAt: reportOnDisk.recoveryTime.finishedAt,
      serviceClock: reportOnDisk.recoveryTime.clock,
      serviceScope: reportOnDisk.recoveryTime.scope,
    };

    evidence.restoreAudit = {
      receipts: receipts.map((receipt) => {
        const { receiptHash, ...rest } = receipt;
        void receiptHash;
        return rest;
      }),
      receiptHashes: receipts.map((receipt) => receipt.receiptHash),
      chain: { ok: chain.ok, count: chain.count, tipEpoch: chain.tipEpoch, tipHash: chain.tipHash },
      reportOnDiskSha256: sha256Hex(reportRaw),
      reportArtifact: receipts[1].artifacts.recoveryReport,
      tamperChecks: tamper,
    };

    evidence.negativeControls = {
      ...negative,
      allTargetsAbsent: true,
      liveDataDirFingerprintUnchanged: true,
      archiveBytesUnchanged: true,
    };

    evidence.migration = {
      archivedSchemaVersion: migrationVerified.schema.version,
      applied: migrated.schema.applied,
      migrationsBefore: migrated.schema.migrationsBefore,
      migrationsAfter: migrated.schema.migrationsAfter,
      status: migrated.schema.status,
      verified: migrated.schema.verified,
      complete: migrated.complete,
      outcome: migrated.outcome,
      tablesAddedByMigration: migrated.dataComparison.tablesAddedByMigration,
      dataLoss: migrated.dataLoss,
      dbChecks: migratedDbChecks,
      auditChainOk: true,
      pending: {
        complete: pending.complete,
        outcome: pending.outcome,
        schema: pending.schema,
        securityStateTablePresent: pendingSecurityStatePresent,
        schemaMigrations: pendingMigrationCount,
        dataLoss: pending.dataLoss,
        auditChainOk: true,
      },
    };

    evidence.mapping = {
      approach: 'Build manifests from actual DB rows and actual filesystem hashes/modes/owner; use report/receipt fields verbatim where their semantics match; omit evaluator inputs the service does not emit instead of synthesizing proof.',
      planId: plan.planId,
      planDigest: plan.planDigest,
      sourceProfileId: SOURCE_PROFILE_ID,
      targetProfileId: TARGET_PROFILE_ID,
      sourceManifest: {
        dataTables: sourceBeforeData.tables.length,
        dataRows: sourceBeforeData.rowCount,
        dataBytes: sourceBeforeData.byteCount,
        schemaVersion: sourceBeforeSchema.version,
        migrations: sourceBeforeSchema.migrations.length,
        files: sourceBeforeFiles.length,
        auditEntries: sourceBeforeAudit.length,
        fileOwnerGroup: 'actual stat.uid/gid of source files',
      },
      restoredManifest: {
        dataTables: targetAfterData.tables.length,
        dataRows: targetAfterData.rowCount,
        dataBytes: targetAfterData.byteCount,
        schemaVersion: targetAfterSchema.version,
        migrations: targetAfterSchema.migrations.length,
        files: targetAfterFiles.length,
        auditEntries: targetAfterAudit.length,
      },
      mappedFromActualEvidence: {
        'plan.backup': 'created/verified backup id + archive sha256',
        'sourceBefore/targetAfter data': 'actual DB rows: id column or deterministic sorted-row key; sha256 + byte length of actual row JSON; schema_migrations excluded from data and carried in schema',
        'schema': `actual schema_migrations rows (${EXPECTED_SCHEMA_VERSION} version names)`,
        'files': 'actual source/restored profile files (service allowlist), sha256/bytes/mode and actual stat owner/group',
        'audit': 'sha256 of each actual audit_events row, sequence ordered by ts,id; prevHash omitted because the store has none — structural digest, NOT a product chain',
        'restore.outcome': 'restored_and_schema_verified + ok + complete mapped to completed',
        'restore.attemptId': 'restore-audit receipt chain tip hash (service emits no attempt id)',
        'restore.target.path': 'report.target.canonicalPath',
        'receipts.recovery': 'report.recoveryTime.startedAt/finishedAt (measured by service performance.now)',
        'receipts.dataLoss': 'report dataComparison.dataLoss.rows/bytes (total = intentional + unintended; unintended is 0)',
        'backup.excluded/sourceBefore.excluded': 'empty arrays; plan.requiredExclusionCategories=[] because the service reports path-level secret denylist entries, not the four evaluator categories; actual paths/absence asserted separately',
      },
      omittedBecauseServiceDoesNotEmit: [
        { field: 'restore.steps', blockerConsequence: 'restore_steps_missing x1 + restore_step_missing x7' },
        { field: 'restore.space', blockerConsequence: 'space_unknown x1' },
        { field: 'sourceBefore.account / targetAfter.account', blockerConsequence: 'account_manifest_missing x2 (no accountId / consentEpoch / revocationEpoch)' },
        { field: 'targetAfter.runtime', blockerConsequence: 'runtime_manifest_missing x1' },
      ],
      excludedTableRowMapping:
        'The evaluator has no sanctioned data-row exclusion category. Source manifests include the 14 policy-excluded tables (actual rows); restored manifests have them empty. Those actual removals appear as data_row_missing blockers; dataLoss receipt totals equal them and unintended loss is separately verified 0.',
      auditSummary:
        'restoreDrill audit check is a harness structural digest only (prevHash absent). The real restore-audit receipt chain is independently verified/tamper-checked in restoreAudit above; it is not the app audit history field.',
    };

    evidence.evaluation = {
      ...drillSummary,
      blockers: report.blockers,
      evaluatorReportDigest: sha256Hex(Buffer.from(canonicalJson(report), 'utf8')),
    };

    evidence.corruptReceiptControls = {
      recoveryTimeInverted: {
        verdict: corruptRecoveryReport.verdict,
        blockersAdded: corruptRecoveryReport.blockers.length - report.blockers.length,
        hasRecoveryTimeInvalid: corruptRecoveryReport.blockers.some((blocker) => blocker.code === 'restoreDrill/recovery_time_invalid'),
        measuredOk: corruptRecoveryReport.checks.measured.ok,
        recoveryStatus: corruptRecoveryReport.recoveryTime.status,
      },
      dataLossUnderstated: {
        verdict: corruptLossReport.verdict,
        blockersAdded: corruptLossReport.blockers.length - report.blockers.length,
        hasDataLossUnderstated: corruptLossReport.blockers.some((blocker) => blocker.code === 'restoreDrill/data_loss_understated'),
        measuredOk: corruptLossReport.checks.measured.ok,
        dataLossStatus: corruptLossReport.dataLoss.status,
        dataLossRows: corruptLossReport.dataLoss.rows,
      },
    };

    evidence.findings = [
      {
        id: 'W367-G1', kind: 'evidence-contract-gap',
        title: 'Service recovery report/receipts do not emit restoreDrill ordered restore steps or a disk-space observation',
        detail: `Outcome is ok/complete/restored_and_schema_verified, but no per-step outcomes or availableBytes are recorded. Direct mapping therefore adds restore_steps_missing + 7 restore_step_missing + space_unknown (9 blockers). Outcome was not used to back-fill step proof.`,
      },
      {
        id: 'W367-G2', kind: 'evidence-contract-gap',
        title: 'No account consent/revocation-epoch evidence and no sealed runtime manifest',
        detail: 'The service records shall-backup security epochs {access,device,publication} and a currentSecurity gate, but restoreDrill wants accountId/consentEpoch/revocationEpoch and four sealed runtime collections. Those fields were omitted (not aliased), adding 2 account_manifest_missing + 1 runtime_manifest_missing blockers.',
      },
      {
        id: 'W367-G3', kind: 'evidence-contract-gap',
        title: 'Intentional policy row removal is visible to restoreDrill only as missing source rows',
        detail: `The 14 explicitly excluded session/account/share tables held ${independentlyRemovedRows} rows / ${independentlyRemovedBytes} bytes in the source. The service removes them intentionally (unintendedRows=0); restoreDrill has no sanctioned data-row exclusion model and emits ${independentlyRemovedRows} data_row_missing blockers.`,
      },
      {
        id: 'W367-G4', kind: 'evidence-contract-gap',
        title: 'restoreDrill exclusions and audit models are not the service models',
        detail: 'Service exclusions are path-level default-secret-denylist entries (.env, credentials.json, attachments/.env, attachments/credentials.json); the four evaluator categories were not claimed (requiredExclusionCategories=[]). App audit_events has no hash/prevHash columns; the evaluator audit check uses a structural sha256 row digest, while the real restore-audit hash chain is separately verified with receipt/report/link tamper detection.',
      },
      {
        id: 'W367-G6', kind: 'observed-report-shape-gap', severity: 'low', status: 'fixed in SW-372',
        title: 'recovery-report.json report-schema id was overwritten by the schema evidence object (fixed)',
        detail: 'Before SW-372 reportBase overwrote schema with schemaEvidence so reportOnDisk.schema was the schema evidence object. SW-372 keeps report.schema === ISOLATED_RESTORE_REPORT_SCHEMA and moves the evidence to report.schemaResult, matching receipt.schemaResult.',
      },
      {
        id: 'W367-G5', kind: 'limit',
        title: 'A blocked evaluator verdict is not a failed restore or corrupt archive',
        detail: `The real service restored the full ${EXPECTED_SCHEMA_VERSION}-migration DB into a brand-new isolated target with unintended loss 0, intentional exclusions accounted for, modes/hashes preserved, real migration and working tamper detection. The verdict reflects required evidence shape, not the correctness of restored bytes.`,
      },
    ];

    evidence.limits = [
      `Synthetic temp-only run: temp SQLite DB (${EXPECTED_SCHEMA_VERSION} migrations), temp dataDir, synthetic rows/files/modes/security epochs; no real owner runtime, Kiorly data, real account, network or secret.`,
      'The isolatedRestoreService is an additive library module, not runtime-wired: exercised by direct import only (no HTTP route, UI, browser, packaged app or host restart).',
      'One observed sample: recovery time is the service performance.now monotonic measurement; timings are not a performance guarantee.',
      'restoreDrill is an evidence evaluator; it cannot authenticate receipts or prove the host honoured isolation. Its verdict is a contract signal, not a qualification claim.',
      'The source-profile manifest uses the service allowlist (8 files). Secret-named paths (.env, credentials.json) and the symlink were checked separately through verified.manifest.excluded and restored-tree absence, not through restoreDrill four-category exclusions.',
      'owner/group fields are harness-observed stat.uid/gid of actual files because the service manifest carries path/sha256/size/mode, not ownership.',
      'audit entries are harness sha256 row digests because audit_events has no sequence/hash columns; this is not an append-only product audit chain. The actual restore-audit receipt chain (2 epochs) is a different artifact and was verified separately.',
      'dataLoss receipt passed to restoreDrill is the service total including intentional policy exclusions; unintended rows/bytes are 0 and were independently recomputed.',
      `The pre-0069 -> current migration fixture is separate from the evaluated ${EXPECTED_SCHEMA_VERSION}-schema fixture; a migration-added table would otherwise appear as an extra data table to the evaluator.`,
      'R02/C4 qualification remains pending: wiring, accepted evidence adapter and independent acceptance are outside this test-only slice.',
    ];

    // ---- secret hygiene over the serialized evidence -----------------------
    const serializedSoFar = JSON.stringify(evidence);
    gate('meta', 'evidence does not contain passphrases or synthetic secret markers',
      !serializedSoFar.includes(PASSPHRASE) && !serializedSoFar.includes(WRONG_PASSPHRASE)
      && SECRET_MARKERS.every((marker) => !serializedSoFar.includes(marker)),
      { characters: serializedSoFar.length });

    gate('drill', 'real service restoreDrill evaluation is BLOCKED for the documented evidence-shape gaps',
      report.verdict === 'blocked' && report.blockers.length === expectedBlockers,
      { verdict: report.verdict, blockerCount: report.blockers.length, blockerCounts });
    gate('service', 'real restore reports unintended data loss 0, records intentional policy exclusions and preserves kept rows/files/modes',
      restored.dataLoss.unintendedRows === 0 && restored.dataLoss.unintendedBytes === 0
      && independentlyRemovedRows === restored.dataLoss.intentionalRows
      && restored.profileFiles.restored === PROFILE.length,
      { unintendedRows: restored.dataLoss.unintendedRows, intentionalRows: restored.dataLoss.intentionalRows, restoredTables: targetAfterData.tables.length });
    gate('service', `real pre-0069 (${PRE_0069_SCHEMA_VERSION}) -> current (${EXPECTED_SCHEMA_VERSION}) migration and honest pending restore observed`,
      migrated.schema.status === 'migrated' && pending.schema.status === 'pending' && pending.complete === false,
      { applied: migrated.schema.applied, after: migrated.schema.migrationsAfter });
    gate('service', 'restore-audit hash-chain and report-artifact tamper detection rejects all three tamper cases',
      [tamper.receiptContent, tamper.reportArtifact, tamper.chainLink].every((entry) => entry.threw === true && entry.code === E.AUDIT_TAMPERED),
      { receiptContent: tamper.receiptContent.code, reportArtifact: tamper.reportArtifact.code, chainLink: tamper.chainLink.code });
    gate('service', 'wrong passphrase, tampered archive, non-isolated target, missing confirm and stale security epoch all refuse with no target created',
      [negative.wrongPassRestore, negative.tamperedRestore, negative.nonIsolatedInTree, negative.nonIsolatedAlias,
        negative.existingLiveTarget, negative.missingConfirm, negative.staleSecurityEpoch].every((entry) => entry.threw === true)
      && [wrongPassTarget, tamperedTarget, inTreeTarget, noConfirmTarget, staleTarget].every((path) => existsSync(path) === false),
      { codes: Object.fromEntries(Object.entries(negative).map(([key, value]) => [key, value.code])) });
    gate('evaluator', 'corrupted evaluator receipts fail with recovery_time_invalid and data_loss_understated',
      corruptRecoveryReport.verdict === 'blocked' && corruptLossReport.verdict === 'blocked'
      && corruptRecoveryReport.blockers.some((blocker) => blocker.code === 'restoreDrill/recovery_time_invalid')
      && corruptLossReport.blockers.some((blocker) => blocker.code === 'restoreDrill/data_loss_understated'),
      { recoveryInvalid: true, dataLossUnderstated: true });
    gate('service', 'timings are measured, started/finished match elapsed, and the harness window covers the service window',
      reportOnDisk.recoveryTime.status === 'measured' && reportElapsedMs >= 0
      && restoreCallMs + 1 >= reportElapsedMs,
      { serviceElapsedMs: reportElapsedMs, harnessRestoreCallMs: round3(restoreCallMs) });
    gate('isolation', 'live dataDir fingerprint is unchanged after create, verify, restore and all negative controls',
      canonicalJson(treeFingerprint(fixture.live)) === canonicalJson(liveBefore),
      { fileCount: liveBefore.length });

    const failed = gates.filter((entry) => !entry.ok).map((entry) => `${entry.group}: ${entry.name}`);
    evidence.result = {
      ok: failed.length === 0,
      failedEvaluations: failed,
      verdict: failed.length ? `FAIL: ${failed.join('; ')}` : 'PASS',
      restoreDrillVerdict: report.verdict,
      restoreDrillBlockerCount: report.blockers.length,
      restoreDrillBlockerCounts: blockerCounts,
      honesty: 'Service restore/integrity/tamper gates PASS; the actual service-to-restoreDrill evidence mapping is BLOCKED because emitted receipts lack ordered steps, space observation, account consent epochs and sealed runtime manifest, and its intentional row exclusions are not representable to the evaluator.',
    };
    evidence.ok = evidence.result.ok;

    assert.equal(failed.length, 0, `SW-367 restoreDrill real-receipts gates failed: ${failed.join('; ')}`);
    t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
    t.diagnostic(`restoreDrill verdict: ${report.verdict}, blockers: ${report.blockers.length} (${JSON.stringify(blockerCounts)})`);
  } catch (error) {
    evidence.error = {
      message: String(error?.message ?? error).slice(0, 2000),
      stack: String(error?.stack ?? '').slice(0, 4000),
    };
    throw error;
  } finally {
    evidence.generatedAt = new Date().toISOString();
    evidence.finishedAt = new Date().toISOString();
    evidence.evaluations = gates;
    let serialized = JSON.stringify(evidence, null, 2);
    // Belt-and-braces: never persist the synthetic passphrases.
    serialized = serialized.split(PASSPHRASE).join('[redacted-synthetic-passphrase]');
    serialized = serialized.split(WRONG_PASSPHRASE).join('[redacted-synthetic-passphrase]');
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${serialized}\n`);
    t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
  }
});
