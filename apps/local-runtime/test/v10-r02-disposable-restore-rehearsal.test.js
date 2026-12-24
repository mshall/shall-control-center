// V10 R02 — SW-563/R02/P0 disposable restore rehearsal.
//
// INDEPENDENT REHEARSAL / VALIDATION ONLY. Synthetic temp dirs only; no source
// edits, no real dataDir, owner DB, account, network or credential. No
// Keychain/SecureStore code is imported or exercised.
//
// The rehearsal drives the EXISTING additive service and adapter end to end:
//   clean backup -> isolated restore -> baseline restoreDrill verdict;
//   wrong key / tamper / truncated / partial / corrupt archives;
//   an injected partial migration through the service's `migrations` seam;
//   rollback/cleanup after failures and a clean retry into the same target;
//   revoked account/session/share rows never restored; grants revoked and
//   worker credentials scrubbed; restored runtime rows are physically
//   neutralised and compared with the sealed manifest (w574);
//   measured recovery time, row/byte counts and unintended data loss;
//   post-0069 genuine product-db account ledger (clean restore passes 0
//   blockers) and no-ledger legacy path (still blocked 2) separately;
//   wrong account scope, withdrawn/revoked/not-recorded consent gates;
//   exact unwired runtime/API/UI facts at this base.
//
// Evidence JSON is written only when the caller sets
//   SHALL_V10_R02_DISPOSABLE_REHEARSAL_EVIDENCE=<path>
// (or "1" for reports/evidence/v10-r02-disposable-restore-rehearsal-2026-12-23.json).

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import {
  EXCLUDED_TABLE_ROWS,
  ISOLATED_RESTORE_ERROR_CODES as E,
  ISOLATED_RESTORE_REPORT_PATH,
  createFullDatabaseBackup,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
  verifyRestoreAccountEvidence,
  verifyRestoreAuditChain,
  verifyRestoreRuntimeManifest,
} from '../src/isolatedRestoreService.js';
import {
  collectRestoreDrillManifest,
  evaluateServiceRestoreEvidence,
  verifyServiceAccountEvidence,
} from '../src/restoreEvidenceAdapter.js';
import {
  createEncryptedBackup,
  decryptEncryptedBackup,
} from '../../../packages/shall-backup/src/encryptedBackup.js';
import {
  ACCOUNT_SECURITY_TABLES,
  ensureAccountSecurityState,
  grantAccountConsent,
  revokeAccount,
  withdrawAccountConsent,
} from '../../../packages/shall-product/src/accountSecurity.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..', '..', '..');
const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const MIGRATION_FILES = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
const EXPECTED_MIGRATIONS = MIGRATION_FILES.map((file) => file.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = EXPECTED_MIGRATIONS.length;
const SERVICE_PATH = join(HERE, '..', 'src', 'isolatedRestoreService.js');
const ADAPTER_PATH = join(HERE, '..', 'src', 'restoreEvidenceAdapter.js');

const PASSPHRASE = 'synthetic-w563-disposable-restore-rehearsal-passphrase';
const WRONG_PASSPHRASE = 'synthetic-w563-wrong-rehearsal-passphrase';
const AT = '2026-12-23T00:00:00.000Z';
const T_GRANT = '2026-12-23T00:10:00.000Z';
const T_WITHDRAW = '2026-12-23T00:20:00.000Z';
const T_REGANT = '2026-12-23T00:25:00.000Z';
const T_REVOKE = '2026-12-23T00:30:00.000Z';
const BACKUP_ISO = '2026-12-23T09:00:00.000Z';
const RESTORE_ISO = '2026-12-23T10:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-23T11:00:00.000Z');

const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 3, device: 4, publication: 5 }),
  revoked: Object.freeze([Object.freeze({ id: 'device:d1', subject: 'd1' })]),
  published: Object.freeze([]),
});

const PROFILE = Object.freeze([
  { path: 'brand.json', mode: 0o640, bytes: Buffer.from('{"name":"Synthetic W563 Brand"}') },
  { path: 'capture-settings.json', mode: 0o600, bytes: Buffer.from('{"capture":false}') },
  { path: 'resource-profile-state.json', mode: 0o640, bytes: Buffer.from('{"synthetic":true}') },
  { path: 'plugin-connections.json', mode: 0o644, bytes: Buffer.from('{"format":"shall.plugin-connections.metadata","version":1,"scopes":[],"attempts":[]}') },
  { path: 'attachments/notes.txt', mode: 0o640, bytes: Buffer.from('synthetic w563 attachment notes\n') },
  { path: 'attachments/nested/deep.txt', mode: 0o604, bytes: Buffer.from('synthetic w563 nested attachment\n') },
  { path: 'previews/preview.bin', mode: 0o644, bytes: Buffer.from([0, 1, 2, 3, 255, 0]) },
  { path: 'game-projects/demo/index.html', mode: 0o644, bytes: Buffer.from('<h1>synthetic w563 project</h1>') },
]);

// These markers live only in policy-excluded account/session/share rows or in
// secret-named profile files. They must not survive in the archive manifest,
// the restored tree or the restored database bytes.
const ABSENT_MARKERS = Object.freeze([
  'W563_ROOT_ENV_MARKER',
  'W563_ROOT_CRED_MARKER',
  'W563_ATTACH_ENV_MARKER',
  'W563_ATTACH_CRED_MARKER',
  'W563_SESSION_MARKER',
  'W563_ACCOUNT_SESSION_MARKER',
  'W563_PAIRING_MARKER',
  'W563_INVITE_MARKER',
  'W563_REMOTE_SESSION_MARKER',
  'W563_ISSUER_MARKER',
  'W563_SUBJECT_MARKER',
  'W563_OWNER_PROOF_MARKER',
  'W563_SHARE_MARKER',
  'W563_SHARE_AUDIT_MARKER',
  'W563_CLAIM_MARKER',
  'W563_AUDIT_DETAIL_MARKER',
  'W563_SYMLINK_MARKER',
]);
const WORKER_TOKEN_MARKER = 'W563_WORKER_TOKEN_MARKER_000000000000000000000000000000000000000000';
const EXPECTED_ACCOUNT_SECURITY_TABLES = Object.freeze([
  'shall_account_security_state',
  'shall_account_revocation',
  'shall_account_security_audit',
]);
const EXPECTED_ACCOUNT_EPOCH_COLUMNS = Object.freeze([
  'shall_account_security_audit.consent_epoch_before',
  'shall_account_security_audit.consent_epoch_after',
  'shall_account_security_audit.revocation_epoch_before',
  'shall_account_security_audit.revocation_epoch_after',
  'shall_account_security_state.consent_epoch',
  'shall_account_security_state.revocation_epoch',
]);

const EVIDENCE_RAW = process.env.SHALL_V10_R02_DISPOSABLE_REHEARSAL_EVIDENCE || '';
const DEFAULT_EVIDENCE_PATH = join(REPO_ROOT, 'reports', 'evidence', 'v10-r02-disposable-restore-rehearsal-2026-12-23.json');
const EVIDENCE_PATH = EVIDENCE_RAW === '1'
  ? DEFAULT_EVIDENCE_PATH
  : (EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null);

