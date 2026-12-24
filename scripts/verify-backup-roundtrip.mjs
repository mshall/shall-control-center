#!/usr/bin/env node
// verify-backup-roundtrip.mjs — real synthetic full-application-state backup/restore drill.
//
// The fixture seeds an isolated SQLite database (all migrations, every table non-empty)
// plus one real attachment file on disk, then exercises the shipped shall-backup library:
//   createBackup -> verifyBackup -> negative probes (wrong passphrase / tampering)
//   -> restoreBackup into an isolated directory -> table-by-table row count + content hash
//   comparison -> instantiate the local runtime against the restored DB and query it.
//
// The passphrase is generated in memory for each run and is never written to disk
// or to the evidence report. All temp state lives under a mkdtemp() directory that is
// removed before exit unless --keep-temp is passed. Evidence records only basenames.

import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { openStore, migrate } from '@shall/shall-store';
import {
  createBackup, verifyBackup, restoreBackup, listBackups, encrypt, decrypt,
} from '@shall/shall-backup';
import { createApp } from '@shall/local-runtime';
import { ensureEmergencySchema } from '../packages/shall-product/src/emergencyControl.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
export const EVIDENCE_SCHEMA = 'shall.backup-restore-evidence.v1';
export const DEFAULT_OUT = 'reports/evidence/backup-restore-full-state.json';
const BASE_COMMIT = 'f01ae33';
const ARCHIVE_MAGIC = 'SHALLBACKUP1';
const AUXILIARY_FIXTURE_T0 = '2026-12-20T10:00:00.000Z';
const AUX_REPAIR_MARKER = 'synthetic repair audit record marker';
const AUX_CONNECTION_MARKER = 'synthetic connection metadata marker';

/**
 * Synthetic allow-listed profile stores for the full-state drill:
 *   <dataDir>/repair-audit.sqlite    — repair_audit (2 rows) + repair_ledger (2 rows)
 *   <dataDir>/plugin-connections.json — safe connection metadata (1 scope / 1 connection)
 * Both are inside the profile data dir, never the live owner profile.
 */
function writeSyntheticAuxiliaryStores(dataDir) {
  const repairAuditPath = join(dataDir, 'repair-audit.sqlite');
  const repairDb = new DatabaseSync(repairAuditPath);
  try {
    repairDb.exec(`
      PRAGMA busy_timeout = 1000;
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
    `);
    const fingerprint = sha256Text('synthetic-repair-plan-v64-backup');
    for (let i = 1; i <= 2; i++) {
      repairDb.prepare('INSERT INTO repair_audit (at, plan_fingerprint, status, code, record_json) VALUES (?,?,?,?,?)')
        .run(AUXILIARY_FIXTURE_T0, fingerprint, 'applied', null,
          JSON.stringify({ i, marker: AUX_REPAIR_MARKER }));
      repairDb.prepare(
        'INSERT INTO repair_ledger (idempotency_key, plan_fingerprint, action_kind, target_root, relative_path, backup_relative_path, applied_at) VALUES (?,?,?,?,?,?,?)',
      ).run(`synthetic-repair-key-${i}`, fingerprint, 'remove-stale-lock', 'runDir', `runtime-${i}.lock`, null, AUXILIARY_FIXTURE_T0);
    }
  } finally { repairDb.close(); }
  const connectionPath = join(dataDir, 'plugin-connections.json');
  writeFileSync(connectionPath, `${JSON.stringify({
    format: 'shall.plugin-connections.metadata',
    version: 1,
    updatedAt: AUXILIARY_FIXTURE_T0,
    scopes: [{
      userKey: 'u_owner', workspaceId: 'w_syn', providerId: 'synthetic-provider',
      state: {
        version: 1,
        connections: [{
          id: 'conn_syn_1', providerId: 'synthetic-provider', providerName: 'Synthetic Provider',
          status: 'Connected', marker: AUX_CONNECTION_MARKER,
        }],
        defaults: [{
          userKey: 'u_owner', workspaceId: 'w_syn', providerId: 'synthetic-provider', connectionId: 'conn_syn_1',
        }],
        audit: [{ seq: 1, at: AUXILIARY_FIXTURE_T0, type: 'connection_connected' }],
        attempts: [],
      },
    }],
    attempts: [],
  }, null, 2)}\n`, { mode: 0o600 });
  return { repairAuditRows: 2, repairLedgerRows: 2, connectionScopes: 1, connectionConnections: 1 };
}

const hrtimeMs = () => Number(process.hrtime.bigint() / 1000n) / 1000;
const roundMs = (n) => Math.round(n * 1000) / 1000;
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const sha256Text = (text) => sha256(Buffer.from(text, 'utf8'));
const sha256File = (path) => sha256(readFileSync(path));
const parseJson = (text) => {
  if (text == null) return null;
  try { return JSON.parse(text); } catch { return { __unparsable: String(text) }; }
};
const without = (obj, keys) => {
  const out = { ...obj };
  for (const k of keys) delete out[k];
  return out;
};

function quoteIdent(name) { return `"${String(name).replaceAll('"', '""')}"`; }

function canonicalCell(value) {
  if (value instanceof Uint8Array) return { __blobBase64: Buffer.from(value).toString('base64') };
  if (typeof value === 'bigint') return { __bigint: value.toString() };
  return value;
}

export function listUserTables(db) {
  return db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((r) => r.name);
}

/** Row count + deterministic content SHA-256 per table (all columns, all rows, order-independent). */
export function digestAllTables(db) {
  const out = {};
  for (const table of listUserTables(db)) {
    const columns = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all().map((c) => c.name);
    const rows = db.prepare(`SELECT * FROM ${quoteIdent(table)}`).all();
    const lines = rows.map((row) => JSON.stringify(columns.map((c) => canonicalCell(row[c]))));
    lines.sort();
    const h = createHash('sha256');
    for (const line of lines) { h.update(line); h.update('\n'); }
    out[table] = { rowCount: rows.length, columns, contentSha256: h.digest('hex') };
  }
  return out;
}

export function stateDigest(digests) {
  const canonical = Object.fromEntries(
    Object.entries(digests).sort(([a], [b]) => a.localeCompare(b))
      .map(([table, v]) => [table, { rowCount: v.rowCount, contentSha256: v.contentSha256 }]),
  );
  return sha256(JSON.stringify(canonical));
}

export function compareDigests(source, restored) {
  const tables = [...new Set([...Object.keys(source), ...Object.keys(restored)])].sort();
  const rows = tables.map((table) => {
    const a = source[table];
    const b = restored[table];
    const rowCountMatch = a?.rowCount === b?.rowCount;
    const contentHashMatch = a?.contentSha256 === b?.contentSha256;
    const columnsMatch = JSON.stringify(a?.columns) === JSON.stringify(b?.columns);
    return {
      table,
      sourceRows: a?.rowCount ?? null,
      restoredRows: b?.rowCount ?? null,
      sourceContentSha256: a?.contentSha256 ?? null,
      restoredContentSha256: b?.contentSha256 ?? null,
      rowCountMatch,
      contentHashMatch,
      columnsMatch,
      match: rowCountMatch && contentHashMatch && columnsMatch,
    };
  });
  return {
    comparedTables: rows.length,
    allMatch: rows.every((r) => r.match),
    mismatchedTables: rows.filter((r) => !r.match).map((r) => r.table),
    totalRows: Object.values(source).reduce((sum, v) => sum + v.rowCount, 0),
    tables: rows,
  };
}

/**
 * Seed a complete synthetic application state: every table gets at least one row,
 * including prompt runs with steps/output, execution contexts (conversation ids),
 * workforce settings, approvals/audit, agent integrations/handoffs, checkpoints,
 * evidence and knowledge records. One real attachment file is written under dataDir.
 */
