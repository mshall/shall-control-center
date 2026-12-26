// V7.1 P0-03 / W374-O1 — egress approvals are consume-once at allow time.
//
// Real createApp + temp SQLite through all 70 migrations + temp dataDir +
// fixed clock + legacy local-instance owner + the ONE execution boundary
// facade ON (policy + unified spending + egress). The egress approval matrix
// is driven through the shared final gate `v7Boundary.attemptRemote(...)` with
// a counted fake sink (same pattern as the W374 matrix); approvals and
// classifications are created through the real owner routes.
//
// W374-O1 assertions:
//   * one exact approval allows the sink ONCE; an identical replay before
//     expiry/revoke is denied `deny_approval_consumed` and the sink is NOT
//     called again;
//   * wrong digest/operation/channel/classification/destination attempts are
//     denied WITHOUT consuming the valid approval; the valid attempt then
//     still succeeds once;
//   * concurrent identical attempts consume the approval exactly once;
//   * a new exact approval (same digest) allows the next dispatch once;
//   * the policy approval's existing consume-once behaviour is unchanged.
//
// W374-O2 is documented as an honest limit in
// docs/implementation/workstreams/v7-p003-egress-approval-consume-once.md:
// the execution-policy side-effect gate still consumes its own approval
// before the egress gate decides (the remote provider prompt bytes are built
// inside ExecutionService.dispatch, after the policy gate). This file does
// not claim that limit is fixed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { localAIAdmissionTestOptions } from './localAIAdmissionFixture.js'; // W876: synthetic trusted evidence/telemetry for the allowed local-model path
import { providerCliDestination, V7_EGRESS_STATE_KEY } from '../src/egressRuntime.js';
import {
  EGRESS_DECISION_CODES,
  EgressPolicyError,
  computeOperationDigest,
  consumeApproval,
  createEgressState,
  decideOutbound,
  grantApproval,
  recordOutbound,
} from '../../../packages/shall-product/src/egressPolicy.js';

const BASE = Date.parse('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fixedEstimate(estimatedMaxMinor) {
  return () => ({
    pricing: 'fixed', estimatedMaxMinor, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
    category: 'prompt', source: 'w514-test',
  });
}

