// V7.1 P0-03 + P0-11 — remote-control, account-share, device/token,
// workspace/project and schedule boundary sinks (SW-346).
//
// Extends w331 + w339 boundarySinks coverage to the next previously unwrapped
// owner side-effect routes:
//   * /api/v1/remote-control pairings (begin/claim/confirm/cancel), device +
//     credential revoke, command ack and command-inbox reject
//   * /api/v1/shares create + revoke
//   * /api/v1/devices pairing-token create / enroll / revoke
//   * /api/v1/remote/revoke-all and /api/v1/compute/nodes/:id/token
//   * /api/v1/workspaces create/update/default/archive/restore/delete
//   * /api/v1/projects workspace move / team template / delete
//   * /api/v1/schedules create/update/pause/resume/skip/delete
//
// SHALL_V7_BOUNDARY_FACADE / createApp v7BoundaryFacade is the ONE existing
// switch. OFF (default) = the routes behave exactly as before and no boundary
// state or v7.boundary.sink audit row is created. ON = the SAME facade final
// policy gate as w331/w339 (exact-digest approval consumed once, one
// classification snapshot, claims, content-free audit) runs immediately before
// the effect.
//
// Deliberately NOT gated here (documented in the handoff):
//   * emergency stop routes, stop-control ledger routes, policy/egress admin,
//     auth login/lock/session-revoke (must stay available);
//   * mobile command-inbox execute — it already calls POST /api/v1/prompts,
//     which runs the facade admission boundary (boundary 'mobile'); this file
//     asserts that path end-to-end instead of duplicating a second gate;
//   * device heartbeat, remote-mobile bearer transport bookkeeping, events /
//     snapshot / sweep;
//   * POST /api/v1/projects and POST /api/v1/workspaces (first-project
//     bootstrap: the policy adapter needs an existing project scope; gating the
//     first project create would deadlock a fresh instance).
//
// Everything is a temp SQLite file through all 68 migrations + a temp dataDir,
// legacy local-instance owner mode (the IdP/session path for the same facade
// gate is covered by w331's suite). No network, no live provider, no owner data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { V7_EXECUTION_POLICY_STATE_KEY } from '../src/executionPolicyRuntime.js';
import { V7_SPENDING_STATE_KEY } from '../src/spendingRuntime.js';
import { V7_EGRESS_STATE_KEY } from '../src/egressRuntime.js';
import { V7_REMOTE_CONTROL_STATE_KEY, v7CommandInboxPromptCommandId } from '../src/v7RemoteRuntime.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { MobileRemoteClient } from '../../../packages/shall-remote/src/remoteControl.js';
import { createApp } from '../src/app.js';

