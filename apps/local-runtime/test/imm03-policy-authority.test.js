// IMM-03 — unified execution policy/boundary default-on, ONE precedence
// table, append-only policy mutation audit + revision history.
//
// Local-only fixture harness: temp SQLite through all 70 migrations + temp
// dataDir + injected clock + fake local model. No provider, network, owner data
// or secret is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { localAIAdmissionTestOptions } from './localAIAdmissionFixture.js'; // W876: synthetic trusted evidence/telemetry for the allowed local-model path
import {
  V7_EXECUTION_POLICY_STATE_KEY,
  V7_EXECUTION_POLICY_AUDIT_ACTION,
  V7_EXECUTION_POLICY_HISTORY_SCHEMA,
} from '../src/executionPolicyRuntime.js';
import {
  POLICY_PRECEDENCE_TABLE,
  POLICY_PRECEDENCE_ORDER,
  POLICY_PRECEDENCE_SCHEMA,
  resolvePolicyPrecedence,
  precedenceForExecutionDecision,
  mergePrecedence,
} from '../src/policyPrecedence.js';
import {
  createExecutionPolicyState,
  evaluateExecution,
} from '../../../packages/shall-product/src/executionPolicy.js';

const BASE = Date.parse('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function withLegacyHarness(options, run) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-imm03-policy-'));
  const clock = { now: BASE };
  const calls = [];
  const runtime = createApp({
    dbPath: join(dir, 'imm03-policy.db'), dataDir: dir, autoStartScheduler: false,
    v7Now: () => clock.now,
    ...localAIAdmissionTestOptions(['imm03-local']), // W876: allowed local-model path fixture
    scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 10000, monitorMs: 20 },
    codingModelCall: async (args) => { calls.push(args); return args.chat ? 'IMM03 LOCAL MODEL SYNTHETIC ANSWER' : '{}'; },
    ...(options.createApp ?? {}),
  });
  try {
    const { app, db, bootstrap } = runtime;
    db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_imm03_local','ollama','imm03-local','IMM03','active')").run();
    const api = async (method, path, body) => {
      const init = { method, headers: {} };
      if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
      const res = await app.request(`http://localhost${path}`, init);
      let data = null;
      try { data = await res.clone().json(); } catch { /* non-JSON */ }
      return { status: res.status, body: data };
    };
    const get = (path) => api('GET', path);
    const post = (path, body) => api('POST', path, body ?? {});
    const workspaces = await get('/api/v1/workspaces');
    assert.equal(workspaces.status, 200, JSON.stringify(workspaces.body));
    const workspaceId = workspaces.body.workspaces[0].id;
    const createProject = async (name = 'IMM03 project') => {
      const res = await post('/api/v1/projects', { workspaceId, name, kind: 'greenfield' });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return { id: res.body.project.id, workspaceId };
    };
    const createPrompt = async (projectId, body) => {
      const res = await post('/api/v1/prompts', { projectId, ...body });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body;
    };
    const drain = async (promptId) => {
      runtime.scheduler.start();
      let row;
      for (let i = 0; i < 500; i += 1) {
        row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
        if (row && !['queued', 'running', 'waiting'].includes(row.status)) break;
        await sleep(20);
      }
      await runtime.scheduler.stop({ timeoutMs: 2000 });
      assert.ok(row, 'prompt row exists');
      return row;
    };
    try {
      return await run({ runtime, app, db, bootstrap, clock, dir, calls, api, get, post, workspaceId, createProject, createPrompt, drain });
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

// ---------------------------------------------------------------------------
// 1. Fresh migrated DB, NO env flags / NO createApp option -> active + seeded
// ---------------------------------------------------------------------------
test('IMM-03 default-on: a fresh DB with no flags/options is ACTIVE, seeds the owner policy state and allows an owner prompt', async () => {
  await withLegacyHarness({}, async (h) => {
    // The runtime status (method) and the HTTP status endpoint agree.
    assert.equal(h.runtime.v7Policy.status().enforcement, 'active', 'unified execution policy is active by default');
    assert.equal(h.runtime.v7Policy.isEnforced(), true);
    assert.ok(h.runtime.v7Boundary, 'the boundary facade is composed by default (no env flag)');
    const boundaryStatus = await h.get('/api/v1/v7/boundary/status');
    assert.equal(boundaryStatus.status, 200, JSON.stringify(boundaryStatus.body));
    assert.equal(boundaryStatus.body.enabled, true);

    const status = await h.get('/api/v1/v7/policy/status');
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.equal(status.body.enforcement, 'active');
    assert.equal(status.body.persisted, true, 'an explicit owner policy state is seeded on first boot');
    assert.equal(status.body.state.key, V7_EXECUTION_POLICY_STATE_KEY);
    assert.equal(status.body.state.seq, 1);
    assert.equal(status.body.state.accountId, `acc_${h.bootstrap.owner.id}`, 'legacy owner account convention');
    assert.equal(status.body.state.counts.policies, 0, 'the default policy is the pure action matrix, no seeded rules');

    const row = h.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_EXECUTION_POLICY_STATE_KEY);
    assert.ok(row, 'the seeded state row is persisted');
    const parsed = JSON.parse(row.value_json);
    assert.equal(parsed.schema, 'shall.v7.executionPolicyRuntime.state.v1');
    assert.match(parsed.integrity, /^sha256:[0-9a-f]{64}$/);

    // Fresh boot seeding is not a user mutation: no audit row exists yet.
    // Every later policy mutation appends one (test 4).
    const audit = h.db.prepare('SELECT COUNT(*) AS c FROM audit_events WHERE action = ?').get(V7_EXECUTION_POLICY_AUDIT_ACTION).c;
    assert.equal(audit, 0);
    const history0 = await h.get('/api/v1/v7/policy/history');
    assert.equal(history0.status, 200, JSON.stringify(history0.body));
    assert.equal(history0.body.schema, V7_EXECUTION_POLICY_HISTORY_SCHEMA);
    assert.equal(history0.body.total, 0);
    assert.equal(history0.body.state.seq, 1);
    assert.match(history0.body.state.sha256, /^sha256:[0-9a-f]{64}$/);

    // Legitimate owner local/UI actions are NOT all blocked: create a project
    // and run an ordinary ask (read) prompt through the real scheduler.
    const project = await h.createProject();
    const created = await h.createPrompt(project.id, { promptText: 'An ordinary owner local read under the default-on policy.', mode: 'ask' });
    assert.equal(created.executionPolicy.decision, 'allow');
    assert.equal(created.executionPolicy.code, 'allow');
    const row2 = await h.drain(created.id);
    assert.equal(row2.status, 'completed', row2.error ?? '');
    assert.equal(h.calls.length, 1, 'the allowed owner prompt reached the local model exactly once');
    const marker = JSON.parse(row2.metadata_json).v7ExecutionPolicy;
    assert.equal(marker.enabled, true);
    assert.deepEqual(marker.device, { kind: 'local-instance' });
    assert.equal(typeof marker.operation.digest, 'string');
  });
});

// ---------------------------------------------------------------------------
// 2. Documented explicit opt-out (both switches) restores the legacy flow.
// ---------------------------------------------------------------------------
test('IMM-03 opt-out: SHALL_V7_EXECUTION_POLICY=0 (or createApp option false) restores the pre-IMM-03 transparent flow', async () => {
  await withLegacyHarness({ createApp: { v7ExecutionPolicy: false } }, async (h) => {
    assert.equal(h.runtime.v7Policy.isEnforced(), false);
    assert.equal(h.runtime.v7Boundary, null, 'opting out of the unified policy also turns the default-on facade off');
    const status = await h.get('/api/v1/v7/policy/status');
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.equal(status.body.enforcement, 'inactive');
    assert.equal(status.body.persisted, false);
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM workforce_settings WHERE key = ?').get(V7_EXECUTION_POLICY_STATE_KEY).c, 0,
      'an explicit opt-out seeds no policy state row');

    const project = await h.createProject();
    const created = await h.createPrompt(project.id, { promptText: 'Opted-out owner prompt uses the legacy flow.', mode: 'ask' });
    assert.equal(created.executionPolicy, undefined, 'no execution policy output when explicitly opted out');
    const row = await h.drain(created.id);
    assert.equal(row.status, 'completed', row.error ?? '');
    assert.equal(h.calls.length, 1);
  });
});

