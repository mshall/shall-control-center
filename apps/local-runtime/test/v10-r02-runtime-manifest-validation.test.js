// V10 R02 — SW-414/R02/R05 independent validation of the sealed restored-runtime manifest.
//
// Opt-in only; the default run is skipped:
//
//   SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1 node --test --test-reporter=spec \
//     apps/local-runtime/test/v10-r02-runtime-manifest-validation.test.js
//
// SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION_EVIDENCE may override the evidence
// output path (relative to cwd); otherwise the opt-in run writes
// reports/evidence/v10-r02-runtime-manifest-validation-2026-12-23.json.
//
// Validation only: NO source file is edited by this slice. Every byte of state is
// synthetic and created under the OS temp directory; no real dataDir, owner
// database, real account, network or secret is touched.
//
// What runs:
//   - a temp SQLite DB through all 70 real shall-store migrations, a temp dataDir,
//     synthetic profile files with distinct modes, secret-named files and a
//     synthetic security epoch set with a ledger-revoked device plus a device
//     revoked in its own DB row;
//   - the real isolatedRestoreService: createFullDatabaseBackup ->
//     verifyFullDatabaseBackup -> restoreFullDatabaseBackup (brand-new isolated
//     target) -> verifyRestoreAuditChain / verifyRestoreRuntimeManifest;
//   - an independent re-derivation of the manifest's restored state from the
//     actual target DB and files (schema/migration head, every table row count,
//     byte count and sha256, every profile file hash/mode, runtime collections);
//   - the real restore -> adapter -> restoreDrill chain: verdict is BLOCKED with
//     exactly 2 account_manifest_missing blockers (checks.runtime.ok true);
//   - tamper / reseal / wrong-count / missing / unknown / pending-migrate /
//     wrong-key / non-isolated-target / actual-loss-vs-exemption negative controls;
//   - gap probes that record where the adapter-level verifier is weaker than the
//     service-level verifier (see findings in the evidence JSON and handoff doc).

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import {
  EXCLUDED_TABLE_ROWS,
  ISOLATED_RESTORE_ERROR_CODES as E,
  ISOLATED_RESTORE_RECEIPTS_PATH,
  ISOLATED_RESTORE_REPORT_PATH,
  ISOLATED_RESTORE_RUNTIME_MANIFEST_SCHEMA,
  createFullDatabaseBackup,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
  verifyRestoreAuditChain,
  verifyRestoreRuntimeManifest,
} from '../src/isolatedRestoreService.js';
import {
  collectRestoreDrillManifest,
  evaluateServiceRestoreEvidence,
  verifyServiceRuntimeManifest,
} from '../src/restoreEvidenceAdapter.js';
import { evaluateRestoreRehearsal } from '../../../packages/shall-product/src/restoreDrill.js';
import { canonicalJson } from '../../../packages/shall-backup/src/encryptedBackup.js';

const RUN = process.env.SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION === '1';
const SKIP = RUN ? false
  : 'opt-in V10 R02 runtime-manifest validation: set SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..', '..');
const EVIDENCE_RAW = process.env.SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION_EVIDENCE || '';
const EVIDENCE_PATH = EVIDENCE_RAW
  ? resolve(process.cwd(), EVIDENCE_RAW)
  : join(REPO_ROOT, 'reports', 'evidence', 'v10-r02-runtime-manifest-validation-2026-12-23.json');

const WORKER = 'w414-restore-manifest-validation';
const BRANCH = 'swarm/v10-r02-runtime-manifest-validation';
const BASE_COMMIT = 'a3c2af91';
const TASK = 'SW-414/R02/R05';
const TREE = 'tree-5b69afa374319480';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const MIGRATION_FILES = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
const EXPECTED_MIGRATIONS = MIGRATION_FILES.map((file) => file.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = EXPECTED_MIGRATIONS.length;
const APP_PACKAGE = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
const RUNTIME_PACKAGE = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const PASSPHRASE = 'synthetic-w414-runtime-manifest-validation-passphrase';
const WRONG_PASSPHRASE = 'synthetic-w414-wrong-passphrase';
const AT = '2026-12-23T00:00:00.000Z';
const BACKUP_ISO = '2026-12-23T06:00:00.000Z';
const RESTORE_ISO = '2026-12-23T07:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-23T08:00:00.000Z');

const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 3, device: 4, publication: 5 }),
  revoked: Object.freeze([Object.freeze({ id: 'device:d1', subject: 'd1' })]),
  published: Object.freeze([]),
});

const PROFILE = Object.freeze([
  { path: 'brand.json', mode: 0o640, bytes: Buffer.from('{"name":"Synthetic W414 Brand"}') },
  { path: 'capture-settings.json', mode: 0o600, bytes: Buffer.from('{"capture":false}') },
  { path: 'resource-profile-state.json', mode: 0o640, bytes: Buffer.from('{"synthetic":true}') },
  { path: 'plugin-connections.json', mode: 0o644, bytes: Buffer.from('{"format":"shall.plugin-connections.metadata","version":1,"scopes":[],"attempts":[]}') },
  { path: 'attachments/notes.txt', mode: 0o640, bytes: Buffer.from('synthetic w414 attachment notes\n') },
  { path: 'attachments/nested/deep.txt', mode: 0o604, bytes: Buffer.from('synthetic w414 nested attachment\n') },
  { path: 'attachments/extra/more.txt', mode: 0o640, bytes: Buffer.from('synthetic w414 extra attachment\n') },
  { path: 'previews/preview.bin', mode: 0o644, bytes: Buffer.from([0, 1, 2, 3, 255, 0, 7]) },
  { path: 'game-projects/demo/index.html', mode: 0o644, bytes: Buffer.from('<h1>synthetic w414 project</h1>') },
]);
const EXCLUDED_SECRET_PATHS = Object.freeze([
  '.env', 'attachments/.env', 'attachments/credentials.json', 'credentials.json',
]);
const SECRET_MARKERS = Object.freeze([
  'W414_ROOT_ENV_MARKER', 'W414_ROOT_CRED_MARKER', 'W414_ATTACH_ENV_MARKER',
  'W414_ATTACH_CRED_MARKER', 'W414_PRIVATE_MARKER', 'W414_SYMLINK_MARKER',
  'W414_SESSION_MARKER', 'W414_PAIRING_MARKER', 'W414_INVITE_MARKER',
  'W414_REMOTE_SESSION_MARKER', 'W414_ACCOUNT_SESSION_MARKER', 'W414_OWNER_PROOF_MARKER',
  'W414_ISSUER_MARKER', 'W414_SUBJECT_MARKER', 'W414_AUDIT_DETAIL_MARKER',
  'W414_SHARE_DETAIL_MARKER',
]);

const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');
const sha256Text = (text) => sha256Hex(Buffer.from(String(text), 'utf8'));
const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;

