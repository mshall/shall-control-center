// V10 R02 — SW-411/R02 account manifest contract (superseded model verdict by SW-562).
//
// SW-562 added the genuine product account-security ledger (migration 0069,
// packages/shall-product/src/accountSecurity.js); see
// v10-r02-account-security-model.test.js for the clean restore pass with
// product-db/present evidence. THIS fixture seeds its two accounts AFTER
// migration and adds no security-state rows, so it still has no account
// evidence and the default path honestly stays blocked with exactly 2
// account_manifest_missing blockers. Nothing in this file is R02 proof.
//
// What this file still proves:
//   A. The SW-411 fixture has no security-state rows: consent is never inferred
//      from shall_accounts; account identity rows stay excluded from the
//      isolated archive; the service emits no account evidence (typed nulls);
//      the only durable revocation evidence is domain-scoped
//      (devices.state='revoked'/revoked_at, V7 backup security ledger).
//   B. A pure CALLER-SUPPLIED sealed account manifest contract (provenance
//      evidenceSource:'caller-supplied', productModel:'absent'): create/seal,
//      verify against the actual collected manifest binding, and an opt-in
//      adapter helper that is NOT called by the default adapter flow. With two
//      caller-supplied sealed manifests (explicitly acknowledged as synthetic)
//      the evaluator contract can pass; this is contract-only, not product
//      evidence, and the default real-evidence verdict above stays blocked 2.
//   C. Negative controls fail closed: tamper without reseal, wrong side,
//      wrong/changed actual manifest binding, unknown schema/version,
//      non-caller-supplied provenance, invalid account fields, malformed seal,
//      missing manifests, missing acknowledgement; resealed account tampering
//      is still caught by restoreDrill (accountId mismatch, consent/revocation
//      epoch regression, revoked loss).

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import {
  ISOLATED_RESTORE_REPORT_PATH,
  ISOLATED_RESTORE_RECEIPTS_PATH,
  createFullDatabaseBackup,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
} from '../src/isolatedRestoreService.js';
import {
  RESTORE_EVIDENCE_ACCOUNT_MANIFEST_PROVENANCE,
  RESTORE_EVIDENCE_ACCOUNT_MANIFEST_SCHEMA,
  accountEvidenceBindingDigest,
  applyVerifiedServiceAccountManifests,
  collectRestoreDrillManifest,
  createSealedAccountManifest,
  evaluateServiceRestoreEvidence,
  verifyServiceAccountManifest,
} from '../src/restoreEvidenceAdapter.js';
import { evaluateRestoreRehearsal } from '../../../packages/shall-product/src/restoreDrill.js';
import { canonicalJson } from '../../../packages/shall-backup/src/encryptedBackup.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const MIGRATION_FILES = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
const EXPECTED_MIGRATIONS = MIGRATION_FILES.map((file) => file.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = EXPECTED_MIGRATIONS.length;

const PASSPHRASE = 'synthetic-w411-account-manifest-passphrase';
const AT = '2026-12-23T00:00:00.000Z';
const BACKUP_ISO = '2026-12-23T04:00:00.000Z';
const RESTORE_ISO = '2026-12-23T05:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-23T06:00:00.000Z');

// Real shall-backup security metadata: three DOMAIN epochs + domain-scoped
// revocations. These are NOT an account consent epoch or one account
// revocationEpoch and must never be repurposed as one.
const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 3, device: 4, publication: 5 }),
  revoked: Object.freeze([Object.freeze({ id: 'device:d1', subject: 'd1' })]),
  published: Object.freeze([]),
});