const evidence = {
  schema: 'shall.v10-r02-disposable-restore-rehearsal.evidence.v1',
  task: 'SW-563/R02/P0',
  worker: 'w563-r02-restore-rehearsal',
  branch: 'swarm/v10-r02-disposable-restore-rehearsal',
  baseCommit: '7bf4938ede403b05b587304f4625edf012001c89',
  originalBaseCommit: 'd1a4d5c3d9efb6e1134d1c856c86f0efb498931a',
  integratedRehearsalCommit: '1f529557553866ffb1947dfb96a914e91037698a',
  integratedW562Commit: '946850c8ba9f6cc940ec013288118ef9458f07b6',
  integratedW562Merge: '96b55eb7ba9b157948750583b34ca4f7a6982311',
  authority: 'independent rehearsal/validation only; synthetic temp state; no source edits; not runtime-wired; not R02 qualification',
  syntheticOnly: true,
  node: process.version,
  platform: process.platform,
  scenarios: {},
  findings: [
    {
      id: 'W563-G1',
      severity: 'high',
      status: 'ADDRESSED by w574',
      finding: 'ADDRESSED by w574: the restored target DB is rewritten inside one transaction before sealing (schedules paused, queued/running runs and occurrences cancelled, devices revoked, approvals invalidated); manifest copies stay inactive pending reconciliation and no process starts.',
    },
    {
      id: 'W563-G2',
      severity: 'info',
      status: 'SUPERSEDED by w562',
      finding: 'Originally: the account consent/revocation epoch model was absent at d1a4d5c3 (67 migrations), so the real restore -> adapter -> restoreDrill verdict was blocked with exactly account_manifest_missing x2. SUPERSEDED: main now carries w562 (946850c8, merged 96b55eb7), migration 0069 and three account-security tables; a genuine granted ledger fixture now produces product-db/present account evidence and restoreDrill pass with 0 blockers, while a no-ledger fixture still blocks 2. Not closed: account transition API/UI/runtime wiring and independent acceptance remain (see G3, G7).',
    },
    {
      id: 'W563-G3',
      severity: 'medium',
      status: 'SUPERSEDED by w575',
      finding: 'SUPERSEDED by w575 (merged 5e25571a): owner-only readiness/preview/apply routes + Settings UI are wired through v7RestoreWiring.js; app.js/v3-client reference that wiring. The service/adapter still have no direct app.js/server.js/index.js/v3-client.js import.',
    },
    {
      id: 'W563-G4',
      severity: 'medium',
      status: 'ADDRESSED by w574',
      finding: 'ADDRESSED by w574: compute_nodes.worker_token_hash/worker_token_issued_at are scrubbed to NULL, all permission_grants/spending_authorizations are revoked (prior revocations/reasons preserved), and any unhandled secret-like column fails closed (ERR_RESTORE_CREDENTIAL_COLUMN_UNHANDLED).',
    },
    {
      id: 'W563-G5',
      severity: 'medium',
      status: 'ADDRESSED by w574',
      finding: 'ADDRESSED by w574: schedule_runs/schedule_occurrences rows are cancelled in the target and represented in the sealed manifest runtime.durableJobs collections/counts; all records are pending_reconciliation/active=false/inFlight=false/replayable=false.',
    },
    {
      id: 'W563-G6',
      severity: 'low',
      status: 'ADDRESSED (partial) by w574',
      finding: 'ADDRESSED (partial) by w574: a migrations callback that adds tables without recording any schema_migrations row is now rejected with ERR_RESTORE_SCHEMA_MISMATCH. Residual: a callback that records a migration AND adds an additional unrecorded table is still not attributable; use the canonical migrate runner.',
    },
    {
      id: 'W563-G7',
      severity: 'medium',
      finding: 'Remaining w562 account-model limits: the genuine account ledger closes the 2 restoreDrill blockers only for a granted ledger; multi-account restore requires explicit accountId scope; grant/withdraw/revoke transitions are API-only with a caller-supplied actor and no owner UI/authenticated route wiring; consent semantics are minimal backup/restore processing (owner copy pending w567); suspension/reinstatement have no audit transitions; the seals are unkeyed SHA-256 consistency checks (w574 adds digest-bound sanctioned hardening but no keyed signature).',
    },
  ],
};

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function treeFingerprint(root) {
  if (!existsSync(root)) return null;
  const out = [];
  const walk = (abs, rel) => {
    for (const name of readdirSync(abs).sort()) {
      const childAbs = join(abs, name);
      const childRel = rel ? `${rel}/${name}` : name;
      const stat = lstatSync(childAbs);
      if (stat.isSymbolicLink()) {
        out.push({ path: childRel, type: 'symlink', link: readlinkSync(childAbs) });
        continue;
      }
      if (stat.isDirectory()) {
        out.push({ path: childRel, type: 'dir', mode: stat.mode & 0o777 });
        walk(childAbs, childRel);
        continue;
      }
      out.push({
        path: childRel,
        type: 'file',
        mode: stat.mode & 0o777,
        size: stat.size,
        sha256: sha256Hex(readFileSync(childAbs)),
      });
    }
  };
  walk(root, '');
  return out;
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

function assertNoMarkers(value, label, markers = ABSENT_MARKERS) {
  const haystack = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
  for (const marker of markers) {
    assert.equal(haystack.includes(Buffer.from(marker, 'utf8')), false, `${label} contains marker ${marker}`);
  }
}

function assertNoMarkersInTree(root, markers = ABSENT_MARKERS) {
  for (const rel of filesUnder(root)) {
    assertNoMarkers(readFileSync(join(root, ...rel.split('/'))), rel, markers);
  }
}

function writeFixtureFile(root, relativePath, bytes, mode) {
  const absolute = join(root, ...relativePath.split('/'));
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  writeFileSync(absolute, bytes, { mode });
  chmodSync(absolute, mode);
}

function seedProfile(live, root) {
  for (const file of PROFILE) writeFixtureFile(live, file.path, file.bytes, file.mode);
  writeFixtureFile(live, '.env', Buffer.from('W563_ROOT_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'credentials.json', Buffer.from('{"secret":"W563_ROOT_CRED_MARKER"}'), 0o600);
  writeFixtureFile(live, 'attachments/.env', Buffer.from('W563_ATTACH_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'attachments/credentials.json', Buffer.from('{"password":"W563_ATTACH_CRED_MARKER"}'), 0o600);
  writeFixtureFile(live, 'secrets/private.txt', Buffer.from('W563_UNLISTED_SECRET_MARKER\n'), 0o600);
  writeFixtureFile(root, 'outside-secret.txt', Buffer.from('W563_SYMLINK_MARKER\n'), 0o600);
  symlinkSync(join(root, 'outside-secret.txt'), join(live, 'attachments', 'link-out.txt'));
}

function seedDatabase(db) {
  const insert = (sql, ...params) => db.prepare(sql).run(...params);
  db.exec('BEGIN');
  try {
    insert('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)', 't1', 'synthetic-w563', 'Synthetic Tenant');
    insert('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)', 'o1', 't1', 'Synthetic Org');
    insert('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)', 'w1', 'o1', 'Synthetic Workspace');
    insert('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)',
      'u1', 't1', 'owner@example.invalid', 'Synthetic Owner', 'org_owner', 'active');
    insert('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)',
      'u2', 't1', 'other@example.invalid', 'Synthetic Other', 'engineer', 'active');
    insert('INSERT INTO org_members(org_id,user_id,org_role) VALUES (?,?,?)', 'o1', 'u1', 'org_owner');
    insert('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)', 'p1', 'w1', 'Synthetic Project', 'existing', 'active');

    insert('INSERT INTO devices(id,user_id,name,state) VALUES (?,?,?,?)', 'd1', 'u1', 'Synthetic Device One', 'online');
    insert('INSERT INTO devices(id,user_id,name,state) VALUES (?,?,?,?)', 'd2', 'u1', 'Synthetic Device Two', 'pending_enrollment');
    insert('INSERT INTO devices(id,user_id,name,state,revoked_at) VALUES (?,?,?,?,?)', 'drev', 'u1', 'Synthetic Revoked Device', 'revoked', AT);

    insert('INSERT INTO approvals(id,kind,scope,scope_id,payload_hash,status,requested_by) VALUES (?,?,?,?,?,?,?)',
      'ap1', 'external_write', 'project', 'p1', 'synthetic-payload-hash', 'pending', 'u1');

    insert('INSERT INTO schedules(id,owner_user_id,tenant_id,workspace_id,title,timezone,recurrence_json,starts_at,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'sch1', 'u1', 't1', 'w1', 'Synthetic Schedule', 'UTC', '{"kind":"daily"}',
      '2026-12-23T00:00:00.000Z', 'u1', AT, AT);
    insert('INSERT INTO schedule_occurrences(id,schedule_id,nominal_at,scheduled_for,status,catch_up,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
      'occ1', 'sch1', AT, AT, 'queued', 0, AT, AT);
    insert('INSERT INTO schedule_runs(id,schedule_id,occurrence_id,attempt,status,idempotency_key,catch_up,requires_approval,queued_at) VALUES (?,?,?,?,?,?,?,?,?)',
      'run1', 'sch1', 'occ1', 1, 'queued', 'w563-idempotency-1', 0, 0, AT);

    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a1', AT, 't1', 'u1', 'synthetic.event', '{"n":1}');
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a2', AT, 't1', 'u1', 'synthetic.event', '{"n":2}');
    insert('INSERT INTO workforce_settings(key,value_json,updated_at) VALUES (?,?,?)',
      'synthetic.setting', '{"theme":"dark"}', AT);

    // Retained domain authorization/credential material (NOT in the explicit
    // exclusion list) — the rehearsal observes exactly whether it is restored.
    insert('INSERT INTO permission_grants(id,user_id,project_id,mode,scope_type,scope_id,ttl_seconds,metadata_json,created_at,expires_at,revoked_at,revoked_reason) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      'pg_active', 'u1', 'p1', 'full_admin', 'project_policy', 'p1', 3600, '{}', AT, '2030-01-01T00:00:00.000Z', null, null);
    insert('INSERT INTO permission_grants(id,user_id,project_id,mode,scope_type,scope_id,ttl_seconds,metadata_json,created_at,expires_at,revoked_at,revoked_reason) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      'pg_revoked', 'u1', 'p1', 'full_admin', 'project_policy', 'p1', 3600, '{}', AT, '2030-01-01T00:00:00.000Z', AT, 'W563_REVOKED_GRANT_REASON');
    insert('INSERT INTO spending_authorizations(id,scope,scope_id,category,max_amount_cents,expires_at,approved_by,created_at,revoked_at) VALUES (?,?,?,?,?,?,?,?,?)',
      'sp_revoked', 'project', 'p1', 'C', 100, '2030-01-01T00:00:00.000Z', 'u1', AT, AT);
    insert('INSERT INTO compute_nodes(id,owner_user_id,name,os,arch,status,last_heartbeat_at,worker_token_hash,worker_token_issued_at) VALUES (?,?,?,?,?,?,?,?,?)',
      'cn1', 'u1', 'Synthetic Node', 'macos', 'arm64', 'revoked', AT, WORKER_TOKEN_MARKER, AT);

    // Explicitly excluded identity/session/account/share rows (intentional loss).
    insert('INSERT INTO sessions(id,user_id,expires_at,revoked_at) VALUES (?,?,?,?)',
      's1', 'u1', '2030-01-01T00:00:00.000Z', AT);
    insert('INSERT INTO sessions(id,user_id,expires_at) VALUES (?,?,?)',
      's2', 'u1', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO invites(id,org_id,email,role,token_hash,expires_at,created_by) VALUES (?,?,?,?,?,?,?)',
      'i1', 'o1', 'invite@example.invalid', 'org_owner',
      'W563_INVITE_MARKER_0000000000000000000000000000000000', '2030-01-01T00:00:00.000Z', 'u1');
    insert('INSERT INTO pairing_tokens(id,user_id,token_hash,expires_at) VALUES (?,?,?,?)',
      'pt1', 'u1', 'W563_PAIRING_MARKER_000000000000000000000000000000000', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO remote_sessions(id,device_id,token_hash,expires_at) VALUES (?,?,?,?)',
      'rs1', 'd1', 'W563_REMOTE_SESSION_MARKER_000000000000000000000000000000000', '2030-01-01T00:00:00.000Z');

    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)',
      'acc_u1', 'u1', 'active', AT, AT);
    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)',
      'acc_u2', 'u2', 'active', AT, AT);
    insert('INSERT INTO shall_account_identities(id,account_id,issuer,subject,verified_at,created_at) VALUES (?,?,?,?,?,?)',
      'id1', 'acc_u1', 'W563_ISSUER_MARKER', 'W563_SUBJECT_MARKER', AT, AT);
    insert('INSERT INTO shall_account_memberships(id,account_id,organization_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      'accmem_o1_u1', 'acc_u1', 'o1', 'active', AT, AT);
    insert('INSERT INTO shall_account_membership_roles(membership_id,role,granted_at) VALUES (?,?,?)',
      'accmem_o1_u1', 'org_owner', AT);
    insert('INSERT INTO shall_account_sessions(id,account_id,token_hash,created_at,last_seen_at,idle_ttl_ms,idle_expires_at,absolute_expires_at) VALUES (?,?,?,?,?,?,?,?)',
      'as1', 'acc_u1', 'W563_ACCOUNT_SESSION_MARKER_00000000000000000000000000000000', AT, AT, 1000,
      '2030-01-01T00:00:00.000Z', '2030-01-02T00:00:00.000Z');
    insert('INSERT INTO shall_account_sessions(id,account_id,token_hash,created_at,last_seen_at,idle_ttl_ms,idle_expires_at,absolute_expires_at,revoked_at,revoked_reason) VALUES (?,?,?,?,?,?,?,?,?,?)',
      'as_rev', 'acc_u1', 'W563_ACCOUNT_SESSION_REVOKED_MARKER_00000000000000000000000000', AT, AT, 1000,
      '2030-01-01T00:00:00.000Z', '2030-01-02T00:00:00.000Z', AT, 'synthetic-revoked');
    insert('INSERT INTO shall_account_owner_proofs(id,owner_user_id,token_hash,issued_at,expires_at) VALUES (?,?,?,?,?)',
      'proof1', 'u1', 'W563_OWNER_PROOF_MARKER_0000000000000000000000000000000000', AT, '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO shall_account_migration_claims(id,legacy_user_id,account_id,issuer,subject,idempotency_key,status,identity_id,proof_token_hash,inventory_fingerprint,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      'claim1', 'u1', 'acc_u1', 'W563_ISSUER_MARKER', 'W563_SUBJECT_MARKER', 'idem-1', 'linked', 'id1',
      'W563_CLAIM_MARKER_000000000000000000000000000000000', 'synthetic-fingerprint', AT, AT);
    insert('INSERT INTO shall_account_migration_audit(id,at,event,claim_id,actor_user_id,account_id,detail_json) VALUES (?,?,?,?,?,?,?)',
      'ma1', AT, 'link_committed', 'claim1', 'u1', 'acc_u1', '{"marker":"W563_AUDIT_DETAIL_MARKER"}');
    insert('INSERT INTO shall_resource_shares(id,tenant_id,account_id,resource_type,resource_id,actions_json,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)',
      'share1', 't1', 'acc_u1', 'project', 'p1', '["read"]', 'acc_u2', AT);
    db.prepare('UPDATE shall_resource_shares SET revoked_at = ? WHERE id = ?').run(AT, 'share1');
    insert('INSERT INTO shall_resource_share_audit(id,at,event,share_id,tenant_id,account_id,resource_type,resource_id,actor_account_id,detail_json) VALUES (?,?,?,?,?,?,?,?,?,?)',
      'sa1', AT, 'share_created', 'share1', 't1', 'acc_u1', 'project', 'p1', 'acc_u2', '{"marker":"W563_SHARE_AUDIT_MARKER"}');
    insert('INSERT INTO shall_resource_share_audit(id,at,event,share_id,tenant_id,account_id,resource_type,resource_id,actor_account_id,detail_json) VALUES (?,?,?,?,?,?,?,?,?,?)',
      'sa2', AT, 'share_revoked', 'share1', 't1', 'acc_u1', 'project', 'p1', 'acc_u2', '{"marker":"W563_SHARE_MARKER"}');

    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function applyAccountSecurityFixture(db, mode) {
  if (mode === 'none') return;
  ensureAccountSecurityState(db, { accountId: 'acc_u1', at: AT });
  if (mode === 'not_recorded') return;
  grantAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_GRANT });
  if (mode === 'granted') return;
  if (mode === 'withdrawn') {
    withdrawAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_WITHDRAW });
    return;
  }
  if (mode === 'revoked') {
    revokeAccount(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_REVOKE });
    return;
  }
  if (mode === 'multi') {
    ensureAccountSecurityState(db, { accountId: 'acc_u2', at: AT });
    grantAccountConsent(db, { accountId: 'acc_u2', actor: 'owner:u2', at: T_GRANT });
    return;
  }
  throw new Error(`unknown account security fixture mode: ${mode}`);
}

function createFixture(t, { accountSecurity = 'none' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w563-disposable-restore-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const live = join(root, 'live-data');
  mkdirSync(live, { mode: 0o700 });
  const dbPath = join(live, 'shall-control-center.db');
  const db = openStore(dbPath);
  const ran = migrate(db);
  assert.equal(ran.length, EXPECTED_SCHEMA_VERSION, 'fixture applied all canonical migrations');
  seedDatabase(db);
  applyAccountSecurityFixture(db, accountSecurity);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  chmodSync(dbPath, 0o640);
  seedProfile(live, root);
  return { root, live, dbPath, outDir: join(root, 'archives') };
}

function mutateLiveDb(fixture, fn) {
  const db = new DatabaseSync(fixture.dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    return fn(db);
  } finally {
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* already checkpointed/read only */ }
    db.close();
  }
}

function backupFixture(fixture) {
  return createFullDatabaseBackup({
    dbPath: fixture.dbPath,
    dataDir: fixture.live,
    outDir: fixture.outDir,
    passphrase: PASSPHRASE,
    security: SECURITY,
    now: new Date(BACKUP_ISO),
  });
}

function captureThrow(fn) {
  try {
    fn();
    return { threw: false, code: null, message: null };
  } catch (error) {
    return {
      threw: true,
      code: error?.code ?? null,
      message: String(error?.message ?? error).slice(0, 500),
    };
  }
}

function countBlockers(report) {
  const counts = {};
  for (const blocker of report.blockers) {
    const suffix = String(blocker.code).replace(/^restoreDrill\//, '');
    counts[suffix] = (counts[suffix] ?? 0) + 1;
  }
  return counts;
}

function readReceipts(targetDir) {
  return readFileSync(join(targetDir, 'restore-audit', 'receipts.jsonl'), 'utf8')
    .trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function readReport(targetDir) {
  return JSON.parse(readFileSync(join(targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/')), 'utf8'));
}

/**
 * Rebuild a service-shaped archive from a decrypted service archive, keeping
 * all entries and the excluded-path placeholders so the manifest still matches
 * its meta except for the explicit mutation under test.
 */
function rebuildServiceArchive({ decrypted, verified, accountId, dropPaths = [], mutateFiles = null }) {
  let files = decrypted.files.map((file) => ({
    path: file.path,
    bytes: file.bytes,
    mode: file.mode,
    mtimeMs: file.mtimeMs,
  }));
  for (const excluded of verified.meta.profile.excluded) {
    files.push({ path: excluded.path, bytes: Buffer.alloc(0), mode: 0 });
  }
  if (Array.isArray(dropPaths) && dropPaths.length > 0) {
    files = files.filter((file) => !dropPaths.includes(file.path));
  }
  if (typeof mutateFiles === 'function') {
    files = files.map((file) => mutateFiles(file) ?? file);
  }
  const built = createEncryptedBackup({
    files,
    passphrase: PASSPHRASE,
    now: decrypted.createdAt,
    security: decrypted.security,
    schema: decrypted.schema,
    backupId: decrypted.backupId,
    accountId,
  });
  return built.archive;
}

function expectedSchema() {
  return {
    version: EXPECTED_SCHEMA_VERSION,
    supportedBackupVersions: [EXPECTED_SCHEMA_VERSION],
    migrations: EXPECTED_MIGRATIONS.slice(),
  };
}

function manifestFor({ fixture, profilePaths, profileId, targetDir = null, dbPath = null, isolated = false }) {
  return collectRestoreDrillManifest({
    profileId,
    profilePath: targetDir ?? realpathSync(fixture.live),
    dbPath: dbPath ?? fixture.dbPath,
    rootDir: targetDir ?? fixture.live,
    filePaths: profilePaths,
    isolated,
  });
}

function schemaAccountModelFacts(db) {
  const names = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((row) => row.name);
  const ledgerTables = [
    ACCOUNT_SECURITY_TABLES.state,
    ACCOUNT_SECURITY_TABLES.revocation,
    ACCOUNT_SECURITY_TABLES.audit,
  ];
  const epochColumns = [];
  for (const name of names) {
    const columns = db.prepare(`PRAGMA table_info("${String(name).replaceAll('"', '""')}")`).all();
    for (const column of columns) {
      if (/consent.*epoch|revocation.*epoch/i.test(column.name)) epochColumns.push(`${name}.${column.name}`);
    }
  }
  const ledgerRowCounts = {};
  for (const name of ledgerTables) {
    ledgerRowCounts[name] = names.includes(name)
      ? db.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get().c
      : null;
  }
  const migrationText = MIGRATION_FILES.map((file) => readFileSync(join(MIGRATIONS_DIR, file), 'utf8')).join('\n');
  return {
    migrationCount: db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c,
    migrationHead: db.prepare('SELECT version FROM schema_migrations ORDER BY rowid DESC LIMIT 1').get()?.version ?? null,
    accountSecurityTablesPresent: ledgerTables.filter((name) => names.includes(name)),
    ledgerRowCounts,
    epochColumns,
    migrationTextMentionsAccountEpoch: /consent_?epoch|revocation_?epoch|consentEpoch|revocationEpoch/i.test(migrationText),
  };
}

function wiringFacts() {
  const srcDir = join(HERE, '..', 'src');
  const all = [];
  const walk = (abs, rel) => {
    for (const name of readdirSync(abs).sort()) {
      const childAbs = join(abs, name);
      const childRel = rel ? `${rel}/${name}` : name;
      const stat = lstatSync(childAbs);
      if (stat.isDirectory()) { walk(childAbs, childRel); continue; }
      if (stat.isFile() && name.endsWith('.js')) all.push(childRel);
    }
  };
  walk(srcDir, '');
  const own = new Set(['isolatedRestoreService.js', 'restoreEvidenceAdapter.js']);
  const referrers = [];
  for (const rel of all) {
    if (own.has(rel)) continue;
    const text = readFileSync(join(srcDir, ...rel.split('/')), 'utf8');
    if (/\bisolatedRestoreService\b|\brestoreEvidenceAdapter\b/.test(text)) referrers.push(rel);
  }
  const serviceText = readFileSync(SERVICE_PATH, 'utf8');
  const adapterText = readFileSync(ADAPTER_PATH, 'utf8');
  const processPattern = /\b(?:child_process|worker_threads)\b|\bspawn\s*\(|\bexecFile\s*\(|\bfork\s*\(|\bexecSync\s*\(/;
  return {
    sourceJsFilesScanned: all.length,
    sourceFilesReferencingEitherModule: referrers,
    serviceImportsChildProcessOrWorker: processPattern.test(serviceText),
    adapterImportsChildProcessOrWorker: processPattern.test(adapterText),
    appServerClientImports: ['app.js', 'server.js', 'index.js', 'v3-client.js']
      .filter((name) => referrers.includes(name)),
  };
}

after(() => {
  if (!EVIDENCE_PATH) return;
  evidence.generatedAt = new Date().toISOString();
  let serialized = JSON.stringify(evidence, null, 2);
  serialized = serialized.split(PASSPHRASE).join('[redacted-synthetic-passphrase]');
  serialized = serialized.split(WRONG_PASSPHRASE).join('[redacted-synthetic-passphrase]');
  mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
  writeFileSync(EVIDENCE_PATH, `${serialized}\n`);
});

// ---------------------------------------------------------------------------
// 1. Clean backup -> isolated restore; exclusions, runtime evidence and the
//    baseline restoreDrill verdict (blocked with exactly 2 account blockers).
// ---------------------------------------------------------------------------
test('SW-563/R02 legacy no-ledger clean restore at post-0069: backup -> verify -> isolated restore, exclusions, measured loss, sealed runtime evidence; baseline still blocked exactly 2', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t);
  const liveBefore = treeFingerprint(fixture.live);
  const createStart = performance.now();
  const created = backupFixture(fixture);
  const createWallMs = performance.now() - createStart;
  assert.equal(created.ok, true);
  assert.equal(filesUnder(fixture.outDir).length, 1, 'only the encrypted archive remains in outDir');
  assertNoMarkers(created.archivePath, 'archive path text');
  assertNoMarkers(readFileSync(created.archivePath), 'encrypted archive bytes');
  assertNoMarkers(JSON.stringify(created.manifest), 'created manifest');
  assert.equal(created.summary.excludedFileCount, 4);

  const verifyStart = performance.now();
  const verified = verifyFullDatabaseBackup({ archivePath: created.archivePath, passphrase: PASSPHRASE });
  const verifyWallMs = performance.now() - verifyStart;
  assert.equal(verified.ok, true);
  assert.equal(verified.schema.version, EXPECTED_SCHEMA_VERSION);
  assert.equal(verified.summary.db.schemaVersion, EXPECTED_SCHEMA_VERSION);
  assert.equal(verified.summary.db.tableCount, 175);
  assert.equal(verified.summary.profileFileCount, PROFILE.length);
  assert.equal(verified.summary.excludedFileCount, 4);
  assert.deepEqual(verified.manifest.excluded.map((entry) => entry.path).sort(),
    ['.env', 'attachments/.env', 'attachments/credentials.json', 'credentials.json']);
  const profilePaths = verified.meta.profile.files.map((file) => file.path).sort();
  assert.deepEqual(profilePaths, PROFILE.map((file) => file.path).sort());
  assert.equal(verified.meta.profile.skipped.some((entry) => entry.path === 'attachments/link-out.txt' && entry.reason === 'symlink-not-followed'), true);

  const sourceBefore = manifestFor({ fixture, profilePaths, profileId: 'w563-source' });

  const restoreStart = performance.now();
  const restored = restoreFullDatabaseBackup({
    archivePath: created.archivePath,
    passphrase: PASSPHRASE,
    targetDir: join(fixture.root, 'live-data-isolated-restore'),
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(RESTORE_ISO),
  });
  const restoreWallMs = performance.now() - restoreStart;
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);
  assert.equal(restored.outcome, 'restored_and_schema_verified');
  assert.equal(restored.schema.status, 'up_to_date');
  assert.equal(restored.schema.migrationsBefore, EXPECTED_SCHEMA_VERSION);
  assert.equal(restored.schema.migrationsAfter, EXPECTED_SCHEMA_VERSION);
  assert.deepEqual(restored.schema.applied, []);
  assert.equal(restored.recoveryTime.status, 'measured');
  assert.ok(Number.isInteger(restored.recoveryTime.elapsedMs) && restored.recoveryTime.elapsedMs >= 0);
  assert.equal(
    Date.parse(restored.recoveryTime.finishedAt) - Date.parse(restored.recoveryTime.startedAt),
    restored.recoveryTime.elapsedMs,
  );
  assert.ok(restoreWallMs + 1 >= restored.recoveryTime.elapsedMs, 'harness wall window covers the service window');

  // Measured data loss / row+byte counts.
  const loss = restored.dataLoss;
  assert.equal(loss.status, 'measured');
  assert.equal(loss.unintendedRows, 0);
  assert.equal(loss.unintendedBytes, 0);
  assert.ok(loss.intentionalRows > 0);
  assert.ok(loss.intentionalBytes > 0);
  assert.equal(loss.rows, loss.intentionalRows + loss.unintendedRows);
  assert.equal(loss.bytes, loss.intentionalBytes + loss.unintendedBytes);
  assert.equal(restored.dataComparison.commonTablesDigestMatched, true);
  assert.equal(
    restored.dataComparison.source.rowCount - restored.dataComparison.restored.rowCount,
    loss.intentionalRows,
  );
  assert.equal(restored.dataComparison.unintendedLoss.rows, 0);
  assert.equal(restored.dataComparison.unintendedLoss.bytes, 0);
  assert.equal(restored.dataComparison.tablesAddedByMigration.length, 0);
  assert.equal(restored.profileFiles.restored, PROFILE.length);
  assert.equal(restored.profileFiles.excluded, 4);
  assert.equal(restored.profileFiles.skipped.some((entry) => entry.path === 'attachments/link-out.txt'), true);

  assert.equal(verifyRestoreAuditChain({ targetDir: restored.targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: restored.targetDir, passphrase: PASSPHRASE }).ok, true);

  const targetDir = restored.targetDir;
  const targetDbPath = join(targetDir, 'shall-control-center.db');
  const report = readReport(targetDir);
  assert.equal(report.schema, 'shall.isolated-full-restore.recovery-report.v1');
  assert.equal(report.runtimeSnapshot.sealed, true);

  // Live tree and archive are unchanged by verify + restore.
  assert.deepEqual(treeFingerprint(fixture.live), liveBefore);
  assert.equal(sha256Hex(readFileSync(created.archivePath)), created.archiveSha256);
  assertNoMarkersInTree(targetDir);
  assertNoMarkers(readFileSync(targetDbPath), 'restored DB bytes');

  // Restored DB: excluded account/session/share rows are all gone; retained
  // credential/authorization rows are observed explicitly.
  let db;
  let blockers = null;
  try {
    db = new DatabaseSync(targetDbPath, { readOnly: true });
    assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]), ['ok']);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    for (const name of EXCLUDED_TABLE_ROWS) {
      const count = db.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get().c;
      assert.equal(count, 0, `excluded table ${name} is empty after restore`);
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM users').get().c, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 1);

    const grants = db.prepare('SELECT id, revoked_at, revoked_reason FROM permission_grants ORDER BY id').all();
    assert.deepEqual(grants.map((row) => ({ id: row.id, revokedAt: row.revoked_at })), [
      { id: 'pg_active', revokedAt: RESTORE_ISO },
      { id: 'pg_revoked', revokedAt: AT },
    ]);
    assert.equal(grants.find((row) => row.id === 'pg_revoked').revoked_reason, 'W563_REVOKED_GRANT_REASON');
    assert.equal(
      grants.find((row) => row.id === 'pg_active').revoked_reason,
      'isolated restore: pending owner reconciliation',
    );
    const spending = db.prepare('SELECT id, revoked_at FROM spending_authorizations ORDER BY id').all()
      .map((row) => ({ id: row.id, revoked_at: row.revoked_at }));
    assert.deepEqual(spending, [{ id: 'sp_revoked', revoked_at: AT }]);
    const node = db.prepare('SELECT id, status, worker_token_hash FROM compute_nodes WHERE id = ?').get('cn1');
    assert.equal(node.status, 'revoked');
    assert.equal(node.worker_token_hash, null);
    assert.equal(db.prepare('SELECT worker_token_issued_at FROM compute_nodes WHERE id = ?').get('cn1').worker_token_issued_at, null);

    const devices = Object.fromEntries(
      db.prepare('SELECT id, state FROM devices ORDER BY id').all().map((row) => [row.id, row.state]),
    );
    assert.deepEqual(devices, { d1: 'revoked', d2: 'revoked', drev: 'revoked' });
    assert.deepEqual(
      db.prepare('SELECT id, revoked_at FROM devices ORDER BY id').all().map((row) => [row.id, row.revoked_at]),
      [['d1', RESTORE_ISO], ['d2', RESTORE_ISO], ['drev', AT]],
    );
    const hardenedSchedule = db.prepare('SELECT state, paused_at, pause_reason FROM schedules WHERE id = ?').get('sch1');
    assert.equal(hardenedSchedule.state, 'paused');
    assert.equal(hardenedSchedule.paused_at, RESTORE_ISO);
    assert.equal(hardenedSchedule.pause_reason, 'isolated restore: pending owner reconciliation');
    const hardenedRun = db.prepare('SELECT status, finished_at FROM schedule_runs WHERE id = ?').get('run1');
    assert.equal(hardenedRun.status, 'cancelled');
    assert.equal(hardenedRun.finished_at, RESTORE_ISO);
    const hardenedOccurrence = db.prepare('SELECT status, completed_at FROM schedule_occurrences WHERE id = ?').get('occ1');
    assert.equal(hardenedOccurrence.status, 'cancelled');
    assert.equal(hardenedOccurrence.completed_at, RESTORE_ISO);
    assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get('ap1').status, 'invalidated');

    // The actual target rows (not only the manifest copy) are hardened.
    assert.equal(report.hardening.schema, 'shall.isolated-full-restore.hardening.v1');
    assert.equal(report.hardening.applied, true);
    assert.equal(report.hardening.transactional, true);
    assert.equal(report.hardening.totals.rowsChanged, 8);
    assert.deepEqual(
      report.hardening.transformations.filter((entry) => entry.changedCount > 0)
        .map((entry) => [entry.table, entry.changedCount]),
      [['schedules', 1], ['schedule_runs', 1], ['schedule_occurrences', 1], ['devices', 2],
        ['approvals', 1], ['permission_grants', 1], ['compute_nodes', 1]],
    );
    const receiptLinesAfterHardening = readReceipts(targetDir);
    assert.equal(receiptLinesAfterHardening[1].hardening.totals.rowsChanged, 8);
    assert.equal(receiptLinesAfterHardening[1].hardening.applied, true);

    const accountFacts = schemaAccountModelFacts(db);
    assert.equal(accountFacts.migrationCount, EXPECTED_SCHEMA_VERSION);
    assert.equal(accountFacts.migrationHead, EXPECTED_MIGRATIONS[EXPECTED_MIGRATIONS.length - 1]);
    assert.deepEqual(accountFacts.accountSecurityTablesPresent, EXPECTED_ACCOUNT_SECURITY_TABLES);
    assert.deepEqual(accountFacts.ledgerRowCounts, {
      shall_account_security_state: 0,
      shall_account_revocation: 0,
      shall_account_security_audit: 0,
    });
    assert.deepEqual(accountFacts.epochColumns, EXPECTED_ACCOUNT_EPOCH_COLUMNS);
    assert.equal(accountFacts.migrationTextMentionsAccountEpoch, true);

    const manifest = report.runtimeManifest;
    assert.equal(manifest.runtime.sealed, true);
    assert.equal(manifest.runtime.pendingReconciliation, true);
    assert.deepEqual(manifest.runtime.counts, { schedules: 1, devices: 3, approvals: 1, inFlightWrites: 0 });
    const manifestSchedule = manifest.runtime.collections.schedules.find((row) => row.id === 'sch1');
    assert.equal(manifestSchedule.state, 'pending_reconciliation');
    assert.equal(manifestSchedule.active, false);
    assert.equal(manifestSchedule.enabled, false);
    assert.equal(manifestSchedule.nextRunAt, null);
    const manifestD1 = manifest.runtime.collections.devices.find((row) => row.id === 'd1');
    assert.equal(manifestD1.state, 'revoked');
    assert.equal(manifestD1.active, false);
    assert.equal(manifestD1.trusted, false);
    const manifestD2 = manifest.runtime.collections.devices.find((row) => row.id === 'd2');
    assert.equal(manifestD2.state, 'revoked');
    assert.equal(manifestD2.active, false);
    assert.equal(manifestD2.trusted, false);
    const manifestDev = manifest.runtime.collections.devices.find((row) => row.id === 'drev');
    assert.equal(manifestDev.state, 'revoked');
    const manifestD1Hardened = manifest.runtime.collections.devices.find((row) => row.id === 'd1');
    assert.equal(manifestD1Hardened.revokedAt, RESTORE_ISO);
    const durableJobs = manifest.runtime.durableJobs;
    assert.equal(durableJobs.sealed, true);
    assert.deepEqual(durableJobs.counts, {
      schedule_runs: 1, schedule_occurrences: 1,
      prompt_runs: 0, goals: 0, compute_leases: 0, task_leases: 0, game_build_jobs: 0,
      autopilot_runs: 0, agent_assignments: 0, handoff_packages: 0, worktrees: 0,
      watchdog_recovery_checkpoints: 0,
    });
    assert.deepEqual(durableJobs.collections.schedule_runs.map((record) => record.id), ['run1']);
    assert.deepEqual(durableJobs.collections.schedule_occurrences.map((record) => record.id), ['occ1']);
    for (const record of [...durableJobs.collections.schedule_runs, ...durableJobs.collections.schedule_occurrences]) {
      assert.equal(record.state, 'pending_reconciliation');
      assert.equal(record.active, false);
      assert.equal(record.pendingReconciliation, true);
      assert.equal(record.inFlight, false);
      assert.equal(record.replayable, false);
      assert.equal(record.status, 'cancelled');
    }

    // Independent evidence mapping / evaluator verdict.
    const sourceAfter = manifestFor({ fixture, profilePaths, profileId: 'w563-source' });
    const targetAfter = manifestFor({
      fixture, profilePaths, profileId: 'w563-target', targetDir, dbPath: targetDbPath, isolated: true,
    });
    const targetBefore = {
      profile: { profileId: 'w563-target', path: targetDir },
      isolated: true,
      files: [],
      data: { tables: [] },
    };
    const receipts = readReceipts(targetDir);
    assert.equal(receipts.length, 2);
    const evaluation = evaluateServiceRestoreEvidence({
      report,
      receipts,
      verifiedBackup: verified,
      sourceBefore,
      sourceAfter,
      targetBefore,
      targetAfter,
      sourceProfileId: 'w563-source',
      targetProfileId: 'w563-target',
      planId: 'w563-v10-r02-disposable-restore-rehearsal',
      expectedSchema: expectedSchema(),
      targetDir,
      passphrase: PASSPHRASE,
    }, { now: EVAL_NOW });
    const drill = evaluation.report;
    blockers = countBlockers(drill);
    assert.equal(drill.verdict, 'blocked');
    assert.equal(drill.ok, false);
    assert.deepEqual(blockers, { account_manifest_missing: 2 });
    assert.equal(drill.blockers.length, 2);
    assert.equal(drill.checks.runtime.ok, true);
    assert.equal(drill.checks.runtime.allInactive, true);
    assert.equal(drill.checks.security.ok, false);
    assert.equal(evaluation.input.sourceBefore.account, undefined);
    assert.equal(evaluation.input.targetAfter.account, undefined);
    assert.deepEqual(evaluation.input.targetAfter.runtime, manifest.runtime.collections);

    const resourcesBefore = process.getActiveResourcesInfo();
    const wiring = wiringFacts();
    const resourcesAfter = process.getActiveResourcesInfo();
    // w575 (merged after this rehearsal) wires the service/adapter through
    // v7RestoreWiring.js; this rehearsal's own scope is unchanged. Vanthor
    // data-compat (d60fef1e) also names both module paths in its compatibility
    // inventory (text references only, no import/wiring change).
    assert.deepEqual(wiring.sourceFilesReferencingEitherModule, ['v7RestoreWiring.js', 'vanthorDataCompat.js']);
    assert.equal(wiring.serviceImportsChildProcessOrWorker, false);
    assert.equal(wiring.adapterImportsChildProcessOrWorker, false);
    assert.ok(wiring.sourceJsFilesScanned > 10);
    assert.equal(resourcesAfter.includes('ChildProcess'), false);
    assert.equal(resourcesBefore.includes('ChildProcess'), false);

    evidence.scenarios.legacyNoLedgerRestoreBlocked2 = {
      ok: true,
      mode: 'post-0069 schema, zero account-security ledger rows (legacy/account-free evidence path)',
      timingsMs: {
        createWall: round3(createWallMs),
        verifyWall: round3(verifyWallMs),
        restoreWall: round3(restoreWallMs),
        serviceRecovery: restored.recoveryTime.elapsedMs,
      },
      archive: {
        bytes: created.bytes,
        sha256: created.archiveSha256,
        backupId: created.backupId,
        schemaVersion: verified.schema.version,
      },
      data: {
        source: restored.dataComparison.source,
        archivedAfterPolicy: restored.dataComparison.archivedAfterPolicy,
        restored: restored.dataComparison.restored,
        intentionalLoss: { rows: loss.intentionalRows, bytes: loss.intentionalBytes },
        unintendedLoss: { rows: loss.unintendedRows, bytes: loss.unintendedBytes },
        excludedTablesEmptied: EXCLUDED_TABLE_ROWS.length,
        excludedTableRowsRemoved: restored.dataComparison.intentionalExclusions.rows,
        excludedTableBytesRemoved: restored.dataComparison.intentionalExclusions.bytes,
        profileFilesRestored: restored.profileFiles.restored,
        profileFileBytes: restored.profileFiles.bytes,
        excludedSecretPaths: restored.profileFiles.excluded,
        skippedProfileEntries: restored.profileFiles.skipped.length,
      },
      migration: {
        before: restored.schema.migrationsBefore,
        after: restored.schema.migrationsAfter,
        applied: restored.schema.applied,
        status: restored.schema.status,
      },
      exclusions: {
        allExcludedTableCountsAfterRestore: Object.fromEntries(EXCLUDED_TABLE_ROWS.map((name) => [name, 0])),
        retainedRevokedPermissionGrant: { id: 'pg_revoked', revokedAt: AT },
        revokedByRestorePermissionGrant: { id: 'pg_active', revokedAt: RESTORE_ISO },
        retainedRevokedSpendingAuthorization: { id: 'sp_revoked', revokedAt: AT },
        scrubbedWorkerTokenHash: { table: 'compute_nodes', id: 'cn1', restored: false },
      },
      runtimeAfterRestore: {
        sealedManifestCollections: manifest.runtime.collections,
        sealedManifestCounts: manifest.runtime.counts,
        durableJobCounts: manifest.runtime.durableJobs.counts,
        dbSchedules: { sch1: 'paused' },
        dbScheduleRuns: { run1: 'cancelled' },
        dbScheduleOccurrences: { occ1: 'cancelled' },
        dbDevices: devices,
        dbApprovals: { ap1: 'invalidated' },
        runtimeRowsRewritten: true,
        hardeningTotals: restored.hardening.totals,
        schedulerProcessStartedByService: false,
        activeResourceTypesBefore: resourcesBefore,
        activeResourceTypesAfter: resourcesAfter,
      },
      baselineRestoreDrill: {
        verdict: drill.verdict,
        ok: drill.ok,
        blockerCount: drill.blockers.length,
        blockerCounts: blockers,
        checks: Object.fromEntries(Object.entries(drill.checks).map(([name, value]) => [name, value.ok])),
        blockers: drill.blockers.map((blocker) => blocker.code),
      },
      accountModelFacts: accountFacts,
      accountEvidenceEmitted: false,
      wiring,
      liveDataDirUnchanged: true,
      auditChainVerified: true,
      runtimeManifestVerified: true,
    };
  } finally {
    db?.close();
  }
  t.diagnostic(`legacy no-ledger: ${restored.recoveryTime.elapsedMs}ms service recovery; intentionalLoss=${loss.intentionalRows} rows/${loss.intentionalBytes} B; unintendedLoss=0; restoreDrill blocked ${JSON.stringify(blockers)}`);
});

// ---------------------------------------------------------------------------
// 1b. Post-0069 genuine account-security ledger: clean restore passes
//     restoreDrill with 0 blockers only because real product-db ledger rows
//     were retained and re-derived (not inferred, not caller-supplied).
// ---------------------------------------------------------------------------
test('SW-563/R02 genuine account ledger clean restore: product-db account evidence resolves both blockers (restoreDrill pass, 0 blockers)', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { accountSecurity: 'granted' });
  const liveBefore = treeFingerprint(fixture.live);
  const createStart = performance.now();
  const created = backupFixture(fixture);
  const createWallMs = performance.now() - createStart;
  assert.equal(created.ok, true);
  const verifyStart = performance.now();
  const verified = verifyFullDatabaseBackup({ archivePath: created.archivePath, passphrase: PASSPHRASE });
  const verifyWallMs = performance.now() - verifyStart;
  assert.equal(verified.ok, true);
  assert.equal(verified.schema.version, EXPECTED_SCHEMA_VERSION);
  assert.equal(verified.summary.db.tableCount, 175);
  const snapshotRows = (name) => verified.meta.db.snapshot.tables.find((row) => row.name === name)?.rows ?? null;
  assert.equal(snapshotRows('shall_account_security_state'), 1, 'archive carries the account security state row');
  assert.equal(snapshotRows('shall_account_security_audit'), 1, 'archive carries the consent audit row');
  assert.equal(snapshotRows('shall_account_revocation'), 0);
  assert.equal(snapshotRows('shall_accounts'), 0, 'account identity table remains excluded');
  assert.equal(snapshotRows('shall_account_sessions'), 0, 'account credentials/sessions remain excluded');
  const excludedTableNames = new Set(verified.meta.db.excludedTables.map((entry) => entry.name));
  for (const name of EXPECTED_ACCOUNT_SECURITY_TABLES) {
    assert.equal(excludedTableNames.has(name), false, `${name} is not an excluded table`);
  }

  const profilePaths = verified.meta.profile.files.map((file) => file.path).sort();
  const sourceBefore = manifestFor({ fixture, profilePaths, profileId: 'w563-ledger-source' });
  const restoreStart = performance.now();
  const restored = restoreFullDatabaseBackup({
    archivePath: created.archivePath,
    passphrase: PASSPHRASE,
    targetDir: join(fixture.root, 'ledger-target'),
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    accountId: 'acc_u1',
    now: new Date(RESTORE_ISO),
  });
  const restoreWallMs = performance.now() - restoreStart;
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);
  assert.equal(restored.outcome, 'restored_and_schema_verified');
  assert.equal(restored.schema.migrationsBefore, EXPECTED_SCHEMA_VERSION);
  assert.equal(restored.schema.migrationsAfter, EXPECTED_SCHEMA_VERSION);
  assert.deepEqual(restored.schema.applied, []);
  assert.equal(restored.recoveryTime.status, 'measured');

  const targetDir = restored.targetDir;
  const targetDbPath = join(targetDir, 'shall-control-center.db');
  const report = readReport(targetDir);
  const expectedAccount = { accountId: 'acc_u1', consentEpoch: 1, revocationEpoch: 0, revoked: [] };

  assert.equal(report.accountEvidence.schema, 'shall.isolated-full-restore.account-evidence.v1');
  assert.deepEqual(report.accountEvidence.provenance, { evidenceSource: 'product-db', productModel: 'present' });
  assert.equal(report.accountEvidence.accountId, 'acc_u1');
  assert.equal(report.accountEvidence.databaseFile, 'shall-control-center.db');
  for (const side of ['source', 'target']) {
    const manifest = report.accountEvidence[side];
    assert.equal(manifest.schema, 'shall.isolated-full-restore.account-manifest.v2');
    assert.equal(manifest.version, 2);
    assert.deepEqual(manifest.provenance, { evidenceSource: 'product-db', productModel: 'present' });
    assert.equal(manifest.side, side);
    assert.equal(manifest.binding.archiveSha256, report.archive.archiveSha256);
    assert.equal(manifest.binding.backupId, report.archive.backupId);
    assert.deepEqual(manifest.account, expectedAccount);
  }
  assert.equal(report.accountEvidence.source.ledger.consentState, 'granted');
  assert.equal(report.accountEvidence.source.ledger.lifecycleState, 'active');
  assert.equal(report.accountEvidence.source.ledger.ledgerDigest, report.accountEvidence.target.ledger.ledgerDigest);
  assert.equal(report.securitySnapshot.accountId, 'acc_u1');
  assert.equal(report.securitySnapshot.consentEpoch, 1);
  assert.equal(report.securitySnapshot.revocationEpoch, 0);
  assert.equal(restored.accountEvidence?.accountId, 'acc_u1');

  const authoritativeAccount = verifyRestoreAccountEvidence({ targetDir, passphrase: PASSPHRASE });
  assert.equal(authoritativeAccount.ok, true);
  assert.equal(authoritativeAccount.accountId, 'acc_u1');
  assert.deepEqual(authoritativeAccount.sourceAccount, expectedAccount);
  assert.deepEqual(authoritativeAccount.targetAccount, expectedAccount);
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);
  assert.deepEqual(treeFingerprint(fixture.live), liveBefore);
  assert.equal(sha256Hex(readFileSync(created.archivePath)), created.archiveSha256);
  assertNoMarkersInTree(targetDir);

  // Measured data loss / row+byte counts for the genuine-ledger fixture.
  const loss = restored.dataLoss;
  assert.equal(loss.status, 'measured');
  assert.equal(loss.unintendedRows, 0);
  assert.equal(loss.unintendedBytes, 0);
  assert.ok(loss.intentionalRows > 0);
  assert.ok(loss.intentionalBytes > 0);
  assert.equal(loss.rows, loss.intentionalRows + loss.unintendedRows);
  assert.equal(loss.bytes, loss.intentionalBytes + loss.unintendedBytes);
  assert.equal(restored.dataComparison.commonTablesDigestMatched, true);
  assert.equal(
    restored.dataComparison.source.rowCount - restored.dataComparison.restored.rowCount,
    loss.intentionalRows,
  );
  assert.equal(restored.dataComparison.unintendedLoss.rows, 0);
  assert.equal(restored.dataComparison.unintendedLoss.bytes, 0);

  const db = new DatabaseSync(targetDbPath, { readOnly: true });
  let restoredLedgerCounts;
  let accountFacts;
  try {
    for (const name of EXCLUDED_TABLE_ROWS) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get().c, 0, `${name} remains empty`);
    }
    restoredLedgerCounts = {
      shall_account_security_state: db.prepare('SELECT COUNT(*) AS c FROM shall_account_security_state').get().c,
      shall_account_revocation: db.prepare('SELECT COUNT(*) AS c FROM shall_account_revocation').get().c,
      shall_account_security_audit: db.prepare('SELECT COUNT(*) AS c FROM shall_account_security_audit').get().c,
      shall_accounts: db.prepare('SELECT COUNT(*) AS c FROM shall_accounts').get().c,
      shall_account_sessions: db.prepare('SELECT COUNT(*) AS c FROM shall_account_sessions').get().c,
    };
    assert.deepEqual(restoredLedgerCounts, {
      shall_account_security_state: 1,
      shall_account_revocation: 0,
      shall_account_security_audit: 1,
      shall_accounts: 0,
      shall_account_sessions: 0,
    });
    accountFacts = schemaAccountModelFacts(db);
    assert.deepEqual(accountFacts.accountSecurityTablesPresent, EXPECTED_ACCOUNT_SECURITY_TABLES);
    assert.deepEqual(accountFacts.ledgerRowCounts, {
      shall_account_security_state: restoredLedgerCounts.shall_account_security_state,
      shall_account_revocation: restoredLedgerCounts.shall_account_revocation,
      shall_account_security_audit: restoredLedgerCounts.shall_account_security_audit,
    });
    assert.equal(accountFacts.migrationCount, EXPECTED_SCHEMA_VERSION);
    assert.equal(accountFacts.migrationHead, EXPECTED_MIGRATIONS[EXPECTED_MIGRATIONS.length - 1]);
  } finally {
    db.close();
  }

  const sourceAfter = manifestFor({ fixture, profilePaths, profileId: 'w563-ledger-source' });
  const targetAfter = manifestFor({
    fixture, profilePaths, profileId: 'w563-ledger-target', targetDir, dbPath: targetDbPath, isolated: true,
  });
  const targetBefore = {
    profile: { profileId: 'w563-ledger-target', path: targetDir },
    isolated: true,
    files: [],
    data: { tables: [] },
  };
  const receipts = readReceipts(targetDir);
  assert.equal(receipts.length, 2);
  const evaluation = evaluateServiceRestoreEvidence({
    report,
    receipts,
    verifiedBackup: verified,
    sourceBefore,
    sourceAfter,
    targetBefore,
    targetAfter,
    sourceProfileId: 'w563-ledger-source',
    targetProfileId: 'w563-ledger-target',
    planId: 'w563-v10-r02-genuine-account-ledger-rehearsal',
    expectedSchema: expectedSchema(),
    targetDir,
    passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  const drill = evaluation.report;
  assert.equal(drill.verdict, 'pass');
  assert.equal(drill.ok, true);
  assert.deepEqual(drill.blockers, []);
  assert.equal(drill.checks.security.ok, true);
  assert.equal(drill.checks.security.accountId, 'acc_u1');
  assert.equal(drill.checks.security.consentEpochDelta, 0);
  assert.equal(drill.checks.security.revocationEpochDelta, 0);
  assert.equal(drill.checks.runtime.ok, true);
  assert.equal(drill.diff.identical, true);
  assert.deepEqual(evaluation.input.sourceBefore.account, expectedAccount);
  assert.deepEqual(evaluation.input.sourceAfter.account, expectedAccount);
  assert.deepEqual(evaluation.input.targetAfter.account, expectedAccount);
  const verifiedAccountInput = verifyServiceAccountEvidence(report, {
    sourceBefore,
    sourceAfter,
    targetAfter,
    targetDir,
    passphrase: PASSPHRASE,
  });
  assert.equal(verifiedAccountInput.ok, true);
  assert.equal(verifiedAccountInput.accountId, 'acc_u1');

  evidence.scenarios.genuineLedgerRestorePass = {
    ok: true,
    mode: 'post-0069 schema with genuine granted account-security ledger (product-db/present)',
    timingsMs: {
      createWall: round3(createWallMs),
      verifyWall: round3(verifyWallMs),
      restoreWall: round3(restoreWallMs),
      serviceRecovery: restored.recoveryTime.elapsedMs,
    },
    archive: {
      bytes: created.bytes,
      sha256: created.archiveSha256,
      backupId: created.backupId,
      schemaVersion: verified.schema.version,
    },
    data: {
      source: restored.dataComparison.source,
      archivedAfterPolicy: restored.dataComparison.archivedAfterPolicy,
      restored: restored.dataComparison.restored,
      intentionalLoss: { rows: loss.intentionalRows, bytes: loss.intentionalBytes },
      unintendedLoss: { rows: loss.unintendedRows, bytes: loss.unintendedBytes },
      excludedTablesEmptied: EXCLUDED_TABLE_ROWS.length,
      profileFilesRestored: restored.profileFiles.restored,
      profileFileBytes: restored.profileFiles.bytes,
    },
    migration: {
      before: restored.schema.migrationsBefore,
      after: restored.schema.migrationsAfter,
      applied: restored.schema.applied,
      status: restored.schema.status,
    },
    accountEvidence: {
      schema: report.accountEvidence.schema,
      provenance: report.accountEvidence.provenance,
      accountId: report.accountEvidence.accountId,
      sourceAccount: report.accountEvidence.source.account,
      targetAccount: report.accountEvidence.target.account,
      ledgerDigestMatches: report.accountEvidence.source.ledger.ledgerDigest
        === report.accountEvidence.target.ledger.ledgerDigest,
      sourceLedgerLifecycle: report.accountEvidence.source.ledger.lifecycleState,
      sourceLedgerConsent: report.accountEvidence.source.ledger.consentState,
      verifiedByVerifyRestoreAccountEvidence: true,
    },
    restoredLedgerCounts,
    accountModelFacts: accountFacts,
    restoreDrill: {
      verdict: drill.verdict,
      ok: drill.ok,
      blockerCount: drill.blockers.length,
      blockerCounts: countBlockers(drill),
      checks: Object.fromEntries(Object.entries(drill.checks).map(([name, value]) => [name, value.ok])),
    },
    auditChainVerified: true,
    runtimeManifestVerified: true,
    liveDataDirUnchanged: true,
  };
  t.diagnostic(`genuine ledger: ${restored.recoveryTime.elapsedMs}ms service recovery; intentionalLoss=${loss.intentionalRows} rows/${loss.intentionalBytes} B; unintendedLoss=0; restoreDrill verdict=${drill.verdict}, blockers=${drill.blockers.length}, provenance=product-db/present`);
});