function treeFingerprint(root) {
  if (!existsSync(root)) return null;
  const entries = [];
  const walk = (abs, rel) => {
    const stat = lstatSync(abs);
    if (stat.isSymbolicLink()) {
      entries.push({ path: rel, type: 'symlink' });
      return;
    }
    if (stat.isDirectory()) {
      entries.push({ path: rel, type: 'dir', mode: stat.mode & 0o777 });
      for (const name of readdirSync(abs).sort()) walk(join(abs, name), rel ? `${rel}/${name}` : name);
      return;
    }
    entries.push({
      path: rel, type: 'file', mode: stat.mode & 0o777, bytes: stat.size,
      sha256: sha256Hex(readFileSync(abs)),
    });
  };
  walk(root, '');
  return entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function countBlockers(report) {
  const counts = {};
  for (const blocker of report.blockers) {
    const suffix = String(blocker.code).replace(/^restoreDrill\//, '');
    counts[suffix] = (counts[suffix] ?? 0) + 1;
  }
  return counts;
}

function captureThrow(fn) {
  try {
    const value = fn();
    return { threw: false, code: null, value };
  } catch (error) {
    return { threw: true, code: error?.code ?? null, message: String(error?.message ?? error).slice(0, 300) };
  }
}

/** Recompute the unkeyed manifest seal after changing manifest content. */
function resealRuntimeManifest(manifest) {
  const { seal: sealBefore, ...unsigned } = manifest;
  manifest.seal = { ...sealBefore, digest: sha256Text(canonicalJson(unsigned)) };
  return manifest;
}

function writeFixtureFile(root, relativePath, bytes, mode) {
  const absolute = join(root, relativePath);
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  writeFileSync(absolute, bytes, { mode });
  chmodSync(absolute, mode);
}

function seedProfile(live, root) {
  for (const file of PROFILE) writeFixtureFile(live, file.path, file.bytes, file.mode);
  writeFixtureFile(live, '.env', Buffer.from('W414_ROOT_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'credentials.json', Buffer.from('{"secret":"W414_ROOT_CRED_MARKER"}'), 0o600);
  writeFixtureFile(live, 'attachments/.env', Buffer.from('W414_ATTACH_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'attachments/credentials.json', Buffer.from('{"password":"W414_ATTACH_CRED_MARKER"}'), 0o600);
  writeFixtureFile(live, 'secrets/private.txt', Buffer.from('W414_PRIVATE_MARKER\n'), 0o600);
  writeFixtureFile(root, 'outside-secret.txt', Buffer.from('W414_SYMLINK_MARKER\n'), 0o600);
  symlinkSync(join(root, 'outside-secret.txt'), join(live, 'attachments', 'w414-link.txt'));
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
    insert('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)',
      'p1', 'w1', 'Synthetic Project', 'existing', 'active');
    // d1: revoked by the backup/current security ledger (state stays 'online' in the DB row).
    // d2: ordinary pending reconciliation.
    // d3: revoked in its own DB row (revoked_at) although the ledger does not name it.
    insert('INSERT INTO devices(id,user_id,name,state) VALUES (?,?,?,?)',
      'd1', 'u1', 'Synthetic Device One', 'online');
    insert('INSERT INTO devices(id,user_id,name,state) VALUES (?,?,?,?)',
      'd2', 'u1', 'Synthetic Device Two', 'pending_enrollment');
    insert('INSERT INTO devices(id,user_id,name,state,revoked_at) VALUES (?,?,?,?,?)',
      'd3', 'u1', 'Synthetic Device Three', 'offline', AT);
    insert('INSERT INTO schedules(id,owner_user_id,tenant_id,workspace_id,title,timezone,recurrence_json,starts_at,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'sch1', 'u1', 't1', 'w1', 'Synthetic Schedule One', 'UTC', '{"kind":"daily"}',
      '2026-12-23T00:00:00.000Z', 'u1', AT, AT);
    insert('INSERT INTO schedules(id,owner_user_id,tenant_id,workspace_id,title,timezone,recurrence_json,starts_at,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'sch2', 'u1', 't1', 'w1', 'Synthetic Schedule Two', 'UTC', '{"kind":"weekly"}',
      '2026-12-24T00:00:00.000Z', 'u1', AT, AT);
    insert('INSERT INTO approvals(id,kind,scope,scope_id,payload_hash,status,requested_by) VALUES (?,?,?,?,?,?,?)',
      'ap1', 'external_write', 'project', 'p1', 'synthetic-payload-hash-1', 'pending', 'u1');
    insert('INSERT INTO approvals(id,kind,scope,scope_id,payload_hash,status,requested_by) VALUES (?,?,?,?,?,?,?)',
      'ap2', 'external_write', 'project', 'p1', 'synthetic-payload-hash-2', 'approved', 'u1');
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a1', AT, 't1', 'u1', 'synthetic.event', '{"n":1}');
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a2', AT, 't1', 'u1', 'synthetic.event', '{"n":2}');
    insert('INSERT INTO workforce_settings(key,value_json,updated_at) VALUES (?,?,?)',
      'synthetic.setting', '{"theme":"dark"}', AT);

    // Policy-excluded identity/session and account-dependent rows.
    insert('INSERT INTO sessions(id,user_id,expires_at) VALUES (?,?,?)', 's1', 'u1', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO pairing_tokens(id,user_id,token_hash,expires_at) VALUES (?,?,?,?)',
      'pt1', 'u1', 'W414_PAIRING_MARKER_000000000000000000000000000000000', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO invites(id,org_id,email,role,token_hash,expires_at,created_by) VALUES (?,?,?,?,?,?,?)',
      'i1', 'o1', 'invite@example.invalid', 'org_owner', 'W414_INVITE_MARKER_0000000000000000000000000000000000000', '2030-01-01T00:00:00.000Z', 'u1');
    insert('INSERT INTO remote_sessions(id,device_id,token_hash,expires_at) VALUES (?,?,?,?)',
      'rs1', 'd1', 'W414_REMOTE_SESSION_MARKER_000000000000000000000000000000000', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)', 'acc_u1', 'u1', 'active', AT, AT);
    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)', 'acc_u2', 'u2', 'active', AT, AT);
    insert('INSERT INTO shall_account_identities(id,account_id,issuer,subject,verified_at,created_at) VALUES (?,?,?,?,?,?)',
      'id1', 'acc_u1', 'W414_ISSUER_MARKER', 'W414_SUBJECT_MARKER', AT, AT);
    insert('INSERT INTO shall_account_memberships(id,account_id,organization_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      'accmem_o1_u1', 'acc_u1', 'o1', 'active', AT, AT);
    insert('INSERT INTO shall_account_membership_roles(membership_id,role,granted_at) VALUES (?,?,?)', 'accmem_o1_u1', 'org_owner', AT);
    insert('INSERT INTO shall_account_sessions(id,account_id,token_hash,created_at,last_seen_at,idle_ttl_ms,idle_expires_at,absolute_expires_at) VALUES (?,?,?,?,?,?,?,?)',
      'as1', 'acc_u1', 'W414_ACCOUNT_SESSION_MARKER_00000000000000000000000000000000', AT, AT, 1000,
      '2030-01-01T00:00:00.000Z', '2030-01-02T00:00:00.000Z');
    insert('INSERT INTO shall_account_owner_proofs(id,owner_user_id,token_hash,issued_at,expires_at) VALUES (?,?,?,?,?)',
      'proof1', 'u1', 'W414_OWNER_PROOF_MARKER_0000000000000000000000000000000000', AT, '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO shall_account_migration_claims(id,legacy_user_id,account_id,issuer,subject,idempotency_key,status,identity_id,proof_token_hash,inventory_fingerprint,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      'claim1', 'u1', 'acc_u1', 'W414_ISSUER_MARKER', 'W414_SUBJECT_MARKER', 'idem-1', 'linked', 'id1',
      'W414_OWNER_PROOF_MARKER_0000000000000000000000000000000000', 'synthetic-fingerprint', AT, AT);
    insert('INSERT INTO shall_account_migration_audit(id,at,event,claim_id,actor_user_id,account_id,detail_json) VALUES (?,?,?,?,?,?,?)',
      'ma1', AT, 'link_committed', 'claim1', 'u1', 'acc_u1', '{"marker":"W414_AUDIT_DETAIL_MARKER"}');
    insert('INSERT INTO shall_resource_shares(id,tenant_id,account_id,resource_type,resource_id,actions_json,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)',
      'share1', 't1', 'acc_u1', 'project', 'p1', '["read"]', 'acc_u2', AT);
    insert('INSERT INTO shall_resource_share_audit(id,at,event,share_id,tenant_id,account_id,resource_type,resource_id,actor_account_id,detail_json) VALUES (?,?,?,?,?,?,?,?,?,?)',
      'sa1', AT, 'share_created', 'share1', 't1', 'acc_u1', 'project', 'p1', 'acc_u2', '{"marker":"W414_SHARE_DETAIL_MARKER"}');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w414-runtime-manifest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const live = join(root, 'live-data');
  mkdirSync(live, { mode: 0o700 });
  const dbPath = join(live, 'shall-control-center.db');
  const db = openStore(dbPath);
  assert.equal(migrate(db).length, EXPECTED_SCHEMA_VERSION);
  seedDatabase(db);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  chmodSync(dbPath, 0o640);
  seedProfile(live, root);
  return { root, live, dbPath, outDir: join(root, 'archives') };
}

/**
 * Independent re-derivation of the service's `databaseSummary` shape. This
 * deliberately does NOT call a service helper: it reads sqlite_master and each
 * table's rows itself and hashes the sorted canonical row JSON with the same
 * documented convention (sorted JSON lines, each followed by a newline).
 */
function independentDatabaseSummary(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const names = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'",
    ).all().map((row) => row.name).sort();
    const tables = [];
    let rowCount = 0;
    let byteCount = 0;
    for (const name of names) {
      const rows = db.prepare(`SELECT * FROM ${quoteIdent(name)}`).all();
      const json = rows.map((row) => JSON.stringify({ ...row })).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      let bytes = 0;
      const hash = createHash('sha256');
      for (const line of json) {
        const buffer = Buffer.from(line, 'utf8');
        bytes += buffer.length;
        hash.update(buffer);
        hash.update('\n');
      }
      tables.push({ name, rows: json.length, bytes, sha256: hash.digest('hex') });
      rowCount += json.length;
      byteCount += bytes;
    }
    tables.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return {
      tables,
      tableCount: tables.length,
      rowCount,
      byteCount,
      digest: sha256Text(canonicalJson(tables.map(({ name, rows, bytes, sha256 }) => ({ name, rows, bytes, sha256 })))),
      migrations: db.prepare('SELECT version FROM schema_migrations ORDER BY rowid').all().map((row) => String(row.version)),
      runtimeIds: {
        schedules: db.prepare('SELECT id FROM schedules ORDER BY id').all().map((row) => String(row.id)),
        devices: db.prepare('SELECT id FROM devices ORDER BY id').all().map((row) => String(row.id)),
        approvals: db.prepare('SELECT id FROM approvals ORDER BY id').all().map((row) => String(row.id)),
      },
    };
  } finally {
    db.close();
  }
}

function blockerSummary(report) {
  return {
    verdict: report.verdict,
    ok: report.ok,
    blockerCount: report.blockers.length,
    blockerCounts: countBlockers(report),
    runtimeOk: report.checks?.runtime?.ok ?? null,
    runtimeAllInactive: report.checks?.runtime?.allInactive ?? null,
    runtimeViolations: report.checks?.runtime?.violations?.length ?? null,
    runtimeMissingBlockers: (report.blockers ?? []).filter((b) => b.code === 'restoreDrill/runtime_manifest_missing').length,
  };
}

test('SW-414/R02/R05 independent validation: sealed restored-runtime manifest binds the actual isolated target; tamper/reseal/pending/wrong-key/non-isolated/data-loss controls fail closed; real verdict stays blocked with exactly 2 account blockers', {
  timeout: 600_000,
  skip: SKIP,
}, (t) => {
  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v10-r02-runtime-manifest-validation-2026-12-23',
    kind: 'v10-r02-runtime-manifest-independent-validation',
    workstream: 'V10 R02 / C4 — independent validation of the sealed restored-runtime manifest',
    task: TASK,
    worker: WORKER,
    branch: BRANCH,
    worktree: '.worktrees/worker-414-restore-manifest-validation',
    baseCommit: BASE_COMMIT,
    timeline: { treeId: TREE, task: TASK },
    optInEnv: 'SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1',
    command: 'SHALL_V10_R02_RUNTIME_MANIFEST_VALIDATION=1 node --test --test-reporter=spec apps/local-runtime/test/v10-r02-runtime-manifest-validation.test.js',
    scope: {
      newFiles: [
        'apps/local-runtime/test/v10-r02-runtime-manifest-validation.test.js',
        'docs/implementation/workstreams/v10-r02-runtime-manifest-validation.md',
        'reports/evidence/v10-r02-runtime-manifest-validation-2026-12-23.json',
      ],
      existingFilesModified: false,
      sourceEdited: false,
      independentValidationOnly: true,
    },
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      sqlite: process.versions.sqlite ?? null,
    },
  };
  evidence.startedAt = new Date().toISOString();

  try {
    // -----------------------------------------------------------------------
    // 1. Synthetic fixture + real backup -> verify -> restore to a new target.
    // -----------------------------------------------------------------------
    const fixture = createFixture(t);
    const liveBefore = treeFingerprint(fixture.live);
    const created = createFullDatabaseBackup({
      dbPath: fixture.dbPath,
      dataDir: fixture.live,
      outDir: fixture.outDir,
      passphrase: PASSPHRASE,
      security: SECURITY,
      now: new Date(BACKUP_ISO),
    });
    assert.equal(created.ok, true);
    const verified = verifyFullDatabaseBackup({ archivePath: created.archivePath, passphrase: PASSPHRASE });
    assert.equal(verified.ok, true);
    const profilePaths = [...verified.meta.profile.files.map((file) => file.path)].sort();
    assert.equal(profilePaths.length, PROFILE.length);
    assert.deepEqual(profilePaths, PROFILE.map((file) => file.path).sort());

    const SOURCE_PROFILE_ID = 'w414-r02-runtime-manifest-source';
    const TARGET_PROFILE_ID = 'w414-r02-runtime-manifest-target';
    const liveCanonical = realpathSync(fixture.live);
    const sourceBefore = collectRestoreDrillManifest({
      profileId: SOURCE_PROFILE_ID,
      profilePath: liveCanonical,
      dbPath: fixture.dbPath,
      rootDir: fixture.live,
      filePaths: profilePaths,
    });

    const restored = restoreFullDatabaseBackup({
      archivePath: created.archivePath,
      passphrase: PASSPHRASE,
      targetDir: join(fixture.root, 'live-data-isolated-restore'),
      liveDataDir: fixture.live,
      confirm: true,
      currentSecurity: SECURITY,
      now: new Date(RESTORE_ISO),
    });
    assert.equal(restored.ok, true);
    assert.equal(restored.complete, true);
    assert.equal(restored.outcome, 'restored_and_schema_verified');
    assert.equal(restored.report.target.isolated, true);
    assert.equal(restored.report.target.createdNew, true);
    assert.notEqual(restored.targetDir, liveCanonical);

    const reportPath = join(restored.targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/'));
    const receiptsPath = join(restored.targetDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/'));
    const originalReportBytes = readFileSync(reportPath);
    const originalReceiptsBytes = readFileSync(receiptsPath);
    const report = JSON.parse(originalReportBytes.toString('utf8'));
    const receipts = originalReceiptsBytes.toString('utf8').trim().split('\n').map((line) => JSON.parse(line));
    const manifest = report.runtimeManifest;
    const targetDbPath = join(restored.targetDir, 'shall-control-center.db');

    const sourceAfter = collectRestoreDrillManifest({
      profileId: SOURCE_PROFILE_ID,
      profilePath: liveCanonical,
      dbPath: fixture.dbPath,
      rootDir: fixture.live,
      filePaths: profilePaths,
    });
    assert.deepEqual(sourceAfter, sourceBefore, 'the live source manifest is unchanged by the isolated restore');
    assert.deepEqual(treeFingerprint(fixture.live), liveBefore, 'live dataDir files/modes/hashes unchanged');

    // -----------------------------------------------------------------------
    // 2. The manifest seal and every restored-state fact match the real target.
    // -----------------------------------------------------------------------
    assert.ok(manifest, 'report carries a sealed restored-runtime manifest');
    assert.equal(manifest.schema, ISOLATED_RESTORE_RUNTIME_MANIFEST_SCHEMA);
    assert.equal(manifest.version, 1);
    assert.equal(manifest.seal.algorithm, 'sha256');
    assert.equal(manifest.seal.canonicalization, 'canonicalJson');
    assert.match(manifest.seal.digest, /^[0-9a-f]{64}$/);
    {
      const { seal, ...unsigned } = manifest;
      void seal;
      assert.equal(manifest.seal.digest, sha256Text(canonicalJson(unsigned)));
    }
    assert.deepEqual(restored.runtimeManifest, manifest);
    assert.equal(report.runtimeSnapshot.sealed, true);
    assert.equal(report.runtimeSnapshot.manifestSchema, manifest.schema);
    assert.equal(report.runtimeSnapshot.sealDigest, manifest.seal.digest);

    const state = manifest.restoredState;
    const actual = independentDatabaseSummary(targetDbPath);

    assert.equal(state.databaseFile, 'shall-control-center.db');
    assert.equal(state.schemaVersion, actual.migrations.length);
    assert.equal(state.migrationCount, actual.migrations.length);
    assert.equal(state.migrationHead, actual.migrations[actual.migrations.length - 1]);
    assert.equal(state.migrationsSha256, sha256Text(canonicalJson(actual.migrations)));
    assert.deepEqual(actual.migrations, EXPECTED_MIGRATIONS);
    assert.equal(state.tableCount, actual.tableCount);
    assert.equal(state.tables.length, actual.tableCount);
    assert.equal(state.rowCount, actual.rowCount);
    assert.equal(state.byteCount, actual.byteCount);
    assert.equal(state.tablesDigest, sha256Text(canonicalJson(state.tables)));
    assert.equal(state.tablesDigest, actual.digest);
    assert.deepEqual(state.tables, actual.tables, 'manifest table rows/bytes/sha256 equal an independent DB summary');
    assert.ok(actual.rowCount > 0 && actual.byteCount > 0);
    assert.ok(state.tables.every((table) => /^[0-9a-f]{64}$/.test(table.sha256)));
    assert.equal(state.tables.find((table) => table.name === 'devices').rows, 3);
    assert.equal(state.tables.find((table) => table.name === 'schedules').rows, 2);
    assert.equal(state.tables.find((table) => table.name === 'approvals').rows, 2);

    assert.equal(manifest.versions.app.name, APP_PACKAGE.name);
    assert.equal(manifest.versions.app.version, APP_PACKAGE.version);
    assert.equal(manifest.versions.runtime.name, RUNTIME_PACKAGE.name);
    assert.equal(manifest.versions.runtime.version, RUNTIME_PACKAGE.version);
    assert.equal(manifest.versions.node, process.version);
    assert.equal(manifest.versions.sqlite, process.versions.sqlite ?? null);

    assert.equal(state.profileFiles.length, PROFILE.length);
    assert.equal(state.profileFilesDigest, sha256Text(canonicalJson(state.profileFiles)));
    assert.deepEqual(state.profileFiles.map((file) => file.path).sort(), PROFILE.map((file) => file.path).sort());
    for (const file of state.profileFiles) {
      const absolute = join(restored.targetDir, ...file.path.split('/'));
      const stat = lstatSync(absolute);
      const bytes = readFileSync(absolute);
      assert.equal(stat.isSymbolicLink(), false);
      assert.equal(stat.isFile(), true);
      assert.equal(sha256Hex(bytes), file.sha256, `${file.path} manifest hash is the actual target file hash`);
      assert.equal(bytes.length, file.bytes);
      assert.equal(stat.mode & 0o777, file.mode);
      assert.equal(file.mode, PROFILE.find((entry) => entry.path === file.path).mode);
      assert.equal(file.mode, stat.mode & 0o777);
    }
    for (const secret of EXCLUDED_SECRET_PATHS) {
      assert.equal(existsSync(join(restored.targetDir, ...secret.split('/'))), false, `excluded path absent: ${secret}`);
    }
    assert.equal(existsSync(join(restored.targetDir, 'attachments', 'w414-link.txt')), false, 'symlink not restored');
    assert.equal(existsSync(join(restored.targetDir, 'secrets', 'private.txt')), false, 'unclassified secret not restored');

    // -----------------------------------------------------------------------
    // 3. Runtime collections: all inactive/pending, revoked stays revoked.
    // -----------------------------------------------------------------------
    const collections = manifest.runtime.collections;
    assert.equal(manifest.runtime.sealed, true);
    assert.equal(manifest.runtime.pendingReconciliation, true);
    assert.deepEqual(manifest.runtime.counts, {
      schedules: 2, devices: 3, approvals: 2, inFlightWrites: 0,
    });
    assert.deepEqual(collections.inFlightWrites, []);
    for (const collection of ['schedules', 'devices', 'approvals']) {
      assert.deepEqual(
        collections[collection].map((record) => record.id),
        actual.runtimeIds[collection],
        `${collection} manifest ids equal the actual restored table ids (ordered by id)`,
      );
      assert.equal(collections[collection].length, manifest.runtime.counts[collection]);
    }
    assert.deepEqual(
      [...collections.schedules, ...collections.devices, ...collections.approvals]
        .map((record) => record.id).sort(),
      [...actual.runtimeIds.schedules, ...actual.runtimeIds.devices, ...actual.runtimeIds.approvals].sort(),
    );
    for (const record of [...collections.schedules, ...collections.devices, ...collections.approvals]) {
      assert.equal(record.active, false, `${record.id} active false`);
      assert.equal(record.pendingReconciliation, true, `${record.id} pendingReconciliation true`);
      assert.ok(['pending_reconciliation', 'revoked', 'dropped_replay'].includes(record.state));
    }
    for (const record of collections.schedules) {
      assert.equal(record.state, 'pending_reconciliation');
      assert.equal(record.enabled, false);
      assert.equal(record.nextRunAt, null);
    }
    for (const record of collections.devices) {
      assert.equal(record.trusted, false);
      assert.equal(record.enabled, false);
    }
    const deviceById = new Map(collections.devices.map((record) => [record.id, record]));
    assert.equal(deviceById.get('d1').state, 'revoked', 'ledger-revoked device stays revoked');
    assert.equal(deviceById.get('d3').state, 'revoked', 'DB-row revoked_at device stays revoked');
    assert.equal(deviceById.get('d2').state, 'revoked');
    assert.equal(deviceById.get('d3').revokedAt, AT);
    assert.equal(deviceById.get('d1').revokedAt, RESTORE_ISO);
    for (const record of collections.approvals) {
      assert.equal(record.state, 'pending_reconciliation');
      assert.equal(record.effective, false);
      assert.equal(record.effectiveAt, null);
      assert.equal(record.requiresReapproval, true);
    }

    // No free-text/secret-bearing columns copied into the runtime collections.
    const runtimeJson = JSON.stringify(manifest.runtime);
    assert.equal(runtimeJson.includes('Synthetic Device'), false);
    assert.equal(runtimeJson.includes(PASSPHRASE), false);
    assert.equal(SECRET_MARKERS.some((marker) => runtimeJson.includes(marker)), false);

    // Independent service-level verification + audit chain.
    const chain = verifyRestoreAuditChain({ targetDir: restored.targetDir });
    assert.equal(chain.ok, true);
    assert.equal(chain.count, 2);
    const verifiedManifest = verifyRestoreRuntimeManifest({ targetDir: restored.targetDir, passphrase: PASSPHRASE });
    assert.equal(verifiedManifest.ok, true);
    assert.equal(verifiedManifest.sealDigest, manifest.seal.digest);
    assert.equal(verifiedManifest.schema, manifest.schema);
    assert.equal(verifiedManifest.schemaVersion, actual.migrations.length);
    assert.equal(verifiedManifest.migrationHead, actual.migrations[actual.migrations.length - 1]);
    assert.equal(verifiedManifest.tableCount, actual.tableCount);
    assert.equal(verifiedManifest.rowCount, actual.rowCount);
    assert.equal(verifiedManifest.byteCount, actual.byteCount);
    assert.deepEqual(verifiedManifest.runtimeCounts, manifest.runtime.counts);

    // The sealed manifest is evidence only: the restored DB rows are byte/data
    // identical to the source outside the sanctioned excluded tables.
    assert.equal(restored.dataLoss.unintendedRows, 0);
    assert.equal(restored.dataLoss.unintendedBytes, 0);
    assert.equal(restored.dataLoss.rows, restored.dataLoss.intentionalRows);
    assert.equal(restored.dataLoss.bytes, restored.dataLoss.intentionalBytes);
    assert.equal(restored.dataComparison.commonTablesDigestMatched, true);

    // -----------------------------------------------------------------------
    // 4. Real adapter -> restoreDrill: blocked with exactly 2 account blockers.
    // -----------------------------------------------------------------------
    const targetAfter = collectRestoreDrillManifest({
      profileId: TARGET_PROFILE_ID,
      profilePath: restored.targetDir,
      dbPath: targetDbPath,
      rootDir: restored.targetDir,
      filePaths: profilePaths,
      isolated: true,
    });
    const targetBefore = {
      profile: { profileId: TARGET_PROFILE_ID, path: restored.targetDir },
      isolated: true,
      files: [],
      data: { tables: [] },
    };
    const expectedSchema = {
      version: EXPECTED_SCHEMA_VERSION,
      supportedBackupVersions: [EXPECTED_SCHEMA_VERSION],
      migrations: EXPECTED_MIGRATIONS,
    };
    const evaluateWith = (nextReport, nextTargetAfter = targetAfter) => evaluateServiceRestoreEvidence({
      report: nextReport,
      receipts,
      verifiedBackup: verified,
      sourceBefore,
      sourceAfter,
      targetBefore,
      targetAfter: nextTargetAfter,
      sourceProfileId: SOURCE_PROFILE_ID,
      targetProfileId: TARGET_PROFILE_ID,
      planId: 'w414-v10-r02-runtime-manifest-validation',
      expectedSchema,
      targetDir: restored.targetDir,
      passphrase: PASSPHRASE,
    }, { now: EVAL_NOW });

    const baseline = evaluateWith(report);
    const drill = baseline.report;
    assert.equal(verifyServiceRuntimeManifest(manifest, { targetAfter, passphrase: PASSPHRASE }).ok, true);
    assert.deepEqual(baseline.input.targetAfter.runtime, manifest.runtime.collections);
    assert.equal(baseline.input.sourceBefore.runtime, undefined, 'no source runtime proof is fabricated');
    assert.equal(drill.checks.runtime.ok, true);
    assert.equal(drill.checks.runtime.allInactive, true);
    assert.deepEqual(drill.checks.runtime.violations, []);
    assert.deepEqual(drill.checks.runtime.counts.restored, manifest.runtime.counts);
    for (const check of ['isolation', 'backup', 'restore', 'space', 'schema', 'data', 'files', 'audit', 'exclusions', 'measured', 'runtime']) {
      assert.equal(drill.checks[check].ok, true, `restoreDrill check ${check} is ok on real evidence`);
    }
    assert.equal(drill.checks.security.ok, false);
    assert.equal(drill.verdict, 'blocked');
    assert.equal(drill.ok, false);
    assert.equal(drill.blockers.length, 2);
    assert.deepEqual(countBlockers(drill), { account_manifest_missing: 2 });
    assert.equal(drill.blockers.every((blocker) => blocker.code === 'restoreDrill/account_manifest_missing'), true);
    assert.equal(drill.blockers.some((blocker) => String(blocker.code).includes('runtime')), false);
    assert.equal(drill.diff.identical, false);
    assert.equal(drill.checks.measured.dataLoss.unintendedRows, 0);

    // -----------------------------------------------------------------------
    // 5. Actual data loss vs sanctioned exemption.
    // -----------------------------------------------------------------------
    const excludedSet = new Set(EXCLUDED_TABLE_ROWS);
    const excludedSourceTables = sourceBefore.data.tables.filter((table) => excludedSet.has(table.name));
    const seededExcludedRows = excludedSourceTables.reduce((sum, table) => sum + table.rows.length, 0);
    const seededExcludedBytes = excludedSourceTables.reduce(
      (sum, table) => sum + table.rows.reduce((inner, row) => inner + row.bytes, 0), 0);
    assert.ok(seededExcludedRows > 0 && seededExcludedBytes > 0);
    assert.equal(restored.dataLoss.intentionalRows, seededExcludedRows);
    assert.equal(restored.dataLoss.intentionalBytes, seededExcludedBytes);
    assert.equal(drill.intentionalExclusions.rows, seededExcludedRows);
    assert.equal(drill.intentionalExclusions.bytes, seededExcludedBytes);
    assert.equal(drill.checks.data.summary.rows.missing, 0);
    assert.equal(drill.checks.data.summary.rows.intentional, seededExcludedRows);
    assert.equal(drill.checks.data.summary.bytes.intentional, seededExcludedBytes);
    assert.equal(drill.checks.exclusions.ok, true);

    const lossInput = structuredClone(baseline.input);
    const projectsTable = lossInput.targetAfter.data.tables.find((table) => table.name === 'projects');
    const removedProject = projectsTable.rows.pop();
    const lossEval = evaluateRestoreRehearsal(lossInput, { now: EVAL_NOW });
    assert.equal(lossEval.verdict, 'blocked');
    assert.equal(lossEval.checks.data.ok, false);
    assert.ok(lossEval.blockers.some((blocker) => blocker.code === 'restoreDrill/data_row_missing'));
    assert.ok(lossEval.blockers.some((blocker) => blocker.code === 'restoreDrill/data_loss_understated'));
    assert.ok(removedProject);

    const excludedRestoredInput = structuredClone(baseline.input);
    const sessionsTable = excludedRestoredInput.targetAfter.data.tables.find((table) => table.name === 'sessions');
    assert.equal(sessionsTable.rows.length, 0);
    sessionsTable.rows.push({ id: 'ghost', sha256: 'a'.repeat(64), bytes: 10 });
    const excludedRestoredEval = evaluateRestoreRehearsal(excludedRestoredInput, { now: EVAL_NOW });
    assert.equal(excludedRestoredEval.verdict, 'blocked');
    assert.equal(excludedRestoredEval.checks.data.ok, false);
    assert.ok(excludedRestoredEval.blockers.some((blocker) => blocker.code === 'restoreDrill/row_exclusion_content_restored'));
    assert.ok(excludedRestoredEval.blockers.some((blocker) => blocker.code === 'restoreDrill/data_row_unexpected' || blocker.code === 'restoreDrill/row_exclusion_content_restored'));

    const undeclaredInput = structuredClone(baseline.input);
    delete undeclaredInput.sourceBefore.excludedData;
    delete undeclaredInput.backup.excludedData;
    const undeclaredEval = evaluateRestoreRehearsal(undeclaredInput, { now: EVAL_NOW });
    assert.equal(undeclaredEval.verdict, 'blocked');
    assert.equal(undeclaredEval.checks.data.ok, false);
    assert.ok(undeclaredEval.blockers.some((blocker) => blocker.code === 'restoreDrill/row_exclusion_manifest_missing'));
    assert.ok(undeclaredEval.blockers.filter((blocker) => blocker.code === 'restoreDrill/data_row_missing').length >= seededExcludedRows);

    // -----------------------------------------------------------------------
    // 6. Missing / unknown / unsealed runtime manifest stays blocked.
    // -----------------------------------------------------------------------
    const missing = structuredClone(report);
    delete missing.runtimeManifest;
    const missingEval = evaluateWith(missing);
    assert.equal(missingEval.report.verdict, 'blocked');
    assert.deepEqual(countBlockers(missingEval.report), { account_manifest_missing: 2, runtime_manifest_missing: 1, goal_approval_reconciliation_missing: 1 });
    assert.equal(missingEval.report.checks.runtime.ok, false);
    assert.equal(missingEval.input.targetAfter.runtime, undefined);
    assert.ok(missingEval.report.blockers.some((blocker) => blocker.code === 'restoreDrill/runtime_manifest_missing'));

    const unknown = structuredClone(report);
    unknown.runtimeManifest = { schema: 'shall.unknown.runtime-manifest', version: 99, sealed: false };
    const unknownEval = evaluateWith(unknown);
    assert.equal(unknownEval.report.verdict, 'blocked');
    assert.equal(countBlockers(unknownEval.report).runtime_manifest_missing, 1);
    assert.equal(unknownEval.report.checks.runtime.ok, false);

    const unsealed = structuredClone(report);
    unsealed.runtimeManifest.runtime.sealed = false;
    const unsealedEval = evaluateWith(unsealed);
    assert.equal(unsealedEval.report.verdict, 'blocked');
    assert.equal(countBlockers(unsealedEval.report).runtime_manifest_missing, 1);
    assert.equal(unsealedEval.report.checks.runtime.ok, false);

    // -----------------------------------------------------------------------
    // 7. Tamper / reseal controls.
    // -----------------------------------------------------------------------
    // Helpers that rewrite the on-disk report and recompute the UNKEYED receipt
    // chain. This models a forger who can recompute the receipt hashes.
    function rewriteReportAndChain(nextReport) {
      const bytes = Buffer.from(JSON.stringify(nextReport, null, 2), 'utf8');
      const nextReceipts = structuredClone(receipts);
      nextReceipts[1].artifacts.recoveryReport.sha256 = sha256Hex(bytes);
      nextReceipts[1].artifacts.recoveryReport.bytes = bytes.length;
      delete nextReceipts[1].receiptHash;
      nextReceipts[1].receiptHash = sha256Text(canonicalJson(nextReceipts[1]));
      writeFileSync(reportPath, bytes);
      writeFileSync(receiptsPath, `${nextReceipts.map((receipt) => JSON.stringify(receipt)).join('\n')}\n`);
      return bytes;
    }
    function restoreOriginalAudit() {
      writeFileSync(reportPath, originalReportBytes);
      writeFileSync(receiptsPath, originalReceiptsBytes);
    }
    const tamperControls = {};

    // 7a. Content tamper without resealing: seal mismatch -> adapter omits runtime.
    {
      const tampered = structuredClone(report);
      tampered.runtimeManifest.runtime.collections.devices.find((device) => device.id === 'd2').active = true;
      const verification = verifyServiceRuntimeManifest(tampered.runtimeManifest, { targetAfter, passphrase: PASSPHRASE });
      assert.equal(verification.ok, false);
      assert.ok(verification.problems.includes('runtime_manifest_seal_mismatch'));
      assert.equal(verification.runtime, null);
      const blocked = evaluateWith(tampered).report;
      assert.equal(blocked.verdict, 'blocked');
      assert.deepEqual(countBlockers(blocked), { account_manifest_missing: 2, runtime_manifest_missing: 1, goal_approval_reconciliation_missing: 1 });
      assert.equal(blocked.checks.runtime.ok, false);

      rewriteReportAndChain(tampered);
      assert.equal(verifyRestoreAuditChain({ targetDir: restored.targetDir }).ok, true,
        'receipt chain is internally consistent after recomputation');
      const caught = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: restored.targetDir }));
      assert.equal(caught.threw, true);
      assert.equal(caught.code, E.RUNTIME_MANIFEST_TAMPERED);
      restoreOriginalAudit();
      assert.equal(verifyRestoreRuntimeManifest({ targetDir: restored.targetDir, passphrase: PASSPHRASE }).ok, true);
      tamperControls.unsealedActiveTamper = {
        adapterProblems: verification.problems,
        drillBlockers: countBlockers(blocked),
        chainAfterRehashOk: true,
        serviceVerifierCode: caught.code,
      };
    }

    // 7b. Resealed active / trusted data: the service verifier (which re-reads
    // the actual target) still rejects; restoreDrill blocks on semantics.
    {
      const active = structuredClone(report);
      active.runtimeManifest.runtime.collections.devices.find((device) => device.id === 'd2').active = true;
      resealRuntimeManifest(active.runtimeManifest);
      const activeVerify = verifyServiceRuntimeManifest(active.runtimeManifest, { targetAfter, passphrase: PASSPHRASE });
      assert.equal(activeVerify.ok, true, 'seal is recomputable: adapter validator is structural');
      const activeDrill = evaluateWith(active).report;
      assert.equal(activeDrill.verdict, 'blocked');
      assert.ok((countBlockers(activeDrill).runtime_active ?? 0) >= 1);
      assert.equal(activeDrill.checks.runtime.ok, false);
      assert.equal(activeDrill.checks.runtime.allInactive, false);
      rewriteReportAndChain(active);
      const caughtActive = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: restored.targetDir }));
      assert.equal(caughtActive.code, E.RUNTIME_MANIFEST_TAMPERED);
      restoreOriginalAudit();

      const trusted = structuredClone(report);
      trusted.runtimeManifest.runtime.collections.devices.find((device) => device.id === 'd2').trusted = true;
      resealRuntimeManifest(trusted.runtimeManifest);
      assert.equal(verifyServiceRuntimeManifest(trusted.runtimeManifest, { targetAfter, passphrase: PASSPHRASE }).ok, true);
      const trustedDrill = evaluateWith(trusted).report;
      assert.equal(trustedDrill.verdict, 'blocked');
      assert.ok((countBlockers(trustedDrill).device_trusted ?? 0) >= 1);
      assert.equal(trustedDrill.checks.runtime.ok, false);
      rewriteReportAndChain(trusted);
      const caughtTrusted = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: restored.targetDir }));
      assert.equal(caughtTrusted.code, E.RUNTIME_MANIFEST_TAMPERED);
      restoreOriginalAudit();

      tamperControls.resealedActive = {
        adapterOk: activeVerify.ok, drillBlockers: countBlockers(activeDrill),
        serviceVerifierCode: caughtActive.code,
      };
      tamperControls.resealedTrusted = {
        adapterOk: true, drillBlockers: countBlockers(trustedDrill),
        serviceVerifierCode: caughtTrusted.code,
      };
    }

    // 7c. Resealed wrong counts: adapter-level count checks fail; the service
    // verifier also rejects; adapter omits runtime -> runtime_manifest_missing.
    {
      const wrongCounts = structuredClone(report);
      wrongCounts.runtimeManifest.runtime.counts.devices += 1;
      resealRuntimeManifest(wrongCounts.runtimeManifest);
      const verification = verifyServiceRuntimeManifest(wrongCounts.runtimeManifest, { targetAfter, passphrase: PASSPHRASE });
      assert.equal(verification.ok, false);
      assert.ok(verification.problems.includes('runtime_manifest_count_mismatch'));
      const blocked = evaluateWith(wrongCounts).report;
      assert.equal(blocked.verdict, 'blocked');
      assert.deepEqual(countBlockers(blocked), { account_manifest_missing: 2, runtime_manifest_missing: 1, goal_approval_reconciliation_missing: 1 });
      rewriteReportAndChain(wrongCounts);
      const caught = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: restored.targetDir }));
      assert.equal(caught.code, E.RUNTIME_MANIFEST_TAMPERED);
      restoreOriginalAudit();

      const droppedRecord = structuredClone(report);
      droppedRecord.runtimeManifest.runtime.collections.devices.pop();
      droppedRecord.runtimeManifest.runtime.counts.devices = droppedRecord.runtimeManifest.runtime.collections.devices.length;
      resealRuntimeManifest(droppedRecord.runtimeManifest);
      const droppedVerify = verifyServiceRuntimeManifest(droppedRecord.runtimeManifest, { targetAfter, passphrase: PASSPHRASE });
      assert.equal(droppedVerify.ok, false);
      assert.ok(droppedVerify.problems.includes('runtime_manifest_target_table_mismatch'));
      const droppedBlocked = evaluateWith(droppedRecord).report;
      assert.equal(droppedBlocked.verdict, 'blocked');
      assert.equal(countBlockers(droppedBlocked).runtime_manifest_missing, 1);
      rewriteReportAndChain(droppedRecord);
      const caughtDropped = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: restored.targetDir }));
      assert.equal(caughtDropped.code, E.RUNTIME_MANIFEST_TAMPERED);
      restoreOriginalAudit();

      const wrongRows = structuredClone(report);
      wrongRows.runtimeManifest.restoredState.rowCount += 1;
      resealRuntimeManifest(wrongRows.runtimeManifest);
      const rowsVerify = verifyServiceRuntimeManifest(wrongRows.runtimeManifest, { targetAfter, passphrase: PASSPHRASE });
      assert.equal(rowsVerify.ok, false);
      assert.ok(rowsVerify.problems.includes('runtime_manifest_row_count_mismatch'));
      const rowsBlocked = evaluateWith(wrongRows).report;
      assert.equal(rowsBlocked.verdict, 'blocked');
      assert.equal(countBlockers(rowsBlocked).runtime_manifest_missing, 1);
      rewriteReportAndChain(wrongRows);
      const caughtRows = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: restored.targetDir }));
      assert.equal(caughtRows.code, E.RUNTIME_MANIFEST_TAMPERED);
      restoreOriginalAudit();

      tamperControls.resealedWrongCounts = { adapterProblems: verification.problems, drillBlockers: countBlockers(blocked) };
      tamperControls.resealedDroppedCollectionRecord = {
        adapterProblems: droppedVerify.problems, drillBlockers: countBlockers(droppedBlocked),
      };
      tamperControls.resealedRestoredStateRowCount = {
        adapterProblems: rowsVerify.problems, drillBlockers: countBlockers(rowsBlocked),
      };
    }

    // 7d. Raw report byte flip (chain not recomputed) and receipt content tamper.
    {
      const flipped = Buffer.from(originalReportBytes);
      flipped[flipped.length - 1] ^= 0x01;
      writeFileSync(reportPath, flipped);
      const caughtChain = captureThrow(() => verifyRestoreAuditChain({ targetDir: restored.targetDir }));
      const caughtManifest = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: restored.targetDir }));
      assert.equal(caughtChain.code, E.AUDIT_TAMPERED);
      assert.equal(caughtManifest.code, E.AUDIT_TAMPERED);
      restoreOriginalAudit();

      const forgedReceipts = structuredClone(receipts);
      forgedReceipts[1].timing.elapsedMs += 1;
      writeFileSync(receiptsPath, `${forgedReceipts.map((receipt) => JSON.stringify(receipt)).join('\n')}\n`);
      const caughtReceipt = captureThrow(() => verifyRestoreAuditChain({ targetDir: restored.targetDir }));
      assert.equal(caughtReceipt.code, E.AUDIT_TAMPERED);
      restoreOriginalAudit();

      assert.equal(verifyRestoreAuditChain({ targetDir: restored.targetDir }).ok, true);
      assert.equal(verifyRestoreRuntimeManifest({ targetDir: restored.targetDir, passphrase: PASSPHRASE }).ok, true);
      tamperControls.reportByteFlip = caughtChain.code;
      tamperControls.receiptContentTamper = caughtReceipt.code;
    }

    // -----------------------------------------------------------------------
    // 8. Post-emission DB / profile mutations.
    // -----------------------------------------------------------------------
    const originalDbBytes = readFileSync(targetDbPath);
    const postEmission = {};
    const restoreTargetDb = () => writeFileSync(targetDbPath, originalDbBytes);
    const setTargetDb = (sql, ...params) => {
      const db = new DatabaseSync(targetDbPath);
      try { db.prepare(sql).run(...params); } finally { db.close(); }
    };

    // 8a. Same-length DB row content change after emission. The full service
    // verifier re-reads the DB and rejects; the adapter-level helper checks only
    // counts/bytes and would accept the runtime block (gap probe), while
    // restoreDrill still blocks via its independent data row-hash check.
    {
      setTargetDb('UPDATE devices SET name = ? WHERE id = ?', 'Synthetic Device Tw0', 'd2');
      const caught = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: restored.targetDir }));
      assert.equal(caught.code, E.RUNTIME_MANIFEST_TAMPERED);
      const mutatedTargetAfter = collectRestoreDrillManifest({
        profileId: TARGET_PROFILE_ID, profilePath: restored.targetDir, dbPath: targetDbPath,
        rootDir: restored.targetDir, filePaths: profilePaths, isolated: true,
      });
      const adapter = verifyServiceRuntimeManifest(manifest, { targetAfter: mutatedTargetAfter, passphrase: PASSPHRASE });
      const drillAfter = evaluateWith(report, mutatedTargetAfter).report;
      assert.equal(drillAfter.verdict, 'blocked');
      assert.equal(drillAfter.checks.data.ok, false);
      assert.ok(drillAfter.blockers.some((b) => b.code === 'restoreDrill/data_row_hash_mismatch'));
      assert.equal(drillAfter.checks.runtime.ok, adapter.ok === true);
      restoreTargetDb();
      assert.equal(verifyRestoreRuntimeManifest({ targetDir: restored.targetDir, passphrase: PASSPHRASE }).ok, true);
      postEmission.sameLengthRowChange = {
        serviceVerifierCode: caught.code,
        adapterOk: adapter.ok,
        adapterProblems: adapter.problems,
        drillVerdict: drillAfter.verdict,
        drillBlockers: countBlockers(drillAfter),
        dataCheckOk: drillAfter.checks.data.ok,
        runtimeCheckOk: drillAfter.checks.runtime.ok,
      };
    }

    // 8b. Actual loss of a non-excluded row after emission is detected by both
    // verifiers and by the evaluator as unexplained loss (not an exemption).
    {
      setTargetDb('DELETE FROM audit_events WHERE id = ?', 'a2');
      const caught = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: restored.targetDir }));
      assert.equal(caught.code, E.RUNTIME_MANIFEST_TAMPERED);
      const mutatedTargetAfter = collectRestoreDrillManifest({
        profileId: TARGET_PROFILE_ID, profilePath: restored.targetDir, dbPath: targetDbPath,
        rootDir: restored.targetDir, filePaths: profilePaths, isolated: true,
      });
      const adapter = verifyServiceRuntimeManifest(manifest, { targetAfter: mutatedTargetAfter, passphrase: PASSPHRASE });
      assert.equal(adapter.ok, false);
      const drillAfter = evaluateWith(report, mutatedTargetAfter).report;
      assert.equal(drillAfter.verdict, 'blocked');
      assert.equal(drillAfter.checks.data.ok, false);
      assert.ok(drillAfter.blockers.some((b) => b.code === 'restoreDrill/data_row_missing'));
      assert.ok(drillAfter.blockers.some((b) => b.code === 'restoreDrill/data_loss_understated'));
      restoreTargetDb();
      assert.equal(verifyRestoreRuntimeManifest({ targetDir: restored.targetDir, passphrase: PASSPHRASE }).ok, true);
      postEmission.deletedNonExcludedRow = {
        serviceVerifierCode: caught.code,
        adapterOk: adapter.ok,
        adapterProblems: adapter.problems,
        drillBlockers: countBlockers(drillAfter),
      };
    }

    // 8c. Restoring content into a sanctioned excluded table is not exempt.
    {
      setTargetDb('INSERT INTO sessions(id,user_id,expires_at) VALUES (?,?,?)', 'ghost-session', 'u1', '2030-01-01T00:00:00.000Z');
      const caught = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: restored.targetDir }));
      assert.equal(caught.code, E.RUNTIME_MANIFEST_TAMPERED);
      const mutatedTargetAfter = collectRestoreDrillManifest({
        profileId: TARGET_PROFILE_ID, profilePath: restored.targetDir, dbPath: targetDbPath,
        rootDir: restored.targetDir, filePaths: profilePaths, isolated: true,
      });
      const adapter = verifyServiceRuntimeManifest(manifest, { targetAfter: mutatedTargetAfter, passphrase: PASSPHRASE });
      assert.equal(adapter.ok, false);
      const drillAfter = evaluateWith(report, mutatedTargetAfter).report;
      assert.equal(drillAfter.verdict, 'blocked');
      assert.ok(drillAfter.blockers.some((b) => b.code === 'restoreDrill/row_exclusion_content_restored'));
      restoreTargetDb();
      postEmission.excludedTableContentRestored = {
        serviceVerifierCode: caught.code,
        adapterOk: adapter.ok,
        adapterProblems: adapter.problems,
        drillBlockers: countBlockers(drillAfter),
      };
    }

    // 8d. Profile content/mode changes after emission are caught.
    {
      const brandPath = join(restored.targetDir, 'brand.json');
      const originalBrand = readFileSync(brandPath);
      const mutatedBrand = Buffer.from(originalBrand);
      mutatedBrand[0] = mutatedBrand[0] === 0x7b ? 0x5b : 0x7b;
      writeFileSync(brandPath, mutatedBrand);
      const caughtContent = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: restored.targetDir }));
      assert.equal(caughtContent.code, E.RUNTIME_MANIFEST_TAMPERED);
      const afterContent = collectRestoreDrillManifest({
        profileId: TARGET_PROFILE_ID, profilePath: restored.targetDir, dbPath: targetDbPath,
        rootDir: restored.targetDir, filePaths: profilePaths, isolated: true,
      });
      const adapterContent = verifyServiceRuntimeManifest(manifest, { targetAfter: afterContent, passphrase: PASSPHRASE });
      assert.equal(adapterContent.ok, false);
      assert.ok(adapterContent.problems.includes('runtime_manifest_profile_files_mismatch'));
      writeFileSync(brandPath, originalBrand);
      assert.equal(verifyRestoreRuntimeManifest({ targetDir: restored.targetDir, passphrase: PASSPHRASE }).ok, true);

      chmodSync(brandPath, 0o600);
      const caughtMode = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: restored.targetDir }));
      assert.equal(caughtMode.code, E.RUNTIME_MANIFEST_TAMPERED);
      const afterMode = collectRestoreDrillManifest({
        profileId: TARGET_PROFILE_ID, profilePath: restored.targetDir, dbPath: targetDbPath,
        rootDir: restored.targetDir, filePaths: profilePaths, isolated: true,
      });
      const adapterMode = verifyServiceRuntimeManifest(manifest, { targetAfter: afterMode, passphrase: PASSPHRASE });
      assert.equal(adapterMode.ok, false);
      assert.ok(adapterMode.problems.includes('runtime_manifest_profile_files_mismatch'));
      chmodSync(brandPath, 0o640);
      assert.equal(verifyRestoreRuntimeManifest({ targetDir: restored.targetDir, passphrase: PASSPHRASE }).ok, true);
      postEmission.profileContentChanged = { serviceVerifierCode: caughtContent.code, adapterProblems: adapterContent.problems };
      postEmission.profileModeChanged = { serviceVerifierCode: caughtMode.code, adapterProblems: adapterMode.problems };
    }

    // 8e. Extra file added after emission: outside the manifest's listed
    // profile inventory, now rejected by the SW-420 directory inventory.
    {
      const extraPath = join(restored.targetDir, 'attachments', 'credentials.json');
      writeFileSync(extraPath, '{"added":"post-emission-extra"}');
      const afterExtra = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: restored.targetDir }));
      unlinkSync(extraPath);
      assert.equal(verifyRestoreRuntimeManifest({ targetDir: restored.targetDir, passphrase: PASSPHRASE }).ok, true);
      postEmission.extraUnlistedFile = {
        serviceVerifierThrew: afterExtra.threw,
        serviceVerifierCode: afterExtra.code,
        note: 'FIXED by SW-420: verifyRestoreRuntimeManifest now rejects unlisted target entries (audit files and DB sidecars allowed)',
      };
      assert.equal(afterExtra.threw, true, 'SW-420 fix: extra unlisted file added after emission is rejected');
      assert.equal(afterExtra.code, E.RUNTIME_MANIFEST_TAMPERED);
    }

    // -----------------------------------------------------------------------
    // 9. Pending restore (migrateOnRestore:false) must not seal a manifest.
    // -----------------------------------------------------------------------
    const pendingTargetDir = join(fixture.root, 'live-data-isolated-pending');
    const pending = restoreFullDatabaseBackup({
      archivePath: created.archivePath,
      passphrase: PASSPHRASE,
      targetDir: pendingTargetDir,
      liveDataDir: fixture.live,
      confirm: true,
      currentSecurity: SECURITY,
      now: new Date(RESTORE_ISO),
      migrateOnRestore: false,
    });
    assert.equal(pending.ok, true);
    assert.equal(pending.complete, false);
    assert.equal(pending.outcome, 'restored_schema_pending');
    assert.equal(pending.runtimeManifest, null);
    assert.equal(pending.report.runtimeManifest, null);
    assert.equal(pending.runtimeSnapshot.sealed, false);
    assert.equal(pending.report.runtimeSnapshot.sealed, false);
    assert.equal(pending.schema.status, 'pending');
    assert.equal(pending.schema.verified, false);
    assert.ok(pending.steps.some((step) => step.name === 'migrate' && step.outcome === 'skipped'));
    assert.equal(pending.dataLoss.unintendedRows, 0);
    {
      const pendingReportPath = join(pending.targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/'));
      const pendingReceiptsPath = join(pending.targetDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/'));
      const pendingReport = JSON.parse(readFileSync(pendingReportPath, 'utf8'));
      const pendingReceipts = readFileSync(pendingReceiptsPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      assert.equal(pendingReport.runtimeManifest, null);
      assert.equal(verifyRestoreAuditChain({ targetDir: pending.targetDir }).ok, true);
      const pendingCaught = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: pending.targetDir }));
      assert.equal(pendingCaught.code, E.RUNTIME_MANIFEST_TAMPERED);

      const pendingTargetAfter = collectRestoreDrillManifest({
        profileId: TARGET_PROFILE_ID,
        profilePath: pending.targetDir,
        dbPath: join(pending.targetDir, 'shall-control-center.db'),
        rootDir: pending.targetDir,
        filePaths: profilePaths,
        isolated: true,
      });
      const pendingTargetBefore = {
        profile: { profileId: TARGET_PROFILE_ID, path: pending.targetDir },
        isolated: true,
        files: [],
        data: { tables: [] },
      };
      const pendingEval = evaluateServiceRestoreEvidence({
        report: pendingReport,
        receipts: pendingReceipts,
        verifiedBackup: verified,
        sourceBefore,
        sourceAfter,
        targetBefore: pendingTargetBefore,
        targetAfter: pendingTargetAfter,
        sourceProfileId: SOURCE_PROFILE_ID,
        targetProfileId: TARGET_PROFILE_ID,
        planId: 'w414-v10-r02-runtime-manifest-validation-pending',
        expectedSchema,
        targetDir: pending.targetDir,
        passphrase: PASSPHRASE,
      }, { now: EVAL_NOW });
      const pendingDrill = pendingEval.report;
      assert.equal(pendingDrill.verdict, 'blocked');
      const pendingCounts = countBlockers(pendingDrill);
      assert.equal(pendingCounts.runtime_manifest_missing, 1);
      assert.equal(pendingCounts.account_manifest_missing, 2);
      assert.equal(pendingCounts.restore_incomplete, 1);
      assert.equal(pendingCounts.restore_step_skipped, 1);
      assert.equal(pendingCounts.goal_approval_reconciliation_missing, 1);
      assert.equal(pendingDrill.blockers.length, 6);
      assert.deepEqual(pendingCounts, {
        restore_incomplete: 1, restore_step_skipped: 1, account_manifest_missing: 2, runtime_manifest_missing: 1,
        goal_approval_reconciliation_missing: 1,
      });
      assert.equal(pendingDrill.checks.runtime.ok, false);
      assert.equal(pendingEval.input.targetAfter.runtime, undefined);
      evidence.pendingRestore = {
        complete: pending.complete,
        outcome: pending.outcome,
        runtimeManifest: pending.runtimeManifest,
        runtimeSnapshotSealed: pending.runtimeSnapshot.sealed,
        schemaStatus: pending.schema.status,
        verifyRuntimeManifestCode: pendingCaught.code,
        auditChainOk: true,
        drillVerdict: pendingDrill.verdict,
        drillBlockers: pendingCounts,
      };
    }

    // -----------------------------------------------------------------------
    // 10. Wrong key / tampered archive / non-isolated target / stale security.
    // -----------------------------------------------------------------------
    const archiveBeforeNegatives = readFileSync(created.archivePath);
    const liveBeforeNegatives = treeFingerprint(fixture.live);
    const negatives = {};
    const negativeTargets = [];
    {
      const wrongPassTarget = join(fixture.root, 'w414-wrong-pass-target');
      negatives.wrongPassVerify = captureThrow(() => verifyFullDatabaseBackup({
        archivePath: created.archivePath, passphrase: WRONG_PASSPHRASE,
      }));
      negatives.wrongPassRestore = captureThrow(() => restoreFullDatabaseBackup({
        archivePath: created.archivePath, passphrase: WRONG_PASSPHRASE, targetDir: wrongPassTarget,
        liveDataDir: fixture.live, confirm: true,
      }));
      assert.equal(negatives.wrongPassVerify.code, 'ERR_BACKUP_AUTH_FAILED');
      assert.equal(negatives.wrongPassRestore.code, 'ERR_BACKUP_AUTH_FAILED');
      assert.equal(existsSync(wrongPassTarget), false);
      negativeTargets.push(wrongPassTarget);

      const tamperedPath = join(fixture.root, 'w414-tampered.shallenc');
      const tamperedBytes = Buffer.from(archiveBeforeNegatives);
      tamperedBytes[Math.floor(tamperedBytes.length / 2)] ^= 0xff;
      writeFileSync(tamperedPath, tamperedBytes, { mode: 0o600 });
      chmodSync(tamperedPath, 0o600);
      const tamperedTarget = join(fixture.root, 'w414-tampered-target');
      negatives.tamperedVerify = captureThrow(() => verifyFullDatabaseBackup({ archivePath: tamperedPath, passphrase: PASSPHRASE }));
      negatives.tamperedRestore = captureThrow(() => restoreFullDatabaseBackup({
        archivePath: tamperedPath, passphrase: PASSPHRASE, targetDir: tamperedTarget,
        liveDataDir: fixture.live, confirm: true,
      }));
      assert.equal(negatives.tamperedVerify.code, 'ERR_BACKUP_AUTH_FAILED');
      assert.equal(negatives.tamperedRestore.code, 'ERR_BACKUP_AUTH_FAILED');
      assert.equal(existsSync(tamperedTarget), false);
      negativeTargets.push(tamperedTarget);

      const insideTarget = join(fixture.live, 'w414-restore-child');
      negatives.nonIsolatedInTree = captureThrow(() => restoreFullDatabaseBackup({
        archivePath: created.archivePath, passphrase: PASSPHRASE, targetDir: insideTarget,
        liveDataDir: fixture.live, confirm: true,
      }));
      assert.equal(negatives.nonIsolatedInTree.code, E.TARGET_NOT_ISOLATED);
      assert.equal(existsSync(insideTarget), false);
      negativeTargets.push(insideTarget);

      const aliasPath = join(fixture.root, 'w414-live-alias');
      symlinkSync(fixture.live, aliasPath);
      const aliasTarget = join(aliasPath, 'w414-restore-child');
      negatives.nonIsolatedAlias = captureThrow(() => restoreFullDatabaseBackup({
        archivePath: created.archivePath, passphrase: PASSPHRASE, targetDir: aliasTarget,
        liveDataDir: fixture.live, confirm: true,
      }));
      assert.equal(negatives.nonIsolatedAlias.code, E.TARGET_NOT_ISOLATED);
      assert.equal(existsSync(join(fixture.live, 'w414-restore-child')), false);
      negativeTargets.push(aliasTarget);

      negatives.existingLiveTarget = captureThrow(() => restoreFullDatabaseBackup({
        archivePath: created.archivePath, passphrase: PASSPHRASE, targetDir: fixture.live,
        liveDataDir: fixture.live, confirm: true,
      }));
      assert.equal(negatives.existingLiveTarget.code, E.TARGET_EXISTS);

      const noConfirmTarget = join(fixture.root, 'w414-no-confirm-target');
      negatives.missingConfirm = captureThrow(() => restoreFullDatabaseBackup({
        archivePath: created.archivePath, passphrase: PASSPHRASE, targetDir: noConfirmTarget,
        liveDataDir: fixture.live,
      }));
      assert.equal(negatives.missingConfirm.code, E.CONFIRM_REQUIRED);
      assert.equal(existsSync(noConfirmTarget), false);
      negativeTargets.push(noConfirmTarget);

      const staleTarget = join(fixture.root, 'w414-stale-epoch-target');
      negatives.staleSecurityEpoch = captureThrow(() => restoreFullDatabaseBackup({
        archivePath: created.archivePath, passphrase: PASSPHRASE, targetDir: staleTarget,
        liveDataDir: fixture.live, confirm: true,
        currentSecurity: {
          epochs: { ...SECURITY.epochs, access: SECURITY.epochs.access + 1 }, revoked: [], published: [],
        },
      }));
      assert.equal(negatives.staleSecurityEpoch.code, E.SECURITY_EPOCH_STALE);
      assert.equal(existsSync(staleTarget), false);
      negativeTargets.push(staleTarget);

      const newRevocationTarget = join(fixture.root, 'w414-new-revocation-target');
      negatives.unknownCurrentRevocation = captureThrow(() => restoreFullDatabaseBackup({
        archivePath: created.archivePath, passphrase: PASSPHRASE, targetDir: newRevocationTarget,
        liveDataDir: fixture.live, confirm: true,
        currentSecurity: {
          epochs: { ...SECURITY.epochs },
          revoked: [...SECURITY.revoked, { id: 'device:dnew', subject: 'dnew' }],
          published: [],
        },
      }));
      assert.equal(negatives.unknownCurrentRevocation.code, E.SECURITY_EPOCH_STALE);
      assert.equal(existsSync(newRevocationTarget), false);
      negativeTargets.push(newRevocationTarget);
    }
    for (const path of negativeTargets) assert.equal(existsSync(path), false, `negative target left no dir: ${path}`);
    assert.deepEqual(readFileSync(created.archivePath), archiveBeforeNegatives, 'archive bytes unchanged by negatives');
    assert.deepEqual(treeFingerprint(fixture.live), liveBeforeNegatives, 'live dataDir unchanged by negatives');
    assert.equal(verifyRestoreAuditChain({ targetDir: restored.targetDir }).ok, true);
    assert.equal(verifyRestoreRuntimeManifest({ targetDir: restored.targetDir, passphrase: PASSPHRASE }).ok, true);

    // -----------------------------------------------------------------------
    // 11. GAP PROBES — adapter-level verifier is weaker than the service-level
    // verifier. Each probe records the actual current behavior; none of this is
    // a pass claim. All are on in-memory clones plus a chain-recomputed report.
    // -----------------------------------------------------------------------
    const gapProbes = {};
    function probeResealedManifest(label, mutate) {
      const clone = structuredClone(report);
      mutate(clone.runtimeManifest);
      resealRuntimeManifest(clone.runtimeManifest);
      const adapter = verifyServiceRuntimeManifest(clone.runtimeManifest, { targetAfter, passphrase: PASSPHRASE });
      const probeDrill = evaluateWith(clone).report;
      rewriteReportAndChain(clone);
      let service;
      try {
        service = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: restored.targetDir }));
      } finally {
        restoreOriginalAudit();
      }
      gapProbes[label] = {
        sealValidAfterReseal: true,
        adapterOk: adapter.ok,
        adapterProblems: adapter.problems,
        serviceVerifierThrew: service.threw,
        serviceVerifierCode: service.code,
        drillVerdict: probeDrill.verdict,
        drillBlockers: countBlockers(probeDrill),
        runtimeCheckOk: probeDrill.checks.runtime.ok,
      };
      return { clone, adapter, service };
    }

    {
      const p = probeResealedManifest('profileFilesDigestWrong', (m) => {
        m.restoredState.profileFilesDigest = 'f'.repeat(64);
      });
      assert.equal(p.service.code, E.RUNTIME_MANIFEST_TAMPERED);
      assert.equal(p.adapter.ok, false, 'FIXED by SW-420: adapter verifies restoredState.profileFilesDigest against the actual target');
    }
    {
      const p = probeResealedManifest('migrationCountWrong', (m) => {
        m.restoredState.migrationCount += 1;
      });
      assert.equal(p.service.code, E.RUNTIME_MANIFEST_TAMPERED);
      assert.equal(p.adapter.ok, false, 'FIXED by SW-420: adapter verifies restoredState.migrationCount against the actual target');
    }
    {
      const p = probeResealedManifest('migrationsSha256Wrong', (m) => {
        m.restoredState.migrationsSha256 = 'e'.repeat(64);
      });
      assert.equal(p.service.code, E.RUNTIME_MANIFEST_TAMPERED);
      assert.equal(p.adapter.ok, false, 'FIXED by SW-420: adapter verifies restoredState.migrationsSha256 against the actual target');
    }
    {
      const p = probeResealedManifest('perTableSha256Wrong', (m) => {
        const table = m.restoredState.tables.find((entry) => entry.name === 'devices');
        table.sha256 = 'd'.repeat(64);
        m.restoredState.tablesDigest = sha256Text(canonicalJson(m.restoredState.tables));
      });
      assert.equal(p.service.code, E.RUNTIME_MANIFEST_TAMPERED);
      assert.equal(p.adapter.ok, false, 'FIXED by SW-420: adapter verifies per-table sha256 against the actual target');
    }
    {
      const zeroRow = manifest.restoredState.tables.filter((entry) => entry.rows === 0);
      assert.ok(zeroRow.length >= 2);
      const p = probeResealedManifest('tableNameSetReplacedByDuplicate', (m) => {
        const from = m.restoredState.tables.find((entry) => entry.name === zeroRow[0].name);
        const to = m.restoredState.tables.find((entry) => entry.name === zeroRow[1].name);
        from.name = to.name; // now a duplicate: one real table name is missing
        m.restoredState.tablesDigest = sha256Text(canonicalJson(m.restoredState.tables));
      });
      assert.equal(p.service.code, E.RUNTIME_MANIFEST_TAMPERED);
      assert.equal(p.adapter.ok, false, 'FIXED by SW-420: adapter compares the exact table-name set against the actual target');
    }
    {
      const p = probeResealedManifest('databaseFilePointsOutside', (m) => {
        m.restoredState.databaseFile = '../outside.db';
      });
      assert.equal(p.service.code, E.RUNTIME_MANIFEST_TAMPERED);
      assert.equal(p.adapter.ok, false, 'FIXED by SW-420: adapter verifies restoredState.databaseFile against the actual target');
    }
    {
      // Metadata only (generatedAt): the adapter's in-memory field comparison
      // still accepts a resealed clone, but rewriting the on-disk report and
      // re-linking the unkeyed chain leaves the tip receipt's keyed
      // manifestSealDigest mirror stale, so the service verifier refuses it as
      // AUTHENTICITY_TAMPERED. The keyed HMAC also binds the whole report
      // bytes, so with a passphrase the rewrite is AUTHENTICITY_FAILED.
      const p = probeResealedManifest('generatedAtChanged', (m) => {
        m.generatedAt = '2099-01-01T00:00:00.000Z';
      });
      assert.equal(p.service.threw, true, 'the rewritten report no longer matches the tip receipt authenticity binding');
      assert.equal(p.service.code, E.AUTHENTICITY_TAMPERED,
        'the keyed authenticity claim binds the receipt manifestSealDigest mirror to the resealed report');
      assert.equal(p.adapter.ok, true);
      gapProbes.generatedAtChanged.note = 'generatedAt is bound by the keyed authenticity claim over the report bytes and the receipt mirror; the adapter in-memory field comparison still ignores it, but a rewritten on-disk report is refused by the service verifier';
    }

    // Do the gap-probe relabeling with the actual adapter results. The six
    // W414-F1 probes are fixed by SW-420; generatedAt is metadata only.
    const adapterGapNames = Object.entries(gapProbes).filter(([, v]) => v.adapterOk === true).map(([k]) => k);
    assert.deepEqual(adapterGapNames, ['generatedAtChanged']);

    // -----------------------------------------------------------------------
    // 12. Evidence assembly + summary gates.
    // -----------------------------------------------------------------------
    const sourceTableCount = sourceBefore.data.tables.length;
    const sourceRowCount = sourceBefore.data.tables.reduce((sum, table) => sum + table.rows.length, 0);
    const sourceBytes = sourceBefore.data.tables.reduce(
      (sum, table) => sum + table.rows.reduce((inner, row) => inner + row.bytes, 0), 0);

    evidence.fixture = {
      migrations: EXPECTED_SCHEMA_VERSION,
      expectedLastMigration: EXPECTED_MIGRATIONS[EXPECTED_MIGRATIONS.length - 1],
      sourceTables: sourceTableCount,
      sourceRows: sourceRowCount,
      sourceBytes,
      sourceProfileFiles: profilePaths.length,
      excludedProfilePaths: [...EXCLUDED_SECRET_PATHS],
      excludedTables: EXCLUDED_TABLE_ROWS.length,
      seededExcludedRows,
      seededExcludedBytes,
      securityEpochs: { ...SECURITY.epochs },
      ledgerRevoked: SECURITY.revoked.map((entry) => entry.id),
      dbRowRevoked: 'device:d3 (revoked_at set in the devices row)',
      runtimeSeeded: { schedules: actual.runtimeIds.schedules, devices: actual.runtimeIds.devices, approvals: actual.runtimeIds.approvals },
    };
    evidence.backup = {
      backupId: created.backupId,
      archiveSha256: created.archiveSha256,
      archiveBytes: created.bytes,
      createdAt: created.createdAt,
      verified: verified.ok,
    };
    evidence.restore = {
      ok: restored.ok,
      complete: restored.complete,
      outcome: restored.outcome,
      targetIsolated: restored.report.target.isolated,
      targetCreatedNew: restored.report.target.createdNew,
      targetDiffersFromLive: restored.targetDir !== liveCanonical,
      liveFingerprintUnchanged: true,
      dataLoss: restored.dataLoss,
      dataComparisonDigestMatched: restored.dataComparison.commonTablesDigestMatched,
      schema: restored.schema,
      profileFiles: restored.profileFiles,
      runtimeSnapshot: restored.runtimeSnapshot,
    };
    evidence.manifest = {
      schema: manifest.schema,
      version: manifest.version,
      sealDigest: manifest.seal.digest,
      generatedAt: manifest.generatedAt,
      schemaVersion: state.schemaVersion,
      migrationHead: state.migrationHead,
      migrationCount: state.migrationCount,
      migrationsSha256: state.migrationsSha256,
      tableCount: state.tableCount,
      rowCount: state.rowCount,
      byteCount: state.byteCount,
      tablesDigest: state.tablesDigest,
      profileFiles: state.profileFiles.map((f) => ({ path: f.path, bytes: f.bytes, mode: f.mode })),
      profileFilesDigest: state.profileFilesDigest,
      runtime: {
        sealed: manifest.runtime.sealed,
        pendingReconciliation: manifest.runtime.pendingReconciliation,
        counts: manifest.runtime.counts,
        collections: Object.fromEntries(['schedules', 'devices', 'approvals'].map((collection) => [
          collection,
          manifest.runtime.collections[collection].map((record) => ({
            id: record.id,
            state: record.state,
            active: record.active,
            pendingReconciliation: record.pendingReconciliation,
            ...(collection === 'devices' ? { trusted: record.trusted, enabled: record.enabled } : {}),
            ...(collection === 'schedules' ? { enabled: record.enabled, nextRunAt: record.nextRunAt } : {}),
            ...(collection === 'approvals' ? {
              effective: record.effective, effectiveAt: record.effectiveAt, requiresReapproval: record.requiresReapproval,
            } : {}),
          })),
        ])),
        inFlightWrites: [],
      },
      independentReDerivation: {
        method: 'sqlite_master + SELECT * per table; sorted JSON lines + newline; sha256',
        tablesEqualManifest: true,
        rowsEqualManifest: true,
        bytesEqualManifest: true,
        tableDigestEqualManifest: true,
        migrationListEqual: true,
        profileFilesEqualActual: true,
        runtimeIdsEqualActualTables: true,
        revokedDevices: ['d1', 'd3'],
        pendingDevices: ['d2'],
        allInactive: true,
        allPendingReconciliation: true,
      },
      serviceVerifier: {
        ok: verifiedManifest.ok,
        sealDigest: verifiedManifest.sealDigest,
        schemaVersion: verifiedManifest.schemaVersion,
        migrationHead: verifiedManifest.migrationHead,
        tableCount: verifiedManifest.tableCount,
        rowCount: verifiedManifest.rowCount,
        byteCount: verifiedManifest.byteCount,
        runtimeCounts: verifiedManifest.runtimeCounts,
      },
      auditChain: { ok: chain.ok, count: chain.count, tipEpoch: chain.tipEpoch },
    };
    evidence.verdict = {
      restoreDrillVerdict: drill.verdict,
      restoreDrillOk: drill.ok,
      blockerCount: drill.blockers.length,
      blockerCounts: countBlockers(drill),
      runtimeCheckOk: drill.checks.runtime.ok,
      runtimeAllInactive: drill.checks.runtime.allInactive,
      securityCheckOk: drill.checks.security.ok,
      diffIdentical: drill.diff.identical,
      allOtherChecksOk: ['isolation', 'backup', 'restore', 'space', 'schema', 'data', 'files', 'audit', 'exclusions', 'measured', 'runtime']
        .every((name) => drill.checks[name].ok === true),
      note: 'blocked with exactly 2 account_manifest_missing blockers; no restoreDrill pass and no R02 qualification claimed',
    };
    evidence.missingAndUnknownManifest = {
      missingRuntimeManifestBlockers: countBlockers(missingEval.report),
      unknownSchemaBlockers: countBlockers(unknownEval.report),
      unsealedRuntimeBlockers: countBlockers(unsealedEval.report),
      pendingRestore: evidence.pendingRestore,
    };
    evidence.dataLossVsExemption = {
      seededExcludedRows,
      seededExcludedBytes,
      reportedIntentionalRows: restored.dataLoss.intentionalRows,
      reportedIntentionalBytes: restored.dataLoss.intentionalBytes,
      reportedUnintendedRows: restored.dataLoss.unintendedRows,
      reportedUnintendedBytes: restored.dataLoss.unintendedBytes,
      evaluatorObservedMissingRows: drill.checks.data.summary.rows.missing,
      evaluatorObservedIntentionalRows: drill.checks.data.summary.rows.intentional,
      evaluatorObservedIntentionalBytes: drill.checks.data.summary.bytes.intentional,
      undeclaredExemptionBlockers: countBlockers(undeclaredEval),
      unexplainedLossBlockers: countBlockers(lossEval),
      excludedContentRestoredBlockers: countBlockers(excludedRestoredEval),
      controls: {
        unexplainedLoss: { dataOk: lossEval.checks.data.ok, blockers: countBlockers(lossEval) },
        excludedContentRestored: { dataOk: excludedRestoredEval.checks.data.ok, blockers: countBlockers(excludedRestoredEval) },
        undeclaredExemption: { dataOk: undeclaredEval.checks.data.ok, blockers: countBlockers(undeclaredEval) },
      },
    };
    evidence.tamperControls = tamperControls;
    evidence.postEmission = postEmission;
    evidence.negativeControls = {
      ...Object.fromEntries(Object.entries(negatives).map(([key, value]) => [key, value.code])),
      allNegativeTargetsAbsent: true,
      archiveBytesUnchanged: true,
      liveFingerprintUnchanged: true,
      baselineTargetStillVerifies: true,
    };
    evidence.adapterGapProbes = {
      description: 'Each probe mutates a cloned manifest, recomputes the unkeyed seal, recomputes the receipt chain on disk, and observes verifyServiceRuntimeManifest vs verifyRestoreRuntimeManifest.',
      probes: gapProbes,
      adapterAcceptedInvalidFieldNames: adapterGapNames,
    };

    evidence.findings = [
      {
        id: 'W414-F1', kind: 'verification-gap', severity: 'medium',
        title: 'verifyServiceRuntimeManifest is weaker than verifyRestoreRuntimeManifest: resealed manifests with wrong profileFilesDigest / migrationCount / migrationsSha256 / per-table sha256 / table-name set / databaseFile still pass the adapter validator',
        detail: `After recomputing the unkeyed seal and receipt chain, the adapter validator returned ok:true for ${adapterGapNames.join(', ')}. In each of these probes evaluateServiceRestoreEvidence still returned a blocked report with only the baseline blockers ${JSON.stringify(gapProbes.profileFilesDigestWrong.drillBlockers)} and checks.runtime.ok=true, indistinguishable from a valid manifest, while verifyRestoreRuntimeManifest threw ${E.RUNTIME_MANIFEST_TAMPERED} for the same reports because it re-derives the state from the actual target DB/files. Any consumer relying on verifyServiceRuntimeManifest alone would accept a manifest that no longer matches the real target. The restore service itself calls verifyRestoreRuntimeManifest before returning success, so the in-service gate is intact.`,
        recommendation: 'Callers should gate on verifyRestoreRuntimeManifest (or compare against targetAfter with the same field coverage) before trusting a manifest; add the missing checks to the adapter validator if it is meant to be an independent gate.',
      },
      {
        id: 'W414-F2', kind: 'verification-gap', severity: 'low-medium',
        title: 'Adapter validator checks row counts/bytes, not row content: a same-length post-emission DB row change leaves verifyServiceRuntimeManifest ok; restoreDrill still blocks via its own data row-hash check',
        detail: `Post-emission UPDATE devices SET name=... (same byte length) made verifyRestoreRuntimeManifest throw ${E.RUNTIME_MANIFEST_TAMPERED}. With a freshly collected targetAfter, verifyServiceRuntimeManifest stayed ok (its restoredState check sums row bytes and counts only) yet restoreDrill still blocked with data_row_hash_mismatch from checks.data. End-to-end is therefore not weakened, but the adapter-level verifier does not bind row content.`,
        recommendation: 'Treat verifyServiceRuntimeManifest as structural only; rely on verifyRestoreRuntimeManifest and restoreDrill data check for content binding.',
      },
      {
        id: 'W414-F3', kind: 'verification-gap', severity: 'low',
        title: 'The manifest is not a full directory inventory: an extra unlisted file added to the target after emission is not detected by verifyRestoreRuntimeManifest',
        detail: 'Adding attachments/credentials.json after emission left verifyRestoreRuntimeManifest ok:true (it verifies the manifest-listed files only). generatedAt/versions are also informational metadata not bound to report timing.',
        recommendation: 'If post-emission file additions matter, add a target directory inventory check or document that the manifest covers only the archive-listed profile files.',
      },
      {
        id: 'W414-F4', kind: 'boundary-confirmed', severity: 'info',
        title: 'Adapter validator is structural; resealed active/trusted manifests pass it but fail closed end-to-end (service verifier throws; restoreDrill emits runtime_active / device_trusted)',
        detail: `Resealing active=true or trusted=true (with a recomputed unkeyed SHA-256 seal) makes verifyServiceRuntimeManifest ok (its contract is seal shape + restored-state counts). verifyRestoreRuntimeManifest throws ${E.RUNTIME_MANIFEST_TAMPERED}; restoreDrill blocks with runtime_active/device_trusted and checks.runtime.ok=false. Resealed wrong counts are rejected by both the adapter validator (runtime_manifest_count_mismatch / target_table_mismatch / row_count_mismatch → runtime_manifest_missing) and the service verifier.`,
      },
      {
        id: 'W414-F5', kind: 'known-limit',
        title: 'The seal and receipt chain are unkeyed SHA-256 consistency checks, not authentication',
        detail: 'A forger who rewrites the whole report, receipt artifacts/hashes and manifest seal consistently is not stopped by the seal; the service verifier still validates the manifest facts against the actual target DB/files, which limits but does not authenticate the result. This matches the SW-398 documented limit.',
      },
      {
        id: 'W414-F6', kind: 'confirmed-behavior',
        title: 'Pending restore (migrateOnRestore:false) emits runtimeManifest null / runtimeSnapshot.sealed false and stays blocked with runtime_manifest_missing',
        detail: `Real pending restore: ok=true, complete=false, outcome=restored_schema_pending, migrate step skipped, 5 blockers: ${JSON.stringify(evidence.pendingRestore.drillBlockers)}. No manifest is sealed and verifyRestoreRuntimeManifest throws ${E.RUNTIME_MANIFEST_TAMPERED}.`,
      },
      {
        id: 'W414-F7', kind: 'confirmed-behavior',
        title: 'Actual restore → adapter → restoreDrill is blocked with exactly 2 honest account_manifest_missing blockers; runtime check is ok',
        detail: `All real checks except security are ok; blockers ${JSON.stringify(countBlockers(drill))}; runtime allInactive with zero violations; live dataDir fingerprint unchanged; unintended loss 0; intentional exclusions accounted for (${seededExcludedRows} rows / ${seededExcludedBytes} bytes).`,
      },
    ];
    evidence.limits = [
      'Synthetic temp-only run: temp SQLite DB through all 70 migrations, temp dataDir, synthetic rows/files/modes/security epochs; no owner runtime, real account, network or secret.',
      'The isolatedRestoreService is additive and not runtime-wired; this exercise is direct-import only (no HTTP route, UI, packaged app or host restart).',
      'The seal and receipt chain are unkeyed SHA-256 consistency checks, not signatures or secret-key authentication.',
      'restoreDrill is an evidence evaluator; it does not authenticate receipts or prove the host honoured isolation. Its blocked verdict is an evidence-contract signal, not a failed restore or a pass/qualification.',
      'No restoreDrill pass and no R02/C4 qualification is claimed. The two account_manifest_missing blockers remain because the product has no account consent/revocation epoch evidence model.',
      'The adapter-level verifier gaps in W414-F1/F2/F3 are recorded, not fixed: this slice is test/doc/evidence only and edits no source.',
      'Numbers (table counts, rows, bytes, timings) are one synthetic run sample, not a performance guarantee.',
      'The manifest covers the archive-listed profile files only; an extra unlisted file added after emission is not detected (W414-F3).',
      'inFlightWrites is [] because the product schema has no persisted in-flight-write table.',
    ];
    evidence.gapProbeNote = 'Gap probes record actual current behavior and are not endorsements. Any consumer must call verifyRestoreRuntimeManifest as the authoritative gate.';

    const serializedSoFar = JSON.stringify(evidence);
    assert.equal(serializedSoFar.includes(PASSPHRASE), false, 'evidence does not contain the synthetic passphrase');
    assert.equal(serializedSoFar.includes(WRONG_PASSPHRASE), false, 'evidence does not contain the wrong passphrase');
    assert.equal(SECRET_MARKERS.some((marker) => serializedSoFar.includes(marker)), false, 'evidence contains no synthetic secret markers');

    evidence.result = {
      ok: true,
      verdict: 'INDEPENDENT_REFERENCE_VALIDATED',
      restoreDrillVerdict: drill.verdict,
      restoreDrillBlockerCount: drill.blockers.length,
      restoreDrillBlockerCounts: countBlockers(drill),
      runtimeCheckOk: drill.checks.runtime.ok,
      sourceEdited: false,
      sourceFilesChanged: 0,
      newFiles: evidence.scope.newFiles,
      summary: 'Sealed runtime manifest binds the actual restored target (schema/tables/profile/collections all inactive/pending/revoked preserved); real restore->adapter->restoreDrill stays blocked with exactly 2 account_manifest_missing blockers; tamper/reseal/wrong-count/pending/wrong-key/non-isolated/actual-loss controls fail closed; adapter-level verifier gaps recorded.',
    };
    evidence.ok = true;

    t.diagnostic(`manifest seal ${manifest.seal.digest.slice(0, 16)}…; tables=${state.tableCount} rows=${state.rowCount} bytes=${state.byteCount}`);
    t.diagnostic(`runtime counts ${JSON.stringify(manifest.runtime.counts)}; restoreDrill verdict ${drill.verdict} (${drill.blockers.length} blockers: ${JSON.stringify(countBlockers(drill))})`);
    t.diagnostic(`adapter gap probes accepted by verifyServiceRuntimeManifest: ${adapterGapNames.join(', ')}`);
    t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
  } catch (error) {
    evidence.error = {
      message: String(error?.message ?? error).slice(0, 2000),
      stack: String(error?.stack ?? '').slice(0, 4000),
    };
    throw error;
  } finally {
    evidence.generatedAt = new Date().toISOString();
    evidence.finishedAt = new Date().toISOString();
    let serialized = JSON.stringify(evidence, null, 2);
    serialized = serialized.split(PASSPHRASE).join('[redacted-synthetic-passphrase]');
    serialized = serialized.split(WRONG_PASSPHRASE).join('[redacted-synthetic-passphrase]');
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, `${serialized}\n`);
    t.diagnostic(`evidence: ${EVIDENCE_PATH}`);
  }
});