// Explicitly caller-supplied, synthetic account values. They exist only for
// the sealed-manifest CONTRACT exercise; the product supplies none of them.
const CALLER_ACCOUNT = Object.freeze({
  accountId: 'caller-supplied-account-example-only',
  consentEpoch: 7,
  revocationEpoch: 4,
  revoked: Object.freeze(['d1']),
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

const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');
const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;

function writeFixtureFile(root, relativePath, bytes, mode) {
  const absolute = join(root, relativePath);
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  writeFileSync(absolute, bytes, { mode });
  chmodSync(absolute, mode);
}

function seedProfile(live, root) {
  for (const file of PROFILE) writeFixtureFile(live, file.path, file.bytes, file.mode);
  writeFixtureFile(live, '.env', Buffer.from('W411_ROOT_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'credentials.json', Buffer.from('{"secret":"W411_ROOT_CRED_MARKER"}'), 0o600);
  writeFixtureFile(live, 'attachments/.env', Buffer.from('W411_ATTACH_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'attachments/credentials.json', Buffer.from('{"password":"W411_ATTACH_CRED_MARKER"}'), 0o600);
  writeFixtureFile(live, 'secrets/private.txt', Buffer.from('W411_PRIVATE_MARKER\n'), 0o600);
  writeFixtureFile(root, 'outside-secret.txt', Buffer.from('W411_SYMLINK_MARKER\n'), 0o600);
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
    // Real product revocation evidence is per-device: d1 is revoked at the
    // devices row; d2 is pending enrolment. There is no account epoch here.
    insert('INSERT INTO devices(id,user_id,name,state,revoked_at) VALUES (?,?,?,?,?)',
      'd1', 'u1', 'Synthetic Device', 'revoked', AT);
    insert('INSERT INTO devices(id,user_id,name,state) VALUES (?,?,?,?)',
      'd2', 'u1', 'Synthetic Device Two', 'pending_enrollment');
    insert('INSERT INTO schedules(id,owner_user_id,tenant_id,workspace_id,title,timezone,recurrence_json,starts_at,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'sch1', 'u1', 't1', 'w1', 'Synthetic Schedule', 'UTC', '{"kind":"daily"}',
      '2026-12-23T00:00:00.000Z', 'u1', AT, AT);
    insert('INSERT INTO approvals(id,kind,scope,scope_id,payload_hash,status,requested_by) VALUES (?,?,?,?,?,?,?)',
      'ap1', 'external_write', 'project', 'p1', 'synthetic-payload-hash', 'pending', 'u1');
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a1', AT, 't1', 'u1', 'synthetic.event', '{"n":1}');
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a2', AT, 't1', 'u1', 'synthetic.event', '{"n":2}');
    insert('INSERT INTO workforce_settings(key,value_json,updated_at) VALUES (?,?,?)',
      'synthetic.setting', '{"theme":"dark"}', AT);

    // Policy-excluded identity/session and account-dependent rows.
    insert('INSERT INTO sessions(id,user_id,expires_at) VALUES (?,?,?)', 's1', 'u1', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO pairing_tokens(id,user_id,token_hash,expires_at) VALUES (?,?,?,?)',
      'pt1', 'u1', 'W411_PAIRING_MARKER_000000000000000000000000000000000', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO invites(id,org_id,email,role,token_hash,expires_at,created_by) VALUES (?,?,?,?,?,?,?)',
      'i1', 'o1', 'invite@example.invalid', 'org_owner', 'W411_INVITE_MARKER_0000000000000000000000000000000000000', '2030-01-01T00:00:00.000Z', 'u1');
    insert('INSERT INTO remote_sessions(id,device_id,token_hash,expires_at) VALUES (?,?,?,?)',
      'rs1', 'd1', 'W411_REMOTE_SESSION_MARKER_000000000000000000000000000000000', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)', 'acc_u1', 'u1', 'active', AT, AT);
    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)', 'acc_u2', 'u2', 'active', AT, AT);
    insert('INSERT INTO shall_account_identities(id,account_id,issuer,subject,verified_at,created_at) VALUES (?,?,?,?,?,?)',
      'id1', 'acc_u1', 'W411_ISSUER_MARKER', 'W411_SUBJECT_MARKER', AT, AT);
    insert('INSERT INTO shall_account_memberships(id,account_id,organization_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      'accmem_o1_u1', 'acc_u1', 'o1', 'active', AT, AT);
    insert('INSERT INTO shall_account_membership_roles(membership_id,role,granted_at) VALUES (?,?,?)', 'accmem_o1_u1', 'org_owner', AT);
    insert('INSERT INTO shall_account_sessions(id,account_id,token_hash,created_at,last_seen_at,idle_ttl_ms,idle_expires_at,absolute_expires_at) VALUES (?,?,?,?,?,?,?,?)',
      'as1', 'acc_u1', 'W411_ACCOUNT_SESSION_MARKER_00000000000000000000000000000000', AT, AT, 1000,
      '2030-01-01T00:00:00.000Z', '2030-01-02T00:00:00.000Z');
    insert('INSERT INTO shall_account_owner_proofs(id,owner_user_id,token_hash,issued_at,expires_at) VALUES (?,?,?,?,?)',
      'proof1', 'u1', 'W411_OWNER_PROOF_MARKER_0000000000000000000000000000000000', AT, '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO shall_account_migration_claims(id,legacy_user_id,account_id,issuer,subject,idempotency_key,status,identity_id,proof_token_hash,inventory_fingerprint,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      'claim1', 'u1', 'acc_u1', 'W411_ISSUER_MARKER', 'W411_SUBJECT_MARKER', 'idem-1', 'linked', 'id1',
      'W411_OWNER_PROOF_MARKER_0000000000000000000000000000000000', 'synthetic-fingerprint', AT, AT);
    insert('INSERT INTO shall_account_migration_audit(id,at,event,claim_id,actor_user_id,account_id,detail_json) VALUES (?,?,?,?,?,?,?)',
      'ma1', AT, 'link_committed', 'claim1', 'u1', 'acc_u1', '{"marker":"W411_AUDIT_DETAIL_MARKER"}');
    insert('INSERT INTO shall_resource_shares(id,tenant_id,account_id,resource_type,resource_id,actions_json,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)',
      'share1', 't1', 'acc_u1', 'project', 'p1', '["read"]', 'acc_u2', AT);
    insert('INSERT INTO shall_resource_share_audit(id,at,event,share_id,tenant_id,account_id,resource_type,resource_id,actor_account_id,detail_json) VALUES (?,?,?,?,?,?,?,?,?,?)',
      'sa1', AT, 'share_created', 'share1', 't1', 'acc_u1', 'project', 'p1', 'acc_u2', '{"marker":"W411_SHARE_DETAIL_MARKER"}');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w411-account-manifest-'));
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

function countBlockers(report) {
  const counts = {};
  for (const blocker of report.blockers) {
    const suffix = String(blocker.code).replace(/^restoreDrill\//, '');
    counts[suffix] = (counts[suffix] ?? 0) + 1;
  }
  return counts;
}

function resealAccountManifest(manifest) {
  const { seal: sealBefore, ...unsigned } = manifest;
  manifest.seal = { ...sealBefore, digest: sha256Hex(canonicalJson(unsigned)) };
  return manifest;
}

function tableColumns(db, table) {
  return db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all().map((column) => column.name);
}

function tablesNamed(db, fragment) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all().map((row) => row.name).filter((name) => name.includes(fragment));
}

function consentOrEpochColumns(db) {
  const hits = [];
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all().map((row) => row.name);
  for (const table of tables) {
    for (const column of tableColumns(db, table)) {
      if (/consent|epoch/i.test(column)) hits.push(`${table}.${column}`);
    }
  }
  return hits.sort();
}

function rowsInCollectedTable(manifest, tableName) {
  const table = manifest.data.tables.find((entry) => entry.name === tableName);
  return table ? table.rows.length : null;
}

test('SW-411/R02 account manifest contract: fixture without security-state rows stays blocked 2; caller-supplied sealed contract helpers verify and fail closed', {
  timeout: 300_000,
}, async (t) => {
  const fixture = createFixture(t);
  const liveCanonical = realpathSync(fixture.live);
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

  const SOURCE_PROFILE_ID = 'w411-r02-account-manifest-source';
  const TARGET_PROFILE_ID = 'w411-r02-account-manifest-target';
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

  const reportPath = join(restored.targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/'));
  const receiptsPath = join(restored.targetDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/'));
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const receipts = readFileSync(receiptsPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));

  const sourceAfter = collectRestoreDrillManifest({
    profileId: SOURCE_PROFILE_ID,
    profilePath: liveCanonical,
    dbPath: fixture.dbPath,
    rootDir: fixture.live,
    filePaths: profilePaths,
  });
  assert.deepEqual(sourceAfter, sourceBefore, 'the live source profile is unchanged');
  const targetAfter = collectRestoreDrillManifest({
    profileId: TARGET_PROFILE_ID,
    profilePath: restored.targetDir,
    dbPath: join(restored.targetDir, 'shall-control-center.db'),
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
  const evaluated = evaluateServiceRestoreEvidence({
    report,
    receipts,
    verifiedBackup: verified,
    sourceBefore,
    sourceAfter,
    targetBefore,
    targetAfter,
    sourceProfileId: SOURCE_PROFILE_ID,
    targetProfileId: TARGET_PROFILE_ID,
    planId: 'w411-v10-r02-account-manifest-proof',
    expectedSchema,
    targetDir: restored.targetDir,
    passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  const drill = evaluated.report;
  const evaluateInput = (input) => evaluateRestoreRehearsal(input, { now: EVAL_NOW });

  await t.test('A. actual persisted schema/data: migration 0069 ledger exists but this fixture has no state rows (no inferred consent); account rows excluded; real revocation is device-scoped', () => {
    const sourceDb = new DatabaseSync(fixture.dbPath, { readOnly: true });
    const restoredDb = new DatabaseSync(join(restored.targetDir, 'shall-control-center.db'), { readOnly: true });
    try {
      // SW-562 added the genuine account-security ledger (migration 0069):
      // consent/revocation epoch columns are now product-persisted. The old
      // "no consent/epoch model" assertion was superseded by the model below.
      assert.deepEqual(tablesNamed(sourceDb, 'consent'), []);
      assert.deepEqual(tablesNamed(sourceDb, 'epoch'), []);
      const expectedLedgerColumns = [
        'shall_account_security_audit.consent_epoch_after',
        'shall_account_security_audit.consent_epoch_before',
        'shall_account_security_audit.revocation_epoch_after',
        'shall_account_security_audit.revocation_epoch_before',
        'shall_account_security_state.consent_epoch',
        'shall_account_security_state.consent_state',
        'shall_account_security_state.revocation_epoch',
      ];
      assert.deepEqual(consentOrEpochColumns(sourceDb), expectedLedgerColumns);
      assert.deepEqual(tablesNamed(restoredDb, 'consent'), []);
      assert.deepEqual(tablesNamed(restoredDb, 'epoch'), []);
      assert.deepEqual(consentOrEpochColumns(restoredDb), expectedLedgerColumns);
      for (const ledgerTable of ['shall_account_security_state', 'shall_account_revocation', 'shall_account_security_audit']) {
        assert.ok(tableColumns(sourceDb, ledgerTable).length > 0, `${ledgerTable} exists after migration 0069`);
        assert.equal(sourceDb.prepare(`SELECT COUNT(*) AS n FROM ${ledgerTable}`).get().n, 0,
          'this fixture seeded accounts AFTER migration, so no security state/consent was inferred for them');
        assert.equal(restoredDb.prepare(`SELECT COUNT(*) AS n FROM ${ledgerTable}`).get().n, 0);
      }

      // Account identity lives in shall_accounts (+ identities/sessions/...)
      // and is deliberately emptied by the isolated archive policy.
      assert.equal(sourceDb.prepare('SELECT COUNT(*) AS n FROM shall_accounts').get().n, 2);
      assert.equal(restoredDb.prepare('SELECT COUNT(*) AS n FROM shall_accounts').get().n, 0);
      assert.equal(sourceDb.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 1);
      assert.equal(restoredDb.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 0);
      assert.equal(rowsInCollectedTable(sourceBefore, 'shall_accounts'), 2);
      assert.equal(rowsInCollectedTable(targetAfter, 'shall_accounts'), 0);

      // The real revocation evidence that does exist is per-device (state +
      // revoked_at) and there is no account-scoped epoch near it.
      assert.ok(tableColumns(restoredDb, 'devices').includes('revoked_at'));
      assert.equal(tableColumns(restoredDb, 'devices').some((column) => /consent|epoch/i.test(column)), false);
      const d1 = restoredDb.prepare('SELECT state, revoked_at FROM devices WHERE id = ?').get('d1');
      assert.deepEqual({ ...d1 }, { state: 'revoked', revoked_at: AT });
      assert.equal(restoredDb.prepare('SELECT state FROM devices WHERE id = ?').get('d2').state, 'revoked');

      // The service report is honest about the absent fields.
      const securitySnapshot = report.securitySnapshot;
      assert.equal(securitySnapshot.accountId, null);
      assert.equal(securitySnapshot.consentEpoch, null);
      assert.equal(securitySnapshot.revocationEpoch, null);
      assert.deepEqual(securitySnapshot.revocationDomains, ['access', 'device', 'publication']);
      assert.deepEqual(securitySnapshot.revokedIds, ['device:d1']);
      assert.ok(securitySnapshot.unavailableFields.accountId);
      assert.ok(securitySnapshot.unavailableFields.consentEpoch);
      assert.ok(securitySnapshot.unavailableFields.revocationEpoch);
      assert.equal(report.accountManifest, undefined, 'the service does not emit a fabricated account manifest');
    } finally {
      sourceDb.close();
      restoredDb.close();
    }
  });

  await t.test('B. default real-evidence path stays blocked with exactly account_manifest_missing x2 (no account attached anywhere)', () => {
    assert.equal(evaluated.input.sourceBefore.account, undefined);
    assert.equal(evaluated.input.sourceAfter.account, undefined);
    assert.equal(evaluated.input.targetAfter.account, undefined);
    assert.equal(drill.checks.runtime.ok, true, 'sealed runtime manifest from w398 still resolves runtime evidence');
    assert.equal(drill.checks.security.ok, false);
    assert.equal(drill.checks.security.accountId, null);
    assert.equal(drill.checks.security.source, null);
    assert.equal(drill.checks.security.restored, null);
    assert.equal(drill.verdict, 'blocked');
    assert.equal(drill.ok, false);
    assert.equal(drill.blockers.length, 2);
    assert.deepEqual(countBlockers(drill), { account_manifest_missing: 2 });
    assert.equal(drill.blockers.every((blocker) => blocker.code === 'restoreDrill/account_manifest_missing'), true);
    assert.equal(drill.diff.identical, false);
    // Mapping the report again still yields no account: nothing is derived.
    const again = evaluateServiceRestoreEvidence({
      report, receipts, verifiedBackup: verified,
      sourceBefore, sourceAfter, targetBefore, targetAfter,
      sourceProfileId: SOURCE_PROFILE_ID, targetProfileId: TARGET_PROFILE_ID,
      planId: 'w411-v10-r02-account-manifest-proof',
      expectedSchema,
      targetDir: restored.targetDir,
      passphrase: PASSPHRASE,
    }, { now: EVAL_NOW });
    assert.equal(again.report.blockers.length, 2);
  });

  // Two sealed CALLER-SUPPLIED account manifests bound to the actual collected
  // manifests. Synthetic contract-only values: the product has no such state.
  const input = evaluated.input;
  const sourceManifest = createSealedAccountManifest({
    account: CALLER_ACCOUNT,
    side: 'source',
    actualManifest: input.sourceBefore,
  });
  const targetManifest = createSealedAccountManifest({
    account: CALLER_ACCOUNT,
    side: 'target',
    actualManifest: input.targetAfter,
  });

  await t.test('C. sealed caller-supplied contract shape: canonical SHA-256 seal, provenance productModel absent, actual-manifest binding', () => {
    assert.equal(sourceManifest.schema, RESTORE_EVIDENCE_ACCOUNT_MANIFEST_SCHEMA);
    assert.equal(sourceManifest.version, 1);
    assert.deepEqual(sourceManifest.provenance, { evidenceSource: 'caller-supplied', productModel: 'absent' });
    assert.deepEqual(sourceManifest.provenance, { ...RESTORE_EVIDENCE_ACCOUNT_MANIFEST_PROVENANCE });
    assert.equal(sourceManifest.side, 'source');
    assert.equal(targetManifest.side, 'target');
    assert.equal(sourceManifest.binding.profileId, SOURCE_PROFILE_ID);
    assert.equal(targetManifest.binding.profileId, TARGET_PROFILE_ID);
    assert.equal(sourceManifest.binding.evidenceDigest, accountEvidenceBindingDigest(input.sourceBefore));
    assert.equal(targetManifest.binding.evidenceDigest, accountEvidenceBindingDigest(input.targetAfter));
    for (const manifest of [sourceManifest, targetManifest]) {
      const { seal, ...unsigned } = manifest;
      assert.equal(seal.algorithm, 'sha256');
      assert.equal(seal.canonicalization, 'canonicalJson');
      assert.match(seal.digest, /^[0-9a-f]{64}$/);
      assert.equal(seal.digest, sha256Hex(canonicalJson(unsigned)));
    }
    const sourceCheck = verifyServiceAccountManifest(sourceManifest, { side: 'source', actualManifest: input.sourceBefore });
    assert.equal(sourceCheck.ok, true);
    assert.deepEqual(sourceCheck.account, {
      accountId: CALLER_ACCOUNT.accountId,
      consentEpoch: CALLER_ACCOUNT.consentEpoch,
      revocationEpoch: CALLER_ACCOUNT.revocationEpoch,
      revoked: ['d1'],
    });
    const targetCheck = verifyServiceAccountManifest(targetManifest, { side: 'target', actualManifest: input.targetAfter });
    assert.equal(targetCheck.ok, true);
  });

  await t.test('D. contract-only exercise (NOT product proof): explicit acknowledgement attaches caller values; evaluator contract passes', () => {
    // Without the explicit acknowledgement the helper refuses even a valid pair.
    const refused = applyVerifiedServiceAccountManifests(input, { sourceManifest, targetManifest });
    assert.equal(refused.ok, false);
    assert.deepEqual(refused.problems, ['account_manifest_product_model_absent_not_acknowledged']);
    assert.equal(refused.input, input, 'input is returned unchanged on refusal');
    assert.equal(evaluateInput(refused.input).blockers.length, 2);

    const applied = applyVerifiedServiceAccountManifests(input, {
      sourceManifest,
      targetManifest,
      acknowledgeProductModelAbsent: true,
    });
    assert.equal(applied.ok, true);
    assert.deepEqual(applied.problems, []);
    assert.deepEqual(applied.input.sourceBefore.account, sourceManifest.account);
    assert.deepEqual(applied.input.sourceAfter.account, sourceManifest.account);
    assert.deepEqual(applied.input.targetAfter.account, targetManifest.account);
    assert.equal(input.sourceBefore.account, undefined, 'the original input was not mutated');

    const contractDrill = evaluateInput(applied.input);
    // SYNTHETIC CALLER-SUPPLIED CONTRACT RESULT. Product values do not exist;
    // the default real-evidence path (subtest B) stays blocked with 2.
    assert.equal(contractDrill.verdict, 'pass');
    assert.deepEqual(contractDrill.blockers, []);
    assert.equal(contractDrill.checks.security.ok, true);
    assert.equal(contractDrill.checks.security.accountId, CALLER_ACCOUNT.accountId);
    assert.equal(contractDrill.checks.security.source.consentEpoch, CALLER_ACCOUNT.consentEpoch);
    assert.equal(contractDrill.checks.security.restored.revocationEpoch, CALLER_ACCOUNT.revocationEpoch);
    assert.equal(contractDrill.checks.security.restored.revokedCount, 1);
    assert.equal(contractDrill.diff.identical, true);
    t.diagnostic('CONTRACT-ONLY PASS (caller-supplied, productModel absent) — default real evidence remains blocked 2');
  });

  await t.test('E. tamper without reseal fails the seal; helper returns the input unchanged and the evaluator stays blocked 2', () => {
    const tamperedSource = structuredClone(sourceManifest);
    tamperedSource.account.consentEpoch += 1;
    const check = verifyServiceAccountManifest(tamperedSource, { side: 'source', actualManifest: input.sourceBefore });
    assert.equal(check.ok, false);
    assert.ok(check.problems.includes('account_manifest_seal_mismatch'));
    assert.equal(check.account, null);

    const applied = applyVerifiedServiceAccountManifests(input, {
      sourceManifest: tamperedSource,
      targetManifest,
      acknowledgeProductModelAbsent: true,
    });
    assert.equal(applied.ok, false);
    assert.ok(applied.problems.includes('source:account_manifest_seal_mismatch'));
    assert.equal(applied.input, input);
    const blocked = evaluateInput(applied.input);
    assert.equal(blocked.verdict, 'blocked');
    assert.deepEqual(countBlockers(blocked), { account_manifest_missing: 2 });
  });

  await t.test('F. mismatch controls: wrong side, swapped manifests, wrong actual manifest, changed actual evidence all fail closed', () => {
    // Wrong side: the source-sealed manifest presented as the target.
    const wrongSide = verifyServiceAccountManifest(sourceManifest, { side: 'target', actualManifest: input.targetAfter });
    assert.equal(wrongSide.ok, false);
    assert.ok(wrongSide.problems.includes('account_manifest_side_mismatch'));
    assert.ok(wrongSide.problems.includes('account_manifest_binding_mismatch'));
    // Swapped pair.
    const swapped = applyVerifiedServiceAccountManifests(input, {
      sourceManifest: targetManifest,
      targetManifest: sourceManifest,
      acknowledgeProductModelAbsent: true,
    });
    assert.equal(swapped.ok, false);
    assert.ok(swapped.problems.includes('source:account_manifest_side_mismatch'));
    assert.ok(swapped.problems.includes('target:account_manifest_side_mismatch'));
    assert.equal(evaluateInput(swapped.input).blockers.length, 2);

    // Manifest bound to the source actual manifest offered for the target.
    const wrongActual = verifyServiceAccountManifest(sourceManifest, { side: 'source', actualManifest: input.targetAfter });
    assert.equal(wrongActual.ok, false);
    assert.ok(wrongActual.problems.includes('account_manifest_binding_mismatch'));
    assert.equal(wrongActual.account, null);

    // The actual collected target evidence changes after sealing (e.g. another
    // restore observation): the binding digest no longer matches.
    const changedActual = structuredClone(input.targetAfter);
    const tableWithRows = changedActual.data.tables.find((table) => table.rows.length > 0);
    assert.ok(tableWithRows, 'fixture has at least one restored row to change');
    tableWithRows.rows[0].sha256 = '0'.repeat(64);
    const changedCheck = verifyServiceAccountManifest(targetManifest, { side: 'target', actualManifest: changedActual });
    assert.equal(changedCheck.ok, false);
    assert.ok(changedCheck.problems.includes('account_manifest_binding_mismatch'));

    const changedRefused = applyVerifiedServiceAccountManifests({ ...input, targetAfter: changedActual }, {
      sourceManifest,
      targetManifest,
      acknowledgeProductModelAbsent: true,
    });
    assert.equal(changedRefused.ok, false);
    assert.ok(changedRefused.problems.includes('target:account_manifest_binding_mismatch'));
    assert.equal(changedRefused.input.targetAfter.account, undefined);
  });

  await t.test('G. unknown / invalid manifests fail closed: schema+version, provenance, seal, binding, account fields, missing inputs', () => {
    // Unknown schema and version (seal left stale).
    const unknownSchema = structuredClone(sourceManifest);
    unknownSchema.schema = 'shall.unknown.account-manifest';
    unknownSchema.version = 2;
    const unknownCheck = verifyServiceAccountManifest(unknownSchema, { side: 'source', actualManifest: input.sourceBefore });
    assert.equal(unknownCheck.ok, false);
    assert.ok(unknownCheck.problems.includes('account_manifest_schema_unknown'));
    assert.ok(unknownCheck.problems.includes('account_manifest_version_unknown'));
    assert.equal(unknownCheck.account, null);

    // Same shape but fully resealed unknown schema is still refused.
    const resealedUnknown = resealAccountManifest(structuredClone(unknownSchema));
    const resealedUnknownCheck = verifyServiceAccountManifest(resealedUnknown, { side: 'source', actualManifest: input.sourceBefore });
    assert.equal(resealedUnknownCheck.ok, false);
    assert.ok(resealedUnknownCheck.problems.includes('account_manifest_schema_unknown'));
    assert.ok(!resealedUnknownCheck.problems.includes('account_manifest_seal_mismatch'));

    // Provenance must say caller-supplied + productModel absent.
    const fakeProductProvenance = structuredClone(sourceManifest);
    fakeProductProvenance.provenance = { evidenceSource: 'product-db', productModel: 'present' };
    resealAccountManifest(fakeProductProvenance);
    const provenanceCheck = verifyServiceAccountManifest(fakeProductProvenance, { side: 'source', actualManifest: input.sourceBefore });
    assert.equal(provenanceCheck.ok, false);
    assert.deepEqual(provenanceCheck.problems, ['account_manifest_provenance_invalid']);

    // Malformed seal.
    const malformedSeal = structuredClone(sourceManifest);
    malformedSeal.seal.digest = 'not-a-hex-digest';
    const malformedCheck = verifyServiceAccountManifest(malformedSeal, { side: 'source', actualManifest: input.sourceBefore });
    assert.ok(malformedCheck.problems.includes('account_manifest_seal_invalid'));
    const missingSeal = structuredClone(sourceManifest);
    delete missingSeal.seal;
    assert.ok(verifyServiceAccountManifest(missingSeal, { side: 'source', actualManifest: input.sourceBefore })
      .problems.includes('account_manifest_seal_invalid'));

    // Invalid binding / missing actual manifest.
    const badBinding = structuredClone(sourceManifest);
    badBinding.binding.evidenceDigest = 'f'.repeat(64);
    resealAccountManifest(badBinding);
    const badBindingCheck = verifyServiceAccountManifest(badBinding, { side: 'source', actualManifest: input.sourceBefore });
    assert.equal(badBindingCheck.ok, false);
    assert.ok(badBindingCheck.problems.includes('account_manifest_binding_mismatch'));
    const noActual = verifyServiceAccountManifest(sourceManifest, { side: 'source' });
    assert.equal(noActual.ok, false);
    assert.ok(noActual.problems.includes('account_manifest_actual_manifest_required'));

    // Invalid account fields: null/negative/non-integer values and bad revoked entries.
    assert.throws(() => createSealedAccountManifest({
      account: { ...CALLER_ACCOUNT, consentEpoch: -1 }, side: 'source', actualManifest: input.sourceBefore,
    }), /account_manifest_consent_epoch_invalid/);
    assert.throws(() => createSealedAccountManifest({
      account: { ...CALLER_ACCOUNT, accountId: '' }, side: 'source', actualManifest: input.sourceBefore,
    }), /account_manifest_account_id_invalid/);
    assert.throws(() => createSealedAccountManifest({
      account: { ...CALLER_ACCOUNT, revoked: [{}] }, side: 'source', actualManifest: input.sourceBefore,
    }), /account_manifest_revoked_invalid/);
    const invalidAccount = structuredClone(sourceManifest);
    invalidAccount.account = { accountId: '', consentEpoch: 1.5, revocationEpoch: -2, revoked: [{}] };
    resealAccountManifest(invalidAccount);
    const invalidCheck = verifyServiceAccountManifest(invalidAccount, { side: 'source', actualManifest: input.sourceBefore });
    assert.equal(invalidCheck.ok, false);
    for (const code of [
      'account_manifest_account_id_invalid',
      'account_manifest_consent_epoch_invalid',
      'account_manifest_revocation_epoch_invalid',
      'account_manifest_revoked_invalid',
    ]) assert.ok(invalidCheck.problems.includes(code), code);

    // Missing manifests: verify -> missing; apply -> source:.../target:...; blocked 2.
    assert.equal(verifyServiceAccountManifest(undefined, { side: 'source', actualManifest: input.sourceBefore }).ok, false);
    const emptyApply = applyVerifiedServiceAccountManifests(input, { acknowledgeProductModelAbsent: true });
    assert.equal(emptyApply.ok, false);
    assert.ok(emptyApply.problems.includes('source:account_manifest_missing'));
    assert.ok(emptyApply.problems.includes('target:account_manifest_missing'));
    assert.equal(evaluateInput(emptyApply.input).blockers.length, 2);
    const unknownApply = applyVerifiedServiceAccountManifests(input, {
      sourceManifest: unknownSchema,
      targetManifest: unknownSchema,
      acknowledgeProductModelAbsent: true,
    });
    assert.equal(unknownApply.ok, false);
    assert.equal(unknownApply.input, input);
    assert.deepEqual(countBlockers(evaluateInput(unknownApply.input)), { account_manifest_missing: 2 });
  });

  await t.test('H. resealed/validly sealed account tampering is still blocked by restoreDrill: account mismatch, epoch regression, revoked loss', () => {
    const variant = (account) => applyVerifiedServiceAccountManifests(input, {
      sourceManifest,
      targetManifest: createSealedAccountManifest({
        account: { ...CALLER_ACCOUNT, ...account },
        side: 'target',
        actualManifest: input.targetAfter,
      }),
      acknowledgeProductModelAbsent: true,
    });

    const mismatch = variant({ accountId: 'different-caller-account-example' });
    assert.equal(mismatch.ok, true, 'seal+binding are valid; the evaluator must be the one to block');
    const mismatchDrill = evaluateInput(mismatch.input);
    assert.equal(mismatchDrill.verdict, 'blocked');
    assert.equal(mismatchDrill.checks.security.ok, false);
    assert.ok(mismatchDrill.blockers.some((blocker) => blocker.code === 'restoreDrill/account_mismatch'));

    const consentRegression = variant({ consentEpoch: CALLER_ACCOUNT.consentEpoch - 1 });
    assert.equal(consentRegression.ok, true);
    const consentDrill = evaluateInput(consentRegression.input);
    assert.equal(consentDrill.verdict, 'blocked');
    assert.ok(consentDrill.blockers.some((blocker) => blocker.code === 'restoreDrill/consent_epoch_regressed'));

    const revocationRegression = variant({ revocationEpoch: CALLER_ACCOUNT.revocationEpoch - 1 });
    assert.equal(revocationRegression.ok, true);
    const revocationDrill = evaluateInput(revocationRegression.input);
    assert.equal(revocationDrill.verdict, 'blocked');
    assert.ok(revocationDrill.blockers.some((blocker) => blocker.code === 'restoreDrill/revocation_epoch_regressed'));

    const revokedLost = variant({ revoked: [] });
    assert.equal(revokedLost.ok, true);
    const lostDrill = evaluateInput(revokedLost.input);
    assert.equal(lostDrill.verdict, 'blocked');
    assert.ok(lostDrill.blockers.some((blocker) => blocker.code === 'restoreDrill/revocation_lost'));

    // Direct evaluator-input tampering (bypassing the helper) still blocks.
    const direct = structuredClone(input);
    direct.sourceBefore = { ...direct.sourceBefore, account: { ...CALLER_ACCOUNT } };
    const directDrill = evaluateInput(direct);
    assert.equal(directDrill.verdict, 'blocked');
    assert.ok(directDrill.blockers.some((blocker) => blocker.code === 'restoreDrill/account_manifest_missing'));
  });

  t.diagnostic(`REAL runtime verdict: ${drill.verdict} (${drill.blockers.length} blockers: ${JSON.stringify(countBlockers(drill))}); fixture has no account security-state rows so no product-db evidence is emitted`);
  t.diagnostic('caller-supplied sealed contract helpers: verified; contract-only pass is NOT product evidence and NOT an R02 qualification');
});