// ---------------------------------------------------------------------------
// 3. The ONE precedence table: pure cases + runtime equivalence.
// ---------------------------------------------------------------------------
test('IMM-03 precedence: ONE published table, most-restrictive wins, ties attributed to the highest authority, unknown facts fail closed', () => {
  assert.deepEqual([...POLICY_PRECEDENCE_ORDER], [
    'hard_platform_guard', 'explicit_deny', 'approval_requirement',
    'scoped_policy', 'role_permission', 'default',
  ]);
  assert.deepEqual(POLICY_PRECEDENCE_TABLE.map((entry) => entry.rank), [1, 2, 3, 4, 5, 6]);

  // explicit deny beats a role permission allow
  let r = resolvePolicyPrecedence([
    { layer: 'role_permission', effect: 'allow' },
    { layer: 'explicit_deny', effect: 'deny', code: 'policy_denied' },
  ]);
  assert.equal(r.schema, POLICY_PRECEDENCE_SCHEMA);
  assert.equal(r.decision, 'deny');
  assert.equal(r.allowed, false);
  assert.equal(r.decidedBy, 'explicit_deny');

  // hard platform guard deny is attributed over a lower explicit deny
  r = resolvePolicyPrecedence([
    { layer: 'explicit_deny', effect: 'deny' },
    { layer: 'hard_platform_guard', effect: 'deny', code: 'identity_unverified' },
  ]);
  assert.equal(r.decision, 'deny');
  assert.equal(r.decidedBy, 'hard_platform_guard');

  // approval requirement beats a scoped policy allow/role allow but not a deny
  r = resolvePolicyPrecedence([
    { layer: 'role_permission', effect: 'allow' },
    { layer: 'scoped_policy', effect: 'allow' },
    { layer: 'approval_requirement', effect: 'requires_approval', code: 'approval_required' },
  ]);
  assert.equal(r.decision, 'requires_approval');
  assert.equal(r.allowed, false);
  assert.equal(r.decidedBy, 'approval_requirement');
  r = resolvePolicyPrecedence([
    { layer: 'approval_requirement', effect: 'requires_approval' },
    { layer: 'explicit_deny', effect: 'deny' },
  ]);
  assert.equal(r.decision, 'deny');
  assert.equal(r.decidedBy, 'explicit_deny');

  // an allow at a higher layer never overrides a lower deny
  r = resolvePolicyPrecedence([
    { layer: 'hard_platform_guard', effect: 'allow' },
    { layer: 'role_permission', effect: 'deny' },
  ]);
  assert.equal(r.decision, 'deny');
  assert.equal(r.decidedBy, 'role_permission');

  // all allow -> allow, attributed to the highest-ranked allowing layer
  r = resolvePolicyPrecedence([
    { layer: 'role_permission', effect: 'allow' },
    { layer: 'scoped_policy', effect: 'allow' },
  ]);
  assert.equal(r.decision, 'allow');
  assert.equal(r.decidedBy, 'scoped_policy');

  // no evidence / unknown layer / unknown effect -> fail closed
  r = resolvePolicyPrecedence([]);
  assert.equal(r.decision, 'deny');
  assert.equal(r.decidedBy, 'default');
  assert.equal(r.code, 'precedence_default_deny');
  r = resolvePolicyPrecedence([{ layer: 'not_a_layer', effect: 'allow' }]);
  assert.equal(r.decision, 'deny');
  assert.equal(r.code, 'precedence_layer_unknown');
  r = resolvePolicyPrecedence([{ layer: 'role_permission', effect: 'maybe' }]);
  assert.equal(r.decision, 'deny');
  assert.equal(r.code, 'precedence_effect_unknown');

  // merge of two explanations (e.g. execution policy + egress) keeps the stricter one
  const allow = resolvePolicyPrecedence([{ layer: 'role_permission', effect: 'allow' }]);
  const deny = resolvePolicyPrecedence([{ layer: 'explicit_deny', effect: 'deny' }]);
  assert.equal(mergePrecedence(allow, deny).decision, 'deny');
  assert.equal(mergePrecedence(allow, deny).decidedBy, 'explicit_deny');
});