// ---------------------------------------------------------------------------
// 2. Wrong key, tamper, truncated/partial/corrupt archives, stale security:
//    all refuse before/with no target left; cleanup allows a clean retry.
// ---------------------------------------------------------------------------
test('SW-563/R02 wrong key/tamper/truncated/partial/corrupt archives leave no target; failed-path cleanup allows a clean retry', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t);
  const liveBefore = treeFingerprint(fixture.live);
  const created = backupFixture(fixture);
  const verifyOk = verifyFullDatabaseBackup({ archivePath: created.archivePath, passphrase: PASSPHRASE });
  assert.equal(verifyOk.ok, true);
  const originalBytes = readFileSync(created.archivePath);
  const originalSha = sha256Hex(originalBytes);
  const decrypted = decryptEncryptedBackup(originalBytes, PASSPHRASE);
  const negDir = join(fixture.root, 'negatives');
  mkdirSync(negDir, { mode: 0o700 });
  const mutatedFiles = [
    {
      name: 'tamperedLastByte',
      archive: (() => {
        const b = Buffer.from(originalBytes);
        b[b.length - 1] ^= 0x01;
        return b;
      })(),
      expectedCodes: ['ERR_BACKUP_AUTH_FAILED'],
    },
    {
      name: 'truncatedHalf',
      archive: originalBytes.subarray(0, Math.floor(originalBytes.length / 2)),
      expectedPrefix: 'ERR_BACKUP_',
    },
    {
      name: 'emptyFile',
      archive: Buffer.alloc(0),
      expectedPrefix: 'ERR_BACKUP_',
    },
    {
      name: 'garbageBytes',
      archive: Buffer.from('this is not a shallenc archive\n'.repeat(3)),
      expectedPrefix: 'ERR_BACKUP_',
    },
    {
      name: 'partialMissingDatabaseEntry',
      archive: rebuildServiceArchive({
        decrypted, verified: verifyOk, dropPaths: ['restore-meta/database.sqlite'],
      }),
      expectedCodes: [E.ARCHIVE_NOT_FULL_DATABASE],
    },
    {
      name: 'partialMissingMetaEntry',
      archive: rebuildServiceArchive({
        decrypted, verified: verifyOk, dropPaths: ['restore-meta/manifest.json'],
      }),
      expectedCodes: [E.ARCHIVE_NOT_FULL_DATABASE],
    },
    {
      name: 'corruptDatabasePayload',
      archive: rebuildServiceArchive({
        decrypted,
        verified: verifyOk,
        mutateFiles: (file) => (file.path === 'restore-meta/database.sqlite'
          ? { ...file, bytes: file.bytes.subarray(0, Math.max(1, file.bytes.length - 199)) }
          : null),
      }),
      expectedPrefix: 'ERR_RESTORE_',
    },
    {
      name: 'corruptMetaJson',
      archive: rebuildServiceArchive({
        decrypted,
        verified: verifyOk,
        mutateFiles: (file) => (file.path === 'restore-meta/manifest.json'
          ? { ...file, bytes: Buffer.from('{"format":', 'utf8') }
          : null),
      }),
      expectedCodes: [E.ARCHIVE_META_MISMATCH],
    },
  ];

  const cases = [
    { name: 'wrongPassphrase', archivePath: created.archivePath, passphrase: WRONG_PASSPHRASE, expectedPrefix: 'ERR_BACKUP_' },
  ];
  for (const item of mutatedFiles) {
    const archivePath = join(negDir, `${item.name}.shallenc`);
    writeFileSync(archivePath, item.archive, { mode: 0o600 });
    cases.push({
      name: item.name,
      archivePath,
      passphrase: PASSPHRASE,
      expectedCodes: item.expectedCodes,
      expectedPrefix: item.expectedPrefix,
    });
  }

  const results = [];
  for (const item of cases) {
    const target = join(fixture.root, `negative-target-${item.name}`);
    const verifiedAttempt = captureThrow(() => verifyFullDatabaseBackup({
      archivePath: item.archivePath, passphrase: item.passphrase,
    }));
    assert.equal(verifiedAttempt.threw, true, `${item.name}: verify must throw`);
    const restoredAttempt = captureThrow(() => restoreFullDatabaseBackup({
      archivePath: item.archivePath,
      passphrase: item.passphrase,
      targetDir: target,
      liveDataDir: fixture.live,
      confirm: true,
      currentSecurity: SECURITY,
      now: new Date(RESTORE_ISO),
    }));
    assert.equal(restoredAttempt.threw, true, `${item.name}: restore must throw`);
    if (item.expectedCodes) {
      assert.ok(item.expectedCodes.includes(restoredAttempt.code),
        `${item.name}: expected ${item.expectedCodes.join('/')} got ${restoredAttempt.code}`);
    } else {
      assert.match(String(restoredAttempt.code), new RegExp(`^${item.expectedPrefix}`),
        `${item.name}: unexpected code ${restoredAttempt.code}`);
    }
    assert.equal(existsSync(target), false, `${item.name}: no target remains after refusal`);
    results.push({
      name: item.name,
      verifyCode: verifiedAttempt.code,
      restoreCode: restoredAttempt.code,
      targetAbsent: true,
    });
    assert.deepEqual(treeFingerprint(fixture.live), liveBefore, `${item.name}: live dataDir untouched`);
    assert.equal(sha256Hex(readFileSync(created.archivePath)), originalSha, `${item.name}: original archive untouched`);
  }

  // A current-security epoch ahead of the backup and an unknown current
  // revocation both fail closed before target creation.
  const staleEpochTarget = join(fixture.root, 'negative-target-stale-security-epoch');
  const staleEpoch = captureThrow(() => restoreFullDatabaseBackup({
    archivePath: created.archivePath,
    passphrase: PASSPHRASE,
    targetDir: staleEpochTarget,
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: { ...SECURITY, epochs: { ...SECURITY.epochs, access: SECURITY.epochs.access + 1 } },
    now: new Date(RESTORE_ISO),
  }));
  assert.equal(staleEpoch.code, E.SECURITY_EPOCH_STALE);
  assert.equal(existsSync(staleEpochTarget), false);

  const unknownRevocationTarget = join(fixture.root, 'negative-target-unknown-revocation');
  const unknownRevocation = captureThrow(() => restoreFullDatabaseBackup({
    archivePath: created.archivePath,
    passphrase: PASSPHRASE,
    targetDir: unknownRevocationTarget,
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: {
      ...SECURITY,
      revoked: [...SECURITY.revoked, { id: 'device:unknown-after-backup', subject: 'unknown-after-backup' }],
    },
    now: new Date(RESTORE_ISO),
  }));
  assert.equal(unknownRevocation.code, E.SECURITY_EPOCH_STALE);
  assert.equal(existsSync(unknownRevocationTarget), false);

  // Failed-path cleanup: first use a wrong key at the retry path (no target),
  // then restore the real archive into that same brand-new path.
  const retryTarget = join(fixture.root, 'retry-target');
  const wrongBeforeRetry = captureThrow(() => restoreFullDatabaseBackup({
    archivePath: created.archivePath,
    passphrase: WRONG_PASSPHRASE,
    targetDir: retryTarget,
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(RESTORE_ISO),
  }));
  assert.equal(wrongBeforeRetry.code, 'ERR_BACKUP_AUTH_FAILED');
  assert.equal(existsSync(retryTarget), false);
  const retry = restoreFullDatabaseBackup({
    archivePath: created.archivePath,
    passphrase: PASSPHRASE,
    targetDir: retryTarget,
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(RESTORE_ISO),
  });
  assert.equal(retry.ok, true);
  assert.equal(retry.complete, true);
  assert.equal(verifyRestoreAuditChain({ targetDir: retry.targetDir }).ok, true);

  // A second restore into the now-existing target is refused and leaves it untouched.
  const retryFingerprint = treeFingerprint(retryTarget);
  const existingTarget = captureThrow(() => restoreFullDatabaseBackup({
    archivePath: created.archivePath,
    passphrase: PASSPHRASE,
    targetDir: retryTarget,
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(RESTORE_ISO),
  }));
  assert.equal(existingTarget.code, E.TARGET_EXISTS);
  assert.deepEqual(treeFingerprint(retryTarget), retryFingerprint);

  assert.deepEqual(treeFingerprint(fixture.live), liveBefore);
  assert.equal(sha256Hex(readFileSync(created.archivePath)), originalSha);
  assert.equal(readdirSync(fixture.outDir).length, 1);

  evidence.scenarios.wrongKeyTamperTruncatedPartialCorrupt = {
    ok: true,
    negativeCases: results,
    securityGate: {
      staleEpochCode: staleEpoch.code,
      unknownRevocationCode: unknownRevocation.code,
      targetAbsent: true,
    },
    cleanupRetry: {
      wrongKeyBeforeRetryCode: wrongBeforeRetry.code,
      retrySucceeded: retry.ok === true && retry.complete === true,
      retryServiceRecoveryMs: retry.recoveryTime.elapsedMs,
      secondRestoreExistingTargetCode: existingTarget.code,
      existingTargetUnchanged: true,
      liveDataDirUnchanged: true,
      originalArchiveUnchanged: true,
    },
  };
  t.diagnostic(`negative controls: ${results.length} archive cases + 2 stale-security cases all refused; cleanup retry succeeded; existing target refused`);
});