const BASE = Date.parse('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();

const REMOTE_KINDS = [
  'remote_control_pairing_begin', 'remote_control_pairing_cancel',
  'remote_control_pairing_claim', 'remote_control_pairing_confirm',
  'remote_control_device_revoke', 'remote_control_credential_revoke',
  'remote_control_command_ack', 'remote_control_command_reject',
];
const SHARE_KINDS = ['share_create', 'share_revoke'];
const DEVICE_KINDS = ['device_pairing_token_create', 'device_enroll', 'device_revoke'];
const TOKEN_KINDS = ['remote_session_revoke_all', 'compute_node_token_rotate'];
const WORKSPACE_KINDS = ['workspace_create', 'workspace_update', 'workspace_set_default', 'workspace_archive', 'workspace_restore', 'workspace_delete'];
const PROJECT_KINDS = ['project_create', 'project_workspace_move', 'project_team_apply', 'project_delete'];
const SCHEDULE_KINDS = ['schedule_create', 'schedule_update', 'schedule_pause', 'schedule_resume', 'schedule_skip', 'schedule_delete'];
const ALL_KINDS = [...REMOTE_KINDS, ...SHARE_KINDS, ...DEVICE_KINDS, ...TOKEN_KINDS, ...WORKSPACE_KINDS, ...PROJECT_KINDS, ...SCHEDULE_KINDS];

async function withHarness(options, run) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w346-sinks-'));
  const clock = { now: BASE };
  const runtime = createApp({
    dbPath: join(dir, 'w346.db'), dataDir: dir, autoStartScheduler: false,
    v7Now: () => clock.now,
    v7BoundaryFacade: options.facade === true,
    ...(options.facade === true ? {
      v7PromptCostEstimator: () => ({
        pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
        category: 'prompt', source: 'w346-test',
      }),
      v7EgressRegion: 'test-region',
    } : {}),
  });
  try {
    const { app, db, bootstrap } = runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 68);
    const api = async (method, path, body, headers = {}) => {
      const init = { method, headers: { ...headers } };
      if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
      const res = await app.request(`http://localhost${path}`, init);
      let data = null;
      try { data = await res.clone().json(); } catch { /* non-JSON */ }
      return { status: res.status, body: data };
    };
    const get = (path, headers) => api('GET', path, undefined, headers);
    const post = (path, body, headers) => api('POST', path, body ?? {}, headers);
    const patch = (path, body, headers) => api('PATCH', path, body ?? {}, headers);
    const del = (path, body, headers) => api('DELETE', path, body, headers);
    const auditRows = () => db.prepare("SELECT * FROM audit_events WHERE action = 'v7.boundary.sink' ORDER BY ts, rowid").all()
      .map((row) => ({ ...row, payload: JSON.parse(row.payload_json) }));
    const boundaryAuditCount = () => db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'v7.boundary.sink'").get().c;
    const stateRowCount = (key) => db.prepare('SELECT COUNT(*) AS c FROM workforce_settings WHERE key = ?').get(key).c;
    const remoteState = () => db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_REMOTE_CONTROL_STATE_KEY)?.value_json ?? null;
    const addRule = async (effect, policyId = `w346-${effect}-${Math.random().toString(36).slice(2, 8)}`, extra = {}) => {
      const res = await post('/api/v1/v7/policy/rules', { effect, policyId, workspaceId: bootstrap.workspaceId, action: 'execute', ...extra });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return policyId;
    };
    const revokeRule = async (policyId) => {
      const res = await post('/api/v1/v7/policy/revoke', { kind: 'rule', id: policyId });
      assert.equal(res.status, 200, JSON.stringify(res.body));
    };
    let secondAccountId = null;
    const ensureSecondAccount = () => {
      if (secondAccountId) return secondAccountId;
      const owner = db.prepare('SELECT * FROM users WHERE id = ?').get(bootstrap.owner.id);
      db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
        .run('o_w346_second', owner.tenant_id, 'W346 Second Org');
      db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
        .run('u_w346_second', owner.tenant_id, 'w346-second@example.invalid', 'W346 Second Owner', 'org_owner', 'active');
      db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
        .run('o_w346_second', 'u_w346_second', 'org_owner');
      db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
        .run('w_w346_second', 'o_w346_second', 'W346 Second Workspace');
      db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
        .run('p_w346_second', 'w_w346_second', 'W346 Second Project', 'greenfield', 'active');
      new AccountMigrationService(db, { now: () => new Date(clock.now) }).ensureAccountForUser('u_w346_second');
      secondAccountId = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get('u_w346_second').id;
      return secondAccountId;
    };
    try {
      return await run({
        runtime, app, db, bootstrap, clock, dir,
        api, get, post, patch, del, auditRows, boundaryAuditCount, stateRowCount, remoteState,
        addRule, revokeRule, ensureSecondAccount,
      });
    } finally {
      try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
      try { runtime.db.close(); } catch { /* already closed */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  } catch (error) {
    try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
    try { runtime.db.close(); } catch { /* already closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    throw error;
  }
}

async function createProject(h, name = 'W346 boundary sink project') {
  const res = await h.post('/api/v1/projects', { workspaceId: h.bootstrap.workspaceId, name });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.project.id;
}

async function createWorkspace(h, name) {
  const res = await h.post('/api/v1/workspaces', { organizationId: h.bootstrap.orgId, name });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.workspace.id;
}

/** Owner-bridged remote-control pairing (begin → claim → confirm); the raw
 * device credential is returned once by the confirm response. */
async function pairRemote(h, { scopes = ['view', 'submit_prompts'], label = 'W346 phone', device = { name: 'W346 iPhone', platform: 'ios' } } = {}) {
  const created = await h.post('/api/v1/remote-control/pairings', { scopes, label });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const pairing = created.body.pairing;
  const claimed = await h.post(`/api/v1/remote-control/pairings/${pairing.pairingId}/claim`, {
    qrPayload: pairing.qrPayload, device,
  });
  assert.equal(claimed.status, 200, JSON.stringify(claimed.body));
  const claim = claimed.body.claim;
  const confirmed = await h.post(`/api/v1/remote-control/pairings/${pairing.pairingId}/confirm`, {
    deviceFingerprint: claim.deviceFingerprint, identitySubject: claim.identity.subject,
  });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  return { pairing, claim, credential: confirmed.body.pairing };
}

/** Legacy /api/v1/devices pairing code + enrollment (agent device lifecycle). */
async function enrollLegacyDevice(h, name = 'W346 agent device') {
  const pairing = await h.post('/api/v1/devices/pairing', { label: name, permissionProfile: 'operator' });
  assert.equal(pairing.status, 201, JSON.stringify(pairing.body));
  const enrolled = await h.post('/api/v1/devices/enroll', {
    code: pairing.body.code, name, os: 'linux', arch: 'x64', agentVersion: '0.1.0',
  });
  assert.equal(enrolled.status, 201, JSON.stringify(enrolled.body));
  return { pairing, deviceId: enrolled.body.deviceId };
}

async function createSchedule(h, projectId, title = 'W346 boundary schedule') {
  const res = await h.post('/api/v1/schedules', {
    projectId, title, timezone: 'UTC', recurrence: { freq: 'daily', hour: 9, minute: 0 },
    startsAt: '2026-01-01T09:00:00Z',
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.schedule;
}

/** A pending submit_prompt command submitted through the pure mobile client
 * attached to the SAME journaled service the paired device would use. */
async function submitPendingPrompt(h, credential, clientCommandId, prompt = 'W346 mobile prompt') {
  const service = h.runtime.v7RemoteRuntime.service;
  const client = new MobileRemoteClient({ service });
  const attached = client.attach(credential.credential);
  assert.equal(attached.snapshotLoaded, true);
  const submitted = client.submit({ clientCommandId, kind: 'submit_prompt', payload: { prompt } });
  assert.equal(submitted.status, 'pending', JSON.stringify(submitted));
  return { client, service, connectionId: client.connectionId };
}

async function registerComputeNode(h, name = 'W346 compute node') {
  const res = await h.post('/api/v1/compute/nodes', {
    name, os: 'macOS', arch: 'arm64', cpuCores: 4, memoryGb: 8,
    localRuntimes: [], installedModels: [], supportedTools: ['tests'],
    supportedClassifications: ['project_internal'], maxConcurrentLeases: 1,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

// ===========================================================================
// 1. Flag OFF (default): the touched routes are unchanged; no boundary state
//    row and no v7.boundary.sink audit row is created.
// ===========================================================================
test('V7.1 remote boundary sinks: flag OFF leaves remote-control, share, device, workspace/project, schedule and token routes unchanged with no boundary rows', async () => {
  await withHarness({ facade: false }, async (h) => {
    assert.equal(h.runtime.v7Boundary, null, 'facade is inactive by default');
    const projectId = await createProject(h, 'W346 OFF project');

    // --- remote-control: begin → claim → confirm → revoke device + cancel ---
    const phone = await pairRemote(h, { scopes: ['view'], label: 'W346 OFF phone' });
    assert.equal(typeof phone.credential.credential, 'string');
    const revokedDevice = await h.post(`/api/v1/remote-control/devices/${phone.credential.deviceId}/revoke`, {});
    assert.equal(revokedDevice.status, 200, JSON.stringify(revokedDevice.body));
    const cancelled = await h.post('/api/v1/remote-control/pairings', { scopes: ['view'], label: 'cancel me' });
    assert.equal(cancelled.status, 201, JSON.stringify(cancelled.body));
    const cancelRes = await h.post(`/api/v1/remote-control/pairings/${cancelled.body.pairing.pairingId}/cancel`, {});
    assert.equal(cancelRes.status, 200, JSON.stringify(cancelRes.body));

    // --- shares create + revoke ---
    const secondAccountId = h.ensureSecondAccount();
    const shareRes = await h.post('/api/v1/shares', {
      accountId: secondAccountId, resourceType: 'workspace', resourceId: h.bootstrap.workspaceId, actions: ['read'],
    });
    assert.equal(shareRes.status, 201, JSON.stringify(shareRes.body));
    const shareRevoke = await h.post(`/api/v1/shares/${shareRes.body.share.id}/revoke`, { reason: 'off' });
    assert.equal(shareRevoke.status, 200, JSON.stringify(shareRevoke.body));

    // --- legacy device pairing → enroll → revoke ---
    const device = await enrollLegacyDevice(h, 'W346 OFF device');
    assert.equal((await h.post(`/api/v1/devices/${device.deviceId}/revoke`, {})).status, 200);

    // --- workspace lifecycle ---
    const wsId = await createWorkspace(h, 'W346 OFF workspace');
    assert.equal((await h.patch(`/api/v1/workspaces/${wsId}`, { name: 'W346 OFF renamed' })).status, 200, 'workspace update');
    assert.equal((await h.post(`/api/v1/workspaces/${wsId}/archive`, {})).status, 200, 'workspace archive');
    assert.equal((await h.post(`/api/v1/workspaces/${wsId}/restore`, {})).status, 200, 'workspace restore');
    assert.equal((await h.post(`/api/v1/workspaces/${wsId}/default`, {})).status, 200, 'workspace default');
    assert.equal((await h.post(`/api/v1/workspaces/${h.bootstrap.workspaceId}/default`, {})).status, 200, 'restore bootstrap default');
    assert.equal((await h.del(`/api/v1/workspaces/${wsId}`, {
      confirmName: 'W346 OFF renamed', moveProjectsTo: h.bootstrap.workspaceId,
    })).status, 200, 'workspace delete');

    // --- project workspace move / team template / delete ---
    const p2 = await createProject(h, 'W346 OFF movable');
    const ws2 = await createWorkspace(h, 'W346 OFF target');
    const moved = await h.patch(`/api/v1/projects/${p2}/workspace`, { workspaceId: ws2 });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.moved, true);
    const team = await h.post(`/api/v1/projects/${p2}/team`, { template: 'standard' });
    assert.equal(team.status, 200, JSON.stringify(team.body));
    assert.equal((await h.del(`/api/v1/projects/${p2}`)).status, 200, 'project delete');

    // --- schedules ---
    const schedule = await createSchedule(h, projectId, 'W346 OFF schedule');
    assert.equal((await h.patch(`/api/v1/schedules/${schedule.id}`, { title: 'W346 OFF edited' })).status, 200, 'schedule update');
    const occurrenceId = schedule.nextOccurrences?.[0]?.occurrenceId
      ?? (await h.get(`/api/v1/schedules/${schedule.id}`)).body.schedule.nextOccurrences[0].occurrenceId;
    assert.equal((await h.post(`/api/v1/schedules/${schedule.id}/skip`, { occurrenceId })).status, 200, 'schedule skip');
    assert.equal((await h.post(`/api/v1/schedules/${schedule.id}/pause`, {})).status, 200, 'schedule pause');
    assert.equal((await h.post(`/api/v1/schedules/${schedule.id}/resume`, {})).status, 200, 'schedule resume');
    assert.equal((await h.del(`/api/v1/schedules/${schedule.id}`)).status, 200, 'schedule delete');

    // --- remote-session and compute-token operations ---
    assert.equal((await h.post('/api/v1/remote/revoke-all', {})).status, 200, 'remote revoke-all');
    const node = await registerComputeNode(h, 'W346 OFF node');
    const rotated = await h.post(`/api/v1/compute/nodes/${node.id}/token`, {});
    assert.equal(rotated.status, 200, JSON.stringify(rotated.body));
    assert.ok(rotated.body.workerToken, 'the rotated worker token is returned when OFF');
    assert.notEqual(rotated.body.workerToken, node.workerToken);

    for (const key of [V7_EXECUTION_POLICY_STATE_KEY, V7_SPENDING_STATE_KEY, V7_EGRESS_STATE_KEY]) {
      assert.equal(h.stateRowCount(key), 0, `${key} must not be created when the facade is OFF`);
    }
    assert.equal(h.boundaryAuditCount(), 0, 'no boundary sink audit row when OFF');
  });
});

// ===========================================================================
// 2. Flag ON allowed: one allow audit per new kind with the normalised
//    operation facts, and every effect still happens.
// ===========================================================================
test('V7.1 remote boundary sinks: flag ON allowed paths cover all 31 new kinds with content-free allow audits', async () => {
  await withHarness({ facade: true }, async (h) => {
    const projectId = await createProject(h, 'W346 ON project');

    // --- remote-control: begin/claim/confirm, device + credential revoke ---
    const phone = await pairRemote(h, { scopes: ['view'], label: 'W346 ON phone' });
    assert.equal((await h.post(`/api/v1/remote-control/devices/${phone.credential.deviceId}/revoke`, {})).status, 200);
    const phone2 = await pairRemote(h, { scopes: ['view'], label: 'W346 ON phone two', device: { name: 'W346 Phone 2', platform: 'android' } });
    assert.equal((await h.post(`/api/v1/remote-control/credentials/${phone2.credential.credentialId}/revoke`, { reason: 'on' })).status, 200);
    // cancel one pending challenge
    const toCancel = await h.post('/api/v1/remote-control/pairings', { scopes: ['view'], label: 'W346 ON cancel' });
    assert.equal(toCancel.status, 201);
    assert.equal((await h.post(`/api/v1/remote-control/pairings/${toCancel.body.pairing.pairingId}/cancel`, {})).status, 200);

    // command ack + reject through a paired submit_prompts device
    const phone3 = await pairRemote(h, { scopes: ['view', 'submit_prompts'], label: 'W346 ON command phone', device: { name: 'W346 Phone 3', platform: 'ios' } });
    const commandClient = new MobileRemoteClient({ service: h.runtime.v7RemoteRuntime.service });
    commandClient.attach(phone3.credential.credential);
    commandClient.submit({ clientCommandId: 'w346-ack', kind: 'submit_prompt', payload: { prompt: 'boundary ack command' } });
    commandClient.submit({ clientCommandId: 'w346-reject', kind: 'submit_prompt', payload: { prompt: 'boundary reject command' } });
    const ack = await h.post('/api/v1/remote-control/commands/w346-ack/ack', {
      deviceId: phone3.credential.deviceId, outcome: 'executed', receipt: { host: 'desktop', ok: true },
    });
    assert.equal(ack.status, 200, JSON.stringify(ack.body));
    const rejected = await h.post(`/api/v1/remote-control/command-inbox/${phone3.credential.deviceId}/w346-reject/reject`, { reason: 'not approved by owner' });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.body));

    // --- shares create + revoke ---
    const secondAccountId = h.ensureSecondAccount();
    const shareRes = await h.post('/api/v1/shares', {
      accountId: secondAccountId, resourceType: 'workspace', resourceId: h.bootstrap.workspaceId, actions: ['read'],
    });
    assert.equal(shareRes.status, 201, JSON.stringify(shareRes.body));
    assert.equal((await h.post(`/api/v1/shares/${shareRes.body.share.id}/revoke`, { reason: 'on' })).status, 200);

    // --- legacy device pairing token → enroll → revoke ---
    const legacyDevice = await enrollLegacyDevice(h, 'W346 ON device');
    assert.equal((await h.post(`/api/v1/devices/${legacyDevice.deviceId}/revoke`, {})).status, 200);

    // --- workspace lifecycle ---
    const wsId = await createWorkspace(h, 'W346 ON workspace');
    assert.equal((await h.patch(`/api/v1/workspaces/${wsId}`, { name: 'W346 ON renamed' })).status, 200);
    assert.equal((await h.post(`/api/v1/workspaces/${wsId}/archive`, {})).status, 200);
    assert.equal((await h.post(`/api/v1/workspaces/${wsId}/restore`, {})).status, 200);
    assert.equal((await h.post(`/api/v1/workspaces/${wsId}/default`, {})).status, 200);
    assert.equal((await h.post(`/api/v1/workspaces/${h.bootstrap.workspaceId}/default`, {})).status, 200);
    assert.equal((await h.del(`/api/v1/workspaces/${wsId}`, { confirmName: 'W346 ON renamed', moveProjectsTo: h.bootstrap.workspaceId })).status, 200);

    // --- project workspace move / team / delete ---
    const p2 = await createProject(h, 'W346 ON movable');
    const ws2 = await createWorkspace(h, 'W346 ON target');
    const moved = await h.patch(`/api/v1/projects/${p2}/workspace`, { workspaceId: ws2 });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.moved, true);
    assert.equal((await h.post(`/api/v1/projects/${p2}/team`, { template: 'standard' })).status, 200);
    assert.equal((await h.del(`/api/v1/projects/${p2}`)).status, 200);

    // --- schedules ---
    const schedule = await createSchedule(h, projectId, 'W346 ON schedule');
    assert.equal((await h.patch(`/api/v1/schedules/${schedule.id}`, { title: 'W346 ON edited' })).status, 200);
    const occurrenceId = schedule.nextOccurrences[0].occurrenceId;
    assert.equal((await h.post(`/api/v1/schedules/${schedule.id}/skip`, { occurrenceId })).status, 200, 'schedule skip');
    assert.equal((await h.post(`/api/v1/schedules/${schedule.id}/pause`, {})).status, 200);
    assert.equal((await h.post(`/api/v1/schedules/${schedule.id}/resume`, {})).status, 200);
    assert.equal((await h.del(`/api/v1/schedules/${schedule.id}`)).status, 200);

    // --- remote session revoke-all + compute node token rotation ---
    assert.equal((await h.post('/api/v1/remote/revoke-all', {})).status, 200);
    const node = await registerComputeNode(h, 'W346 ON node');
    const rotated = await h.post(`/api/v1/compute/nodes/${node.id}/token`, {});
    assert.equal(rotated.status, 200, JSON.stringify(rotated.body));
    assert.notEqual(rotated.body.workerToken, node.workerToken);

    const rows = h.auditRows();
    assert.ok(rows.length >= ALL_KINDS.length, `expected at least ${ALL_KINDS.length} sink audit rows, got ${rows.length}`);
    const allowedRows = rows.filter((row) => row.payload.allowed === true);
    assert.equal(allowedRows.length, rows.length, 'all new allow-path rows must be allows');
    const kinds = [...new Set(allowedRows.map((row) => row.payload.kind))].sort();
    assert.deepEqual(kinds, [...ALL_KINDS].sort(), 'every new kind has an allow audit row');
    for (const row of allowedRows) {
      const payload = row.payload;
      assert.equal(payload.schema, 'shall.executionBoundary.sink.v1');
      assert.equal(payload.decision, 'allow');
      assert.equal(payload.action, 'execute');
      assert.equal(payload.category, 'execute');
      assert.equal(payload.destination.locality, 'local', `${payload.kind} is a local destination`);
      assert.match(String(payload.operationId), /^prompt-run:sink_/);
      assert.match(String(payload.operationDigest), /^sha256:[0-9a-f]{64}$/);
      assert.equal(payload.cost.basis, 'included');
      assert.equal(payload.cost.amountMinor, 0);
    }
    // Classification is explicit per kind family (local destinations still get
    // the facade's classification snapshot).
    const byKind = (kind) => allowedRows.find((row) => row.payload.kind === kind).payload;
    assert.equal(byKind('share_create').classification, 'confidential');
    assert.equal(byKind('workspace_delete').classification, 'confidential');
    assert.equal(byKind('project_delete').classification, 'confidential');
    assert.equal(byKind('remote_control_pairing_confirm').classification, 'confidential');
    assert.equal(byKind('compute_node_token_rotate').classification, 'confidential');
    assert.equal(byKind('schedule_create').classification, 'internal');
    assert.equal(byKind('remote_session_revoke_all').classification, 'internal');
    assert.equal(byKind('remote_control_command_reject').classification, 'internal');

    // Content-free: the audit row never contains raw bodies, names, reasons,
    // pairing proofs or credentials.
    const auditText = JSON.stringify(rows.map((row) => row.payload));
    for (const forbidden of ['W346 ON phone', 'W346 ON renamed', 'not approved by owner', 'boundary reject command']) {
      assert.equal(auditText.includes(forbidden), false, `audit must not contain raw request text: ${forbidden}`);
    }
    assert.equal(auditText.includes(phone.pairing.qrPayload), false, 'pairing QR payload is not stored');
    assert.equal(auditText.includes(phone.pairing.manualCode), false, 'manual pairing code is not stored');
    assert.equal(auditText.includes(phone.credential.credential), false, 'raw device credential is not stored');
  });
});

// ===========================================================================
// 3. Remote-control deny: pairing begin/claim/cancel/confirm, device revoke
//    and credential revoke each return 403 BEFORE mutating journaled state.
// ===========================================================================
test('V7.1 remote boundary sinks: a deny rule blocks remote-control pairing steps and revocations before any state change', async () => {
  await withHarness({ facade: true }, async (h) => {
    await createProject(h, 'W346 remote deny project');

    let rule = await h.addRule('deny');
    const beforeBegin = h.remoteState();
    const deniedBegin = await h.post('/api/v1/remote-control/pairings', { scopes: ['view'], label: 'W346 denied phone' });
    assert.equal(deniedBegin.status, 403, JSON.stringify(deniedBegin.body));
    assert.equal(deniedBegin.body.code, 'policy_denied');
    assert.equal(deniedBegin.body.executionBoundary.kind, 'remote_control_pairing_begin');
    assert.equal(deniedBegin.body.executionBoundary.destination.id, 'local:remote-control');
    assert.equal(h.remoteState(), beforeBegin, 'denied pairing begin wrote no journaled state');
    await h.revokeRule(rule);

    const created = await h.post('/api/v1/remote-control/pairings', { scopes: ['view'], label: 'W346 deny probe' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const pairing = created.body.pairing;
    const afterBegin = h.remoteState();
    const claimBody = { qrPayload: pairing.qrPayload, device: { name: 'W346 deny phone', platform: 'ios' } };

    rule = await h.addRule('deny');
    const deniedClaim = await h.post(`/api/v1/remote-control/pairings/${pairing.pairingId}/claim`, claimBody);
    assert.equal(deniedClaim.status, 403, JSON.stringify(deniedClaim.body));
    assert.equal(deniedClaim.body.code, 'policy_denied');
    assert.equal(deniedClaim.body.executionBoundary.kind, 'remote_control_pairing_claim');
    assert.equal(h.remoteState(), afterBegin, 'denied claim left the challenge pending');
    const deniedCancel = await h.post(`/api/v1/remote-control/pairings/${pairing.pairingId}/cancel`, {});
    assert.equal(deniedCancel.status, 403, JSON.stringify(deniedCancel.body));
    assert.equal(deniedCancel.body.code, 'policy_denied');
    assert.equal(deniedCancel.body.executionBoundary.kind, 'remote_control_pairing_cancel');
    assert.equal(h.remoteState(), afterBegin, 'denied cancel left the challenge pending');
    await h.revokeRule(rule);

    const claimed = await h.post(`/api/v1/remote-control/pairings/${pairing.pairingId}/claim`, claimBody);
    assert.equal(claimed.status, 200, JSON.stringify(claimed.body));
    const claim = claimed.body.claim;
    const afterClaim = h.remoteState();
    const confirmBody = { deviceFingerprint: claim.deviceFingerprint, identitySubject: claim.identity.subject };

    rule = await h.addRule('deny');
    const deniedConfirm = await h.post(`/api/v1/remote-control/pairings/${pairing.pairingId}/confirm`, confirmBody);
    assert.equal(deniedConfirm.status, 403, JSON.stringify(deniedConfirm.body));
    assert.equal(deniedConfirm.body.code, 'policy_denied');
    assert.equal(deniedConfirm.body.executionBoundary.kind, 'remote_control_pairing_confirm');
    assert.equal(h.remoteState(), afterClaim, 'denied confirm issued no credential / device');
    assert.equal(deniedConfirm.body.pairing, undefined, 'denied confirm returns no credential');
    await h.revokeRule(rule);

    const confirmed = await h.post(`/api/v1/remote-control/pairings/${pairing.pairingId}/confirm`, confirmBody);
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    const deviceId = confirmed.body.pairing.deviceId;
    const credentialId = confirmed.body.pairing.credentialId;

    rule = await h.addRule('deny');
    const deniedDevice = await h.post(`/api/v1/remote-control/devices/${deviceId}/revoke`, { reason: 'deny' });
    assert.equal(deniedDevice.status, 403, JSON.stringify(deniedDevice.body));
    assert.equal(deniedDevice.body.executionBoundary.kind, 'remote_control_device_revoke');
    const deniedCredential = await h.post(`/api/v1/remote-control/credentials/${credentialId}/revoke`, { reason: 'deny' });
    assert.equal(deniedCredential.status, 403, JSON.stringify(deniedCredential.body));
    assert.equal(deniedCredential.body.executionBoundary.kind, 'remote_control_credential_revoke');
    const stillActive = (await h.get('/api/v1/remote-control/devices')).body.devices
      .find((entry) => entry.deviceId === deviceId);
    assert.ok(stillActive, 'the paired device still exists after denied revocations');
    assert.equal(stillActive.state, 'active', 'denied revocations left the device active');
    await h.revokeRule(rule);

    const allowedRevoke = await h.post(`/api/v1/remote-control/devices/${deviceId}/revoke`, { reason: 'allow' });
    assert.equal(allowedRevoke.status, 200, JSON.stringify(allowedRevoke.body));
    const afterRevoke = (await h.get('/api/v1/remote-control/devices')).body.devices
      .find((entry) => entry.deviceId === deviceId);
    assert.equal(afterRevoke.state, 'revoked');
  });
});

// ===========================================================================
// 4. Share, pair-token/enroll/revoke, remote session revoke-all and compute
//    node token rotation deny zero effect + allow after revoke.
// ===========================================================================
test('V7.1 remote boundary sinks: deny blocks share create/revoke, legacy device token/enroll/revoke, remote revoke-all and compute token rotation with zero effect', async () => {
  await withHarness({ facade: true }, async (h) => {
    const projectId = await createProject(h, 'W346 token deny project');
    const secondAccountId = h.ensureSecondAccount();

    // Allowed fixtures before the deny rule.
    const shareCreate = await h.post('/api/v1/shares', {
      accountId: secondAccountId, resourceType: 'workspace', resourceId: h.bootstrap.workspaceId, actions: ['read'],
    });
    assert.equal(shareCreate.status, 201, JSON.stringify(shareCreate.body));
    const shareId = shareCreate.body.share.id;
    const legacy = await enrollLegacyDevice(h, 'W346 token deny device');
    const pendingCode = await h.post('/api/v1/devices/pairing', { label: 'W346 denied enroll' });
    assert.equal(pendingCode.status, 201, JSON.stringify(pendingCode.body));
    const node = await registerComputeNode(h, 'W346 token deny node');
    h.db.prepare('INSERT INTO remote_sessions (id, device_id, token_hash, permission_profile, expires_at) VALUES (?,?,?,?,?)')
      .run('rs_w346_deny', legacy.deviceId, createHash('sha256').update('w346-remote-token').digest('hex'), 'operator', iso(BASE + 3600_000));

    const countsBefore = {
      shares: h.db.prepare('SELECT COUNT(*) AS c FROM shall_resource_shares').get().c,
      pairingTokens: h.db.prepare('SELECT COUNT(*) AS c FROM pairing_tokens').get().c,
      devices: h.db.prepare('SELECT COUNT(*) AS c FROM devices').get().c,
      projectTeams: h.db.prepare('SELECT COUNT(*) AS c FROM project_teams').get().c,
      workerTokenHash: h.db.prepare('SELECT worker_token_hash FROM compute_nodes WHERE id = ?').get(node.id).worker_token_hash,
    };

    const rule = await h.addRule('deny');

    const deniedShareCreate = await h.post('/api/v1/shares', {
      accountId: secondAccountId, resourceType: 'project', resourceId: projectId, actions: ['read'],
    });
    assert.equal(deniedShareCreate.status, 403, JSON.stringify(deniedShareCreate.body));
    assert.equal(deniedShareCreate.body.code, 'policy_denied');
    assert.equal(deniedShareCreate.body.executionBoundary.kind, 'share_create');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM shall_resource_shares').get().c, countsBefore.shares, 'denied share create wrote no share');

    const deniedShareRevoke = await h.post(`/api/v1/shares/${shareId}/revoke`, { reason: 'denied' });
    assert.equal(deniedShareRevoke.status, 403, JSON.stringify(deniedShareRevoke.body));
    assert.equal(deniedShareRevoke.body.code, 'policy_denied');
    assert.equal(deniedShareRevoke.body.executionBoundary.kind, 'share_revoke');
    assert.equal(h.db.prepare('SELECT revoked_at FROM shall_resource_shares WHERE id = ?').get(shareId).revoked_at, null, 'denied share revoke left the share active');

    const deniedPairing = await h.post('/api/v1/devices/pairing', { label: 'W346 denied pairing token' });
    assert.equal(deniedPairing.status, 403, JSON.stringify(deniedPairing.body));
    assert.equal(deniedPairing.body.executionBoundary.kind, 'device_pairing_token_create');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM pairing_tokens').get().c, countsBefore.pairingTokens, 'denied pairing token create wrote no token');

    const deniedEnroll = await h.post('/api/v1/devices/enroll', {
      code: pendingCode.body.code, name: 'W346 denied enrol', os: 'linux', arch: 'x64', agentVersion: '0.1.0',
    });
    assert.equal(deniedEnroll.status, 403, JSON.stringify(deniedEnroll.body));
    assert.equal(deniedEnroll.body.executionBoundary.kind, 'device_enroll');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM devices').get().c, countsBefore.devices, 'denied enroll wrote no device');
    assert.equal(h.db.prepare('SELECT used_at FROM pairing_tokens WHERE token_hash IS NOT NULL ORDER BY created_at DESC LIMIT 1').get().used_at, null, 'denied enroll did not consume the pairing code');

    const deniedDeviceRevoke = await h.post(`/api/v1/devices/${legacy.deviceId}/revoke`, {});
    assert.equal(deniedDeviceRevoke.status, 403, JSON.stringify(deniedDeviceRevoke.body));
    assert.equal(deniedDeviceRevoke.body.executionBoundary.kind, 'device_revoke');
    assert.equal(h.db.prepare('SELECT revoked_at FROM devices WHERE id = ?').get(legacy.deviceId).revoked_at, null, 'denied device revoke left the device active');

    const deniedRotate = await h.post(`/api/v1/compute/nodes/${node.id}/token`, {});
    assert.equal(deniedRotate.status, 403, JSON.stringify(deniedRotate.body));
    assert.equal(deniedRotate.body.executionBoundary.kind, 'compute_node_token_rotate');
    assert.equal(h.db.prepare('SELECT worker_token_hash FROM compute_nodes WHERE id = ?').get(node.id).worker_token_hash, countsBefore.workerTokenHash, 'denied token rotation did not change the stored hash');

    const deniedRevokeAll = await h.post('/api/v1/remote/revoke-all', {});
    assert.equal(deniedRevokeAll.status, 403, JSON.stringify(deniedRevokeAll.body));
    assert.equal(deniedRevokeAll.body.executionBoundary.kind, 'remote_session_revoke_all');
    assert.equal(h.db.prepare('SELECT revoked_at FROM remote_sessions WHERE id = ?').get('rs_w346_deny').revoked_at, null, 'denied revoke-all left the remote session active');

    await h.revokeRule(rule);

    // Allowed after the rule is revoked.
    const allowedShareCreate = await h.post('/api/v1/shares', {
      accountId: secondAccountId, resourceType: 'project', resourceId: projectId, actions: ['read'],
    });
    assert.equal(allowedShareCreate.status, 201, JSON.stringify(allowedShareCreate.body));
    assert.equal((await h.post(`/api/v1/shares/${shareId}/revoke`, { reason: 'allowed' })).status, 200);
    assert.notEqual(h.db.prepare('SELECT revoked_at FROM shall_resource_shares WHERE id = ?').get(shareId).revoked_at, null);
    const enrollAllowed = await h.post('/api/v1/devices/enroll', {
      code: pendingCode.body.code, name: 'W346 allowed enrol', os: 'linux', arch: 'x64', agentVersion: '0.1.0',
    });
    assert.equal(enrollAllowed.status, 201, JSON.stringify(enrollAllowed.body));
    assert.equal((await h.post(`/api/v1/devices/${legacy.deviceId}/revoke`, {})).status, 200);
    assert.notEqual(h.db.prepare('SELECT revoked_at FROM devices WHERE id = ?').get(legacy.deviceId).revoked_at, null);
    const rotateAllowed = await h.post(`/api/v1/compute/nodes/${node.id}/token`, {});
    assert.equal(rotateAllowed.status, 200, JSON.stringify(rotateAllowed.body));
    assert.notEqual(h.db.prepare('SELECT worker_token_hash FROM compute_nodes WHERE id = ?').get(node.id).worker_token_hash, countsBefore.workerTokenHash);
    const revokeAllAllowed = await h.post('/api/v1/remote/revoke-all', {});
    assert.equal(revokeAllAllowed.status, 200, JSON.stringify(revokeAllAllowed.body));
    assert.equal(revokeAllAllowed.body.revokedSessions, 1);
    assert.notEqual(h.db.prepare('SELECT revoked_at FROM remote_sessions WHERE id = ?').get('rs_w346_deny').revoked_at, null);
  });
});

// ===========================================================================
// 5. Workspace/project mutations deny zero effect.
// ===========================================================================
test('V7.1 remote boundary sinks: deny blocks workspace and project membership mutations before any row changes', async () => {
  await withHarness({ facade: true }, async (h) => {
    const pMove = await createProject(h, 'W346 project move target');
    const pTeam = await createProject(h, 'W346 project team target');
    const wsA = await createWorkspace(h, 'W346 workspace A');
    const wsB = await createWorkspace(h, 'W346 workspace B');
    assert.equal((await h.post(`/api/v1/workspaces/${wsB}/archive`, {})).status, 200, 'archive fixture before deny');
    const workspaceCount = h.db.prepare('SELECT COUNT(*) AS c FROM workspaces').get().c;
    const teamCount = h.db.prepare('SELECT COUNT(*) AS c FROM project_teams').get().c;

    const rule = await h.addRule('deny');

    const deniedCreate = await h.post('/api/v1/workspaces', { organizationId: h.bootstrap.orgId, name: 'W346 denied workspace' });
    assert.equal(deniedCreate.status, 403, JSON.stringify(deniedCreate.body));
    assert.equal(deniedCreate.body.code, 'policy_denied');
    assert.equal(deniedCreate.body.executionBoundary.kind, 'workspace_create');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM workspaces').get().c, workspaceCount, 'denied workspace create wrote no workspace');

    const deniedUpdate = await h.patch(`/api/v1/workspaces/${wsA}`, { name: 'W346 denied rename' });
    assert.equal(deniedUpdate.status, 403, JSON.stringify(deniedUpdate.body));
    assert.equal(deniedUpdate.body.executionBoundary.kind, 'workspace_update');
    assert.equal((await h.get(`/api/v1/workspaces/${wsA}`)).body.workspace.name, 'W346 workspace A', 'denied update left the name unchanged');

    const deniedArchive = await h.post(`/api/v1/workspaces/${wsA}/archive`, {});
    assert.equal(deniedArchive.status, 403, JSON.stringify(deniedArchive.body));
    assert.equal(deniedArchive.body.executionBoundary.kind, 'workspace_archive');
    assert.equal((await h.get(`/api/v1/workspaces/${wsA}`)).body.workspace.status, 'active', 'denied archive left the workspace active');

    const deniedRestore = await h.post(`/api/v1/workspaces/${wsB}/restore`, {});
    assert.equal(deniedRestore.status, 403, JSON.stringify(deniedRestore.body));
    assert.equal(deniedRestore.body.executionBoundary.kind, 'workspace_restore');
    assert.equal((await h.get(`/api/v1/workspaces/${wsB}`)).body.workspace.status, 'archived', 'denied restore left the workspace archived');

    const deniedDefault = await h.post(`/api/v1/workspaces/${wsA}/default`, {});
    assert.equal(deniedDefault.status, 403, JSON.stringify(deniedDefault.body));
    assert.equal(deniedDefault.body.executionBoundary.kind, 'workspace_set_default');
    const workspaces = (await h.get('/api/v1/workspaces')).body.workspaces;
    assert.equal(workspaces.find((entry) => entry.isDefault).id, h.bootstrap.workspaceId, 'denied set_default left the default workspace unchanged');

    const deniedDelete = await h.del(`/api/v1/workspaces/${wsA}`, { confirmName: 'W346 workspace A', moveProjectsTo: h.bootstrap.workspaceId });
    assert.equal(deniedDelete.status, 403, JSON.stringify(deniedDelete.body));
    assert.equal(deniedDelete.body.executionBoundary.kind, 'workspace_delete');
    assert.equal((await h.get(`/api/v1/workspaces/${wsA}`)).status, 200, 'denied delete left the workspace present');

    const deniedMove = await h.patch(`/api/v1/projects/${pMove}/workspace`, { workspaceId: wsA });
    assert.equal(deniedMove.status, 403, JSON.stringify(deniedMove.body));
    assert.equal(deniedMove.body.executionBoundary.kind, 'project_workspace_move');
    assert.equal(h.db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get(pMove).workspace_id, h.bootstrap.workspaceId, 'denied move left the project workspace unchanged');

    const deniedTeam = await h.post(`/api/v1/projects/${pTeam}/team`, { template: 'standard' });
    assert.equal(deniedTeam.status, 403, JSON.stringify(deniedTeam.body));
    assert.equal(deniedTeam.body.executionBoundary.kind, 'project_team_apply');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM project_teams').get().c, teamCount, 'denied team apply wrote no project team rows');

    const deniedProjectDelete = await h.del(`/api/v1/projects/${pMove}`);
    assert.equal(deniedProjectDelete.status, 403, JSON.stringify(deniedProjectDelete.body));
    assert.equal(deniedProjectDelete.body.executionBoundary.kind, 'project_delete');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM projects WHERE id = ?').get(pMove).c, 1, 'denied project delete left the project present');
  });
});

// ===========================================================================
// 6. Schedule definition mutations deny zero effect (run/materialization is
//    prompt-gated separately by the existing facade dispatch boundary).
// ===========================================================================
test('V7.1 remote boundary sinks: deny blocks schedule create/update/skip/pause/resume/delete with zero schedule change', async () => {
  await withHarness({ facade: true }, async (h) => {
    const projectId = await createProject(h, 'W346 schedule deny project');
    const schedule = await createSchedule(h, projectId, 'W346 schedule deny fixture');
    const occurrenceId = schedule.nextOccurrences[0].occurrenceId;
    const scheduleCount = h.db.prepare('SELECT COUNT(*) AS c FROM schedules').get().c;
    const snapshot = async () => JSON.stringify((await h.get(`/api/v1/schedules/${schedule.id}`)).body.schedule);

    const rule = await h.addRule('deny');
    const before = await snapshot();

    const deniedCreate = await h.post('/api/v1/schedules', {
      projectId, title: 'W346 denied schedule', timezone: 'UTC',
      recurrence: { freq: 'daily', hour: 9, minute: 0 }, startsAt: '2026-01-01T09:00:00Z',
    });
    assert.equal(deniedCreate.status, 403, JSON.stringify(deniedCreate.body));
    assert.equal(deniedCreate.body.code, 'policy_denied');
    assert.equal(deniedCreate.body.executionBoundary.kind, 'schedule_create');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM schedules').get().c, scheduleCount, 'denied schedule create wrote no schedule');

    const deniedUpdate = await h.patch(`/api/v1/schedules/${schedule.id}`, { title: 'W346 denied edited' });
    assert.equal(deniedUpdate.status, 403, JSON.stringify(deniedUpdate.body));
    assert.equal(deniedUpdate.body.executionBoundary.kind, 'schedule_update');
    assert.equal((await h.get(`/api/v1/schedules/${schedule.id}`)).body.schedule.title, 'W346 schedule deny fixture', 'denied update left the title unchanged');

    const deniedSkip = await h.post(`/api/v1/schedules/${schedule.id}/skip`, { occurrenceId });
    assert.equal(deniedSkip.status, 403, JSON.stringify(deniedSkip.body));
    assert.equal(deniedSkip.body.executionBoundary.kind, 'schedule_skip');

    const deniedPause = await h.post(`/api/v1/schedules/${schedule.id}/pause`, {});
    assert.equal(deniedPause.status, 403, JSON.stringify(deniedPause.body));
    assert.equal(deniedPause.body.executionBoundary.kind, 'schedule_pause');

    const deniedResume = await h.post(`/api/v1/schedules/${schedule.id}/resume`, {});
    assert.equal(deniedResume.status, 403, JSON.stringify(deniedResume.body));
    assert.equal(deniedResume.body.executionBoundary.kind, 'schedule_resume');

    const deniedDelete = await h.del(`/api/v1/schedules/${schedule.id}`);
    assert.equal(deniedDelete.status, 403, JSON.stringify(deniedDelete.body));
    assert.equal(deniedDelete.body.executionBoundary.kind, 'schedule_delete');
    assert.equal((await h.get(`/api/v1/schedules/${schedule.id}`)).status, 200, 'denied delete left the schedule present');

    assert.equal(await snapshot(), before, 'all denied schedule mutations left the schedule unchanged');

    await h.revokeRule(rule);
    assert.equal((await h.del(`/api/v1/schedules/${schedule.id}`)).status, 200, 'schedule delete works after the deny rule is revoked');
  });
});

// ===========================================================================
// 7. requires_approval is bound to the exact operation digest: a wrong-digest
//    approval does not authorize, the exact approval unlocks ONE share create,
//    replay -> approval_consumed, and a different body needs a fresh approval.
// ===========================================================================
test('V7.1 remote boundary sinks: requires_approval binds the exact digest for a share create and is consumed exactly once', async () => {
  await withHarness({ facade: true }, async (h) => {
    await createProject(h, 'W346 approval project');
    const secondAccountId = h.ensureSecondAccount();
    await h.addRule('requires_approval');
    const body = {
      accountId: secondAccountId, resourceType: 'workspace', resourceId: h.bootstrap.workspaceId, actions: ['read'],
    };
    const shareCount = () => h.db.prepare('SELECT COUNT(*) AS c FROM shall_resource_shares').get().c;
    assert.equal(shareCount(), 0);

    const first = await h.post('/api/v1/shares', body);
    assert.equal(first.status, 403, JSON.stringify(first.body));
    assert.equal(first.body.code, 'policy_requires_approval');
    assert.equal(first.body.executionBoundary.decision, 'requires_approval');
    assert.equal(first.body.executionBoundary.kind, 'share_create');
    const op = first.body.executionBoundary.operation;
    assert.ok(op && op.operationId && op.details, 'the denial exposes exact operation facts');
    assert.equal(op.action, 'execute');
    assert.equal(op.revision, 1);
    assert.equal(typeof op.details.promptSha256, 'string');
    assert.match(String(first.body.executionBoundary.operationDigest), /^sha256:/);
    assert.equal(shareCount(), 0, 'requires_approval did not create the share');

    // An approval bound to another digest does not authorize this operation.
    const wrong = await h.post('/api/v1/v7/policy/approvals', {
      operation: { ...op, details: { ...op.details, promptSha256: '0'.repeat(64) } },
      expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(wrong.status, 201, JSON.stringify(wrong.body));
    assert.notEqual(wrong.body.approval.operationDigest, first.body.executionBoundary.operationDigest);
    const stale = await h.post('/api/v1/shares', body);
    assert.equal(stale.status, 403, JSON.stringify(stale.body));
    assert.equal(stale.body.code, 'policy_requires_approval', 'a wrong-digest approval does not authorize');
    assert.equal(shareCount(), 0);

    const issued = await h.post('/api/v1/v7/policy/approvals', {
      operation: op, expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(issued.status, 201, JSON.stringify(issued.body));
    assert.equal(issued.body.approval.operationDigest, first.body.executionBoundary.operationDigest);

    const allowedRes = await h.post('/api/v1/shares', body);
    assert.equal(allowedRes.status, 201, JSON.stringify(allowedRes.body));
    assert.ok(allowedRes.body.share.id, 'the approved share was created');
    assert.equal(shareCount(), 1);

    const approvals = (await h.get('/api/v1/v7/policy/approvals')).body;
    assert.equal(approvals.consumed.filter((entry) => entry.approvalId === issued.body.approval.approvalId).length, 1,
      'the exact approval is consumed exactly once');
    assert.equal(approvals.approvals.find((entry) => entry.approvalId === issued.body.approval.approvalId).consumedAt != null, true);

    const replay = await h.post('/api/v1/shares', body);
    assert.equal(replay.status, 403, JSON.stringify(replay.body));
    assert.equal(replay.body.code, 'approval_consumed');
    assert.equal(shareCount(), 1, 'the consumed approval did not create a second share');

    const different = await h.post('/api/v1/shares', { ...body, actions: ['read', 'write'] });
    assert.equal(different.status, 403, JSON.stringify(different.body));
    assert.equal(different.body.code, 'policy_requires_approval');
    assert.notEqual(different.body.executionBoundary.operationDigest, first.body.executionBoundary.operationDigest);
    assert.equal(shareCount(), 1);
  });
});

// ===========================================================================
// 8. Mobile command inbox: execute is ALREADY facade-gated through the
//    in-process POST /api/v1/prompts admission boundary (boundary 'mobile');
//    it is not re-gated here. A deny rule blocks it with zero prompt; an
//    allowed execute creates one real prompt. Reject and ack are sink-gated.
// ===========================================================================
test('V7.1 remote boundary sinks: mobile command inbox execute stays facade-prompt-gated while reject/ack go through the sink gate before settling', async () => {
  await withHarness({ facade: true }, async (h) => {
    const projectId = await createProject(h, 'W346 mobile inbox project');
    const phone = await pairRemote(h, { scopes: ['view', 'submit_prompts'], label: 'W346 inbox phone' });
    const deviceId = phone.credential.deviceId;
    const service = h.runtime.v7RemoteRuntime.service;
    const commandStatus = (clientCommandId) => service.listCommands({ deviceId })
      .find((entry) => entry.clientCommandId === clientCommandId)?.status ?? null;
    const promptsFor = (clientCommandId) => h.db.prepare(
      "SELECT * FROM prompt_runs WHERE json_extract(COALESCE(metadata_json, '{}'), '$.commandId') = ?",
    ).all(v7CommandInboxPromptCommandId(deviceId, clientCommandId));

    // --- execute: prompt admission boundary denies first ---
    await submitPendingPrompt(h, phone.credential, 'w346-inbox-execute', 'W346 mobile executable prompt');
    assert.equal(commandStatus('w346-inbox-execute'), 'pending');
    // The inbox route forwards only promptText/projectId/commandId, so the
    // prompt's default mode is 'ask' -> the admission action is 'read'.
    let rule = await h.addRule('deny', undefined, { action: 'read' });
    const deniedExecute = await h.post(
      `/api/v1/remote-control/command-inbox/${deviceId}/w346-inbox-execute/execute`,
      { confirm: true, projectId },
    );
    assert.equal(deniedExecute.status, 403, JSON.stringify(deniedExecute.body));
    assert.equal(deniedExecute.body.promptCreated, false);
    assert.equal(promptsFor('w346-inbox-execute').length, 0, 'denied execute created no prompt');
    assert.equal(commandStatus('w346-inbox-execute'), 'pending', 'denied execute left the command pending');
    assert.equal(h.auditRows().some((row) => row.payload.kind === 'remote_control_command_execute'), false,
      'inbox execute is not duplicated as a sink gate (prompt admission owns it)');
    await h.revokeRule(rule);

    const allowedExecute = await h.post(
      `/api/v1/remote-control/command-inbox/${deviceId}/w346-inbox-execute/execute`,
      { confirm: true, projectId },
    );
    assert.equal(allowedExecute.status, 200, JSON.stringify(allowedExecute.body));
    assert.equal(allowedExecute.body.command.status, 'executed');
    assert.ok(allowedExecute.body.prompt.id, 'one real prompt was created');
    const promptRows = promptsFor('w346-inbox-execute');
    assert.equal(promptRows.length, 1);
    const promptMeta = promptRows[0].metadata_json;
    assert.ok(promptMeta.includes('mobile'), 'the prompt admission used the mobile boundary');
    assert.equal(promptRows[0].project_id, projectId);

    // --- reject: sink-gated before the command is settled ---
    await submitPendingPrompt(h, phone.credential, 'w346-inbox-reject', 'W346 mobile rejected prompt');
    rule = await h.addRule('deny');
    const deniedReject = await h.post(
      `/api/v1/remote-control/command-inbox/${deviceId}/w346-inbox-reject/reject`,
      { reason: 'denied by boundary' },
    );
    assert.equal(deniedReject.status, 403, JSON.stringify(deniedReject.body));
    assert.equal(deniedReject.body.executionBoundary.kind, 'remote_control_command_reject');
    assert.equal(commandStatus('w346-inbox-reject'), 'pending', 'denied reject did not settle the command');
    assert.equal(promptsFor('w346-inbox-reject').length, 0);

    // --- ack: sink-gated before the receipt is recorded ---
    const ackBody = { deviceId, outcome: 'executed', receipt: { host: 'desktop', ok: true } };
    const deniedAck = await h.post('/api/v1/remote-control/commands/w346-inbox-reject/ack', ackBody);
    assert.equal(deniedAck.status, 403, JSON.stringify(deniedAck.body));
    assert.equal(deniedAck.body.executionBoundary.kind, 'remote_control_command_ack');
    assert.equal(commandStatus('w346-inbox-reject'), 'pending', 'denied ack did not settle the command');
    await h.revokeRule(rule);

    const allowedReject = await h.post(
      `/api/v1/remote-control/command-inbox/${deviceId}/w346-inbox-reject/reject`,
      { reason: 'owner rejected' },
    );
    assert.equal(allowedReject.status, 200, JSON.stringify(allowedReject.body));
    assert.equal(allowedReject.body.command.status, 'rejected');
    assert.equal(promptsFor('w346-inbox-reject').length, 0, 'a rejected command creates no prompt');

    // --- ack allow path settles the command with the receipt ---
    await submitPendingPrompt(h, phone.credential, 'w346-inbox-ack', 'W346 mobile acked prompt');
    rule = await h.addRule('deny');
    const deniedAck2 = await h.post('/api/v1/remote-control/commands/w346-inbox-ack/ack', ackBody);
    assert.equal(deniedAck2.status, 403, JSON.stringify(deniedAck2.body));
    assert.equal(deniedAck2.body.executionBoundary.kind, 'remote_control_command_ack');
    assert.equal(commandStatus('w346-inbox-ack'), 'pending');
    await h.revokeRule(rule);
    const allowedAck = await h.post('/api/v1/remote-control/commands/w346-inbox-ack/ack', ackBody);
    assert.equal(allowedAck.status, 200, JSON.stringify(allowedAck.body));
    assert.equal(allowedAck.body.command.status, 'executed');
    assert.equal(allowedAck.body.command.receipt.ok, true);
  });
});

// ===========================================================================
// 9. Deliberate exclusions: with a deny rule active (and a second rule being
//    created through the admin API), emergency stop, stop-control and the
//    device-authenticated emergency stop still work and write no sink audit.
// ===========================================================================
test('V7.1 remote boundary sinks: emergency stop, stop-control and policy administration stay available under a deny rule (never self-gated)', async () => {
  await withHarness({ facade: true }, async (h) => {
    await createProject(h, 'W346 exclusion project');
    const phone = await pairRemote(h, { scopes: ['view', 'emergency_stop'], label: 'W346 emergency phone' });
    const opened = await h.post('/api/v1/remote-mobile/session', {}, {
      authorization: `Bearer ${phone.credential.credential}`,
    });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    const connectionId = opened.body.connection.connectionId;

    await h.addRule('deny');
    const before = h.boundaryAuditCount();

    // Policy administration is never self-gated by execution policy.
    const secondRule = await h.post('/api/v1/v7/policy/rules', {
      effect: 'allow', policyId: 'w346-admin-allow', workspaceId: h.bootstrap.workspaceId, action: 'execute',
    });
    assert.equal(secondRule.status, 201, JSON.stringify(secondRule.body));

    // V7 stop-control ledger pause is an incident control.
    const stopControl = await h.post('/api/v1/v7/stop-control/request', {
      kind: 'pause', scope: { type: 'global' }, reason: 'W346 exclusion',
    });
    assert.equal(stopControl.status, 201, JSON.stringify(stopControl.body));
    assert.equal(stopControl.body.barrier.kind, 'pause');

    // Device-authenticated phone emergency stop is not a sink-gated owner API.
    const phoneStop = await h.post('/api/v1/remote-mobile/emergency-stop', {
      connectionId, clientCommandId: 'w346-phone-emergency', scope: { type: 'workspace', id: h.bootstrap.workspaceId },
    }, { authorization: `Bearer ${phone.credential.credential}` });
    assert.equal(phoneStop.status, 200, JSON.stringify(phoneStop.body));

    // Legacy emergency stop API (also backs the owner Stop everything control).
    const emergency = await h.post('/api/v1/emergency/stops', {
      control: 'pause_workspace', scope: 'workspace', scopeId: h.bootstrap.workspaceId, reason: 'W346 exclusion',
    });
    assert.equal(emergency.status, 201, JSON.stringify(emergency.body));
    assert.ok(emergency.body.stopId, 'the emergency stop row was created while a deny rule was active');
    assert.ok(h.db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c >= 1);

    assert.equal(h.boundaryAuditCount(), before, 'excluded safety/admin routes did not call the sink gate');
  });
});