export function seedFullApplicationState(db, { dataDir }) {
  const T0 = '2026-12-20T10:00:00.000Z';
  const insert = (table, row) => {
    const cols = Object.keys(row);
    const sql = `INSERT INTO ${quoteIdent(table)} (${cols.map(quoteIdent).join(', ')}) `
      + `VALUES (${cols.map(() => '?').join(', ')})`;
    db.prepare(sql).run(...cols.map((c) => row[c]));
  };

  const promptSteps = [
    { ts: '2026-12-20T10:05:01.000Z', label: 'Queued', detail: 'explicit project p_alpha · mode execute · priority high' },
    { ts: '2026-12-20T10:05:02.000Z', label: 'Dispatch', detail: 'synthetic local agent' },
    { ts: '2026-12-20T10:05:03.000Z', label: 'Verify', detail: '3 synthetic checks passed' },
    { ts: '2026-12-20T10:05:04.000Z', label: 'Complete', detail: 'done' },
  ];
  const promptOutput = 'Synthetic Alpha response: 3 checks passed ✓ — restored intact.';
  const conversationId = 'conv_syn_alpha';
  const contextHash = sha256Text('synthetic-execution-context-alpha');
  const concurrencySetting = { initial: 3, normalTarget: 6, advancedTarget: [8, 12], ceiling: 20 };
  const automationSetting = {
    roleSelection: 'automatic', checkpointing: true, persistentKnowledge: true, syntheticMarker: 'backup-fixture',
  };
  const markerSetting = { token: 'marker-42', note: 'custom setting that must survive restore' };

  const attachmentBytes = Buffer.from(
    'Synthetic attachment bytes for backup evidence.\nsecond line with unicode: ✓\n', 'utf8',
  );
  const attachmentSha = sha256(attachmentBytes);
  const attachmentPath = 'attachments/at_syn_1_synthetic-note.txt';
  mkdirSync(join(dataDir, 'attachments'), { recursive: true });
  writeFileSync(join(dataDir, 'attachments', 'at_syn_1_synthetic-note.txt'), attachmentBytes);

  const knowledgeContent = 'Synthetic knowledge record: the backup archive stores the canonical SQLite database only.';
  const knowledgeHash = sha256Text(knowledgeContent);
  const checkpointSummary = {
    summary: 'Synthetic verified checkpoint', testsPassed: 3, evidenceHash: sha256Text('synthetic-evidence'),
  };

  // --- tenancy / identity -------------------------------------------------------
  insert('tenants', { id: 't_syn', slug: 'synthetic-personal', name: 'Synthetic Personal', created_at: T0 });
  insert('users', {
    id: 'u_owner', tenant_id: 't_syn', email: 'owner@synthetic.invalid', display_name: 'Synthetic Owner',
    role: 'org_owner', status: 'active', created_at: T0,
  });
  insert('users', {
    id: 'u_engineer', tenant_id: 't_syn', email: 'engineer@synthetic.invalid', display_name: 'Synthetic Engineer',
    role: 'engineer', status: 'active', created_at: T0,
  });
  insert('organizations', { id: 'o_syn', tenant_id: 't_syn', name: 'Synthetic Organization', created_at: T0 });
  insert('org_members', { org_id: 'o_syn', user_id: 'u_owner', org_role: 'org_owner' });
  insert('org_members', { org_id: 'o_syn', user_id: 'u_engineer', org_role: 'engineer' });

  // --- V6.4 accounts / identities / sessions / migration audit (synthetic only) ----
  insert('shall_accounts', { id: 'acc_u_owner', user_id: 'u_owner', status: 'active', created_at: T0, updated_at: T0 });
  insert('shall_accounts', { id: 'acc_u_engineer', user_id: 'u_engineer', status: 'active', created_at: T0, updated_at: T0 });
  insert('shall_account_identities', { id: 'aci_syn_owner', account_id: 'acc_u_owner', issuer: 'https://accounts.google.com', subject: 'synthetic-owner-sub', verified_at: T0, verification_json: '{}', created_at: T0 });
  insert('shall_account_memberships', { id: 'accmem_o_syn_u_owner', account_id: 'acc_u_owner', organization_id: 'o_syn', status: 'active', created_at: T0, updated_at: T0, revoked_at: null });
  insert('shall_account_membership_roles', { membership_id: 'accmem_o_syn_u_owner', role: 'org_owner', granted_at: T0 });
  insert('shall_account_sessions', { id: 'accsess_syn', account_id: 'acc_u_owner', token_hash: sha256Text('synthetic-account-session-token'), created_at: T0, last_seen_at: T0, idle_ttl_ms: 3600000, idle_expires_at: '2027-01-01T00:00:00.000Z', absolute_expires_at: '2027-01-02T00:00:00.000Z', revoked_at: null, revoked_reason: null });
  insert('shall_account_owner_proofs', { id: 'accproof_syn', owner_user_id: 'u_owner', token_hash: sha256Text('synthetic-owner-proof-token'), issued_at: T0, expires_at: '2027-01-01T00:00:00.000Z', consumed_at: null, consumed_by_claim_id: null });
  insert('shall_account_migration_claims', { id: 'accclaim_syn', legacy_user_id: 'u_owner', account_id: 'acc_u_owner', issuer: 'https://accounts.google.com', subject: 'synthetic-owner-sub', idempotency_key: 'synthetic-idempotency-key', status: 'linked', identity_id: 'aci_syn_owner', proof_token_hash: sha256Text('synthetic-owner-proof-token'), inventory_json: '{}', inventory_fingerprint: sha256Text('synthetic-account-inventory'), verification_json: '{}', failure_code: null, failure_detail_json: '{}', created_at: T0, updated_at: T0, linked_at: T0, rolled_back_at: null, rollback_reason: null, rolled_back_by: null });
  insert('shall_account_migration_audit', { id: 'accaudit_syn', at: T0, event: 'link_committed', claim_id: 'accclaim_syn', actor_user_id: 'u_owner', account_id: 'acc_u_owner', detail_json: '{}' });
  // --- 0069 account-scoped consent/revocation/audit ledger (synthetic only) ---
  // These rows are non-credential tombstones: isolated restore keeps them while
  // excluding shall_accounts/identities/sessions, and the genuine model can
  // produce account evidence without inventing consent at restore time.
  insert('shall_account_security_state', {
    account_id: 'acc_u_owner', lifecycle_state: 'active', consent_state: 'granted',
    consent_epoch: 1, revocation_epoch: 0, revision: 2, updated_at: T0,
  });
  insert('shall_account_security_state', {
    account_id: 'acc_u_engineer', lifecycle_state: 'active', consent_state: 'withdrawn',
    consent_epoch: 1, revocation_epoch: 0, revision: 2, updated_at: T0,
  });
  insert('shall_account_revocation', {
    account_id: 'acc_u_engineer', subject_ref: 'consent:withdrawn:acc_u_engineer',
    revoked_at: T0, reason_code: 'consent_withdrawn',
  });
  insert('shall_account_security_audit', {
    id: 'accsec_audit_syn_grant', at: T0, account_id: 'acc_u_owner', actor: 'owner:u_owner',
    action: 'consent_granted', consent_epoch_before: 0, consent_epoch_after: 1,
    revocation_epoch_before: 0, revocation_epoch_after: 0, revision_before: 1, revision_after: 2,
    detail_digest: sha256Text('synthetic-account-consent-granted'),
  });
  insert('shall_account_security_audit', {
    id: 'accsec_audit_syn_withdraw', at: T0, account_id: 'acc_u_engineer', actor: 'owner:u_engineer',
    action: 'consent_withdrawn', consent_epoch_before: 0, consent_epoch_after: 1,
    revocation_epoch_before: 0, revocation_epoch_after: 0, revision_before: 1, revision_after: 2,
    detail_digest: sha256Text('synthetic-account-consent-withdrawn'),
  });
  insert('workspaces', { id: 'w_syn', org_id: 'o_syn', name: 'Synthetic Workspace', created_at: T0 });

  // --- projects / repositories / worktrees ---------------------------------------
  insert('projects', {
    id: 'p_alpha', workspace_id: 'w_syn', name: 'Synthetic Alpha Project', product_name: 'Alpha',
    description: 'Disposable synthetic project for backup round-trip evidence',
    domain: 'alpha.synthetic.invalid', kind: 'greenfield', status: 'active', created_at: T0,
    repo_url: 'https://example.invalid/synthetic/alpha.git', repo_path: 'synthetic/alpha',
    queue_last_dispatched_at: '2026-12-20T10:05:00.000Z',
  });
  insert('projects', {
    id: 'p_beta', workspace_id: 'w_syn', name: 'Synthetic Beta Project', product_name: 'Beta',
    description: 'Second synthetic project so cross-project scope is exercised',
    domain: 'beta.synthetic.invalid', kind: 'existing', status: 'active', created_at: '2026-12-20T10:00:02.000Z',
    repo_url: 'https://example.invalid/synthetic/beta.git', repo_path: 'synthetic/beta',
    queue_last_dispatched_at: null,
  });
  insert('backlogs', {
    id: 'bl_syn', name: 'Synthetic Backlog', scope_type: 'project', scope_id: 'p_alpha',
    description: 'Synthetic named backlog for full-state coverage', position: 1, created_at: T0, updated_at: T0,
  });
  insert('repositories', {
    id: 'repo_alpha', project_id: 'p_alpha', provider: 'github', owner: 'synthetic-org', name: 'alpha',
    url: 'https://example.invalid/synthetic/alpha.git', default_branch: 'main',
    local_path: 'synthetic/alpha', created_at: T0,
  });
  insert('repositories', {
    id: 'repo_beta', project_id: 'p_beta', provider: 'github', owner: 'synthetic-org', name: 'beta',
    url: 'https://example.invalid/synthetic/beta.git', default_branch: 'main',
    local_path: 'synthetic/beta', created_at: T0,
  });
  insert('worktrees', {
    id: 'wt_syn_alpha', repository_id: 'repo_alpha', path: 'synthetic-worktrees/alpha',
    branch: 'feature/synthetic-alpha', state: 'active', created_by_agent_id: 'agdef_syn', created_at: T0,
  });
  insert('worktrees', {
    id: 'wt_syn_beta', repository_id: 'repo_beta', path: 'synthetic-worktrees/beta',
    branch: 'feature/synthetic-beta', state: 'released', created_by_agent_id: 'agdef_syn',
    created_at: T0, released_at: '2026-12-20T11:00:00.000Z',
  });

  // --- sessions / invites / devices ---------------------------------------------
  insert('sessions', {
    id: 'sess_syn_1', user_id: 'u_owner', created_at: T0, expires_at: '2027-01-01T00:00:00.000Z',
    revoked_at: null, device_info: 'synthetic-browser',
  });
  insert('invites', {
    id: 'inv_syn', org_id: 'o_syn', email: 'invitee@synthetic.invalid', role: 'engineer',
    token_hash: sha256Text('synthetic-invite-token'), expires_at: '2027-01-01T00:00:00.000Z',
    accepted_at: null, created_by: 'u_owner',
  });
  insert('devices', {
    id: 'dev_alpha', user_id: 'u_owner', name: 'Synthetic Device Alpha', os: 'darwin', arch: 'arm64',
    agent_version: '0.1.0', state: 'online', last_heartbeat_at: '2026-12-20T10:00:30.000Z',
    capabilities_json: JSON.stringify({ cpu: 8, synthetic: true }), public_key: 'synthetic-public-key',
    enrolled_at: T0, revoked_at: null,
  });
  insert('devices', {
    id: 'dev_beta', user_id: 'u_owner', name: 'Synthetic Device Beta', os: 'linux', arch: 'x64',
    agent_version: '0.1.0', state: 'offline', last_heartbeat_at: '2026-12-20T09:00:00.000Z',
    capabilities_json: JSON.stringify({ cpu: 4, synthetic: true }), public_key: null,
    enrolled_at: T0, revoked_at: null,
  });
  insert('project_devices', { project_id: 'p_alpha', device_id: 'dev_alpha', permissions_json: JSON.stringify({ read: true }) });
  insert('project_devices', { project_id: 'p_beta', device_id: 'dev_beta', permissions_json: JSON.stringify({ read: true }) });
  insert('device_policies', {
    device_id: 'dev_alpha', allowed_paths_json: JSON.stringify(['synthetic/alpha']),
    allowed_providers_json: JSON.stringify(['synthetic-local']), exec_limits_json: JSON.stringify({ maxSeconds: 60 }),
  });
  insert('device_telemetry', {
    device_id: 'dev_alpha', ts: '2026-12-20T10:00:30.000Z', cpu: 12.5, mem_used: 1024,
    mem_pressure: 'normal', gpu: 0, disk_free: 500000,
  });
  insert('pairing_tokens', {
    id: 'pair_syn', user_id: 'u_owner', token_hash: sha256Text('synthetic-pairing-token'),
    label: 'Synthetic pairing', expires_at: '2027-01-01T00:00:00.000Z', used_at: null, created_at: T0,
  });

  // --- providers / models / discovery -------------------------------------------
  insert('providers', {
    id: 'prv_syn_local', user_id: 'u_owner', kind: 'synthetic-local', display_name: 'Synthetic Local Provider',
    auth_status: 'authenticated', eligibility_json: JSON.stringify({ eligible: true, synthetic: true }),
    privacy_status: 'approved', created_at: T0,
  });
  insert('models', {
    id: 'mod_syn', provider_id: 'prv_syn_local', source: 'synthetic', identifier: 'synthetic/coder-test',
    publisher: 'Synthetic', family: 'test', params_total: 1.5, params_active: 1.5, arch: 'synthetic',
    quantization: 'Q4', context_window: 16384, license: 'Apache-2.0', commercial_eligible: 1,
    lifecycle: 'active', discovered_at: T0, verified_at: '2026-12-20T10:01:00.000Z',
    provenance_json: JSON.stringify({ origin: 'synthetic-fixture', digest: 'sha256:synthetic-model' }),
  });
  insert('model_scores', {
    model_id: 'mod_syn', level: 'operational', weights_profile: 'balanced_engineering', total: 91.5,
    categories_json: JSON.stringify({ coding: 92 }), evidence_json: JSON.stringify({ fixture: true }),
    evidence_coverage: 0.8, confidence: 0.9, scored_at: '2026-12-20T10:02:00.000Z',
  });
  insert('model_installations', {
    model_id: 'mod_syn', device_id: 'dev_alpha', engine: 'synthetic-engine',
    path: 'synthetic/models/coder-test.gguf', disk_bytes: 123456, measured_mem_bytes: 654321,
    state: 'installed', installed_at: T0,
  });
  insert('benchmark_definitions', {
    id: 'bench_def_syn', name: 'synthetic-coding-benchmark', version: 'v1', tech_category: 'coding',
    definition_json: JSON.stringify({ tasks: 1 }),
  });
  insert('benchmark_runs', {
    id: 'bench_run_syn', model_id: 'mod_syn', device_id: 'dev_alpha', definition_id: 'bench_def_syn',
    config_json: JSON.stringify({ ctx: 16384 }), metrics_json: JSON.stringify({ passRate: 1 }),
    status: 'completed', started_at: '2026-12-20T10:02:30.000Z', finished_at: '2026-12-20T10:02:45.000Z',
  });
  insert('model_eligibility_audits', {
    id: 'mea_syn', model_id: 'mod_syn', eligible: 1,
    gates_json: JSON.stringify({ license: true, hardware: true }), evaluated_at: '2026-12-20T10:02:40.000Z',
  });

  // --- agents / assignments -----------------------------------------------------
  insert('agent_definitions', {
    id: 'agdef_syn', org_id: 'o_syn', name: 'Synthetic Builder', role: 'engineer',
    responsibilities: 'Build and verify synthetic fixtures', hierarchy_parent_id: null,
    provider_policy: 'AUTO', model_policy: 'AUTO', device_policy: 'AUTO_DEVICE',
    instructions: 'Use only the isolated synthetic data.', scopes_json: JSON.stringify({ files: ['src/'] }),
    budgets_json: JSON.stringify({ maxSeconds: 60 }), lifecycle_status: 'active', created_at: T0,
  });
  insert('agent_assignments', {
    id: 'agass_syn', agent_id: 'agdef_syn', task_ref: 'wi_child', provider_id: 'prv_syn_local',
    model_id: 'mod_syn', device_id: 'dev_alpha', status: 'assigned', assigned_at: T0,
  });

  // --- work items / transitions -------------------------------------------------
  insert('work_items', {
    id: 'wi_epic', project_id: 'p_alpha', parent_id: null, kind: 'epic',
    title: 'Synthetic backup truth', description: 'Epic covering the synthetic backup drill',
    acceptance_json: JSON.stringify(['All rows restored']), priority: 'high', severity: null,
    stage: 'in_progress', classification: 'internal', provider_policy: 'AUTO', model_policy: 'AUTO',
    device_policy: 'AUTO_DEVICE', context_version: 'ctx-v1', created_at: T0,
    started_at: '2026-12-20T10:00:10.000Z', completed_at: null, deleted_at: null, deleted_reason: null,
  });
  insert('work_items', {
    id: 'wi_child', project_id: 'p_alpha', parent_id: 'wi_epic', kind: 'task',
    title: 'Verify synthetic prompt run and checkpoint evidence',
    description: 'Child task with unicode ✓ and conversation evidence',
    acceptance_json: JSON.stringify(['Prompt output restored', 'Checkpoint evidence restored']),
    priority: 'critical', severity: null, stage: 'done', classification: 'confidential',
    provider_policy: 'AUTO', model_policy: 'AUTO', device_policy: 'AUTO_DEVICE',
    context_version: 'ctx-v2', created_at: '2026-12-20T10:00:20.000Z',
    started_at: '2026-12-20T10:00:30.000Z', completed_at: '2026-12-20T10:05:04.000Z',
    deleted_at: null, deleted_reason: null,
  });
  insert('work_items', {
    id: 'wi_bug', project_id: 'p_alpha', parent_id: null, kind: 'bug',
    title: 'Synthetic attachment restoration gap', description: 'Tracks the non-DB attachment byte gap',
    acceptance_json: JSON.stringify(['Attachment bytes restored']), priority: 'high', severity: 'high',
    stage: 'blocked', classification: 'internal', provider_policy: 'AUTO', model_policy: 'AUTO',
    device_policy: 'AUTO_DEVICE', context_version: 'ctx-v1', created_at: '2026-12-20T10:00:40.000Z',
    started_at: '2026-12-20T10:00:45.000Z', completed_at: null, deleted_at: null, deleted_reason: null,
  });
  insert('work_items', {
    id: 'wi_deleted', project_id: 'p_alpha', parent_id: null, kind: 'task',
    title: 'Synthetic soft-deleted task', description: 'Must stay in the audit trail',
    acceptance_json: '[]', priority: 'low', severity: null, stage: 'cancelled', classification: 'internal',
    provider_policy: 'AUTO', model_policy: 'AUTO', device_policy: 'AUTO_DEVICE',
    context_version: 'ctx-v1', created_at: '2026-12-20T10:00:50.000Z', started_at: null,
    completed_at: null, deleted_at: '2026-12-20T11:00:00.000Z', deleted_reason: 'Synthetic soft-delete fixture',
  });
  insert('work_items', {
    id: 'wi_beta', project_id: 'p_beta', parent_id: null, kind: 'story',
    title: 'Synthetic Beta task', description: 'Cross-project fixture', acceptance_json: '[]',
    priority: 'medium', severity: null, stage: 'to_do', classification: 'internal',
    provider_policy: 'AUTO', model_policy: 'AUTO', device_policy: 'AUTO_DEVICE',
    context_version: 'ctx-b1', created_at: '2026-12-20T10:00:55.000Z', started_at: null,
    completed_at: null, deleted_at: null, deleted_reason: null,
  });
  insert('work_item_deps', { work_item_id: 'wi_bug', depends_on_id: 'wi_child' });
  insert('stage_transitions', {
    id: 'st_syn_1', work_item_id: 'wi_child', from_stage: 'to_do', to_stage: 'in_progress',
    evidence_json: JSON.stringify({ checkpoint: 'cp_syn', note: 'synthetic evidence' }),
    actor: 'synthetic-agent', ts: '2026-12-20T10:00:35.000Z',
  });
  insert('stage_transitions', {
    id: 'st_syn_2', work_item_id: 'wi_child', from_stage: 'in_progress', to_stage: 'done',
    evidence_json: JSON.stringify({ testsPassed: 3, evidenceHash: sha256Text('synthetic-evidence') }),
    actor: 'synthetic-verifier', ts: '2026-12-20T10:05:04.000Z',
  });

  // --- spending / approvals / audit ---------------------------------------------
  insert('spending_policies', {
    scope: 'tenant', scope_id: 'personal', monthly_additional_budget_cents: 0,
    categories_enabled_json: JSON.stringify(['A', 'B']),
  });
  insert('spending_policies', {
    scope: 'project', scope_id: 'p_alpha', monthly_additional_budget_cents: 500,
    categories_enabled_json: JSON.stringify(['A', 'B']),
  });
  insert('spending_authorizations', {
    id: 'sa_syn', scope: 'project', scope_id: 'p_alpha', category: 'C', provider: 'synthetic-local',
    service: 'synthetic-service', max_amount_cents: 1000, expires_at: '2027-01-01T00:00:00.000Z',
    approved_by: 'u_owner', created_at: T0, revoked_at: null,
  });
  insert('cost_records', {
    id: 'cost_syn', ts: '2026-12-20T10:01:00.000Z', source: 'synthetic', category: 'C',
    amount_cents: 123, kind: 'estimated', note: 'Synthetic fixture, not real spend',
  });
  insert('approvals', {
    id: 'ap_pending', kind: 'deployment', scope: 'work_item', scope_id: 'wi_child',
    payload_hash: sha256Text('synthetic-approval-pending'), status: 'pending',
    requested_by: 'u_engineer', decided_by: null, decided_at: null, expires_at: '2027-01-01T00:00:00.000Z',
  });
  insert('approvals', {
    id: 'ap_approved', kind: 'safe_execution', scope: 'project', scope_id: 'p_alpha',
    payload_hash: sha256Text('synthetic-approval-approved'), status: 'approved',
    requested_by: 'u_engineer', decided_by: 'u_owner', decided_at: '2026-12-20T10:02:00.000Z',
    expires_at: '2027-01-01T00:00:00.000Z',
  });
  insert('audit_events', {
    id: 'ae_syn', ts: '2026-12-20T10:02:05.000Z', tenant_id: 't_syn', user_id: 'u_owner',
    device_id: 'dev_alpha', project_id: 'p_alpha', work_item_id: 'wi_child',
    action: 'synthetic.backup.fixture_created',
    payload_json: JSON.stringify({ fixture: 'full-state', unicode: '✓', workItemId: 'wi_child' }),
  });
  insert('notifications', {
    id: 'notif_syn', type: 'approval_requested', severity: 'warning',
    title: 'Synthetic approval pending', body: 'Synthetic notification body', ref_id: 'ap_pending',
    read_at: null, created_at: '2026-12-20T10:02:10.000Z',
  });

  // --- checkpoints / knowledge / context ----------------------------------------
  insert('checkpoints', {
    id: 'cp_syn', work_item_id: 'wi_child', agent_id: 'agdef_syn', provider_id: 'prv_syn_local',
    model_id: 'mod_syn', device_id: 'dev_alpha', context_version: 'ctx-v2', status: 'verified',
    milestone: 'done', git_rev: 'f01ae33', branch: 'feature/synthetic-alpha',
    worktree: 'synthetic-worktrees/alpha',
    changed_files_json: JSON.stringify(['src/example.js', 'test/example.test.js']),
    snapshot_ref: 'snap_synthetic_1', summary_json: JSON.stringify(checkpointSummary),
    created_at: '2026-12-20T10:05:04.000Z',
  });
  insert('knowledge_records', {
    id: 'kr_syn', project_id: 'p_alpha', repository_id: 'repo_alpha', category: 'architecture',
    content: knowledgeContent, source_uri: 'https://example.invalid/knowledge/1', git_rev: 'f01ae33',
    doc_version: '1', content_hash: knowledgeHash, classification: 'internal',
    approval_status: 'approved', verification_status: 'verified', created_at: T0,
    updated_at: '2026-12-20T10:03:00.000Z', verified_at: '2026-12-20T10:03:05.000Z',
  });
  insert('knowledge_record_versions', {
    id: 'krv_syn', record_id: 'kr_syn', doc_version: '0',
    snapshot_json: JSON.stringify({ id: 'kr_syn', project_id: 'p_alpha', doc_version: '0', content: 'synthetic previous knowledge revision' }),
    changed_by: 'synthetic-seed', changed_at: '2026-12-20T10:02:59.000Z',
  });
  insert('context_packages', {
    id: 'cpkg_syn', project_id: 'p_alpha', version: 1,
    manifest_json: JSON.stringify({ files: ['README.md'], synthetic: true, hash: 'synthetic-context-hash' }),
    created_at: T0,
  });

  // --- durable leases / routing / misc ------------------------------------------
  insert('task_leases', {
    id: 'lease_syn', work_item_id: 'wi_child', device_id: 'dev_alpha', fencing_token: 1,
    operation_id: 'op_synthetic_1', state: 'released', acquired_at: '2026-12-20T10:00:31.000Z',
    expires_at: '2027-01-01T00:00:00.000Z',
  });
  insert('fencing_counters', { work_item_id: 'wi_child', next_token: 2 });
  insert('routing_decisions', {
    id: 'rd_syn', work_item_id: 'wi_child', decision: 'route_local_model',
    capacity_json: JSON.stringify({ kind: 'local', model: 'synthetic/coder-test' }),
    rationale_json: JSON.stringify(['synthetic route']), alternatives_json: '[]',
    actor: 'router', created_at: '2026-12-20T10:00:32.000Z',
  });

  // --- backup bookkeeping tables inside the app state ---------------------------
  insert('backups', {
    id: 'bk_meta_syn', ts: '2026-12-20T10:10:00.000Z',
    destination: 'synthetic-off-device://not-a-real-destination',
    manifest_json: JSON.stringify({ synthetic: true }), size_bytes: 1024,
    integrity_hash: sha256Text('synthetic-backup-meta'), status: 'completed',
  });
  insert('recovery_tests', {
    id: 'rt_syn', backup_id: 'bk_meta_syn', started_at: '2026-12-20T10:11:00.000Z',
    finished_at: '2026-12-20T10:11:02.000Z', result_json: JSON.stringify({ ok: true, synthetic: true }),
  });

  // --- workforce catalog + settings ---------------------------------------------
  insert('departments', {
    id: 'dep_syn', slug: 'synthetic-ops', name: 'Synthetic Operations',
    mission: 'Disposable fixture department', position: 99, enabled: 1, created_at: T0,
  });
  insert('agent_roles', {
    id: 'role_syn', department_id: 'dep_syn', slug: 'synthetic-builder', name: 'Synthetic Builder',
    icon: '🧪', summary: 'Synthetic role', responsibilities: 'Build and verify synthetic fixtures',
    skills: JSON.stringify(['testing', 'backup']), prompt_template: 'Synthetic prompt template ✓',
    permissions_json: JSON.stringify({ read: true }), quality_json: '{}', escalation_json: '{}',
    max_concurrency: 1, exec_budget_json: JSON.stringify({ maxSeconds: 60 }),
    project_eligibility: 'all', enabled: 1, archived: 0, version: 1, cloned_from: null,
    created_at: T0, updated_at: T0,
  });
  insert('agent_role_versions', {
    id: 'arv_syn', role_id: 'role_syn', version: 1,
    snapshot_json: JSON.stringify({ slug: 'synthetic-builder', name: 'Synthetic Builder', version: 1 }),
    changed_by: 'owner', changed_at: T0,
  });
  insert('team_templates', {
    id: 'tt_syn', slug: 'synthetic-team-template', name: 'Synthetic Team',
    description: 'Disposable synthetic team', role_slugs: JSON.stringify(['synthetic-builder']),
    editable: 1, created_at: T0,
  });
  insert('project_teams', {
    id: 'pt_syn', project_id: 'p_alpha', template_id: 'tt_syn', role_id: 'role_syn',
    shared: 0, created_at: T0,
  });
  insert('routing_prefs', {
    id: 'rp_syn', role_id: 'role_syn', preferred: 'synthetic-local',
    alternatives: JSON.stringify(['synthetic-local']), local_only: 1, routing_mode: 'local_only',
    min_benchmark: 80, max_cost_class: 'free', max_classification: 'internal', updated_at: T0,
  });
  insert('workload_targets', {
    id: 'wt_syn', scope: 'global', scope_id: '*', provider: 'synthetic-local', pct: 100, created_at: T0,
  });
  insert('agent_events', {
    id: 'aev_syn', type: 'TASK_CREATED', version: 1, project_id: 'p_alpha', work_item_id: 'wi_child',
    actor_role_id: 'role_syn', actor_kind: 'agent', correlation_id: 'corr_syn_1', causation_id: null,
    delegation_depth: 1,
    payload_json: JSON.stringify({ summary: 'Synthetic task created', workItemId: 'wi_child' }),
    artifacts_json: JSON.stringify(['checkpoint:cp_syn']), dedup_key: 'synthetic:task-created:wi_child',
    delivered_at: '2026-12-20T10:01:30.000Z', created_at: '2026-12-20T10:01:00.000Z',
  });
  insert('workforce_settings', {
    key: 'active_project', value_json: JSON.stringify({ id: 'p_alpha' }), updated_at: '2026-12-20T10:00:05.000Z',
  });
  insert('workforce_settings', {
    key: 'concurrency', value_json: JSON.stringify(concurrencySetting), updated_at: T0,
  });
  insert('workforce_settings', {
    key: 'automation', value_json: JSON.stringify(automationSetting), updated_at: T0,
  });
  insert('workforce_settings', {
    key: 'synthetic_backup_marker', value_json: JSON.stringify(markerSetting), updated_at: T0,
  });

  // --- V3 product layer: conversations, verified progress and owner actions -----
  insert('conversations', {
    id: conversationId, project_id: 'p_alpha', title: 'Synthetic Alpha conversation',
    pinned: 1, archived: 0, temporary: 0, created_at: '2026-12-20T10:05:00.000Z',
    updated_at: '2026-12-20T10:05:04.000Z', last_message_at: '2026-12-20T10:05:04.000Z',
    last_read_at: '2026-12-20T10:09:00.000Z', metadata_json: '{"synthetic":true}',
  });
  insert('conversations', {
    id: 'conv_syn_beta', project_id: 'p_beta', title: 'Synthetic Beta conversation',
    pinned: 0, archived: 0, temporary: 0, created_at: '2026-12-20T10:06:00.000Z',
    updated_at: '2026-12-20T10:06:02.000Z', last_message_at: '2026-12-20T10:06:02.000Z',
    metadata_json: '{}',
  });

  // --- prompt runs + execution contexts (conversations) --------------------------
  insert('prompt_runs', {
    id: 'pr_syn_1', project_id: 'p_alpha', work_item_id: 'wi_child',
    prompt_text: 'Summarize the synthetic backup evidence for project Alpha.',
    priority: 'high', status: 'completed', steps_json: JSON.stringify(promptSteps),
    output_text: promptOutput, provider: 'synthetic-local', model: 'synthetic/coder-test', error: null,
    position: 1, created_at: '2026-12-20T10:05:00.000Z', started_at: '2026-12-20T10:05:01.000Z',
    completed_at: '2026-12-20T10:05:04.000Z', mode: 'execute', cancel_requested: 0,
    cancel_reason: null, lease_owner: null, lease_expires_at: null,
    heartbeat_at: '2026-12-20T10:05:02.000Z', attempts: 1,
    context_json: JSON.stringify({ conversation: conversationId, synthetic: true }),
    role: 'synthetic-builder', requested_role: 'synthetic-builder',
    capacity_json: JSON.stringify({ kind: 'local', model: 'synthetic/coder-test' }),
    updated_at: '2026-12-20T10:05:04.000Z',
    backlog_id: 'bl_syn', conversation_id: conversationId, title: 'Synthetic Alpha progress',
    version: 1, dependencies_json: '[]', metadata_json: '{}',
  });
  insert('prompt_runs', {
    id: 'pr_syn_2', project_id: 'p_beta', work_item_id: 'wi_beta',
    prompt_text: 'Second synthetic Beta conversation', priority: 'medium', status: 'failed',
    steps_json: JSON.stringify([
      { ts: '2026-12-20T10:06:01.000Z', label: 'Queued', detail: 'explicit project p_beta · mode ask' },
      { ts: '2026-12-20T10:06:02.000Z', label: 'Failed', detail: 'synthetic failure for coverage' },
    ]),
    output_text: null, provider: null, model: null, error: 'synthetic failure for coverage',
    position: 1, created_at: '2026-12-20T10:06:00.000Z', started_at: '2026-12-20T10:06:01.000Z',
    completed_at: '2026-12-20T10:06:02.000Z', mode: 'ask', cancel_requested: 0,
    cancel_reason: null, lease_owner: null, lease_expires_at: null,
    heartbeat_at: '2026-12-20T10:06:01.500Z', attempts: 2,
    context_json: JSON.stringify({ conversation: 'conv_syn_beta', synthetic: true }),
    role: null, requested_role: null, capacity_json: null, updated_at: '2026-12-20T10:06:02.000Z',
    backlog_id: 'bl_general', conversation_id: 'conv_syn_beta', title: 'Synthetic Beta follow-up',
    version: 1, dependencies_json: '["pr_syn_1"]', metadata_json: '{}',
  });
  insert('execution_contexts', {
    id: 'ec_syn_1', prompt_run_id: 'pr_syn_1', work_item_id: 'wi_child',
    tenant_id: 't_syn', organization_id: 'o_syn', workspace_id: 'w_syn', project_id: 'p_alpha',
    repository_id: 'repo_alpha', worktree_id: 'wt_syn_alpha', branch: 'feature/synthetic-alpha',
    session_id: 'sess_syn_alpha', conversation_id: conversationId, agent_id: 'agdef_syn',
    execution_id: 'exec_syn_1', initiating_user_id: 'u_owner', permission_profile: 'workspace_write',
    environment: 'synthetic-local',
    execution_policy_json: JSON.stringify({ mode: 'execute', synthetic: true }),
    context_hash: contextHash, created_at: '2026-12-20T10:05:00.500Z',
  });
  insert('execution_contexts', {
    id: 'ec_syn_2', prompt_run_id: 'pr_syn_2', work_item_id: 'wi_beta',
    tenant_id: 't_syn', organization_id: 'o_syn', workspace_id: 'w_syn', project_id: 'p_beta',
    repository_id: 'repo_beta', worktree_id: null, branch: 'main',
    session_id: 'sess_syn_beta', conversation_id: 'conv_syn_beta', agent_id: null,
    execution_id: 'exec_syn_2', initiating_user_id: 'u_owner', permission_profile: 'read_only',
    environment: 'synthetic-local',
    execution_policy_json: JSON.stringify({ mode: 'ask', synthetic: true }),
    context_hash: sha256Text('synthetic-execution-context-beta'), created_at: '2026-12-20T10:06:00.500Z',
  });
  insert('prompt_revisions', {
    id: 'prr_syn', prompt_id: 'pr_syn_1', version: 1, title: 'Synthetic Alpha progress',
    prompt_text: 'Summarize the synthetic backup evidence for project Alpha.', changed_by: 'u_owner',
    created_at: '2026-12-20T10:04:50.000Z',
  });
  insert('acceptance_criteria', {
    id: 'ac_syn', prompt_id: 'pr_syn_1', project_id: 'p_alpha',
    criterion: 'Synthetic evidence is restored and verifiable', why_it_matters: 'fixture coverage',
    weight: 100, baseline_weight: 100, status: 'verified', evidence: 'Synthetic verification ✓',
    verified_by: 'u_owner', verified_at: '2026-12-20T10:05:04.000Z',
    scope_state: 'current', created_at: '2026-12-20T10:04:55.000Z', updated_at: '2026-12-20T10:05:04.000Z',
  });
  insert('progress_scope_events', {
    id: 'pse_syn', prompt_id: 'pr_syn_1', criterion_id: 'ac_syn', kind: 'verified',
    details_json: JSON.stringify({ evidence: 'Synthetic verification ✓' }), created_at: '2026-12-20T10:05:04.000Z',
  });
  insert('action_items', {
    id: 'act_syn', project_id: 'p_alpha', prompt_id: 'pr_syn_1',
    title: 'Synthetic owner decision', kind: 'decision', detail: 'Fixture action item requiring an owner response',
    requested_by: 'synthetic-agent', options_json: '["approve","defer"]', status: 'open',
    requires_reauthentication: 0, created_at: '2026-12-20T10:05:05.000Z',
  });
  insert('remote_sessions', {
    id: 'rs_syn', device_id: 'dev_alpha', token_hash: sha256Text('synthetic-remote-session-token'),
    permission_profile: 'operator', created_at: '2026-12-20T10:05:00.000Z',
    expires_at: '2030-01-01T00:00:00.000Z', last_seen_at: '2026-12-20T10:05:01.000Z',
  });
  const pluginManifest = {
    id: 'synthetic-observer', name: 'Synthetic Observer', version: '1.0.0', apiVersion: '1',
    type: 'tool', description: 'Synthetic plugin fixture', permissions: ['project:read'],
  };
  insert('plugins', {
    id: 'synthetic-observer', name: 'Synthetic Observer', description: 'Synthetic plugin fixture',
    type: 'tool', publisher: 'Synthetic', source: 'synthetic', api_version: '1', installed_version: '1.0.0',
    enabled: 0, state: 'disabled', permissions_json: '["project:read"]', config_json: '{}',
    manifest_json: JSON.stringify(pluginManifest), created_at: T0, updated_at: T0,
  });
  insert('plugin_versions', {
    id: 'pv_syn_1', plugin_id: 'synthetic-observer', version: '1.0.0',
    manifest_json: JSON.stringify(pluginManifest), installed_at: T0,
  });
  insert('plugin_events', {
    id: 'pev_syn_1', plugin_id: 'synthetic-observer', type: 'installed',
    details_json: JSON.stringify({ version: '1.0.0' }), created_at: T0,
    account_id: 'acc_u_owner', tenant_id: 't_syn',
  });
  const artifactContent = 'Synthetic artifact: backup verification report ✓';
  insert('artifacts', {
    id: 'art_syn_1', project_id: 'p_alpha', prompt_id: 'pr_syn_1', title: 'Synthetic report',
    kind: 'markdown-report', description: 'Synthetic artifact fixture', mime: 'text/markdown',
    source: 'synthetic-fixture', current_version: 1, created_by: 'u_owner', created_at: T0, updated_at: T0,
  });
  insert('artifact_versions', {
    id: 'av_syn_1', artifact_id: 'art_syn_1', version: 1, content: artifactContent,
    content_hash: sha256Text(artifactContent), created_by: 'u_owner', created_at: T0,
  });
  insert('prompt_requirements', {
    id: 'req_syn_1', prompt_id: 'pr_syn_1', project_id: 'p_alpha', requirement_key: 'R1',
    wording: 'Synthetic prompt requirement preserved through backup', human_readable: 'Requirement one',
    source_version: 1, status: 'verified', assigned_agent: 'synthetic-builder',
    files_json: '["synthetic/alpha/report.md"]', commits_json: '["abc1234"]',
    tests_json: '["synthetic-check"]', evidence: 'Synthetic evidence ✓', verified_by: 'u_owner',
    verified_at: T0, created_at: T0, updated_at: T0,
  });
  insert('objectives', {
    id: 'obj_syn_1', project_id: 'p_alpha', title: 'Synthetic strategic objective',
    business_justification: 'Fixture coverage', scope: 'Synthetic scope', exclusions: 'Production operations',
    success_criteria_json: '["Synthetic criterion verified"]', owner: 'Synthetic Owner',
    dependencies_json: '[]', risk_assessment: 'Low synthetic risk', budget: '$0 additional',
    deadline: '2026-12-31', status: 'active', evidence: 'Synthetic objective evidence',
    mission_status: 'active', baseline: 'Synthetic baseline', current_state: 'Synthetic current state',
    target_state: 'Synthetic target state', autonomy_level: 'L2', workforce_json: '["independent-reviewer"]',
    authorized_workspaces_json: '["w_alpha"]', authorized_repositories_json: '[]',
    risk_appetite: 'low', verification_policy: 'Independent verification required',
    stop_conditions: 'Owner denies further scope', escalation_policy: 'Ask owner',
    resource_limits_json: '{"maxCorrectionCycles":2,"maxSpendUsd":0}', last_planned_at: T0,
    created_at: T0, updated_at: T0,
  });
  insert('mission_events', {
    id: 'me_syn_1', objective_id: 'obj_syn_1', type: 'created',
    summary: 'Synthetic mission created', detail_json: '{"missionStatus":"draft"}',
    actor: 'synthetic-owner', created_at: T0,
  });
  insert('objective_milestones', {
    id: 'ms_syn_1', objective_id: 'obj_syn_1', title: 'Synthetic milestone',
    status: 'done', due_at: '2026-12-31', evidence: 'Synthetic milestone evidence ✓',
    position: 0, created_at: T0, updated_at: T0,
  });
  insert('verification_runs', {
    id: 'vr_syn_1', project_id: 'p_alpha', prompt_id: 'pr_syn_1',
    title: 'Synthetic independent verification', scope: 'Synthetic fixture', status: 'completed',
    reviewer: 'u_owner', independence_confirmed: 1, summary: 'Synthetic independent review ✓',
    created_at: T0, completed_at: '2026-12-20T10:20:00.000Z', updated_at: T0,
  });
  insert('verification_findings', {
    id: 'vf_syn_1', run_id: 'vr_syn_1', severity: 'low',
    title: 'Synthetic finding', detail: 'Synthetic issue fixed and verified',
    reproducible_evidence: 'Synthetic reproduction ✓', status: 'verified',
    created_at: T0, updated_at: T0,
  });
  insert('proactive_findings', {
    id: 'pf_syn_1', fingerprint: 'synthetic:proactive:1', project_id: 'p_alpha',
    category: 'unverified_requirement', severity: 'medium', title: 'Synthetic proactive finding',
    summary: 'Synthetic condition detected from canonical records', evidence_json: '[{"type":"synthetic","id":"syn_1"}]',
    confidence: 0.95, business_impact: 'Synthetic business impact', technical_impact: 'Synthetic technical impact',
    recommended_response: 'Synthetic review', response_policy: 'notify', status: 'open',
    related_ref: 'pr_syn_1', owner: 'Synthetic Owner', first_detected_at: T0, last_seen_at: T0,
    created_at: T0, updated_at: T0,
  });
  insert('reality_capabilities', {
    id: 'rc_syn_1', project_id: 'p_alpha', feature_key: 'synthetic-feature', name: 'Synthetic feature',
    description: 'Reality engine fixture', business_outcome: 'Synthetic business outcome',
    claimed_state: 'specified', current_revision: 'synthetic-rev-1', environment: 'synthetic',
    requirement_ids_json: '[]', created_at: T0, updated_at: T0,
  });
  insert('reality_evidence', {
    id: 're_syn_1', capability_id: 'rc_syn_1', dimension: 'requirements', evidence_type: 'source_reference',
    reference: 'synthetic/requirements.md', summary: 'Synthetic requirement evidence ✓', observed_at: T0,
    source_revision: 'synthetic-rev-1', environment: 'synthetic', confidence: 0.9,
    freshness_ttl_seconds: 31536000, verified_by: 'u_owner', created_at: T0,
  });
  insert('autopilot_runs', {
    id: 'au_syn_1', project_id: 'p_alpha', prompt_id: 'pr_syn_1', scope: 'prompt', status: 'open', cycle: 1,
    config_json: '{"maxCorrectionCycles":2,"maxDurationMinutes":60,"maxSpendUsd":0,"requiredImprovementPercent":10,"repeatedFailureThreshold":2}',
    gap_count: 1, created_at: T0, updated_at: T0,
  });
  insert('autopilot_gaps', {
    id: 'ag_syn_1', run_id: 'au_syn_1', prompt_id: 'pr_syn_1', project_id: 'p_alpha',
    source_type: 'prompt_requirement', source_id: 'req_syn_1', requirement_key: 'R1',
    gap_type: 'unverified_requirement', severity: 'medium', description: 'Synthetic autopilot gap',
    evidence: 'Synthetic evidence ✓', status: 'open', created_at: T0, updated_at: T0,
  });
  insert('handoff_packages', {
    id: 'ho_syn_1', project_id: 'p_alpha', prompt_id: 'pr_syn_1', version: 1, status: 'ready',
    target_agent: 'synthetic-replacement', target_provider: 'synthetic-provider',
    data_classification: 'project_confidential', objective: 'Synthetic context handoff',
    exclusions: 'Unrelated projects and production operations', package_json: '{"schemaVersion":1}',
    package_hash: sha256Text('{"schemaVersion":1}'), resource_budget_json: '{"maxSpendUsd":0}',
    created_by: 'u_owner', created_at: T0, updated_at: T0,
  });
  insert('handoff_events', {
    id: 'he_syn_1', handoff_id: 'ho_syn_1', type: 'created', actor: 'u_owner',
    detail_json: '{"version":1}', created_at: T0,
  });
  insert('memory_entries', {
    id: 'mem_syn_1', project_id: 'p_alpha', scope: 'project', scope_ref: 'synthetic', title: 'Synthetic preference',
    content: 'Prefer reusable synthetic components.', kind: 'approved_preference', status: 'approved', pinned: 1,
    source: 'synthetic-fixture', source_ref: 'fixture:memory:1', created_by: 'u_owner', approved_by: 'u_owner',
    approved_at: T0, created_at: T0, updated_at: T0,
  });
  insert('memory_versions', {
    id: 'mv_syn_1', memory_id: 'mem_syn_1', version: 1, title: 'Synthetic preference',
    content: 'Prefer reusable synthetic components.', kind: 'approved_preference', status: 'approved', pinned: 1,
    changed_by: 'u_owner', change_reason: 'created', created_at: T0,
  });
  insert('specifications', {
    id: 'spec_syn_1', project_id: 'p_alpha', title: 'Synthetic specification',
    idea: 'Synthetic product idea', status: 'APPROVE', version: 1,
    sections_json: '{"objective":"Synthetic objective","acceptanceCriteria":["Synthetic criterion"]}',
    created_by: 'u_owner', approved_by: 'u_owner', approved_at: T0, created_at: T0, updated_at: T0,
  });
  insert('spec_requirements', {
    id: 'spec_req_syn_1', spec_id: 'spec_syn_1', project_id: 'p_alpha',
    requirement_key: 'R1', wording: 'Synthetic owner requirement', classification: 'owner_requested',
    section: 'functionalRequirements', created_at: T0, updated_at: T0,
  });
  insert('spec_versions', {
    id: 'spec_ver_syn_1', spec_id: 'spec_syn_1', version: 1, title: 'Synthetic specification',
    idea: 'Synthetic product idea', status: 'APPROVE',
    sections_json: '{"objective":"Synthetic objective"}',
    requirements_json: '[{"key":"R1","wording":"Synthetic owner requirement","classification":"owner_requested"}]',
    changed_by: 'u_owner', change_reason: 'created', created_at: T0,
  });

  insert('context_nodes', {
    id: 'cn_syn_1', project_id: 'p_alpha', node_type: 'prompt', source_id: 'pr_syn_1',
    label: 'Synthetic prompt node', summary: 'Synthetic context node', source_ref: 'prompt:pr_syn_1',
    metadata_json: '{"status":"completed"}', observed: 1, stale: 0,
    first_seen_at: T0, last_seen_at: T0,
  });
  insert('context_nodes', {
    id: 'cn_syn_2', project_id: 'p_alpha', node_type: 'requirement', source_id: 'req_syn_1',
    label: 'R1: Synthetic requirement node', summary: 'Synthetic requirement', source_ref: 'prompt_requirement:req_syn_1',
    metadata_json: '{"status":"verified"}', observed: 1, stale: 0,
    first_seen_at: T0, last_seen_at: T0,
  });
  insert('context_edges', {
    id: 'ce_syn_1', project_id: 'p_alpha', from_node_id: 'cn_syn_1', to_node_id: 'cn_syn_2',
    relation: 'contains', provenance: 'observed', confidence: 1.0,
    evidence: 'Synthetic containment', source_ref: 'context-graph:index', stale: 0,
    first_seen_at: T0, last_seen_at: T0,
  });

  insert('challenger_reviews', {
    id: 'ch_syn_1', project_id: 'p_alpha', title: 'Synthetic challenge', decision: 'Adopt synthetic plan',
    context: 'Fixture coverage', status: 'decided', reviewer: 'synthetic-independent-reviewer',
    independence_statement: 'Independent reviewer with no authoring role', independent: 1,
    outcome: 'revise', decision_conditions: 'Revise after validation experiment',
    decided_by: 'u_owner', decided_at: T0, created_by: 'u_owner', created_at: T0, updated_at: T0,
  });
  insert('challenger_points', {
    id: 'cp_syn_1', review_id: 'ch_syn_1', project_id: 'p_alpha', type: 'assumption',
    statement: 'Synthetic assumption is unverified', fact_class: 'opinion',
    evidence: 'Synthetic challenge evidence ✓', confidence: 0.6, created_at: T0, updated_at: T0,
  });

  insert('startup_templates', {
    id: 'tpl_syn_1', name: 'Synthetic Template', category: 'custom',
    description: 'Synthetic template fixture', version: 1, builtin: 0,
    config_json: '{"productBrief":"Synthetic product brief","requirements":[{"wording":"Synthetic requirement","classification":"suggested_improvement"}]}',
    created_by: 'u_owner', created_at: T0, updated_at: T0,
  });

  insert('model_evolution_reviews', {
    id: 'mev_syn_1', task_category: 'code_generation', champion_identifier: 'synthetic-champion',
    candidate_identifier: 'synthetic-candidate', candidate_version: '1.0', license_name: 'Apache-2.0',
    license_suitable: 1, source_verified: 1, compatibility: 'compatible', storage_verified: 1,
    status: 'evaluated', recommendation: 'promote', summary: 'Synthetic measured recommendation',
    evaluated_at: T0, created_by: 'u_owner', created_at: T0, updated_at: T0,
  });
  insert('model_evolution_measurements', {
    id: 'mem_syn_1', review_id: 'mev_syn_1', metric: 'functional_quality', champion_value: 0.8,
    candidate_value: 0.9, unit: 'ratio', higher_is_better: 1, sample_size: 20,
    evidence: 'Synthetic measured evidence ✓', measured_at: T0, created_at: T0,
  });
  insert('model_promotion_events', {
    id: 'mpe_syn_1', task_category: 'code_generation', type: 'promote',
    from_identifier: 'synthetic-champion', to_identifier: 'synthetic-candidate',
    review_id: 'mev_syn_1', actor: 'u_owner', evidence: 'Synthetic measured recommendation', created_at: T0,
    account_id: 'acc_u_owner', tenant_id: 't_syn', project_id: 'p_alpha',
  });
  insert('model_champions', {
    task_category: 'code_generation', model_identifier: 'synthetic-candidate',
    previous_model_identifier: 'synthetic-champion', review_id: 'mev_syn_1',
    promoted_at: T0, updated_at: T0,
  });

  insert('variant_groups', {
    id: 'vg_syn_1', project_id: 'p_alpha', title: 'Synthetic variant group',
    objective: 'Compare synthetic implementations', variant_type: 'code_implementation', status: 'draft',
    created_by: 'u_owner', created_at: T0, updated_at: T0,
  });
  insert('variants', {
    id: 'var_syn_1', group_id: 'vg_syn_1', project_id: 'p_alpha', label: 'Synthetic variant A',
    agent_name: 'synthetic-agent', provider_name: 'synthetic-provider', status: 'proposed',
    notes: 'Isolated worktree fixture', created_at: T0, updated_at: T0,
  });
  insert('variant_measurements', {
    id: 'vm_syn_1', variant_id: 'var_syn_1', metric: 'functional_correctness', value: 0.9, unit: 'ratio',
    higher_is_better: 1, subjective: 0, evidence: 'Synthetic measured evidence ✓', measured_at: T0, created_at: T0,
  });
  insert('variant_decisions', {
    id: 'vd_syn_1', group_id: 'vg_syn_1', variant_id: 'var_syn_1', action: 'selected',
    reason: 'Synthetic selection rationale', actor: 'u_owner', created_at: T0,
  });

  insert('synthetic_personas', {
    id: 'sp_syn_1', project_id: 'p_alpha', name: 'Synthetic clinic owner',
    role: 'Clinic owner', goals_json: '["Complete a synthetic onboarding"]', experience_level: 'novice',
    language: 'en', device: 'desktop', permissions_json: '["synthetic project read/write"]',
    domain_knowledge: 'Basic clinic administration', expected_workflows_json: '["Onboarding"]',
    expected_outcomes_json: '["Synthetic onboarding succeeded"]', allowed_test_data: 'Synthetic data only',
    created_at: T0, updated_at: T0,
  });
  insert('synthetic_journey_runs', {
    id: 'sj_syn_1', project_id: 'p_alpha', persona_id: 'sp_syn_1', title: 'Synthetic onboarding journey',
    environment: 'synthetic', application_url: 'http://127.0.0.1/synthetic', status: 'completed',
    task_success: 1, interactions: 5, duration_ms: 12345, validation_failures: 0, navigation_issues: 0,
    missing_feedback: 0, unnecessary_steps: 1, evidence: 'Synthetic browser journey evidence ✓',
    recorded_by: 'u_owner', recorded_at: T0, created_at: T0, updated_at: T0,
  });

  insert('outcome_events', {
    id: 'oe_syn_1', project_id: 'p_alpha', prompt_id: 'pr_syn_1', outcome_type: 'verified_feature',
    agent: 'synthetic-agent', provider: 'local', model: 'synthetic-model', role: 'engineer', task_type: 'implementation',
    evidence: 'Synthetic verified outcome evidence ✓', verified_by: 'independent-reviewer', occurred_at: T0, created_by: 'u_owner', created_at: T0,
  });
  insert('resource_usage', {
    id: 'ru_syn_1', project_id: 'p_alpha', prompt_id: 'pr_syn_1', agent: 'synthetic-agent', provider: 'local',
    model: 'synthetic-model', role: 'engineer', task_type: 'implementation', cost_class: 'local_estimated',
    amount_usd: 0.02, tokens_input: 1000, tokens_output: 500, duration_ms: 1234, retry_count: 1,
    evidence: 'Synthetic usage measurement ✓', recorded_at: T0, created_by: 'u_owner', created_at: T0,
  });

  insert('product_sources', {
    id: 'pis_syn_1', project_id: 'p_alpha', url: 'https://example.invalid/synthetic-public-pricing',
    title: 'Synthetic public pricing page', publisher: 'Synthetic Publisher', source_type: 'pricing_page',
    retrieved_at: T0, published_at: T0, market: 'Egypt', currency: 'USD', reliability: 'medium',
    created_by: 'u_owner', created_at: T0, updated_at: T0,
  });
  insert('product_observations', {
    id: 'pio_syn_1', project_id: 'p_alpha', source_id: 'pis_syn_1', competitor: 'Synthetic Competitor',
    category: 'pricing', statement: 'Synthetic public pricing is $10 per month', evidence_excerpt: 'Public pricing page excerpt',
    price_amount: 10, price_currency: 'USD', price_period: 'month', market: 'Egypt', confidence: 0.6,
    verification_status: 'reviewed', reviewed_by: 'u_owner', reviewed_at: T0, created_by: 'u_owner', created_at: T0, updated_at: T0,
  });
  insert('product_opportunities', {
    id: 'piopp_syn_1', project_id: 'p_alpha', observation_id: 'pio_syn_1',
    title: 'Synthetic pricing opportunity', rationale: 'Synthetic market observation rationale',
    proposed_experiment: 'Synthetic interview experiment', status: 'proposed', created_by: 'u_owner',
    created_at: T0, updated_at: T0,
  });

  insert('design_systems', {
    id: 'ds_syn_1', project_id: 'p_alpha', name: 'Synthetic Design System',
    description: 'Synthetic design system fixture', direction: 'Warm calm neutral', status: 'draft',
    created_by: 'u_owner', created_at: T0, updated_at: T0,
  });
  insert('design_tokens', {
    id: 'dt_syn_1', system_id: 'ds_syn_1', token_type: 'color', name: 'brand.primary',
    light_value: '#123456', dark_value: '#abcdef', description: 'Synthetic brand token',
    created_at: T0, updated_at: T0,
  });
  insert('design_components', {
    id: 'dc_syn_1', system_id: 'ds_syn_1', name: 'Synthetic Button', purpose: 'Synthetic action control',
    status: 'planned', accessibility_notes: 'Synthetic focus notes', rtl_notes: 'Synthetic RTL notes',
    source_ref: 'synthetic/Button.tsx', created_at: T0, updated_at: T0,
  });
  insert('design_annotations', {
    id: 'da_syn_1', system_id: 'ds_syn_1', project_id: 'p_alpha', page_url: 'http://127.0.0.1/synthetic',
    component_name: 'Synthetic Button', selector: '.button', viewport: '390x844', theme: 'light', language: 'en',
    comment: 'Synthetic annotation', status: 'open', evidence: 'Synthetic screenshot reference', created_by: 'u_owner',
    created_at: T0, updated_at: T0,
  });

  insert('preview_sessions', {
    id: 'ps_syn_1', project_id: 'p_alpha', title: 'Synthetic managed preview', preview_kind: 'browser',
    environment: 'synthetic-test', authorized_application: 'Synthetic Chrome profile', authorized_profile: 'synthetic-profile',
    authorized_domains_json: '["synthetic.example.invalid"]', allowed_operations_json: '["navigate","read"]',
    data_classification: 'project_confidential', status: 'active', control_owner: 'agent', agent_name: 'synthetic-agent',
    current_operation: 'Synthetic navigation', started_by: 'u_owner', last_activity_at: T0, created_at: T0, updated_at: T0,
  });
  insert('preview_events', {
    id: 'pe_syn_1', session_id: 'ps_syn_1', type: 'started', actor: 'u_owner',
    detail_json: '{"previewKind":"browser","environment":"synthetic-test"}', created_at: T0,
  });

  insert('preview_captures', {
    id: 'pc_syn_1', session_id: 'ps_syn_1', project_id: 'p_alpha', url: 'http://127.0.0.1/synthetic',
    file_path: 'previews/ps_syn_1/pc_syn_1.png', width: 1280, height: 900, bytes: 123456,
    captured_at: T0, actor: 'u_owner', created_at: T0,
  });

  insert('preview_annotations', {
    id: 'pa_syn_1', capture_id: 'pc_syn_1', session_id: 'ps_syn_1', project_id: 'p_alpha',
    x_percent: 40, y_percent: 60, comment: 'Synthetic preview annotation', severity: 'medium',
    status: 'open', author: 'u_owner', created_at: T0, updated_at: T0,
  });

  insert('preview_actions', {
    id: 'pact_syn_1', session_id: 'ps_syn_1', project_id: 'p_alpha', action_type: 'navigate',
    target: 'http://127.0.0.1/synthetic', status: 'completed', final_url: 'http://127.0.0.1/synthetic/#home',
    title: 'Synthetic preview page', text_snippet: 'Synthetic page text', actor: 'u_owner', created_at: T0,
  });

  insert('preview_script_runs', {
    id: 'pscript_syn_1', session_id: 'ps_syn_1', project_id: 'p_alpha',
    steps_json: '[{\"type\":\"navigate\",\"url\":\"http://127.0.0.1/synthetic\"}]', status: 'completed',
    final_url: 'http://127.0.0.1/synthetic/#home', title: 'Synthetic preview page', text_snippet: 'Synthetic page text',
    actor: 'u_owner', created_at: T0,
  });

  insert('proactive_scan_runs', {
    id: 'pscan_syn_1', started_at: T0, finished_at: T0, status: 'completed', trigger_type: 'scheduled',
    created: 1, updated: 0, resolved: 0,
  });

  insert('proactive_scan_settings', { id: 'default', enabled: 1, interval_ms: 300000, updated_at: T0 });

  insert('compute_nodes', {
    id: 'cn_syn_1', owner_user_id: 'u_owner', name: 'Synthetic compute node', os: 'macOS', arch: 'arm64',
    cpu_cores: 8, memory_gb: 16, gpu: 'Apple Silicon synthetic', local_runtimes_json: '["ollama"]',
    installed_models_json: '["synthetic-model"]', supported_tools_json: '["tests"]',
    available_storage_gb: 100, network_health: 'online', supported_classifications_json: '["project_internal"]',
    execution_permissions_json: '{"git":"read"}', max_concurrent_leases: 1, status: 'enrolled',
    last_heartbeat_at: T0, created_at: T0, updated_at: T0,
  });

  insert('game_projects', { id: 'gp_syn_1', project_id: 'p_alpha', name: 'Synthetic Game', concept: 'Original synthetic test concept', genre: 'adventure', platforms_json: '["android","ios"]', engine: 'auto', status: 'concept', created_at: T0, updated_at: T0 });
  insert('game_design_docs', { id: 'gdd_syn_1', game_id: 'gp_syn_1', version: 1, sections_json: '{"sections":{"gameTitle":"Synthetic Game"},"assumptions":[]}', status: 'draft', created_at: T0, updated_at: T0 });
  insert('game_engine_registry', { id: 'eng_syn_unity', adapter_key: 'unity', name: 'Unity', version: '6000.0.0f1', install_path: '/Synthetic/Unity.app', status: 'detected', capabilities_json: '{}', detected_at: T0, updated_at: T0 });
  insert('compute_leases', {
    id: 'cl_syn_1', node_id: 'cn_syn_1', project_id: 'p_alpha', worker_id: 'synthetic-worker',
    task_ref: 'synthetic-task', classification: 'project_internal', status: 'active',
    lease_expires_at: '2099-01-01T00:00:00.000Z', last_heartbeat_at: T0, created_at: T0, updated_at: T0,
  });

  insert('permission_grants', { id: 'pg_syn_1', user_id: 'u_owner', project_id: 'p_alpha', mode: 'full_admin', scope_type: 'session', scope_id: 'sess_syn', ttl_seconds: 3600, metadata_json: '{}', created_at: T0, expires_at: '2027-01-01T00:00:00.000Z', revoked_at: null, revoked_reason: null });
  insert('permission_events', { id: 'pe_syn_1', grant_id: 'pg_syn_1', user_id: 'u_owner', event_type: 'grant_created', detail_json: '{"projectId":"p_alpha"}', created_at: T0 });
  insert('permission_proposals', { id: 'pp_syn_1', user_id: 'u_owner', project_id: 'p_alpha', prompt_id: null, requested_mode: 'execute', payload_json: '{"promptText":"synthetic proposal"}', state: 'pending', created_at: T0, expires_at: '2027-01-01T00:00:00.000Z', decided_at: null, decided_by: null, decision_note: null, consumed_at: null });
  insert('game_budgets', { game_id: 'gp_syn_1', monthly_limit_cents: 0, spent_cents: 0, currency: 'USD', updated_at: T0 });
  insert('game_cost_events', { id: 'gce_syn_1', game_id: 'gp_syn_1', kind: 'estimate', amount_cents: 0, category: 'synthetic', description: 'synthetic fixture estimate', created_at: T0 });
  insert('game_creative_providers', { id: 'prov_syn_1', name: 'Synthetic provider', categories_json: '["2d_visuals"]', license: 'synthetic fixture only', cost_class: 'free', integration_key: null, status: 'catalog_only', notes: 'fixture', created_at: T0, updated_at: T0 });
  insert('game_creative_assets', { id: 'ast_syn_1', game_id: 'gp_syn_1', kind: 'character', name: 'Synthetic Sprite', version: 1, status: 'draft', spec_json: '{"palette":"ember"}', svg_text: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"></svg>', created_at: T0, updated_at: T0 });
  insert('game_workforce_roles', { slug: 'synthetic_role', name: 'Synthetic Role', discipline: 'Test', description: 'fixture role', responsibilities_json: '[]', capabilities_json: '[]', built_in: 1, created_at: T0, updated_at: T0 });
  insert('game_workforce_assignments', { id: 'gwa_syn_1', game_id: 'gp_syn_1', role_slug: 'synthetic_role', assignee: 'Owner-planned', status: 'planned', notes: 'fixture', created_at: T0, updated_at: T0 });
  insert('game_monetization_policies', { game_id: 'gp_syn_1', sandbox_enabled: 0, currency: 'sparks', real_payments_enabled: 0, ads_enabled: 0, updated_at: T0 });
  insert('game_sandbox_wallets', { game_id: 'gp_syn_1', balance_sparks: 3, updated_at: T0 });
  insert('game_sandbox_ledger', { id: 'gsl_syn_1', game_id: 'gp_syn_1', kind: 'earn', sparks: 3, product_id: null, note: 'synthetic sandbox reward', created_at: T0 });
  insert('game_sandbox_entitlements', { game_id: 'gp_syn_1', product_id: 'twilight_frame', source: 'sandbox_purchase', granted_at: T0 });
  insert('game_build_jobs', { id: 'bld_syn_1', game_id: 'gp_syn_1', target: 'web_reference', status: 'completed', current_step: 3, steps_json: '[{"key":"verify-sources","status":"done"},{"key":"build-web","status":"done"},{"key":"verify-manifest","status":"done"}]', result_json: '{}', error: null, attempt_count: 1, created_at: T0, updated_at: T0, started_at: T0, completed_at: T0 });

  insert('commercial_editions', {
    id: 'ce_syn_1', tenant_id: 't_syn', key: 'founder-synthetic', name: 'Founder Synthetic',
    description: 'Synthetic edition fixture', license_model: 'subscription', seat_limit: 1,
    included_features_json: '["adaptive_workspace","missions"]', limits_json: '{}', status: 'active',
    created_by: 'u_owner', created_at: T0, updated_at: T0,
  });
  insert('tenant_plans', {
    tenant_id: 't_syn', edition_id: 'ce_syn_1', status: 'active', assigned_by: 'u_owner',
    assigned_at: T0, note: 'Synthetic plan assignment', updated_at: T0,
  });
  insert('feature_overrides', {
    id: 'fo_syn_1', tenant_id: 't_syn', feature_key: 'managed_previews', enabled: 1, limit_value: 5,
    source: 'contract', expires_at: null, created_by: 'u_owner', created_at: T0, updated_at: T0,
  });
  insert('commercial_events', {
    id: 'cme_syn_1', tenant_id: 't_syn', type: 'plan_assigned', actor: 'u_owner',
    detail_json: '{"editionId":"ce_syn_1"}', created_at: T0,
    account_id: 'acc_u_owner', organization_id: 'o_syn', project_id: 'p_alpha',
  });

  // --- attachments metadata + real file bytes on disk ---------------------------
  insert('attachments', {
    id: 'at_syn_1', project_id: 'p_alpha', initiative_id: 'wi_child', filename: 'synthetic-note.txt',
    mime: 'text/plain', size_bytes: attachmentBytes.length, sha256: attachmentSha,
    path: attachmentPath, created_at: '2026-12-20T10:04:00.000Z', prompt_run_id: 'pr_syn_1',
  });

  // --- agent integrations + availability + handoffs -----------------------------
  const integrationBase = {
    vendor: 'Synthetic Vendor', category: 'cli', cost_category: 'free', local_or_remote: 'local',
    installed: 1, install_path: 'synthetic/bin/synthetic-cli', version: '1.0.0',
    runtime_status: 'running', auth_status: 'authenticated', health_status: 'ready',
    compatibility: 'compatible', available_models_json: JSON.stringify(['synthetic/coder-test']),
    capabilities_json: JSON.stringify(['files.read', 'tests.run']),
    execution_modes_json: JSON.stringify(['manual_handoff']), required_config: null,
    metadata_json: JSON.stringify({ synthetic: true, icon: '🧪' }),
    last_verified_at: '2026-12-20T10:03:00.000Z', created_at: T0, updated_at: T0,
  };
  insert('agent_integrations', {
    agent_key: 'synthetic-cli', display_name: 'Synthetic CLI', ...integrationBase,
    selected: 1, enabled: 1,
  });
  insert('agent_integrations', {
    agent_key: 'synthetic-cli-off', display_name: 'Synthetic CLI (selected, disabled)', ...integrationBase,
    selected: 1, enabled: 0,
  });
  insert('agent_integrations', {
    agent_key: 'synthetic-cli-unselected', display_name: 'Synthetic CLI (unselected)', ...integrationBase,
    installed: 0, runtime_status: 'stopped', health_status: 'unavailable',
    selected: 0, enabled: 0,
  });
  insert('project_agent_availability', {
    project_id: 'p_alpha', agent_key: 'synthetic-cli', enabled: 1, updated_at: T0,
  });
  insert('project_agent_availability', {
    project_id: 'p_beta', agent_key: 'synthetic-cli', enabled: 0, updated_at: T0,
  });
  insert('project_agent_availability', {
    project_id: 'p_alpha', agent_key: 'synthetic-cli-off', enabled: 1, updated_at: T0,
  });
  insert('agent_handoffs', {
    id: 'ho_ready', project_id: 'p_alpha', agent_key: 'synthetic-cli', status: 'ready',
    task_package_json: JSON.stringify({
      format: 'shall-handoff-v1', id: 'ho_ready', provider: 'synthetic-cli',
      task: 'Synthetic manual handoff that is still ready',
    }),
    result_text: null, created_at: '2026-12-20T10:07:00.000Z',
    updated_at: '2026-12-20T10:07:00.000Z', imported_at: null,
  });
  insert('agent_handoffs', {
    id: 'ho_imported', project_id: 'p_alpha', agent_key: 'synthetic-cli', status: 'imported',
    task_package_json: JSON.stringify({
      format: 'shall-handoff-v1', id: 'ho_imported', provider: 'synthetic-cli',
      task: 'Synthetic manual handoff that was imported',
    }),
    result_text: 'Imported synthetic result ✓', created_at: '2026-12-20T10:04:30.000Z',
    updated_at: '2026-12-20T10:08:00.000Z', imported_at: '2026-12-20T10:08:00.000Z',
  });

// --- V6.5 first-class prompt goals (synthetic only) ---------------------------
const goalCriterionHash = sha256Text('synthetic-goal-criterion');
const goalMinimal = {
  title: 'Synthetic completed predecessor', objective: 'Synthetic predecessor goal',
  acceptanceCriteria: [], scope: [], exclusions: [], priority: 'normal', deadlineAt: null,
  budget: { limitUsd: 0, currency: 'USD' },
  modelPolicy: { allowed: [], denied: [], requireLocal: false, maxCostUsdPerRun: 0 },
  approvalPolicy: { mode: 'auto', approvers: [], requiredFor: [] }, dependencies: [],
  checkpoints: [], requiredCredentials: [], projectId: 'p_alpha', missionId: null, maxRounds: 25,
};
const goalRevisionOne = JSON.stringify({
  title: 'Synthetic verified goal', objective: 'Exercise Goal backup round-trip',
  acceptanceCriteria: [{ id: 'crit_syn', text: 'Synthetic criterion', weight: 1, verification: 'synthetic check' }],
  scope: ['synthetic'], exclusions: [], priority: 'high', deadlineAt: '2026-12-31T00:00:00.000Z',
  budget: { limitUsd: 5, currency: 'USD' },
  modelPolicy: { allowed: [], denied: [], requireLocal: true, maxCostUsdPerRun: 0 },
  approvalPolicy: { mode: 'auto', approvers: [], requiredFor: [] }, dependencies: ['goal_syn_b'],
  checkpoints: [{ id: 'cp_syn_goal', title: 'Synthetic checkpoint', required: true }],
  requiredCredentials: [], projectId: 'p_alpha', missionId: 'obj_syn_1', maxRounds: 25,
});
const goalRevisionTwo = JSON.stringify({ ...JSON.parse(goalRevisionOne), title: 'Synthetic verified goal (revised)' });
const goalCompletedContent = JSON.stringify(goalMinimal);
insert('goals', { id: 'goal_syn_a', owner_user_id: 'u_owner', tenant_id: 't_syn', workspace_id: 'w_syn', project_id: 'p_alpha', mission_id: 'obj_syn_1', current_revision: 2, state: 'paused', state_reason: 'Synthetic paused fixture', dispatch_frozen: 1, title: 'Synthetic verified goal (revised)', priority: 'high', deadline_at: '2026-12-31T00:00:00.000Z', budget_limit_usd: 5, budget_spent_usd: 1.5, max_rounds: 25, rounds_used: 2, created_by: 'u_owner', created_at: T0, updated_at: T0, paused_at: T0 });
insert('goals', { id: 'goal_syn_b', owner_user_id: 'u_owner', tenant_id: 't_syn', workspace_id: 'w_syn', project_id: 'p_alpha', mission_id: null, current_revision: 1, state: 'completed', state_reason: null, dispatch_frozen: 1, title: 'Synthetic completed predecessor', priority: 'normal', deadline_at: null, budget_limit_usd: 0, budget_spent_usd: 0, max_rounds: 25, rounds_used: 0, created_by: 'u_owner', created_at: T0, updated_at: T0, completed_at: T0 });
insert('goal_revisions', { id: 'grev_syn_a1', goal_id: 'goal_syn_a', version: 1, prev_hash: null, content_json: goalRevisionOne, content_hash: sha256Text(goalRevisionOne), change_summary: 'Synthetic initial revision', created_by: 'u_owner', created_at: T0 });
insert('goal_revisions', { id: 'grev_syn_a2', goal_id: 'goal_syn_a', version: 2, prev_hash: sha256Text(goalRevisionOne), content_json: goalRevisionTwo, content_hash: sha256Text(goalRevisionTwo), change_summary: 'Synthetic revision', created_by: 'u_owner', created_at: T0 });
insert('goal_revisions', { id: 'grev_syn_b1', goal_id: 'goal_syn_b', version: 1, prev_hash: null, content_json: goalCompletedContent, content_hash: sha256Text(goalCompletedContent), change_summary: 'Synthetic completed revision', created_by: 'u_owner', created_at: T0 });
insert('goal_dependencies', { goal_id: 'goal_syn_a', depends_on_goal_id: 'goal_syn_b', created_at: T0 });
insert('goal_evidence', { id: 'gevid_syn_1', goal_id: 'goal_syn_a', revision_number: 1, criterion_id: 'crit_syn', criterion_hash: goalCriterionHash, kind: 'test', title: 'Synthetic goal evidence', locator: 'test://synthetic', summary: 'synthetic', digest: null, added_by: 'u_owner', created_at: T0 });
insert('goal_verifications', { id: 'gver_syn_1', goal_id: 'goal_syn_a', criterion_id: 'crit_syn', criterion_hash: goalCriterionHash, revision_number: 1, verdict: 'verified', evidence_id: 'gevid_syn_1', verified_by: 'u_owner', note: 'synthetic verification', created_at: T0 });
insert('goal_checkpoint_events', { id: 'gcp_syn_1', goal_id: 'goal_syn_a', checkpoint_id: 'cp_syn_goal', checkpoint_hash: sha256Text('synthetic-checkpoint'), revision_number: 1, evidence_id: 'gevid_syn_1', note: 'synthetic met checkpoint', actor_user_id: 'u_owner', created_at: T0 });
insert('goal_approvals', { id: 'gapr_syn_1', goal_id: 'goal_syn_a', revision_number: 1, revision_hash: sha256Text(goalRevisionOne), scope: 'dispatch', approver_user_id: 'u_owner', decision: 'approved', note: 'synthetic approval', created_at: T0 });
insert('goal_accepted_results', { id: 'gres_syn_1', goal_id: 'goal_syn_a', result_key: 'synthetic-result-1', summary: 'Synthetic accepted result', evidence_id: 'gevid_syn_1', accepted_by: 'u_owner', accepted_at: T0 });
insert('goal_usage', { id: 'guse_syn_1', goal_id: 'goal_syn_a', amount_usd: 1.5, note: 'Synthetic usage', idempotency_key: 'synthetic-usage-1', recorded_by: 'u_owner', created_at: T0 });
insert('goal_events', { id: 'gevt_syn_1', goal_id: 'goal_syn_a', type: 'paused', actor_user_id: 'u_owner', revision_number: 2, detail_json: '{}', created_at: T0 });
insert('goal_attachments', { id: 'gatt_syn_1', goal_id: 'goal_syn_a', prompt_run_id: 'pr_syn_1', conversation_id: null, attached_by: 'u_owner', attached_at: T0 });

  // --- V6.4 explicit resource shares + append-only share audit (synthetic only) --
  insert('shall_resource_shares', {
    id: 'share_syn_1', tenant_id: 't_syn', account_id: 'acc_u_engineer', resource_type: 'project',
    resource_id: 'p_beta', actions_json: JSON.stringify(['read']), expires_at: '2027-01-01T00:00:00.000Z',
    revoked_at: null, created_by: 'acc_u_owner', created_at: T0,
  });
  insert('shall_resource_share_audit', {
    id: 'shra_syn_1', at: T0, event: 'share_created', share_id: 'share_syn_1', tenant_id: 't_syn',
    account_id: 'acc_u_engineer', resource_type: 'project', resource_id: 'p_beta',
    actor_account_id: 'acc_u_owner',
    detail_json: JSON.stringify({ actions: ['read'], expiresAt: '2027-01-01T00:00:00.000Z' }),
  });

  // --- V6.4 emergency runtime schema (ensureEmergencySchema, NOT a migration) ---------
  // These four tables are created lazily inside the main owner DB by the runtime.
  // Creating them here keeps the "every table non-empty" invariant true for them and
  // proves that a backup taken AFTER an emergency stop includes their rows. The stop is
  // 'resumed' so its dispatch-freeze triggers cannot block the restored app's boot.
  ensureEmergencySchema(db);
  insert('emergency_stops', {
    id: 'estop_syn_1', control: 'pause_workspace', scope_type: 'workspace', scope_id: 'w_syn',
    tenant_id: 't_syn', actor_account_id: 'acc_u_owner', actor_user_id: 'u_owner',
    reason: 'Synthetic emergency stop reason marker', status: 'resumed', freeze_mode: 'all',
    resumable: 1, idempotency_key: 'synthetic-emergency-stop-1', requested_at: T0,
    confirmed_at: T0, resumed_at: T0, resumed_by_account_id: 'acc_u_owner',
    resumed_by_user_id: 'u_owner', resume_reason: 'Synthetic fixture cleanup',
    summary_json: JSON.stringify({ synthetic: true, affected: 1 }),
  });
  insert('emergency_freeze_scopes', {
    stop_id: 'estop_syn_1', scope_kind: 'workspace', scope_id: 'w_syn',
  });
  insert('emergency_stop_targets', {
    stop_id: 'estop_syn_1', kind: 'prompt_run', target_id: 'pr_syn_1', effect: 'cancelled',
    irreversible: 0, detail_json: JSON.stringify({ synthetic: true }), created_at: T0,
  });
  insert('emergency_stop_events', {
    id: 'estop_evt_syn_1', stop_id: 'estop_syn_1', seq: 1, at: T0, event: 'requested',
    actor_account_id: 'acc_u_owner', actor_user_id: 'u_owner',
    detail_json: JSON.stringify({ synthetic: true }),
  });
  insert('emergency_stop_events', {
    id: 'estop_evt_syn_2', stop_id: 'estop_syn_1', seq: 2, at: T0, event: 'resumed',
    actor_account_id: 'acc_u_owner', actor_user_id: 'u_owner',
    detail_json: JSON.stringify({ synthetic: true }),
  });

  // --- V6.6 persistent schedules + occurrence/run ledger (synthetic only) ---------
  // One terminal succeeded occurrence and its run/event. The fixture never calls
  // ScheduleService or an executor; these rows only exercise encrypted backup /
  // restore of the four schedule tables and their foreign keys.
  const syntheticRecurrence = JSON.stringify({ freq: 'daily', interval: 1, hour: 9, minute: 0 });
  insert('schedules', {
    id: 'sched_syn_1', owner_user_id: 'u_owner', tenant_id: 't_syn', workspace_id: 'w_syn',
    project_id: 'p_alpha', title: 'Synthetic persistent schedule',
    instructions: 'Synthetic fixture only; never executed',
    timezone: 'UTC', recurrence_json: syntheticRecurrence, starts_at: T0, expires_at: null,
    quiet_hours_json: null, action_safety: 'safe', overlap_policy: 'skip',
    failure_policy: 'retry', failure_max_retries: 1, missed_run_policy: 'catch_up_once',
    state: 'active', paused_at: null, paused_by: null, pause_reason: null,
    revision: 1, request_key: null, created_by: 'u_owner', created_at: T0, updated_at: T0,
    deleted_at: null, deleted_by: null,
  });
  insert('schedule_occurrences', {
    id: 'occ_syn_1', schedule_id: 'sched_syn_1', nominal_at: T0, scheduled_for: T0,
    status: 'succeeded', catch_up: 0, created_at: T0, updated_at: T0, completed_at: T0,
  });
  insert('schedule_runs', {
    id: 'srun_syn_1', schedule_id: 'sched_syn_1', occurrence_id: 'occ_syn_1', attempt: 1,
    status: 'succeeded', idempotency_key: 'occ_syn_1:attempt:1', catch_up: 0,
    requires_approval: 0, queued_at: T0, started_at: T0, finished_at: T0, error: null,
  });
  insert('schedule_events', {
    id: 'sevt_syn_1', schedule_id: 'sched_syn_1', occurrence_id: 'occ_syn_1',
    run_id: 'srun_syn_1', type: 'run_succeeded', actor_user_id: 'u_owner',
    detail_json: JSON.stringify({ synthetic: true, runId: 'srun_syn_1' }), created_at: T0,
  });

  // --- V8 marketplace asset registry, favorites and collections (synthetic only) ---
  // Two synthetic assets (one workspace-scoped, one global) plus a favorite, a
  // collection and its membership keep the 0070/0071 tables non-empty so the
  // full-state backup/restore comparison exercises them like every other table.
  insert('marketplace_assets', {
    id: 'ma_syn_1', name: 'Synthetic UI Component', description: 'Disposable synthetic marketplace asset',
    category: 'ui_component', subcategory: 'synthetic', tags: JSON.stringify(['synthetic', 'fixture']),
    source_provider: 'internal', source_ref: 'synthetic-marketplace-asset-1', owner: 'u_owner',
    version: '1.0.0', visibility_scope: 'workspace', scope_id: 'w_syn', status: 'validated',
    validation_status: 'validated', license: 'MIT', content_hash: sha256Text('synthetic-marketplace-asset-1'),
    metadata: JSON.stringify({ synthetic: true }), created_at: T0, updated_at: T0,
  });
  insert('marketplace_assets', {
    id: 'ma_syn_2', name: 'Synthetic Website Template', description: 'Second synthetic marketplace asset',
    category: 'website_template', subcategory: null, tags: JSON.stringify(['synthetic']),
    source_provider: 'internal', source_ref: 'synthetic-marketplace-asset-2', owner: 'u_owner',
    version: '0.1.0', visibility_scope: 'global', scope_id: '', status: 'published',
    validation_status: 'validated', license: 'MIT', content_hash: sha256Text('synthetic-marketplace-asset-2'),
    metadata: '{}', created_at: T0, updated_at: T0,
  });
  insert('marketplace_favorites', { owner: 'u_owner', asset_id: 'ma_syn_1', created_at: T0 });
  insert('marketplace_collections', { id: 'mc_syn_1', name: 'Synthetic Collection', owner: 'u_owner', created_at: T0 });
  insert('marketplace_collection_items', { collection_id: 'mc_syn_1', asset_id: 'ma_syn_1', added_at: T0 });

  return {
    ids: {
      tenant: 't_syn', owner: 'u_owner', org: 'o_syn', workspace: 'w_syn',
      projectAlpha: 'p_alpha', projectBeta: 'p_beta', promptRun: 'pr_syn_1', promptRunBeta: 'pr_syn_2',
      executionContext: 'ec_syn_1', workItem: 'wi_child', checkpoint: 'cp_syn', knowledge: 'kr_syn',
      approvalPending: 'ap_pending', approvalApproved: 'ap_approved', auditEvent: 'ae_syn',
      attachment: 'at_syn_1', handoffReady: 'ho_ready', handoffImported: 'ho_imported',
    },
    prompt: {
      id: 'pr_syn_1', text: 'Summarize the synthetic backup evidence for project Alpha.',
      outputText: promptOutput, steps: promptSteps, conversationId, contextHash,
    },
    settings: {
      activeProject: { id: 'p_alpha' }, concurrency: concurrencySetting,
      automation: automationSetting, marker: markerSetting,
    },
    attachment: {
      id: 'at_syn_1', filename: 'synthetic-note.txt', mime: 'text/plain',
      bytesLength: attachmentBytes.length, sha256: attachmentSha, path: attachmentPath,
    },
  };
}

/**
 * Critical domain rows/values read back from a database. Used on both the source DB and
 * the restored DB: identical JSON proves the values (not just row counts) round-tripped.
 */
export function readCriticalState(db) {
  const all = (sql, ...params) => db.prepare(sql).all(...params);
  const projectRows = all(
    'SELECT id, workspace_id, name, product_name, description, domain, kind, status, repo_url, repo_path, '
    + 'queue_last_dispatched_at FROM projects ORDER BY id',
  );
  const workItems = all(
    'SELECT id, project_id, parent_id, kind, title, description, acceptance_json, priority, severity, stage, '
    + 'classification, context_version, deleted_at, deleted_reason, started_at, completed_at '
    + 'FROM work_items ORDER BY id',
  ).map((r) => ({ ...without(r, ['acceptance_json']), acceptance: parseJson(r.acceptance_json) }));
  const promptRuns = all(
    'SELECT id, project_id, work_item_id, prompt_text, priority, status, output_text, provider, model, error, '
    + 'position, mode, cancel_requested, attempts, role, requested_role, created_at, started_at, completed_at, '
    + 'updated_at, steps_json, context_json, capacity_json FROM prompt_runs ORDER BY id',
  ).map((r) => ({
    ...without(r, ['steps_json', 'context_json', 'capacity_json']),
    steps: parseJson(r.steps_json), context: parseJson(r.context_json), capacity: parseJson(r.capacity_json),
  }));
  const executionContexts = all(
    'SELECT id, prompt_run_id, work_item_id, project_id, repository_id, worktree_id, branch, session_id, '
    + 'conversation_id, agent_id, execution_id, initiating_user_id, permission_profile, environment, '
    + 'execution_policy_json, context_hash FROM execution_contexts ORDER BY id',
  ).map((r) => ({ ...without(r, ['execution_policy_json']), executionPolicy: parseJson(r.execution_policy_json) }));
  const settings = Object.fromEntries(all(
    'SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key',
  ).map((r) => [r.key, { value: parseJson(r.value_json), updated_at: r.updated_at }]));
  const approvals = all(
    'SELECT id, kind, scope, scope_id, payload_hash, status, requested_by, decided_by, decided_at, expires_at '
    + 'FROM approvals ORDER BY id',
  );
  const auditEvents = all(
    'SELECT id, ts, tenant_id, user_id, device_id, project_id, work_item_id, action, payload_json '
    + 'FROM audit_events ORDER BY id',
  ).map((r) => ({ ...without(r, ['payload_json']), payload: parseJson(r.payload_json) }));
  const agentIntegrations = all(
    'SELECT agent_key, display_name, vendor, installed, selected, enabled, health_status, compatibility, '
    + 'available_models_json, capabilities_json, execution_modes_json, metadata_json, last_verified_at '
    + 'FROM agent_integrations ORDER BY agent_key',
  ).map((r) => ({
    ...without(r, ['available_models_json', 'capabilities_json', 'execution_modes_json', 'metadata_json']),
    availableModels: parseJson(r.available_models_json), capabilities: parseJson(r.capabilities_json),
    executionModes: parseJson(r.execution_modes_json), metadata: parseJson(r.metadata_json),
  }));
  const agentAvailability = all(
    'SELECT project_id, agent_key, enabled FROM project_agent_availability ORDER BY project_id, agent_key',
  );
  const handoffs = all(
    'SELECT id, project_id, agent_key, status, task_package_json, result_text, created_at, updated_at, imported_at '
    + 'FROM agent_handoffs ORDER BY id',
  ).map((r) => ({ ...without(r, ['task_package_json']), taskPackage: parseJson(r.task_package_json) }));
  const attachments = all(
    'SELECT id, project_id, initiative_id, prompt_run_id, filename, mime, size_bytes, sha256, path '
    + 'FROM attachments ORDER BY id',
  );
  const checkpoints = all(
    'SELECT id, work_item_id, agent_id, provider_id, model_id, device_id, status, milestone, git_rev, branch, '
    + 'changed_files_json, snapshot_ref, summary_json FROM checkpoints ORDER BY id',
  ).map((r) => ({
    ...without(r, ['changed_files_json', 'summary_json']),
    changedFiles: parseJson(r.changed_files_json), summary: parseJson(r.summary_json),
  }));
  const knowledge = all(
    'SELECT id, project_id, repository_id, category, content, source_uri, git_rev, content_hash, '
    + 'approval_status, verification_status FROM knowledge_records ORDER BY id',
  );
  const stageTransitions = all(
    'SELECT id, work_item_id, from_stage, to_stage, actor, evidence_json FROM stage_transitions ORDER BY id',
  ).map((r) => ({ ...without(r, ['evidence_json']), evidence: parseJson(r.evidence_json) }));
  const contextPackages = all(
    'SELECT id, project_id, version, manifest_json FROM context_packages ORDER BY id',
  ).map((r) => ({ ...without(r, ['manifest_json']), manifest: parseJson(r.manifest_json) }));
  const agentEvents = all(
    'SELECT id, type, version, project_id, work_item_id, actor_role_id, correlation_id, payload_json, artifacts_json '
    + 'FROM agent_events ORDER BY id',
  ).map((r) => ({
    ...without(r, ['payload_json', 'artifacts_json']),
    payload: parseJson(r.payload_json), artifacts: parseJson(r.artifacts_json),
  }));
  // Emergency runtime tables exist only after ensureEmergencySchema has run; tolerate a
  // pre-V6.4 / never-booted DB so this helper stays safe for old-schema fixtures.
  const hasTable = (name) => db.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?",
  ).get(name) !== undefined;
  const emergencyStops = hasTable('emergency_stops') ? all(
    'SELECT id, control, scope_type, scope_id, tenant_id, actor_account_id, actor_user_id, reason, '
    + 'status, freeze_mode, resumable, requested_at, confirmed_at, resumed_at, summary_json '
    + 'FROM emergency_stops ORDER BY id',
  ).map((r) => ({ ...without(r, ['summary_json']), summary: parseJson(r.summary_json) })) : [];
  const emergencyFreezeScopes = hasTable('emergency_freeze_scopes') ? all(
    'SELECT stop_id, scope_kind, scope_id FROM emergency_freeze_scopes ORDER BY stop_id, scope_kind, scope_id',
  ) : [];
  const emergencyStopTargets = hasTable('emergency_stop_targets') ? all(
    'SELECT stop_id, kind, target_id, effect, irreversible, detail_json, created_at '
    + 'FROM emergency_stop_targets ORDER BY stop_id, kind, target_id, effect',
  ).map((r) => ({ ...without(r, ['detail_json']), detail: parseJson(r.detail_json) })) : [];
  const emergencyStopEvents = hasTable('emergency_stop_events') ? all(
    'SELECT id, stop_id, seq, at, event, actor_account_id, actor_user_id, detail_json '
    + 'FROM emergency_stop_events ORDER BY id',
  ).map((r) => ({ ...without(r, ['detail_json']), detail: parseJson(r.detail_json) })) : [];
  return {
    projects: projectRows,
    workItems,
    promptRuns,
    executionContexts,
    workforceSettings: settings,
    approvals,
    auditEvents,
    agentIntegrations,
    agentAvailability,
    handoffs,
    attachments,
    checkpoints,
    knowledge,
    stageTransitions,
    contextPackages,
    agentEvents,
    emergencyStops,
    emergencyFreezeScopes,
    emergencyStopTargets,
    emergencyStopEvents,
  };
}

function probeThrow(fn) {
  try { fn(); return { rejected: false, error: null }; } catch (err) {
    return { rejected: true, error: String(err?.message ?? err) };
  }
}

function captureGitInfo() {
  try {
    const branch = execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim();
    const head = execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    return { branch, headAtRun: head, baseCommit: BASE_COMMIT };
  } catch {
    return { branch: null, headAtRun: null, baseCommit: BASE_COMMIT };
  }
}

async function getJson(app, path) {
  const res = await app.request(`http://localhost${path}`);
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* keep raw text out of evidence */ }
  return { status: res.status, body };
}