// ---------------------------------------------------------------------------
// 3. Interrupted migration through the service's `migrations` seam; the brand
//    new target is removed and a clean retry into the same path succeeds.
// ---------------------------------------------------------------------------
test('SW-563/R02 interrupted/partial migration seam removes the isolated target and retry succeeds', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t);
  const liveBefore = treeFingerprint(fixture.live);
  const created = backupFixture(fixture);
  const archiveSha = sha256Hex(readFileSync(created.archivePath));
  assert.equal(created.ok, true);

  const results = [];
  let firstFailedTarget = null;

  // Case A: a migration callback writes partial schema changes and then throws.
  const partialThrowTarget = join(fixture.root, 'migration-target-throw');
  firstFailedTarget = partialThrowTarget;
  const partialThrow = captureThrow(() => restoreFullDatabaseBackup({
    archivePath: created.archivePath,
    passphrase: PASSPHRASE,
    targetDir: partialThrowTarget,
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(RESTORE_ISO),
    migrations: (db) => {
      db.exec('CREATE TABLE w563_interrupted_probe (id TEXT PRIMARY KEY)');
      db.exec('INSERT INTO w563_interrupted_probe(id) VALUES (\'partial\')');
      db.prepare('INSERT INTO schema_migrations(version) VALUES (?)').run('9999_w563_interrupted');
      throw new Error('synthetic w563 migration interrupted after partial write');
    },
  }));
  assert.equal(partialThrow.code, E.MIGRATION_FAILED);
  assert.equal(existsSync(partialThrowTarget), false, 'partial-migration target directory removed');
  results.push({
    name: 'callbackThrowsAfterPartialWrite',
    code: partialThrow.code,
    targetAbsent: true,
    message: partialThrow.message,
  });

  // Case B: the callback reports an applied migration that is not recorded in
  // schema_migrations; the post-migration schema equality check must refuse.
  const mismatchTarget = join(fixture.root, 'migration-target-mismatch');
  const mismatch = captureThrow(() => restoreFullDatabaseBackup({
    archivePath: created.archivePath,
    passphrase: PASSPHRASE,
    targetDir: mismatchTarget,
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(RESTORE_ISO),
    migrations: (db) => {
      db.exec('CREATE TABLE w563_claimed_migration_probe (id TEXT PRIMARY KEY)');
      return ['9999_w563_claimed_but_not_recorded'];
    },
  }));
  assert.equal(mismatch.code, E.SCHEMA_MISMATCH);
  assert.equal(existsSync(mismatchTarget), false, 'schema-mismatch target directory removed');
  results.push({
    name: 'callbackReturnsUnrecordedAppliedMigration',
    code: mismatch.code,
    targetAbsent: true,
    message: mismatch.message,
  });

  // Case C: a callback that applies schema changes but reports none is NOT
  // refused if the schema_migrations list is unchanged (added tables are
  // allowed by the migration-on comparison). Record this observed seam limit
  // in the evidence and remove the target explicitly afterwards.
  // (No assertion that this is accepted; the check is only that a clean retry
  // below remains unaffected.)
  const silentTarget = join(fixture.root, 'migration-target-silent-add');
  const silent = captureThrow(() => restoreFullDatabaseBackup({
    archivePath: created.archivePath,
    passphrase: PASSPHRASE,
    targetDir: silentTarget,
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(RESTORE_ISO),
    migrations: (db) => {
      db.exec('CREATE TABLE w563_silent_migration_probe (id TEXT PRIMARY KEY)');
      return [];
    },
  }));
  const silentTargetCreated = existsSync(silentTarget);
  // This is informational: the service currently accepts an unregistered
  // migration callback's added table. Do not rely on it; record it honestly.
  if (silentTargetCreated) rmSync(silentTarget, { recursive: true, force: true });

  assert.equal(captureThrow(() => verifyFullDatabaseBackup({
    archivePath: created.archivePath, passphrase: PASSPHRASE,
  })).threw, false);
  assert.deepEqual(treeFingerprint(fixture.live), liveBefore);
  assert.equal(sha256Hex(readFileSync(created.archivePath)), archiveSha);

  // Clean retry into the same target path that the failed migration removed.
  const retry = restoreFullDatabaseBackup({
    archivePath: created.archivePath,
    passphrase: PASSPHRASE,
    targetDir: partialThrowTarget,
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(RESTORE_ISO),
  });
  assert.equal(retry.ok, true);
  assert.equal(retry.complete, true);
  assert.equal(retry.schema.status, 'up_to_date');
  assert.deepEqual(retry.schema.applied, []);
  assert.equal(verifyRestoreAuditChain({ targetDir: retry.targetDir }).ok, true);
  const db = new DatabaseSync(join(retry.targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name = 'w563_interrupted_probe'").get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, EXPECTED_SCHEMA_VERSION);
  } finally {
    db.close();
  }
  assert.deepEqual(treeFingerprint(fixture.live), liveBefore);
  assert.equal(sha256Hex(readFileSync(created.archivePath)), archiveSha);

  evidence.scenarios.interruptedMigration = {
    ok: true,
    seam: 'restoreFullDatabaseBackup({ migrations }) callback (sync)',
    cases: results,
    silentAddedTableObservation: {
      callbackReturnedApplied: [],
      restoreAccepted: silent.threw === false,
      code: silent.code,
      targetCreated: silentTargetCreated,
      meaning: 'A migration callback that adds a table but records no schema_migrations row is accepted because schema_migrations is unchanged and added tables are allowed. A future integrator must use the canonical runner or record every applied migration; this is a seam limitation, not a product migration.',
    },
    retryIntoRemovedTarget: {
      succeeded: retry.ok === true && retry.complete === true,
      serviceRecoveryMs: retry.recoveryTime.elapsedMs,
      schemaStatus: retry.schema.status,
    },
    cleanup: {
      failedTargetAbsent: true,
      liveDataDirUnchanged: true,
      originalArchiveUnchanged: true,
    },
  };
  t.diagnostic(`migration seam: ${results.map((item) => item.code).join(', ')} with target cleanup; retry ok; silent-add accepted=${silent.threw === false}`);
});