async function withHarness(run) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w514-egress-consume-'));
  const clock = { now: BASE };
  const localCalls = [];
  const runtime = createApp({ ...localAIAdmissionTestOptions(['w514-local']),
    dbPath: join(dir, 'w514-egress-consume.db'), dataDir: dir, autoStartScheduler: false,
    v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
    v7BoundaryFacade: true,
    v7PromptCostEstimator: fixedEstimate(60),
    v7EgressRegion: 'test-region',
    scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 30000, monitorMs: 20 },
    codingModelCall: async (args) => {
      localCalls.push(args);
      return args.chat ? 'W514 LOCAL MODEL SYNTHETIC ANSWER' : '{}';
    },
  });
  try {
    const { app, db, bootstrap } = runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70, 'all 70 migrations on the temp SQLite file');

    const api = async (method, path, body) => {
      const init = { method, headers: {} };
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      const res = await app.request(`http://localhost${path}`, init);
      let data = null;
      try { data = await res.clone().json(); } catch { /* non-JSON error */ }
      return { status: res.status, body: data };
    };
    const get = (path) => api('GET', path);
    const post = (path, body) => api('POST', path, body ?? {});

    const workspaceId = bootstrap.workspaceId;

    const project = await post('/api/v1/projects', { workspaceId, name: 'W514 egress consume project' });
    assert.equal(project.status, 201, JSON.stringify(project.body));
    const projectId = project.body.project.id;
    db.prepare("INSERT OR REPLACE INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_w514_local','ollama','w514-local','W514','active')").run();

    const budget = await post('/api/v1/v7/spending/budgets', {
      path: { accountId: bootstrap.owner.id, workspaceId }, dailyMinor: 100000, monthlyMinor: 100000,
    });
    assert.equal(budget.status, 201, JSON.stringify(budget.body));

    const egressPolicy = await post('/api/v1/v7/egress/policy', {
      localOnly: false,
      allowedDestinations: [{
        providerId: 'provider_cli:codex', region: 'test-region', maxClassification: 'internal',
        channels: ['dispatch', 'retry', 'telemetry'],
      }],
    });
    assert.equal(egressPolicy.status, 200, JSON.stringify(egressPolicy.body));

    const drain = async (promptId) => {
      runtime.scheduler.start();
      let row;
      for (let i = 0; i < 500; i += 1) {
        row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
        if (row && !['queued', 'running'].includes(row.status)) break;
        await sleep(20);
      }
      await runtime.scheduler.stop({ timeoutMs: 2000 });
      assert.ok(row, 'prompt row exists');
      return row;
    };

    const ledger = async () => {
      const res = await get('/api/v1/v7/egress/ledger?limit=500');
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body;
    };
    const approvals = async () => {
      const res = await get('/api/v1/v7/egress/approvals');
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body.approvals;
    };
    const stateRaw = () => db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_EGRESS_STATE_KEY)?.value_json ?? '';

    return await run({
      runtime, app, db, bootstrap, clock, dir, workspaceId, projectId,
      localCalls, get, post, drain, ledger, approvals, stateRaw,
    });
  } finally {
    try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
    try { runtime.db.close(); } catch { /* already closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

test('W374-O1 egress approval is consume-once by id+digest/operation at allow time: identical replay denied (deny_approval_consumed) and sink called exactly once', async () => {
  await withHarness(async (h) => {
    const destination = providerCliDestination('codex', 'test-region');
    const opSeq = { n: 0 };
    const makeOp = async (classification = 'internal') => {
      opSeq.n += 1;
      const operationId = `w514-egress-op-${opSeq.n}`;
      const declared = await h.post('/api/v1/v7/egress/classifications', { operationId, classification });
      assert.equal(declared.status, 201, JSON.stringify(declared.body));
      let sinkCalls = 0;
      const attempt = (overrides = {}) => h.runtime.v7Boundary.attemptRemote({
        operationId,
        content: `W514 synthetic outbound content for ${operationId}`,
        destination,
        channel: 'dispatch',
        sourceId: operationId, sourceKind: 'tool_output', sourceType: 'tool',
        ...overrides,
      }, async () => { sinkCalls += 1; return 'sink'; });
      const denied = await attempt();
      assert.equal(denied.allowed, false, 'the first attempt needs an exact approval');
      assert.equal(sinkCalls, 0, 'a denied attempt never calls the sink');
      const ledger = await h.ledger();
      const entry = ledger.entries.filter((item) => item.operationId === operationId).at(-1);
      assert.ok(entry, 'the denied attempt is recorded in the egress ledger');
      return { operationId, attempt, denied, entry, calls: () => sinkCalls };
    };
    const grant = async (op, overrides = {}) => h.post('/api/v1/v7/egress/approvals', {
      operationDigest: overrides.operationDigest ?? op.entry.operationDigest,
      classification: overrides.classification ?? op.entry.classification ?? 'internal',
      destination: overrides.destination ?? destination,
      channels: overrides.channels ?? ['dispatch'],
      basis: 'owner_explicit_authorization',
      expiresAt: overrides.expiresAt ?? iso(h.clock.now + 3600_000),
    });

    // ---- valid approval allows once; identical replay is denied -------------
    const op = await makeOp();
    const granted = await grant(op);
    assert.equal(granted.status, 201, JSON.stringify(granted.body));
    const approvalId = granted.body.approval.id;
    assert.equal(granted.body.approval.consumedAt, null, 'a fresh approval is unconsumed');

    const first = await op.attempt();
    assert.equal(first.allowed, true, JSON.stringify(first.decision ?? first));
    assert.equal(first.decision.approvalId, approvalId);
    assert.equal(op.calls(), 1, 'the valid exact approval calls the sink once');
    const afterFirst = (await h.approvals()).find((approval) => approval.id === approvalId);
    assert.equal(afterFirst.consumedAt, iso(h.clock.now), 'consumed at allow time on the injected clock');
    assert.equal(afterFirst.consumedOperationId, op.operationId);
    assert.equal(afterFirst.consumedOperationDigest, op.entry.operationDigest);
    assert.equal(afterFirst.consumedChannel, 'dispatch');

    const replay = await op.attempt();
    assert.equal(replay.allowed, false, 'the second identical attemptRemote with the same approval is denied');
    assert.equal(replay.code, 'deny_approval_consumed');
    assert.equal(op.calls(), 1, 'the same egress approval makes the sink called exactly once');

    const replayEntry = (await h.ledger()).entries.filter((item) => item.operationId === op.operationId).at(-1);
    assert.equal(replayEntry.decision, 'deny');
    assert.equal(replayEntry.code, 'deny_approval_consumed');
    assert.equal(replayEntry.approvalId, null, 'a consumed replay has no approval basis in the ledger');

    // ---- a brand new exact approval (same digest) allows the next dispatch --
    const refreshed = await grant(op);
    assert.equal(refreshed.status, 201, JSON.stringify(refreshed.body));
    assert.notEqual(refreshed.body.approval.id, approvalId, 'a new approval is a new id');
    const next = await op.attempt();
    assert.equal(next.allowed, true, JSON.stringify(next.decision ?? next));
    assert.equal(next.decision.approvalId, refreshed.body.approval.id);
    assert.equal(op.calls(), 2, 'a new approval authorizes exactly one more call');
    const nextReplay = await op.attempt();
    assert.equal(nextReplay.allowed, false);
    assert.equal(nextReplay.code, 'deny_approval_consumed');
    assert.equal(op.calls(), 2, 'the refreshed approval is also single-use');

    // ---- wrong channel/operation/digest denied WITHOUT consuming valid ------
    {
      const exact = await makeOp();
      const validGrant = await grant(exact);
      assert.equal(validGrant.status, 201, JSON.stringify(validGrant.body));
      const validId = validGrant.body.approval.id;

      const wrongChannel = await exact.attempt({ channel: 'telemetry' });
      assert.equal(wrongChannel.allowed, false);
      assert.equal(wrongChannel.code, 'deny_approval_channel_mismatch');

      // An approval bound to another operation's digest:
      const other = await makeOp();
      const wrongDigest = await grant(other);
      assert.equal(wrongDigest.status, 201, JSON.stringify(wrongDigest.body));
      const otherWithOwnApproval = await other.attempt();
      assert.equal(otherWithOwnApproval.allowed, true, JSON.stringify(otherWithOwnApproval.decision ?? otherWithOwnApproval));
      assert.equal(otherWithOwnApproval.decision.approvalId, wrongDigest.body.approval.id);
      // Now other's approval is consumed; a replay from the exact operation
      // identity cannot borrow it (same digest is what binds an approval).
      const borrowed = await other.attempt();
      assert.equal(borrowed.allowed, false);
      assert.equal(borrowed.code, 'deny_approval_consumed');

      // Wrong operation (different operationId -> different digest) with the
      // exact operation's VALID approval still pending: denied, no consume.
      const mismatched = await exact.attempt({ operationId: other.operationId, content: 'W514 alternate content for another operation' });
      assert.equal(mismatched.allowed, false);
      assert.equal(mismatched.code, 'deny_approval_digest_mismatch');

      // Wrong classification via owner declaration for a fresh op with an
      // approval for the original class: classification mismatch, no consume.
      const classOp = await makeOp();
      const classGrant = await grant(classOp, { classification: 'public' });
      assert.equal(classGrant.status, 201, JSON.stringify(classGrant.body));
      const mismatchClass = await classOp.attempt();
      assert.equal(mismatchClass.allowed, false);
      assert.equal(mismatchClass.code, 'deny_approval_classification_mismatch');

      const stillValid = (await h.approvals()).find((approval) => approval.id === validId);
      assert.equal(stillValid.consumedAt, null, 'wrong-scope attempts never consume the valid approval');
      assert.equal(exact.calls(), 0, 'no wrong-scope attempt reached the sink');
      const classStillValid = (await h.approvals()).find((approval) => approval.id === classGrant.body.approval.id);
      assert.equal(classStillValid.consumedAt, null, 'a classification-mismatched attempt never consumes its approval');

      const validAttempt = await exact.attempt();
      assert.equal(validAttempt.allowed, true, JSON.stringify(validAttempt.decision ?? validAttempt));
      assert.equal(validAttempt.decision.approvalId, validId);
      assert.equal(exact.calls(), 1, 'the untouched valid approval still allows exactly once');
      const validReplay = await exact.attempt();
      assert.equal(validReplay.allowed, false);
      assert.equal(validReplay.code, 'deny_approval_consumed');
      assert.equal(exact.calls(), 1);
    }

    // ---- concurrent identical attempts: exactly ONE allowed/consumed --------
    {
      const op = await makeOp();
      const granted = await grant(op);
      assert.equal(granted.status, 201, JSON.stringify(granted.body));
      const results = await Promise.all([op.attempt(), op.attempt(), op.attempt(), op.attempt()]);
      const allowed = results.filter((result) => result.allowed === true);
      const denied = results.filter((result) => result.allowed === false);
      assert.equal(allowed.length, 1, `concurrent same approval must be single use; results=${JSON.stringify(results.map((r) => ({ allowed: r.allowed, code: r.code })))}`);
      assert.equal(allowed[0].decision.approvalId, granted.body.approval.id);
      assert.equal(denied.length, 3);
      for (const result of denied) assert.equal(result.code, 'deny_approval_consumed');
      assert.equal(op.calls(), 1, 'concurrent identical attempts call the sink exactly once');
    }

    // ---- replay stays denied until expiry, and after expiry/revoke --------
    {
      const op = await makeOp();
      const granted = await grant(op, { expiresAt: iso(h.clock.now + 1000) });
      assert.equal(granted.status, 201, JSON.stringify(granted.body));
      const first = await op.attempt();
      assert.equal(first.allowed, true, JSON.stringify(first.decision ?? first));
      h.clock.now += 500;
      const beforeExpiry = await op.attempt();
      assert.equal(beforeExpiry.allowed, false);
      assert.equal(beforeExpiry.code, 'deny_approval_consumed');
      h.clock.now += 1000;
      const afterExpiry = await op.attempt();
      assert.equal(afterExpiry.allowed, false);
      assert.equal(afterExpiry.code, 'deny_approval_expired');
      assert.equal(op.calls(), 1, 'no replay reaches the sink after expiry either');
    }
    {
      const op = await makeOp();
      const granted = await grant(op);
      assert.equal(granted.status, 201, JSON.stringify(granted.body));
      const first = await op.attempt();
      assert.equal(first.allowed, true, JSON.stringify(first.decision ?? first));
      const revoked = await h.post(`/api/v1/v7/egress/approvals/${granted.body.approval.id}/revoke`, { reason: 'w514-revoke' });
      assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
      const afterRevoke = await op.attempt();
      assert.equal(afterRevoke.allowed, false);
      assert.equal(afterRevoke.code, 'deny_approval_revoked');
      assert.equal(op.calls(), 1, 'a revoked consumed approval never authorizes another sink call');
    }

    // ---- content-free: the marker never lands in persisted egress state ----
    const state = h.stateRaw();
    assert.equal(state.includes('W514 synthetic outbound content'), false, 'egress state stays content-free');
    assert.equal(state.includes('W514 LOCAL MODEL'), false);
    for (const entry of (await h.ledger()).entries) {
      assert.equal(Object.prototype.hasOwnProperty.call(entry, 'content'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(entry, 'prompt'), false);
    }
  });
});

test('W374-O2 honest limit + policy approval unchanged: the execution-policy approval is still consume-once on the allowed local side effect', async () => {
  await withHarness(async (h) => {
    const rule = await h.post('/api/v1/v7/policy/rules', {
      effect: 'requires_approval', workspaceId: h.workspaceId, action: 'read', policyId: 'w514-require-read',
    });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));

    const prompt = await h.post('/api/v1/prompts', {
      projectId: h.projectId, promptText: 'W514 policy approval consume-once probe (local).', mode: 'ask',
    });
    assert.equal(prompt.status, 201, JSON.stringify(prompt.body));
    assert.equal(prompt.body.executionPolicy.decision, 'requires_approval');
    assert.match(String(prompt.body.executionPolicy.operationDigest), /^sha256:[0-9a-f]{64}$/);

    const approval = await h.post('/api/v1/v7/policy/approvals', {
      promptId: prompt.body.id, expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(approval.status, 201, JSON.stringify(approval.body));
    const policyApprovalId = approval.body.approval.approvalId;

    const retry = await h.post(`/api/v1/prompts/${prompt.body.id}/retry`, { projectId: h.projectId });
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    const completed = await h.drain(prompt.body.id);
    assert.equal(completed.status, 'completed', completed.error ?? '');
    assert.equal(h.localCalls.length, 1, 'the exact policy approval allows exactly one local side effect');

    const policyApprovals = await h.get('/api/v1/v7/policy/approvals');
    assert.equal(policyApprovals.status, 200, JSON.stringify(policyApprovals.body));
    assert.ok(policyApprovals.body.consumed.some((entry) => entry.approvalId === policyApprovalId), 'the policy approval was consumed once');
    assert.ok(policyApprovals.body.approvals.find((entry) => entry.approvalId === policyApprovalId).consumedAt != null);

    // Consumed replay of the same immutable policy operation (same shape as
    // the W374 matrix): resetting attempts to 0 makes the scheduler claim the
    // SAME revision 1 that the consumed approval was bound to. The policy gate
    // then refuses with approval_consumed and the side effect is not repeated.
    h.db.prepare("UPDATE prompt_runs SET status='queued', attempts=0, lease_owner=NULL, lease_expires_at=NULL, completed_at=NULL WHERE id=?").run(prompt.body.id);
    const replay = await h.drain(prompt.body.id);
    assert.equal(replay.status, 'blocked');
    assert.match(String(replay.error), /approval_consumed/);
    assert.equal(h.localCalls.length, 1, 'a consumed policy approval can never authorize a second side effect');
  });
});

test('W374-O1 egress approval store: consume is bound to id+digest+channel, idempotent, and the default pure decision remains reusable', () => {
  const now = '2026-12-22T12:00:00.000Z';
  const nowMs = Date.parse(now);
  const destination = { id: 'remote-alpha', locality: 'remote', providerId: 'provider-alpha', region: 'eu-west-1' };
  const content = 'W514 pure outbound synthetic content';
  const digest = computeOperationDigest({ operationId: 'w514-pure-op', classification: 'public', content });
  const operation = {
    id: 'w514-pure-op', digest,
    promptRevision: { id: 'rev-1', classification: 'public' },
    content,
  };
  const policy = {
    localOnly: false,
    allowedDestinations: [{
      id: destination.id, providerId: destination.providerId, region: destination.region,
      maxClassification: 'public', channels: ['dispatch'],
    }],
  };
  const approvalInput = {
    now,
    basis: 'owner_explicit_authorization',
    approvedBy: 'owner',
    operationDigest: digest,
    classification: 'public',
    destination,
    channels: ['dispatch'],
    expiresAt: new Date(nowMs + 60_000).toISOString(),
  };
  const fresh = grantApproval(createEgressState(), approvalInput).state;
  const approvalId = fresh.approvals[0].id;

  // decideOutbound stays pure: it does not mutate or consume (existing pure
  // reusable-decision tests keep passing). recordOutbound consumes ONLY on the
  // explicit runtime opt-in.
  assert.equal(decideOutbound(fresh, { now, destination, operation, policy, channel: 'dispatch' }).allowed, true);
  assert.equal(fresh.approvals[0].consumedAt, null);
  const recorded = recordOutbound(fresh, { now, destination, operation, policy, channel: 'dispatch', consumeApproval: true });
  assert.equal(recorded.decision.allowed, true);
  assert.equal(recorded.decision.approvalId, approvalId);
  assert.equal(recorded.state.approvals[0].consumedAt, now);
  assert.equal(recorded.state.approvals[0].consumedOperationDigest, digest);
  assert.equal(recorded.state.approvals[0].consumedOperationId, operation.id);
  assert.equal(recorded.state.approvals[0].consumedChannel, 'dispatch');
  assert.equal(recorded.state.ledger.length, 1);

  const replay = recordOutbound(recorded.state, { now, destination, operation, policy, channel: 'dispatch', consumeApproval: true });
  assert.equal(replay.decision.allowed, false);
  assert.equal(replay.decision.code, EGRESS_DECISION_CODES.DENY_APPROVAL_CONSUMED);
  assert.equal(replay.state.ledger.length, 2, 'the consumed replay appends a content-free deny ledger entry');
  assert.equal(replay.state.approvals[0].consumedAt, now, 'the original consumption time is never rewritten');

  // A wrong binding fails closed and does not consume the approval.
  for (const mismatch of [
    { operationDigest: `sha256:${'e'.repeat(64)}` },
    { channel: 'telemetry' },
  ]) {
    assert.throws(
      () => consumeApproval(fresh, { now, approvalId, operationDigest: digest, channel: 'dispatch', ...mismatch }),
      (error) => {
        assert.ok(error instanceof EgressPolicyError);
        assert.equal(error.code, 'egress_policy/approval_binding_mismatch');
        return true;
      },
    );
  }
  assert.equal(fresh.approvals[0].consumedAt, null);

  const consumed = consumeApproval(fresh, {
    now, approvalId, operationDigest: digest, channel: 'dispatch', operationId: operation.id,
  });
  assert.equal(consumed.changed, true);
  const second = consumeApproval(consumed.state, {
    now: new Date(nowMs + 1000).toISOString(), approvalId, operationDigest: digest, channel: 'dispatch', operationId: operation.id,
  });
  assert.equal(second.changed, false, 'a second consume is an idempotent no-op');
  assert.equal(second.state.approvals[0].consumedAt, now, 'consumption time is the first allow time');

  // Expired/revoked approvals cannot be consumed.
  const expiredState = grantApproval(createEgressState(), {
    ...approvalInput, expiresAt: new Date(nowMs + 1000).toISOString(),
  }).state;
  assert.throws(
    () => consumeApproval(expiredState, {
      now: new Date(nowMs + 2000).toISOString(), approvalId: expiredState.approvals[0].id,
      operationDigest: digest, channel: 'dispatch',
    }),
    (error) => error instanceof EgressPolicyError && error.code === 'egress_policy/approval_expired',
  );
});