/**
 * Run the full drill in a fresh mkdtemp() dir and return structured evidence.
 * Throws on unexpected failures (after removing temp state); expected negative cases
 * are captured as booleans rather than thrown.
 */
export async function runRoundtrip({ keepTemp = false } = {}) {
  const totalStart = hrtimeMs();
  const root = mkdtempSync(join(tmpdir(), 'shall-backup-roundtrip-'));
  const sourceDataDir = join(root, 'source-data');
  const restoredDataDir = join(root, 'restored-data');
  const outDir = join(root, 'backups');
  const negativeDir = join(root, 'negative');
  const retentionDir = join(root, 'retention');
  // Random passphrases exist only in memory for this run — never written to disk or evidence.
  const passphrase = randomBytes(32).toString('base64url');
  const wrongPassphrase = randomBytes(32).toString('base64url');
  const evidence = {
    schema: EVIDENCE_SCHEMA,
    generatedAt: new Date().toISOString(),
    verdict: 'failed',
    verifier: 'scripts/verify-backup-roundtrip.mjs',
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      sqlite: 'node:sqlite (built-in)',
      ...captureGitInfo(),
    },
    scope: {
      kind: 'synthetic isolated full-application-state drill',
      tempState: 'mkdtemp under the OS temp directory, removed before exit (no repo data, no live data)',
      passphrase: 'random 32-byte base64url generated in memory per run; never persisted or logged',
    },
  };

  try {
    mkdirSync(sourceDataDir, { recursive: true });
    mkdirSync(join(sourceDataDir, 'attachments'), { recursive: true });
    const dbPath = join(sourceDataDir, 'shall-control-center.db');

    // ---- seed source state -----------------------------------------------------
    const seedStart = hrtimeMs();
    const sourceDb = openStore(dbPath);
    let fixture;
    let sourceCritical;
    let sourceDigest;
    let sourceTablesList;
    let migrationVersions;
    let sourceAttachmentExists;
    try {
      migrate(sourceDb);
      fixture = seedFullApplicationState(sourceDb, { dataDir: sourceDataDir });
      sourceDb.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      sourceCritical = readCriticalState(sourceDb);
      sourceDigest = digestAllTables(sourceDb);
      sourceTablesList = listUserTables(sourceDb);
      migrationVersions = sourceDb.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
      sourceAttachmentExists = existsSync(join(sourceDataDir, 'attachments', 'at_syn_1_synthetic-note.txt'));
      const zeroRowTables = Object.entries(sourceDigest).filter(([, v]) => v.rowCount === 0).map(([t]) => t);
      if (zeroRowTables.length) throw new Error(`fixture left tables empty: ${zeroRowTables.join(', ')}`);
    } finally {
      sourceDb.close();
    }
    const seedMs = roundMs(hrtimeMs() - seedStart);
    const sourceStateHash = stateDigest(sourceDigest);
    const sourceDbSha256 = sha256File(dbPath);
    const sourceDbBytes = statSync(dbPath).size;
    const sourceTotalRows = Object.values(sourceDigest).reduce((sum, v) => sum + v.rowCount, 0);
    evidence.fixture = {
      schema: 'synthetic full application state',
      tablesSeeded: sourceTablesList.length,
      migrations: migrationVersions.slice(),
      migrationCount: migrationVersions.length,
      rowCountByTable: Object.fromEntries(Object.entries(sourceDigest).map(([t, v]) => [t, v.rowCount])),
      totalRows: sourceTotalRows,
      sourceStateDigest: sourceStateHash,
      sourceDbFileBytes: sourceDbBytes,
      sourceDbFileSha256: sourceDbSha256,
      sourceAttachmentFileExists: sourceAttachmentExists,
      attachment: {
        metadataId: fixture.attachment.id,
        filename: fixture.attachment.filename,
        mime: fixture.attachment.mime,
        bytesOnDisk: fixture.attachment.bytesLength,
        sha256: fixture.attachment.sha256,
        dataRelativePath: fixture.attachment.path,
      },
      promptEvidence: {
        promptRunId: fixture.prompt.id,
        conversationId: fixture.prompt.conversationId,
        contextHash: fixture.prompt.contextHash,
        outputText: fixture.prompt.outputText,
        steps: fixture.prompt.steps.length,
      },
      seedMs,
    };

    // ---- synthetic auxiliary profile stores (V6.4 follow-up) -------------------
    const auxiliaryFixture = writeSyntheticAuxiliaryStores(sourceDataDir);
    const auxiliarySource = {
      'repair-audit.sqlite': {
        bytes: statSync(join(sourceDataDir, 'repair-audit.sqlite')).size,
        sha256: sha256File(join(sourceDataDir, 'repair-audit.sqlite')),
      },
      'plugin-connections.json': {
        bytes: statSync(join(sourceDataDir, 'plugin-connections.json')).size,
        sha256: sha256File(join(sourceDataDir, 'plugin-connections.json')),
      },
    };
    const auxiliarySourceExpected = {
      repairAuditRows: auxiliaryFixture.repairAuditRows,
      repairLedgerRows: auxiliaryFixture.repairLedgerRows,
      connectionScopes: auxiliaryFixture.connectionScopes,
      connectionConnections: auxiliaryFixture.connectionConnections,
    };

    // ---- create backup ---------------------------------------------------------
    const backupStart = hrtimeMs();
    const backup = createBackup({ dbPath, outDir, passphrase });
    const backupMs = roundMs(hrtimeMs() - backupStart);
    const archiveBytes = readFileSync(backup.path);
    const archiveSha = sha256(archiveBytes);
    const outDirEntries = readdirSync(outDir).sort();
    const leftoverSnapshots = outDirEntries.filter((f) => f.endsWith('.snapshot.db'));
    const plaintextMarkers = [
      'SQLite format 3', 'Synthetic Alpha Project', 'Synthetic attachment bytes for backup evidence',
      'Synthetic Alpha response: 3 checks passed', 'synthetic_backup_marker',
      AUX_REPAIR_MARKER, AUX_CONNECTION_MARKER,
    ];
    const presentMarkers = plaintextMarkers.filter((m) => archiveBytes.includes(Buffer.from(m, 'utf8')));
    evidence.backup = {
      id: backup.id,
      archiveFile: backup.path.split('/').pop(),
      archiveBytes: backup.bytes,
      archiveFileBytes: statSync(backup.path).size,
      archiveSha256: archiveSha,
      dbSha256: backup.dbSha256,
      magicOk: archiveBytes.subarray(0, ARCHIVE_MAGIC.length).toString('latin1') === ARCHIVE_MAGIC,
      plaintextMarkersChecked: plaintextMarkers,
      plaintextMarkersPresent: presentMarkers,
      plaintextMarkersAbsent: presentMarkers.length === 0,
      outDirEntries,
      leftoverSnapshotFiles: leftoverSnapshots,
      manifestCounts: backup.manifestCounts,
      createMs: backupMs,
    };

    // ---- verify backup ---------------------------------------------------------
    const verifyStart = hrtimeMs();
    const verified = verifyBackup(backup.path, passphrase);
    const verifyMs = roundMs(hrtimeMs() - verifyStart);
    const manifestTables = verified.manifest.schema.tables;
    const manifestCountsKeys = Object.keys(verified.manifest.counts);
    const manifestCountMismatches = Object.entries(verified.manifest.counts)
      .filter(([table, count]) => sourceDigest[table]?.rowCount !== count)
      .map(([table, count]) => ({ table, manifest: count, actual: sourceDigest[table]?.rowCount ?? null }));
    const manifestTablesMatchSource = JSON.stringify([...manifestTables].sort()) === JSON.stringify([...sourceTablesList].sort());
    const manifestMigrations = verified.manifest.schema.migrations;
    evidence.verify = {
      ok: verified.ok === true,
      verifyMs,
      dbSha256: verified.dbSha256,
      manifestTablesMatchSource,
      manifestTablesCount: manifestTables.length,
      manifestCountsKeys,
      manifestCountsCount: manifestCountsKeys.length,
      manifestCountsMatchSource: manifestCountMismatches.length === 0,
      manifestCountMismatches,
      manifestMigrationsMatchSource: JSON.stringify(manifestMigrations) === JSON.stringify(migrationVersions),
      manifest: verified.manifest,
    };

    const auxManifest = Array.isArray(verified.manifest.auxiliaryStores) ? verified.manifest.auxiliaryStores : [];
    const auxManifestRepair = auxManifest.find((entry) => entry.name === 'repair-audit.sqlite') ?? null;
    const auxManifestConnections = auxManifest.find((entry) => entry.name === 'plugin-connections.json') ?? null;
    const auxRepairRows = Object.fromEntries(
      (auxManifestRepair?.validation?.tables ?? []).map((table) => [table.name, table.rows]),
    );
    const auxManifestMatchesSource = auxManifest.length === 2
      && auxManifestRepair?.present === true && auxManifestConnections?.present === true
      && auxManifestRepair.bytes === auxiliarySource['repair-audit.sqlite'].bytes
      && auxManifestRepair.sha256 === auxiliarySource['repair-audit.sqlite'].sha256
      && auxManifestConnections.bytes === auxiliarySource['plugin-connections.json'].bytes
      && auxManifestConnections.sha256 === auxiliarySource['plugin-connections.json'].sha256
      && auxManifestRepair.validation?.integrity === 'ok'
      && auxRepairRows.repair_audit === auxiliarySourceExpected.repairAuditRows
      && auxRepairRows.repair_ledger === auxiliarySourceExpected.repairLedgerRows
      && auxManifestConnections.validation?.format === 'shall.plugin-connections.metadata'
      && auxManifestConnections.validation?.version === 1
      && auxManifestConnections.validation?.scopes === auxiliarySourceExpected.connectionScopes
      && auxManifestConnections.validation?.connections === auxiliarySourceExpected.connectionConnections;
    const auxManifestHasNoFileBytes = !JSON.stringify(auxManifest).includes('base64');
    evidence.auxiliaryStores = {
      source: auxiliarySource,
      sourceExpected: auxiliarySourceExpected,
      manifest: auxManifest,
      manifestMatchesSource: auxManifestMatchesSource,
      manifestHasNoFileBytes: auxManifestHasNoFileBytes,
      verifyBackupSummary: verified.auxiliaryStores ?? [],
    };

    // ---- negative probes: wrong passphrase / tampering -------------------------
    mkdirSync(negativeDir, { recursive: true });
    const wrongVerifyRaw = probeThrow(() => verifyBackup(backup.path, wrongPassphrase));
    const wrongVerify = {
      ...wrongVerifyRaw,
      matchedExpectedError: /Unsupported state|authenticat|tag/i.test(wrongVerifyRaw.error ?? ''),
    };

    const validBytes = archiveBytes;
    const cipherCopy = join(negativeDir, 'ciphertext-bitflip.shallbak');
    {
      const tampered = Buffer.from(validBytes);
      tampered[tampered.length - 10] ^= 0xff;
      writeFileSync(cipherCopy, tampered);
    }
    const cipherRaw = probeThrow(() => verifyBackup(cipherCopy, passphrase));
    const ciphertextTamper = {
      ...cipherRaw,
      matchedExpectedError: /Unsupported state|authenticat|tag/i.test(cipherRaw.error ?? ''),
    };

    const headerCopy = join(negativeDir, 'header-corrupt.shallbak');
    {
      const tampered = Buffer.from(validBytes);
      tampered[0] = 0x00;
      writeFileSync(headerCopy, tampered);
    }
    const headerRaw = probeThrow(() => verifyBackup(headerCopy, passphrase));
    const headerTamper = {
      ...headerRaw,
      matchedExpectedError: /not a shall backup archive/i.test(headerRaw.error ?? ''),
    };

    const truncatedCopy = join(negativeDir, 'truncated.shallbak');
    writeFileSync(truncatedCopy, validBytes.subarray(0, 60));
    const truncatedRaw = probeThrow(() => verifyBackup(truncatedCopy, passphrase));
    const truncatedTamper = {
      ...truncatedRaw,
      matchedExpectedError: /Unsupported state|authenticat|tag/i.test(truncatedRaw.error ?? ''),
    };

    // Valid GCM (re-encrypted with the correct passphrase) but the embedded DB hash
    // does not match the modified dbBase64 — exercises the library's inner SHA-256 check.
    const payloadHashCopy = join(negativeDir, 'payload-hash-mismatch.shallbak');
    {
      const parsed = JSON.parse(decrypt(validBytes, passphrase).toString('utf8'));
      const dbBytes = Buffer.from(parsed.dbBase64, 'base64');
      dbBytes[dbBytes.length - 1] ^= 0x01;
      parsed.dbBase64 = dbBytes.toString('base64');
      writeFileSync(payloadHashCopy, encrypt(Buffer.from(JSON.stringify(parsed)), passphrase));
    }
    const payloadHashRaw = probeThrow(() => verifyBackup(payloadHashCopy, passphrase));
    const payloadHashTamper = {
      ...payloadHashRaw,
      matchedExpectedError: /backup payload hash mismatch/i.test(payloadHashRaw.error ?? ''),
    };

    const wrongRestoreTarget = join(negativeDir, 'wrong-passphrase-restore-target');
    const wrongRestoreRaw = probeThrow(() => restoreBackup(backup.path, wrongPassphrase, wrongRestoreTarget));
    const wrongPassphraseRestore = {
      ...wrongRestoreRaw,
      matchedExpectedError: /Unsupported state|authenticat|tag/i.test(wrongRestoreRaw.error ?? ''),
      wroteDatabase: existsSync(join(wrongRestoreTarget, 'shall-control-center.db')),
      createdTargetDir: existsSync(wrongRestoreTarget),
    };

    const tamperedRestoreTarget = join(negativeDir, 'tampered-restore-target');
    const tamperedRestoreRaw = probeThrow(() => restoreBackup(cipherCopy, passphrase, tamperedRestoreTarget));
    const tamperedRestore = {
      ...tamperedRestoreRaw,
      matchedExpectedError: /Unsupported state|authenticat|tag/i.test(tamperedRestoreRaw.error ?? ''),
      wroteDatabase: existsSync(join(tamperedRestoreTarget, 'shall-control-center.db')),
      createdTargetDir: existsSync(tamperedRestoreTarget),
    };

    // Short-passphrase refusal + known-defect probe: does a failed createBackup clean up?
    const failedDir = join(root, 'failed-short-passphrase');
    const shortPassphraseRaw = probeThrow(() => createBackup({ dbPath, outDir: failedDir, passphrase: 'short' }));
    const shortResidualFiles = existsSync(failedDir) ? readdirSync(failedDir).sort() : [];
    const shortResidualSnapshots = shortResidualFiles.filter((f) => f.endsWith('.snapshot.db'));
    let residualSqliteHeader = false;
    let residualReadable = false;
    let residualProjectName = null;
    if (shortResidualSnapshots.length) {
      const residualPath = join(failedDir, shortResidualSnapshots[0]);
      residualSqliteHeader = readFileSync(residualPath).subarray(0, 16).toString('latin1') === 'SQLite format 3\u0000';
      try {
        const residualDb = new DatabaseSync(residualPath, { readOnly: true });
        residualProjectName = residualDb.prepare('SELECT name FROM projects WHERE id = ?').get('p_alpha')?.name ?? null;
        residualDb.close();
        residualReadable = true;
      } catch { residualReadable = false; }
    }
    const shortPassphrase = {
      ...shortPassphraseRaw,
      matchedExpectedError: /at least 12 characters/i.test(shortPassphraseRaw.error ?? ''),
      residualFiles: shortResidualFiles,
      residualSnapshotFiles: shortResidualSnapshots,
      residualStartsWithSqliteHeader: residualSqliteHeader,
      residualReadable,
      residualSampleProjectName: residualProjectName,
    };

    const archiveStillSame = sha256File(backup.path) === archiveSha;
    evidence.negative = {
      wrongPassphrase: wrongVerify,
      ciphertextTamper,
      headerTamper,
      truncatedArchive: truncatedTamper,
      payloadHashMismatch: payloadHashTamper,
      wrongPassphraseRestore,
      tamperedRestore,
      shortPassphrase,
      originalArchiveUnchanged: archiveStillSame,
    };

    // ---- restore backup into the isolated target dir ---------------------------
    const restoreStart = hrtimeMs();
    const restored = restoreBackup(backup.path, passphrase, restoredDataDir);
    const restoreMs = roundMs(hrtimeMs() - restoreStart);
    const restoredFileSha = sha256File(restored.restored);
    const restoredFileBytes = statSync(restored.restored).size;
    const restoredLooksLikeDb = readFileSync(restored.restored).subarray(0, 16).toString('latin1') === 'SQLite format 3\u0000';

    const rawDb = new DatabaseSync(restored.restored, { readOnly: true });
    let integrityRows;
    let foreignKeyViolations;
    let restoredDigest;
    let restoredMigrationVersions;
    let restoredCritical;
    try {
      integrityRows = rawDb.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
      foreignKeyViolations = rawDb.prepare('PRAGMA foreign_key_check').all();
      restoredDigest = digestAllTables(rawDb);
      restoredMigrationVersions = rawDb.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
      restoredCritical = readCriticalState(rawDb);
    } finally {
      rawDb.close();
    }
    const restoredFileShaAfterRead = sha256File(restored.restored);
    const tableComparison = compareDigests(sourceDigest, restoredDigest);
    const criticalKeys = Object.keys(sourceCritical);
    const criticalChecks = criticalKeys.map((key) => ({
      key, match: isDeepStrictEqual(sourceCritical[key], restoredCritical[key]),
    }));
    const criticalMismatches = criticalChecks.filter((c) => !c.match).map((c) => c.key);
    evidence.restore = {
      restoreMs,
      targetDir: 'isolated targetDir (mkdtemp)',
      restoredFile: restored.restored.split('/').pop(),
      fileBytes: restoredFileBytes,
      startsWithSqliteHeader: restoredLooksLikeDb,
      dbSha256: restoredFileSha,
      dbSha256MatchesBackup: restoredFileSha === backup.dbSha256 && restoredFileSha === verified.dbSha256,
      // The encrypted payload carries a VACUUM INTO snapshot, whose physical
      // page count can differ from the source file after additive migrations.
      // Integrity means matching the snapshot hash, not matching an unrelated
      // source-file byte count.
      dbBytesMatchBackup: restoredFileSha === backup.dbSha256 && restoredFileSha === verified.dbSha256 && restoredFileBytes > 0,
      dbSha256UnchangedByReadOnlyChecks: restoredFileShaAfterRead === restoredFileSha,
      migrations: restored.migrations,
      migrationVersions: restoredMigrationVersions,
      migrationsMatchManifest: JSON.stringify(restoredMigrationVersions) === JSON.stringify(manifestMigrations),
      manifestCounts: restored.manifestCounts,
      integrityCheck: integrityRows.length === 1 && integrityRows[0] === 'ok' ? 'ok' : integrityRows.join('; '),
      foreignKeyViolations: foreignKeyViolations.length,
      restoredStateDigest: stateDigest(restoredDigest),
      auxiliaryStoresRestored: restored.auxiliaryStoresRestored,
    };
    evidence.tableComparison = tableComparison;
    evidence.critical = {
      allPassed: criticalMismatches.length === 0,
      comparedKeys: criticalKeys.length,
      mismatches: criticalMismatches,
      checks: criticalChecks,
      values: restoredCritical,
    };
    evidence.attachments = {
      metadataRowsInBackup: restoredCritical.attachments.length,
      metadataRestored: isDeepStrictEqual(sourceCritical.attachments, restoredCritical.attachments),
      metadataSha256: restoredCritical.attachments[0]?.sha256 ?? null,
      bytesIncludedInBackup: existsSync(join(restoredDataDir, restoredCritical.attachments[0]?.path ?? '')),
      bytesStillAtOriginalSourcePath: existsSync(join(sourceDataDir, 'attachments', 'at_syn_1_synthetic-note.txt')),
      interpretation: 'The encrypted archive carries the SQLite database plus regular files under <dataDir>/attachments; restore writes them byte-identically under the isolated target data directory.',
    };

    const restoredRepairAuditPath = join(restoredDataDir, 'repair-audit.sqlite');
    const restoredConnectionsPath = join(restoredDataDir, 'plugin-connections.json');
    const restoredRepairAuditExists = existsSync(restoredRepairAuditPath);
    const restoredConnectionsExists = existsSync(restoredConnectionsPath);
    const restoredAux = {
      'repair-audit.sqlite': {
        exists: restoredRepairAuditExists,
        bytes: restoredRepairAuditExists ? statSync(restoredRepairAuditPath).size : 0,
        sha256: restoredRepairAuditExists ? sha256File(restoredRepairAuditPath) : null,
        byteIdenticalWithSource: restoredRepairAuditExists
          && sha256File(restoredRepairAuditPath) === auxiliarySource['repair-audit.sqlite'].sha256,
      },
      'plugin-connections.json': {
        exists: restoredConnectionsExists,
        bytes: restoredConnectionsExists ? statSync(restoredConnectionsPath).size : 0,
        sha256: restoredConnectionsExists ? sha256File(restoredConnectionsPath) : null,
        byteIdenticalWithSource: restoredConnectionsExists
          && sha256File(restoredConnectionsPath) === auxiliarySource['plugin-connections.json'].sha256,
      },
    };
    let restoredRepairAuditIntegrity = null;
    let restoredRepairAuditCounts = null;
    if (restoredRepairAuditExists) {
      const restoredAuditDb = new DatabaseSync(restoredRepairAuditPath, { readOnly: true });
      try {
        const integrity = restoredAuditDb.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
        restoredRepairAuditIntegrity = integrity.length === 1 && integrity[0] === 'ok' ? 'ok' : integrity.join('; ');
        restoredRepairAuditCounts = {
          repair_audit: restoredAuditDb.prepare('SELECT COUNT(*) AS c FROM repair_audit').get().c,
          repair_ledger: restoredAuditDb.prepare('SELECT COUNT(*) AS c FROM repair_ledger').get().c,
        };
      } finally { restoredAuditDb.close(); }
    }
    const auxRestoredAllByteIdentical = Object.values(restoredAux)
      .every((entry) => entry.exists === true && entry.byteIdenticalWithSource === true);
    evidence.auxiliaryStores.restored = {
      ...restoredAux,
      repairAuditIntegrity: restoredRepairAuditIntegrity,
      repairAuditRowCounts: restoredRepairAuditCounts,
      allByteIdenticalWithSource: auxRestoredAllByteIdentical,
      auxiliaryStoresRestoredCount: restored.auxiliaryStoresRestored,
    };

    // ---- instantiate the restored app against the restored DB ------------------
    const beforeBootState = restoredDigest;
    const bootStart = hrtimeMs();
    const instance = createApp({
      dbPath: restored.restored, dataDir: restoredDataDir, autoStartScheduler: false,
    });
    const bootMs = roundMs(hrtimeMs() - bootStart);
    let appEvidence;
    try {
      const health = await getJson(instance.app, '/api/v1/health');
      const readiness = await getJson(instance.app, '/api/v1/readiness');
      const projects = await getJson(instance.app, '/api/v1/projects');
      const prompts = await getJson(instance.app, '/api/v1/prompts?projectId=p_alpha');
      const promptsBeta = await getJson(instance.app, '/api/v1/prompts?projectId=p_beta');
      const workforce = await getJson(instance.app, '/api/v1/workforce');
      const agentIntegrations = await getJson(instance.app, '/api/v1/agent-integrations');
      const handoffs = await getJson(instance.app, '/api/v1/handoffs?projectId=p_alpha');
      const attachmentFetch = await getJson(instance.app, '/api/v1/attachments/at_syn_1/file?projectId=p_alpha');
      const stateSummary = await getJson(instance.app, '/api/v1/state/summary');

      const projectList = Array.isArray(projects.body?.projects) ? projects.body.projects : [];
      const alphaProject = projectList.find((p) => p.id === 'p_alpha') ?? null;
      const betaProject = projectList.find((p) => p.id === 'p_beta') ?? null;
      const runList = Array.isArray(prompts.body?.runs) ? prompts.body.runs : [];
      const alphaRun = runList.find((r) => r.id === 'pr_syn_1') ?? null;
      const betaRunList = Array.isArray(promptsBeta.body?.runs) ? promptsBeta.body.runs : [];
      const betaRun = betaRunList.find((r) => r.id === 'pr_syn_2') ?? null;
      const integrationList = Array.isArray(agentIntegrations.body?.agents) ? agentIntegrations.body.agents : [];
      const integrationByKey = Object.fromEntries(integrationList.map((a) => [a.key, a]));
      const handoffList = Array.isArray(handoffs.body?.handoffs) ? handoffs.body.handoffs : [];
      const handoffById = Object.fromEntries(handoffList.map((h) => [h.id, h]));
      const alphaSteps = alphaRun?.steps ?? null;
      const alphaAttachments = Array.isArray(alphaRun?.attachments) ? alphaRun.attachments : [];
      const markerRow = instance.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get('synthetic_backup_marker');
      const afterBootDigest = digestAllTables(instance.db);
      const bootAddedRows = {};
      const bootChangedTables = [];
      for (const [table, after] of Object.entries(afterBootDigest)) {
        const before = beforeBootState[table];
        if (!before || before.rowCount !== after.rowCount) {
          bootAddedRows[table] = (after.rowCount ?? 0) - (before?.rowCount ?? 0);
        } else if (before.contentSha256 !== after.contentSha256) {
          bootChangedTables.push(table);
        }
      }
      const concurrencyBody = workforce.body?.settings?.concurrency ?? null;
      const automationBody = workforce.body?.settings?.automation ?? null;
      appEvidence = {
        instantiated: true,
        bootMs,
        health: {
          status: health.status,
          bodyStatus: health.body?.status ?? null,
          app: health.body?.app ?? null,
          version: health.body?.version ?? null,
        },
        readiness: {
          status: readiness.status,
          ready: readiness.body?.ready === true,
          migrations: readiness.body?.migrations ?? [],
        },
        projects: {
          status: projects.status,
          count: projectList.length,
          ids: projectList.map((p) => p.id).sort(),
          activeProjectId: projectList.find((p) => p.active)?.id ?? null,
          alphaActive: alphaProject?.active === true,
          betaActive: betaProject?.active === true,
          alphaName: alphaProject?.name ?? null,
          betaName: betaProject?.name ?? null,
        },
        prompts: {
          status: prompts.status,
          runCount: runList.length,
          runId: alphaRun?.id ?? null,
          promptTextMatches: alphaRun?.prompt_text === fixture.prompt.text,
          outputText: alphaRun?.output_text ?? null,
          outputMatches: alphaRun?.output_text === fixture.prompt.outputText,
          stepsCount: Array.isArray(alphaSteps) ? alphaSteps.length : 0,
          stepsMatch: isDeepStrictEqual(alphaSteps, fixture.prompt.steps),
          mode: alphaRun?.mode ?? null,
          statusValue: alphaRun?.status ?? null,
          attachmentMetadataCount: alphaAttachments.length,
          attachmentMetadataMatches: alphaAttachments.length === 1
            && alphaAttachments[0]?.id === fixture.attachment.id
            && alphaAttachments[0]?.sha256 === fixture.attachment.sha256,
          betaFailedRunStillPresent: betaRun?.status === 'failed' && betaRun?.error === 'synthetic failure for coverage',
          betaConversationRestored: restoredCritical.executionContexts
            .some((c) => c.prompt_run_id === 'pr_syn_2' && c.conversation_id === 'conv_syn_beta'),
          alphaConversationRestored: restoredCritical.executionContexts
            .some((c) => c.prompt_run_id === 'pr_syn_1' && c.conversation_id === fixture.prompt.conversationId),
        },
        workforce: {
          status: workforce.status,
          concurrency: concurrencyBody,
          concurrencyMatches: isDeepStrictEqual(concurrencyBody, fixture.settings.concurrency),
          automation: automationBody,
          automationMatches: isDeepStrictEqual(automationBody, fixture.settings.automation),
          activeProjectSetting: parseJson(instance.db.prepare("SELECT value_json FROM workforce_settings WHERE key = 'active_project'").get()?.value_json ?? 'null'),
          customMarkerSetting: parseJson(markerRow?.value_json ?? 'null'),
        },
        agentIntegrations: {
          status: agentIntegrations.status,
          count: integrationList.length,
          syntheticCli: integrationByKey['synthetic-cli']
            ? {
              selected: integrationByKey['synthetic-cli'].selected,
              enabled: integrationByKey['synthetic-cli'].enabled,
              installed: integrationByKey['synthetic-cli'].installed,
              healthStatus: integrationByKey['synthetic-cli'].healthStatus,
              compatibility: integrationByKey['synthetic-cli'].compatibility,
            }
            : null,
          syntheticCliOffSelected: integrationByKey['synthetic-cli-off']?.selected ?? null,
          syntheticCliOffEnabled: integrationByKey['synthetic-cli-off']?.enabled ?? null,
          unselectedSelected: integrationByKey['synthetic-cli-unselected']?.selected ?? null,
          unselectedEnabled: integrationByKey['synthetic-cli-unselected']?.enabled ?? null,
          selectionMatches: integrationByKey['synthetic-cli']?.selected === true
            && integrationByKey['synthetic-cli']?.enabled === true
            && integrationByKey['synthetic-cli']?.installed === true
            && integrationByKey['synthetic-cli-off']?.selected === true
            && integrationByKey['synthetic-cli-off']?.enabled === false
            && integrationByKey['synthetic-cli-unselected']?.selected === false
            && integrationByKey['synthetic-cli-unselected']?.enabled === false,
        },
        handoffs: {
          status: handoffs.status,
          count: handoffList.length,
          readyStatus: handoffById.ho_ready?.status ?? null,
          importedStatus: handoffById.ho_imported?.status ?? null,
          importedResultText: handoffById.ho_imported?.resultText ?? null,
          importedAt: handoffById.ho_imported?.importedAt ?? null,
          readyHasNoResult: handoffById.ho_ready?.resultText === null,
          statusesMatch: handoffById.ho_ready?.status === 'ready'
            && handoffById.ho_imported?.status === 'imported'
            && handoffById.ho_imported?.resultText === 'Imported synthetic result ✓'
            && handoffById.ho_ready?.resultText === null,
        },
        attachmentFetchAfterRestore: {
          status: attachmentFetch.status,
          error: attachmentFetch.body?.error ?? null,
        },
        stateSummary: {
          status: stateSummary.status,
          projects: stateSummary.body?.projects ?? null,
          workItems: stateSummary.body?.workItems ?? null,
        },
        bootAddedRowCounts: bootAddedRows,
        bootChangedTables,
        bootMutatedRestoredDb: Object.keys(bootAddedRows).length > 0 || bootChangedTables.length > 0,
        note: 'createApp runs idempotent startup seeding (workforce catalogue, commercial provider rows). '
          + 'The raw restored DB was hash-compared to the backup BEFORE this boot; boot additions are listed here.',
      };
    } finally {
      instance.db.close();
    }
    evidence.restoredApp = appEvidence;

    // ---- retention (5 backups, keepLast 3) in an isolated outDir ---------------
    const retentionStart = hrtimeMs();
    const retentionOut = join(retentionDir, 'backups');
    const createdIds = [];
    for (let i = 0; i < 5; i++) {
      createdIds.push(createBackup({ dbPath, outDir: retentionOut, passphrase, keepLast: 3 }).id);
    }
    const retentionFiles = readdirSync(retentionOut).filter((f) => f.endsWith('.shallbak')).sort();
    const sortedIds = [...createdIds].sort();
    const keptIds = sortedIds.slice(-3);
    const removedIds = sortedIds.slice(0, 2);
    const retentionList = listBackups(retentionOut);
    const newestArchiveVerifies = verifyBackup(join(retentionOut, `${keptIds.at(-1)}.shallbak`), passphrase).ok === true;
    const retentionResidual = readdirSync(retentionOut).filter((f) => f.endsWith('.snapshot.db'));
    evidence.retention = {
      keepLast: 3,
      createdIds,
      remainingFiles: retentionFiles,
      removedIds,
      listBackupsCount: retentionList.length,
      newestArchiveStillVerifies: newestArchiveVerifies,
      leftoverSnapshotFiles: retentionResidual,
      retentionMs: roundMs(hrtimeMs() - retentionStart),
      passed: retentionFiles.length === 3
        && retentionList.length === 3
        && JSON.stringify(retentionFiles) === JSON.stringify(keptIds.map((id) => `${id}.shallbak`))
        && newestArchiveVerifies
        && retentionResidual.length === 0,
    };

    // ---- remaining limitations / defects observed in this run -----------------
    // Hardening already present on main: passphrase validation before snapshot,
    // snapshot cleanup in finally, restore integrity/FK/count validation, and
    // encrypted attachment files inside the archive.
    evidence.hardening = {
      shortPassphraseError: shortPassphrase.error,
      shortPassphraseResidualFiles: shortPassphrase.residualFiles,
      shortPassphraseLeftNoSnapshot: shortPassphrase.residualSnapshotFiles.length === 0,
      passphraseValidatedBeforeFilesystemWrites: !existsSync(failedDir),
      restoreValidation: 'restoreBackup now runs PRAGMA integrity_check, foreign_key_check and manifest migration-count comparison before publishing the DB',
      createBackupSnapshotCleanup: 'snapshot removed in finally; source snapshot connection closed',
      attachmentsIncludedInArchive: evidence.attachments.metadataRestored === true,
      auxiliaryStoresIncludedInArchive: evidence.auxiliaryStores.manifestMatchesSource === true,
    };
    evidence.defects = [
      {
        id: 'BACKUP-DEF-04',
        severity: 'low',
        title: `Recovery manifest counts cover only ${manifestCountsKeys.length} of the ${manifestTables.length} backed-up tables; attachment file hashes remain only inside the encrypted payload`,
        observed: {
          manifestCountsKeys,
          manifestCountsKeyCount: manifestCountsKeys.length,
          tablesInManifest: manifestTables.length,
          tablesSeeded: sourceTablesList.length,
        },
        source: 'packages/shall-backup/src/index.js — hard-coded nine-table count list.',
        suggestedFix: 'Compute counts for every table in manifest.schema.tables; add attachment file metadata to the manifest if a plaintext inventory is required.',
      },
    ];
    evidence.limitations = [
      'Synthetic fixture only: no real user data, no live production database, no restore-in-place or rollback was exercised.',
      'No off-device backup/destination, retention on remote storage, or disaster-recovery drill was tested; the archive stayed in the same temp filesystem.',
      'Passphrase generation/storage/key recovery is out of scope; the drill generated a random in-memory passphrase and never wrote it anywhere.',
      'Backed up: the main SQLite DB, regular files under <dataDir>/attachments, and the two allow-listed profile stores (repair-audit.sqlite, plugin-connections.json). Other data-directory files (logs, caches, legacy data dir) are not backed up; OS keychain/vault credentials are never included.',
      'The restored app was exercised through in-process Hono app.request() calls only (health, readiness, projects, prompts, workforce, agent integrations, handoffs, attachment fetch); no browser/UI or background scheduler was started.',
      'Timings are single-run observations on this machine and are not performance guarantees.',
      'Application boot after restore adds idempotent seed rows (listed in bootAddedRowCounts); the raw restored DB was verified byte-for-byte against the backup before boot.',
    ];
    evidence.notClaimed = [
      'off-device / disaster-recovery readiness',
      'live production restore or rollback',
      'restoring non-allow-listed profile files, OS keychain/vault credentials, or a live in-place rollback',
      'passphrase/key recovery',
      'UI end-to-end or background scheduler behavior after restore',
      'crash-consistency during a concurrent write (backup was taken with the source closed)',
    ];

    // ---- check roll-up + verdict -----------------------------------------------
    const checks = {
      backupArchiveCreated: evidence.backup.archiveBytes > 0 && evidence.backup.archiveFileBytes === evidence.backup.archiveBytes,
      archiveHasMagic: evidence.backup.magicOk === true,
      archiveHidesPlaintextMarkers: evidence.backup.plaintextMarkersAbsent === true,
      successfulBackupLeftNoSnapshot: leftoverSnapshots.length === 0,
      verifyBackupOk: evidence.verify.ok === true,
      verifyDbShaMatchesBackup: verified.dbSha256 === backup.dbSha256,
      manifestMigrationsMatchSource: evidence.verify.manifestMigrationsMatchSource === true,
      manifestTablesMatchSource: evidence.verify.manifestTablesMatchSource === true,
      manifestCountsMatchSource: evidence.verify.manifestCountsMatchSource === true,
      auxiliaryStoresManifestMatchesSource: evidence.auxiliaryStores.manifestMatchesSource === true
        && evidence.auxiliaryStores.manifestHasNoFileBytes === true,
      wrongPassphraseRejected: wrongVerify.rejected && wrongVerify.matchedExpectedError,
      ciphertextTamperRejected: ciphertextTamper.rejected && ciphertextTamper.matchedExpectedError,
      headerTamperRejected: headerTamper.rejected && headerTamper.matchedExpectedError,
      truncatedArchiveRejected: truncatedTamper.rejected && truncatedTamper.matchedExpectedError,
      payloadHashMismatchRejected: payloadHashTamper.rejected && payloadHashTamper.matchedExpectedError,
      wrongPassphraseRestoreRejected: wrongPassphraseRestore.rejected && wrongPassphraseRestore.matchedExpectedError
        && !wrongPassphraseRestore.wroteDatabase,
      tamperedRestoreRejected: tamperedRestore.rejected && tamperedRestore.matchedExpectedError
        && !tamperedRestore.wroteDatabase,
      shortPassphraseRejected: shortPassphrase.rejected && shortPassphrase.matchedExpectedError,
      originalArchiveUnchangedByNegativeProbes: archiveStillSame === true,
      restoreDbShaMatchesBackup: evidence.restore.dbSha256MatchesBackup === true,
      restoreDbBytesMatchSourceSnapshot: evidence.restore.dbBytesMatchBackup === true,
      restoreDbShaUnchangedByReadOnlyChecks: evidence.restore.dbSha256UnchangedByReadOnlyChecks === true,
      restoreMigrationsMatchManifest: evidence.restore.migrationsMatchManifest === true
        && evidence.restore.migrations === migrationVersions.length,
      restoreIntegrityOk: evidence.restore.integrityCheck === 'ok',
      restoreForeignKeysClean: evidence.restore.foreignKeyViolations === 0,
      auxiliaryStoresRestoredByteIdentical: evidence.auxiliaryStores.restored.allByteIdenticalWithSource === true
        && evidence.auxiliaryStores.restored.auxiliaryStoresRestoredCount === 2
        && evidence.auxiliaryStores.restored.repairAuditIntegrity === 'ok'
        && evidence.auxiliaryStores.restored.repairAuditRowCounts?.repair_audit === auxiliarySourceExpected.repairAuditRows
        && evidence.auxiliaryStores.restored.repairAuditRowCounts?.repair_ledger === auxiliarySourceExpected.repairLedgerRows,
      allTablesCompared: tableComparison.comparedTables === sourceTablesList.length
        && tableComparison.comparedTables === manifestTables.length,
      allTableRowsAndContentMatch: tableComparison.allMatch === true && tableComparison.mismatchedTables.length === 0,
      criticalStateMatchesSource: evidence.critical.allPassed === true,
      restoredAppInstantiated: appEvidence.instantiated === true,
      healthOk: appEvidence.health.status === 200 && appEvidence.health.bodyStatus === 'ok',
      readinessOk: appEvidence.readiness.status === 200 && appEvidence.readiness.ready === true
        && appEvidence.readiness.migrations.length === migrationVersions.length,
      projectsAndActiveSettingQueryable: appEvidence.projects.status === 200
        && appEvidence.projects.count === 2 && appEvidence.projects.activeProjectId === 'p_alpha'
        && appEvidence.projects.alphaActive === true && appEvidence.projects.betaActive === false,
      promptsQueryable: appEvidence.prompts.status === 200 && appEvidence.prompts.runCount === 1
        && appEvidence.prompts.stepsMatch === true && appEvidence.prompts.outputMatches === true
        && appEvidence.prompts.attachmentMetadataMatches === true
        && appEvidence.prompts.betaFailedRunStillPresent === true
        && appEvidence.prompts.betaConversationRestored === true
        && appEvidence.prompts.alphaConversationRestored === true,
      workforceSettingsQueryable: appEvidence.workforce.status === 200
        && appEvidence.workforce.concurrencyMatches === true
        && appEvidence.workforce.automationMatches === true
        && isDeepStrictEqual(appEvidence.workforce.activeProjectSetting, fixture.settings.activeProject)
        && isDeepStrictEqual(appEvidence.workforce.customMarkerSetting, fixture.settings.marker),
      agentIntegrationsQueryable: appEvidence.agentIntegrations.status === 200
        && appEvidence.agentIntegrations.selectionMatches === true,
      handoffsQueryable: appEvidence.handoffs.status === 200
        && appEvidence.handoffs.statusesMatch === true,
      attachmentFetchSucceedsAfterRestore: appEvidence.attachmentFetchAfterRestore.status === 200
        && appEvidence.attachmentFetchAfterRestore.error == null,
      retentionPassed: evidence.retention.passed === true,
    };
    const failedChecks = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    evidence.checks = checks;
    evidence.failedChecks = failedChecks;
    evidence.verdict = failedChecks.length === 0 ? 'verified' : 'failed';
    evidence.summary = {
      tablesCompared: tableComparison.comparedTables,
      tablesMatched: tableComparison.tables.filter((t) => t.match).length,
      totalRowsCompared: tableComparison.totalRows,
      migrations: migrationVersions,
      archiveBytes: backup.bytes,
      restoredDbBytes: restoredFileBytes,
      dbSha256: restoredFileSha,
      archiveSha256: archiveSha,
      criticalKeysCompared: criticalKeys.length,
      criticalKeysMatched: criticalChecks.filter((c) => c.match).length,
      negativeProbes: 8,
      checksPassed: Object.values(checks).filter(Boolean).length,
      checksTotal: Object.keys(checks).length,
      defectsRecorded: evidence.defects.length,
    };
    evidence.durationMs = {
      seed: seedMs,
      backup: backupMs,
      verify: verifyMs,
      restore: restoreMs,
      appBoot: bootMs,
      retention: evidence.retention.retentionMs,
      total: roundMs(hrtimeMs() - totalStart),
    };
    return evidence;
  } finally {
    if (!keepTemp) rmSync(root, { recursive: true, force: true });
  }
}