// ---------------------------------------------------------------------------
// 4. Post-0069 genuine account ledger identity / consent / revocation gates:
//    wrong account scope, multi-account ambiguity, not-recorded/withdrawn
//    consent, revoked lifecycle and post-backup epoch/revocation changes all
//    fail closed. The account-bound envelope tag is still refused.
// ---------------------------------------------------------------------------
test('SW-563/R02 post-0069 account identity/ledger gates: wrong account scope, multi-account scope, consent/lifecycle and post-backup revocation fail closed', {
  timeout: 300_000,
}, (t) => {
  const failed = (label, code, extra = {}) => {
    assert.equal(code, extra.expectedCode, `${label}: ${code}`);
    assert.equal(extra.targetAbsent, true, `${label}: target must be absent after refusal`);
    return { code, targetAbsent: true };
  };
  const attempt = (fixture, created, label, extra = {}) => {
    const targetDir = join(fixture.root, `gate-${label}`);
    const result = captureThrow(() => restoreFullDatabaseBackup({
      archivePath: created.archivePath,
      passphrase: PASSPHRASE,
      targetDir,
      liveDataDir: fixture.live,
      confirm: true,
      currentSecurity: SECURITY,
      now: new Date(RESTORE_ISO),
      ...extra,
    }));
    return { ...result, targetDir, targetAbsent: existsSync(targetDir) === false };
  };

  // Wrong account scope: the single-account ledger carries only acc_u1.
  const singleFixture = createFixture(t, { accountSecurity: 'granted' });
  const singleCreated = backupFixture(singleFixture);
  const wrongScope = attempt(singleFixture, singleCreated, 'wrong-account-scope', { accountId: 'acc_u2' });
  assert.equal(wrongScope.threw, true);
  const wrongScopeResult = failed('wrong-account-scope', wrongScope.code, {
    expectedCode: E.ACCOUNT_SECURITY_SCOPE_MISMATCH,
    targetAbsent: wrongScope.targetAbsent,
  });

  // Multi-account ledger: no explicit accountId is ambiguous; the explicit
  // accountId selects the genuine ledger for acc_u2 and yields product-db
  // evidence for that account only.
  const multiFixture = createFixture(t, { accountSecurity: 'multi' });
  const multiCreated = backupFixture(multiFixture);
  const ambiguous = attempt(multiFixture, multiCreated, 'multi-account-ambiguous');
  assert.equal(ambiguous.threw, true);
  const ambiguousResult = failed('multi-account-ambiguous', ambiguous.code, {
    expectedCode: E.ACCOUNT_SECURITY_SCOPE_REQUIRED,
    targetAbsent: ambiguous.targetAbsent,
  });
  const scopedTarget = join(multiFixture.root, 'multi-account-acc-u2-target');
  const scoped = restoreFullDatabaseBackup({
    archivePath: multiCreated.archivePath,
    passphrase: PASSPHRASE,
    targetDir: scopedTarget,
    liveDataDir: multiFixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    accountId: 'acc_u2',
    now: new Date(RESTORE_ISO),
  });
  assert.equal(scoped.ok, true);
  assert.equal(scoped.complete, true);
  assert.equal(scoped.report.accountEvidence.accountId, 'acc_u2');
  assert.deepEqual(scoped.report.accountEvidence.source.account, {
    accountId: 'acc_u2', consentEpoch: 1, revocationEpoch: 0, revoked: [],
  });
  assert.equal(verifyRestoreAccountEvidence({ targetDir: scoped.targetDir, passphrase: PASSPHRASE }).ok, true);

  // Consent/state gates on genuine ledger rows.
  const notRecordedFixture = createFixture(t, { accountSecurity: 'not_recorded' });
  const notRecorded = attempt(notRecordedFixture, backupFixture(notRecordedFixture), 'not-recorded-consent');
  assert.equal(notRecorded.code, E.ACCOUNT_SECURITY_CONSENT_REQUIRED);
  assert.equal(notRecorded.targetAbsent, true);

  const withdrawnFixture = createFixture(t, { accountSecurity: 'withdrawn' });
  const withdrawn = attempt(withdrawnFixture, backupFixture(withdrawnFixture), 'withdrawn-consent');
  assert.equal(withdrawn.code, E.ACCOUNT_SECURITY_CONSENT_REQUIRED);
  assert.equal(withdrawn.targetAbsent, true);

  const revokedFixture = createFixture(t, { accountSecurity: 'revoked' });
  const revoked = attempt(revokedFixture, backupFixture(revokedFixture), 'revoked-lifecycle');
  assert.equal(revoked.code, E.ACCOUNT_SECURITY_REVOKED);
  assert.equal(revoked.targetAbsent, true);

  // Source advances after the backup: a revocation and a consent epoch
  // regression must both fail closed (the archive is stale for that account).
  const revokedAfterFixture = createFixture(t, { accountSecurity: 'granted' });
  const revokedAfterCreated = backupFixture(revokedAfterFixture);
  mutateLiveDb(revokedAfterFixture, (db) => {
    revokeAccount(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_REVOKE });
  });
  const revokedAfter = attempt(revokedAfterFixture, revokedAfterCreated, 'revoked-after-backup');
  assert.equal(revokedAfter.code, E.ACCOUNT_SECURITY_REVOKED);
  assert.equal(revokedAfter.targetAbsent, true);

  const regressedAfterFixture = createFixture(t, { accountSecurity: 'granted' });
  const regressedAfterCreated = backupFixture(regressedAfterFixture);
  mutateLiveDb(regressedAfterFixture, (db) => {
    withdrawAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_WITHDRAW });
    grantAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_REGANT });
  });
  const regressedAfter = attempt(regressedAfterFixture, regressedAfterCreated, 'epoch-regressed-after-backup');
  assert.equal(regressedAfter.code, E.ACCOUNT_SECURITY_EPOCH_REGRESSED);
  assert.equal(regressedAfter.targetAbsent, true);

  const corruptAfterFixture = createFixture(t, { accountSecurity: 'granted' });
  const corruptAfterCreated = backupFixture(corruptAfterFixture);
  mutateLiveDb(corruptAfterFixture, (db) => {
    db.exec('DROP TRIGGER trg_shall_account_security_audit_no_delete');
    db.prepare('DELETE FROM shall_account_security_audit WHERE account_id = ?').run('acc_u1');
  });
  const corruptAfter = attempt(corruptAfterFixture, corruptAfterCreated, 'corrupt-ledger-after-backup');
  assert.equal(corruptAfter.code, E.ACCOUNT_SECURITY_LEDGER_INVALID);
  assert.equal(corruptAfter.targetAbsent, true);

  // Envelope accountId remains forbidden: genuine account identity lives in
  // the product-db ledger, not in an account-bound envelope. Re-encrypting a
  // valid ledger archive with only accountId added is refused.
  const boundFixture = createFixture(t, { accountSecurity: 'granted' });
  const boundCreated = backupFixture(boundFixture);
  const boundVerified = verifyFullDatabaseBackup({
    archivePath: boundCreated.archivePath, passphrase: PASSPHRASE,
  });
  assert.equal(boundVerified.ok, true);
  const decrypted = decryptEncryptedBackup(readFileSync(boundCreated.archivePath), PASSPHRASE);
  const accountBoundBytes = rebuildServiceArchive({
    decrypted, verified: boundVerified, accountId: 'acc_w563_wrong_account',
  });
  const accountBoundPath = join(boundFixture.root, 'account-bound.shallenc');
  writeFileSync(accountBoundPath, accountBoundBytes, { mode: 0o600 });
  const boundVerify = captureThrow(() => verifyFullDatabaseBackup({
    archivePath: accountBoundPath, passphrase: PASSPHRASE,
  }));
  assert.equal(boundVerify.code, E.ARCHIVE_META_MISMATCH);
  const boundTarget = join(boundFixture.root, 'account-bound-target');
  const boundRestore = captureThrow(() => restoreFullDatabaseBackup({
    archivePath: accountBoundPath,
    passphrase: PASSPHRASE,
    targetDir: boundTarget,
    liveDataDir: boundFixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    accountId: 'acc_u1',
    now: new Date(RESTORE_ISO),
  }));
  assert.equal(boundRestore.code, E.ARCHIVE_META_MISMATCH);
  assert.equal(existsSync(boundTarget), false);

  evidence.scenarios.genuineAccountGates = {
    ok: true,
    wrongAccountScope: wrongScopeResult,
    multiAccountScope: {
      ambiguousCode: ambiguousResult.code,
      ambiguousTargetAbsent: true,
      explicitAccountId: 'acc_u2',
      explicitRestoreOk: scoped.ok === true,
      explicitAccountEvidenceAccountId: scoped.report.accountEvidence.accountId,
      explicitAccount: scoped.report.accountEvidence.source.account,
      explicitRestoreAccountEvidenceVerified: true,
    },
    consentAndLifecycleGates: {
      notRecordedCode: notRecorded.code,
      withdrawnCode: withdrawn.code,
      revokedCode: revoked.code,
      allTargetsAbsent: [notRecorded, withdrawn, revoked].every((entry) => entry.targetAbsent === true),
    },
    sourceAdvancedAfterBackup: {
      revokedCode: revokedAfter.code,
      epochRegressedCode: regressedAfter.code,
      corruptLedgerCode: corruptAfter.code,
      allTargetsAbsent: [revokedAfter, regressedAfter, corruptAfter].every((entry) => entry.targetAbsent === true),
    },
    accountBoundEnvelopeRejected: {
      verifyCode: boundVerify.code,
      restoreCode: boundRestore.code,
      targetAbsent: true,
      meaning: 'The isolated full-database archive must be account-free (envelope accountId null); genuine identity is in the product-db account-security ledger, not in an account-bound envelope.',
    },
  };
  t.diagnostic(`post-0069 account gates: wrong-scope=${wrongScope.code}, ambiguous=${ambiguous.code}, consent=${withdrawn.code}, revoked=${revoked.code}, epoch-regressed=${regressedAfter.code}; multi-account explicit acc_u2 ok; account-bound envelope ${boundVerify.code}`);
});