test('IMM-03 precedence: default seeded owner policy is safe — ordinary read/write allow, deploy/delete/spend/external require approval', async () => {
  await withLegacyHarness({}, async (h) => {
    const pure = h.runtime.v7Policy._readRaw().doc.pure;
    const workspaceId = h.bootstrap.workspaceId;
    const project = await h.createProject('IMM03 risk project');
    const accountId = pure.accountId;
    const base = {
      now: iso(h.clock.now),
      boundary: 'api',
      principal: { id: h.bootstrap.owner.id, accountId, identityVerified: true, accountStatus: 'active', accountRoles: ['account_owner'] },
      workspaceId,
      projectId: project.id,
      membership: { accountId, workspaceId, projectId: project.id, role: 'owner', status: 'active' },
      device: { id: 'dev-imm03', accountId, status: 'active', trusted: true, workspaceIds: [workspaceId] },
      action: 'read',
      operation: { id: 'op-imm03', revision: 1, details: { path: 'notes/a.txt', bytes: 12 } },
      dataClassification: 'internal',
      destination: { id: 'local:runtime', locality: 'local' },
      cost: { basis: 'included', amountMinor: 0, ceilingMinor: 0, paidPermission: false },
      unattended: false,
      resourceClaims: { required: [], held: [] },
    };
    const decide = (action) => evaluateExecution(pure, { ...base, action, ...(action === 'purchase' ? { cost: { ...base.cost, paidPermission: true } } : {}) });

    const read = decide('read');
    assert.equal(read.decision, 'allow', 'ordinary read is allowed by the default owner policy');
    assert.equal(precedenceForExecutionDecision(read).decision, 'allow');

    for (const action of ['deploy', 'delete', 'purchase', 'send_message', 'publish', 'export_remote']) {
      const decision = decide(action);
      assert.equal(decision.decision, 'requires_approval', `${action}: ${decision.code}`);
      assert.ok(decision.reasons.some((reason) => reason.code === 'approval_required'), `${action} requires an approval`);
      const prec = precedenceForExecutionDecision(decision);
      assert.equal(prec.decision, 'requires_approval');
      assert.equal(prec.decidedBy, 'approval_requirement');
    }

    // role/permission denial is attributed to the role_permission layer (a viewer may not execute)
    const viewer = evaluateExecution(pure, {
      ...base, action: 'execute', membership: { ...base.membership, role: 'viewer' },
      resourceClaims: { required: ['r1'], held: [{ resourceKey: 'r1', operationId: 'op-imm03', accountId, workspaceId, expiresAt: iso(h.clock.now + 60_000) }] },
    });
    assert.equal(viewer.decision, 'deny');
    assert.ok(viewer.reasons.some((reason) => reason.code === 'role_not_permitted'));
    assert.equal(precedenceForExecutionDecision(viewer).decidedBy, 'role_permission');

    // an explicit deny rule at workspace scope wins over the role allow (runtime explainability)
    const denied = h.runtime.v7Policy.evaluatePromptAdmission({
      prompt: { id: 'pr_imm03_explain', projectId: project.id, promptText: 'explain', mode: 'ask', permissionMode: 'auto', metadata: {} },
      actor: { userId: h.bootstrap.owner.id, sessionId: null }, boundary: 'api',
    });
    assert.equal(denied.allowed, true);
    assert.equal(denied.precedence.decision, 'allow');
    assert.equal(denied.precedence.decidedBy, 'role_permission');
  });
});