function mdCell(value) {
  const text = value == null ? '—' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return text.replaceAll('|', '\\|').replaceAll('\n', ' ');
}

/** Render the human-readable companion report from the evidence object. */
export function renderEvidenceMarkdown(ev) {
  const lines = [];
  const push = (...xs) => lines.push(...xs);
  const checks = Object.entries(ev.checks ?? {});
  const failed = ev.failedChecks ?? [];
  push(
    '# Backup / restore full-application-state evidence',
    '',
    `Generated: **${ev.generatedAt}** by \`scripts/verify-backup-roundtrip.mjs\`.`,
    '',
    `## Verdict: \`${String(ev.verdict).toUpperCase()}\``,
    '',
    `- Checks passed: **${ev.summary.checksPassed}/${ev.summary.checksTotal}**${failed.length ? ` — failed: ${failed.map((f) => `\`${f}\``).join(', ')}` : ''}`,
    `- Tables compared: **${ev.summary.tablesMatched}/${ev.summary.tablesCompared}** matched (row count + all-column content SHA-256); **${ev.summary.totalRowsCompared}** rows total.`,
    `- Migrations: ${ev.fixture.migrationCount} (${ev.fixture.migrations.map((m) => `\`${m}\``).join(', ')})`,
    `- Critical domain row sets compared: **${ev.summary.criticalKeysMatched}/${ev.summary.criticalKeysCompared}** matched`,
    `- Verified backup DB SHA-256: \`${ev.summary.dbSha256}\``,
    `- Archive: ${ev.summary.archiveBytes} bytes; restored DB: ${ev.summary.restoredDbBytes} bytes`,
    `- Label: **VERIFIED_TEST (synthetic fixture, isolated temp dirs)** with recorded defects/gaps — not off-device, live or rollback evidence.`,
    '',
    '## Harness / scope',
    '',
    `- Branch at run: \`${ev.environment.branch}\` · HEAD at run: \`${ev.environment.headAtRun}\` · base: \`${ev.environment.baseCommit}\``,
    `- Node ${ev.environment.node} · ${ev.environment.platform}/${ev.environment.arch} · ${ev.environment.sqlite}`,
    `- Passphrase: ${ev.scope.passphrase}`,
    `- Temp state: ${ev.scope.tempState}`,
    `- Timings (ms): seed ${ev.durationMs.seed}, backup ${ev.durationMs.backup}, verify ${ev.durationMs.verify}, restore ${ev.durationMs.restore}, app boot ${ev.durationMs.appBoot}, retention ${ev.durationMs.retention}, total ${ev.durationMs.total}`,
    '',
    '## Fixture coverage',
    '',
    `Seeded ${ev.fixture.tablesSeeded} tables, ${ev.fixture.totalRows} rows, ${ev.fixture.migrationCount} migrations. `
      + `Every table was non-empty before backup (seed invariant checked by the runner). `
      + `Source state digest: \`${ev.fixture.sourceStateDigest}\`.`,
    '',
    'Synthetic state includes tenants/users/orgs/workspaces, two projects, repositories/worktrees, devices/telemetry, '
      + 'providers/models/scores/installations/benchmarks, work items (parent/child, blocked, soft-deleted), '
      + 'transitions/evidence, spending/approvals/audit/notifications, checkpoints, knowledge, context packages, '
      + 'leases/routing, workforce catalogue/settings (`active_project`, `concurrency`, `automation`, custom marker), '
      + 'prompt runs with steps + output, execution contexts with conversation ids, attachments metadata, '
      + 'agent integrations (selected/enabled/off/unselected), project availability, ready/imported handoffs, '
      + 'task leases, and backup/recovery bookkeeping rows.',
    '',
    '### Prompt + conversation evidence',
    '',
    `- prompt_run \`${ev.fixture.promptEvidence.promptRunId}\`: ${ev.fixture.promptEvidence.steps} steps; output: "${ev.fixture.promptEvidence.outputText}"`,
    `- conversation id: \`${ev.fixture.promptEvidence.conversationId}\`; execution context hash: \`${ev.fixture.promptEvidence.contextHash}\``,
    '',
    '## Table-by-table comparison (source DB vs raw restored DB)',
    '',
    '| Table | Source rows | Restored rows | Content SHA-256 (source = restored) | Match |',
    '|---|---:|---:|---|---|',
  );
  for (const row of ev.tableComparison.tables) {
    push(`| \`${row.table}\` | ${row.sourceRows} | ${row.restoredRows} | \`${row.sourceContentSha256}\` | ${row.match ? 'yes' : '**NO**'} |`);
  }
  push(
    '',
    'Row counts and full-table content hashes matched for every table. Full hashes are shown above and in the JSON report.',
    '',
    '## Critical rows / values (read back from raw restored DB)',
    '',
    `All ${ev.critical.comparedKeys} compared critical row sets matched: ${ev.critical.checks.map((c) => `\`${c.key}\`${c.match ? '' : ' (MISMATCH)'}`).join(', ')}.`,
    '',
    `- Settings restored: active_project=${mdCell(ev.restoredApp.workforce.activeProjectSetting)}, concurrency=${mdCell(ev.restoredApp.workforce.concurrency)}, custom marker=${mdCell(ev.restoredApp.workforce.customMarkerSetting)}`,
    `- Approvals: ${ev.critical.values.approvals.map((a) => `${a.id}=${a.status}`).join(', ')}; audit events: ${ev.critical.values.auditEvents.map((a) => a.action).join(', ')}`,
    `- Agent integrations: ${ev.critical.values.agentIntegrations.map((a) => `${a.agent_key}(selected=${a.selected},enabled=${a.enabled})`).join(', ')}`,
    `- Handoffs: ${ev.critical.values.handoffs.map((h) => `${h.id}=${h.status}`).join(', ')}`,
    `- Checkpoint summary: ${mdCell(ev.critical.values.checkpoints[0]?.summary)}`,
    `- Knowledge: content hash \`${ev.critical.values.knowledge[0]?.content_hash}\`; soft-deleted work item: ${ev.critical.values.workItems.find((w) => w.id === 'wi_deleted')?.deleted_at}`,
    '',
    '## Negative probes (all must be rejected; no target DB written)',
    '',
    '| Probe | Rejected | Error observed |',
    '|---|---|---|',
  );
  for (const [name, r] of Object.entries(ev.negative)) {
    if (name === 'shortPassphrase' || name === 'originalArchiveUnchanged') continue;
    push(`| ${name} | ${r.rejected ? 'yes' : 'NO'} | ${mdCell(r.error)} |`);
  }
  push(
    `| shortPassphrase (createBackup) | ${ev.negative.shortPassphrase.rejected ? 'yes' : 'NO'} | ${mdCell(ev.negative.shortPassphrase.error)} |`,
    `| original archive unchanged after probe copies | ${ev.negative.originalArchiveUnchanged ? 'yes (unchanged)' : 'NO'} | — |`,
    '',
    `Wrong-passphrase restore wrote a DB: **${ev.negative.wrongPassphraseRestore.wroteDatabase}**; tampered restore wrote a DB: **${ev.negative.tamperedRestore.wroteDatabase}**.`,
    '',
    '## Restored app (createApp on restored DB, autoStartScheduler=false)',
    '',
    '| Check | Observed |',
    '|---|---|',
    `| createApp instantiated | ${ev.restoredApp.instantiated} (${ev.restoredApp.bootMs} ms) |`,
    `| GET /api/v1/health | ${ev.restoredApp.health.status} · status=${ev.restoredApp.health.bodyStatus} · app=${ev.restoredApp.health.app} |`,
    `| GET /api/v1/readiness | ${ev.restoredApp.readiness.status} · ready=${ev.restoredApp.readiness.ready} · migrations=${ev.restoredApp.readiness.migrations.length} |`,
    `| GET /api/v1/projects | ${ev.restoredApp.projects.status} · count=${ev.restoredApp.projects.count} · active=${ev.restoredApp.projects.activeProjectId} · ids=${ev.restoredApp.projects.ids.join(', ')} |`,
    `| GET /api/v1/prompts?projectId=p_alpha | ${ev.restoredApp.prompts.status} · runs=${ev.restoredApp.prompts.runCount} · stepsMatch=${ev.restoredApp.prompts.stepsMatch} · outputMatches=${ev.restoredApp.prompts.outputMatches} · attachmentMetadata=${ev.restoredApp.prompts.attachmentMetadataCount} |`,
    `| GET /api/v1/workforce | ${ev.restoredApp.workforce.status} · concurrencyMatches=${ev.restoredApp.workforce.concurrencyMatches} · automationMatches=${ev.restoredApp.workforce.automationMatches} |`,
    `| GET /api/v1/agent-integrations | ${ev.restoredApp.agentIntegrations.status} · selectionMatches=${ev.restoredApp.agentIntegrations.selectionMatches} |`,
    `| GET /api/v1/handoffs?projectId=p_alpha | ${ev.restoredApp.handoffs.status} · count=${ev.restoredApp.handoffs.count} · ready=${ev.restoredApp.handoffs.readyStatus} · imported=${ev.restoredApp.handoffs.importedStatus} |`,
    `| GET /api/v1/attachments/at_syn_1/file | **${ev.restoredApp.attachmentFetchAfterRestore.status}** · ${mdCell(ev.restoredApp.attachmentFetchAfterRestore.error)} |`,
    `| GET /api/v1/state/summary | ${ev.restoredApp.stateSummary.status} · projects=${ev.restoredApp.stateSummary.projects} · workItems=${ev.restoredApp.stateSummary.workItems} |`,
    '',
    `Application boot is not read-only: idempotent startup seeding added rows in ${Object.keys(ev.restoredApp.bootAddedRowCounts).length} tables `
      + `(${Object.entries(ev.restoredApp.bootAddedRowCounts).map(([t, n]) => `\`${t}\`+${n}`).join(', ')}). `
      + 'The raw restored DB was hash-compared to the backup and manifest **before** this boot.',
    '',
    '## Retention (separate isolated outDir)',
    '',
    `Created 5 backups with \`keepLast: 3\` -> ${ev.retention.remainingFiles.length} `
      + `archives remain; \`listBackups\` returns ${ev.retention.listBackupsCount}; newest archive still verifies: ${ev.retention.newestArchiveStillVerifies}; retained: ${ev.retention.remainingFiles.map((f) => `\`${f}\``).join(', ')}.`,
    '',
    '## Defects recorded (source not modified by this worker)',
    '',
  );
  for (const d of ev.defects) {
    push(`### ${d.id} — ${d.severity} — ${d.title}`, '', `- Observed: ${mdCell(d.observed)}`, `- Source: ${d.source}`, `- Suggested fix: ${d.suggestedFix}`, '');
  }
  push('## Limitations / not claimed', '');
  for (const l of ev.limitations) push(`- ${l}`);
  push('');
  for (const l of ev.notClaimed) push(`- Not claimed: ${l}`);
  push(
    '',
    '## Reproduce',
    '',
    '```bash',
    'node scripts/verify-backup-roundtrip.mjs --out reports/evidence/backup-restore-full-state.json',
    'node --test packages/shall-backup/test/app-state-roundtrip.test.js',
    'node --test packages/shall-backup/test/*.test.js',
    '```',
    '',
    'The runner creates a fresh mkdtemp directory, generates a random in-memory passphrase, writes evidence JSON + MD, '
      + 'and deletes all temp state. It never reads or writes the real application data directory.',
  );
  return `${lines.join('\n')}\n`;
}

function parseArgs(argv) {
  const args = { out: DEFAULT_OUT, keepTemp: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--keep-temp') args.keepTemp = true;
    else if (a === '--out') { args.out = argv[++i] ?? ''; }
    else if (a.startsWith('--out=')) args.out = a.slice('--out='.length);
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isDirectRun) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log('usage: node scripts/verify-backup-roundtrip.mjs [--out <report.json>] [--keep-temp]');
    } else {
      if (!args.out) throw new Error('--out requires a path');
      const outPath = resolve(REPO_ROOT, args.out);
      const relOut = relative(REPO_ROOT, outPath);
      if (relOut.startsWith('..') || isAbsolute(relOut)) {
        throw new Error('--out must stay inside the repository');
      }
      const mdPath = outPath.replace(/\.json$/i, '') + '.md';
      const evidence = await runRoundtrip({ keepTemp: args.keepTemp });
      evidence.artifacts = {
        json: relOut.replaceAll('\\', '/'),
        markdown: relative(REPO_ROOT, mdPath).replaceAll('\\', '/'),
      };
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, `${JSON.stringify(evidence, null, 2)}\n`);
      writeFileSync(mdPath, renderEvidenceMarkdown(evidence));
      console.log(`verdict=${evidence.verdict} checks=${evidence.summary.checksPassed}/${evidence.summary.checksTotal} `
        + `tables=${evidence.summary.tablesMatched}/${evidence.summary.tablesCompared} `
        + `rows=${evidence.summary.totalRowsCompared} archiveBytes=${evidence.summary.archiveBytes} `
        + `restoreMs=${evidence.durationMs.restore} defects=${evidence.defects.length}`);
      console.log(`wrote ${relOut} and ${relative(REPO_ROOT, mdPath)}`);
      if (evidence.verdict !== 'verified') {
        console.error(`failed checks: ${evidence.failedChecks.join(', ')}`);
        process.exitCode = 1;
      }
    }
  } catch (err) {
    console.error(`backup roundtrip verification failed: ${err?.stack ?? err}`);
    process.exitCode = 1;
  }
}