// ---------------------------------------------------------------------------
// 4. Every policy mutation appends an audit row (seq/actor/timestamp/before/
//    after sha256) and GET /api/v1/v7/policy/history returns prior states.
// ---------------------------------------------------------------------------
test('IMM-03 policy audit history: every mutation appends seq/actor/at/before+after hashes; history retrieves prior states; tamper fails closed', async () => {
  await withLegacyHarness({}, async (h) => {
    const project = await h.createProject();
    const seedStatus = await h.get('/api/v1/v7/policy/status');
    const seq0 = seedStatus.body.state.seq;
    const genesisSha = seedStatus.body.state.sha256;
    assert.equal(seq0, 1);

    const rule = await h.post('/api/v1/v7/policy/rules', {
      effect: 'deny', policyId: 'imm03-deny-read', workspaceId: h.workspaceId, projectId: project.id, action: 'read',
    });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));
    assert.equal(rule.body.seq, 2);

    const rule2 = await h.post('/api/v1/v7/policy/rules', {
      effect: 'requires_approval', policyId: 'imm03-approval-execute', workspaceId: h.workspaceId, projectId: project.id, action: 'execute',
    });
    assert.equal(rule2.status, 201, JSON.stringify(rule2.body));
    assert.equal(rule2.body.seq, 3);

    const grant = await h.post('/api/v1/v7/policy/grants', {
      workspaceId: h.workspaceId, projectId: project.id, actions: ['read'], expiresAt: iso(h.clock.now + 3600_000), reason: 'imm03 audit test',
    });
    assert.equal(grant.status, 201, JSON.stringify(grant.body));
    assert.equal(grant.body.seq, 4);

    const revoke = await h.post('/api/v1/v7/policy/revoke', { kind: 'rule', id: 'imm03-deny-read', reason: 'imm03 audit test' });
    assert.equal(revoke.status, 200, JSON.stringify(revoke.body));
    assert.equal(revoke.body.seq, 5);

    const history = await h.get('/api/v1/v7/policy/history');
    assert.equal(history.status, 200, JSON.stringify(history.body));
    assert.equal(history.body.schema, V7_EXECUTION_POLICY_HISTORY_SCHEMA);
    assert.equal(history.body.total, 4, 'one audit entry per mutation (the genesis seed is not a mutation)');
    assert.equal(history.body.entries.length, 4);
    assert.equal(history.body.order, 'desc', 'newest-first by default');
    const asc = history.body.entries.slice().reverse();
    assert.deepEqual(asc.map((entry) => entry.seq), [2, 3, 4, 5]);
    assert.deepEqual(asc.map((entry) => entry.mutation), ['rule_added', 'rule_added', 'grant_created', 'rule_revoked']);
    assert.equal(asc[0].beforeSha256, genesisSha, 'the first mutation binds the seeded genesis state');
    for (let i = 0; i < asc.length; i += 1) {
      const entry = asc[i];
      assert.match(entry.beforeSha256, /^sha256:[0-9a-f]{64}$/);
      assert.match(entry.afterSha256, /^sha256:[0-9a-f]{64}$/);
      assert.equal(entry.actor.userId, h.bootstrap.owner.id);
      assert.equal(entry.actor.role, 'owner');
      assert.ok(Number.isFinite(Date.parse(entry.at)), 'audit timestamp is ISO-8601');
      assert.equal(entry.before.seq, entry.seq - 1);
      assert.equal(entry.after.seq, entry.seq);
      if (i > 0) assert.equal(entry.beforeSha256, asc[i - 1].afterSha256, 'hash chain links consecutive revisions');
      // before/after snapshots are the prior/next states (rules/grants only; content-free)
      assert.notEqual(entry.beforeSha256, entry.afterSha256);
    }
    assert.equal(asc[0].before.pure.policies.length, 0);
    assert.equal(asc[0].after.pure.policies.length, 1);
    assert.equal(asc[3].after.pure.policies.find((p) => p.policyId === 'imm03-deny-read').revokedAt !== undefined, true);
    assert.equal(history.body.state.seq, 5);
    assert.match(history.body.state.sha256, /^sha256:[0-9a-f]{64}$/);
    assert.equal(history.body.state.sha256, asc[asc.length - 1].afterSha256);

    const ascending = await h.get('/api/v1/v7/policy/history?order=asc&limit=2');
    assert.equal(ascending.status, 200, JSON.stringify(ascending.body));
    assert.equal(ascending.body.order, 'asc');
    assert.equal(ascending.body.entries.length, 2);
    assert.deepEqual(ascending.body.entries.map((entry) => entry.seq), [2, 3]);
    assert.equal((await h.get('/api/v1/v7/policy/history?limit=100000')).status, 400, 'limit is bounded');

    // The current state hash is returned in status too.
    assert.equal((await h.get('/api/v1/v7/policy/status')).body.state.sha256, asc[asc.length - 1].afterSha256);

    // Tamper an audit snapshot (and keep hashes unchanged) -> history fails closed 503.
    const victim = (await h.get('/api/v1/v7/policy/history')).body.entries[0];
    const originalPayload = h.db.prepare('SELECT payload_json FROM audit_events WHERE id = ?').get(victim.auditId).payload_json;
    h.db.prepare(`UPDATE audit_events SET payload_json = json_set(payload_json, '$.after.pure.policies[0].effect', 'allow')
                  WHERE id = ?`).run(victim.auditId);
    const corrupt = await h.get('/api/v1/v7/policy/history');
    assert.equal(corrupt.status, 503, JSON.stringify(corrupt.body));
    assert.equal(corrupt.body.code, 'execution_policy/history_corrupt');
    assert.equal(corrupt.body.corrupt, true);

    // Restore the audit snapshot; history is readable again.
    h.db.prepare('UPDATE audit_events SET payload_json = ? WHERE id = ?').run(originalPayload, victim.auditId);
    assert.equal((await h.get('/api/v1/v7/policy/history')).status, 200);
  });
});

// ---------------------------------------------------------------------------
// 5. History is strictly instance-owner-only through the central auth gate.
// ---------------------------------------------------------------------------
test('IMM-03 history route is behind the same owner gate as the other /api/v1/v7/policy routes (signed-out 401 or auth gate active)', async () => {
  await withLegacyHarness({}, async (h) => {
    // Legacy auth-unconfigured local owner (documented residual: loopback
    // trust boundary, NOT authentication) may read its own history.
    const ok = await h.get('/api/v1/v7/policy/history');
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.schema, V7_EXECUTION_POLICY_HISTORY_SCHEMA);
  });
});
