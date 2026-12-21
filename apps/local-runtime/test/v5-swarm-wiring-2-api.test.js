// V5 Wave-2 swarm API wiring — HTTP tests for the routes added to app.js:
// reality receipts, autopilot execute/executions/steps, mission execution
// ledger, memory export/import/retrieve and product-intelligence snapshots /
// diff / price history / change summary / backlog linkage.
// Success, validation 400, missing/other-project 404, server-side actor
// binding, dry-run / audit and event-precedence behaviour are asserted against
// an in-memory store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function setup() { return createApp({ dbPath: ':memory:', autoStartScheduler: false }); }
async function req(app, path, { method = 'GET', body, headers = {} } = {}) {
  const res = await app.request(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json', ...headers } : headers,
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data, headers: res.headers, text };
}
const newProject = async (app, name) => {
  // V6.2: project creation requires an explicit workspaceId (fixture reads the
  // owner's listed workspaces and passes the first active id).
  const listed = await req(app, '/api/v1/workspaces');
  const workspaceId = listed.body.workspaces[0].id;
  const created = await req(app, '/api/v1/projects', { method: 'POST', body: { name, workspaceId } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body.project;
};

// ---------------------------------------------------------------------------
// Reality receipts
// ---------------------------------------------------------------------------
const evidence = (dimension, evidenceType, reference) => ({
  dimension, evidenceType, reference, summary: 'Synthetic evidence',
  sourceRevision: 'rev-1', environment: 'synthetic-test', observedAt: new Date().toISOString(),
  freshnessTtlSeconds: 86400, confidence: 0.9,
});

test('V5 wave-2 wiring: reality receipts HTTP ingest, dedupe, filters, staleness, incident and scope', async () => {
  const runtime = setup(); const { app, db } = runtime;
  try {
    const project = await newProject(app, 'Receipts project');
    const other = await newProject(app, 'Receipts other');
    const created = await req(app, '/api/v1/reality/capabilities', { method: 'POST', body: {
      projectId: project.id, featureKey: 'receipt-http', name: 'Receipt HTTP', currentRevision: 'rev-1', environment: 'synthetic-test',
    } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const capId = created.body.id;
    for (const [dimension, evidenceType, reference] of [
      ['requirements', 'source_reference', 'requirements.md'],
      ['implementation', 'commit', 'abc1234'],
      ['integration', 'api_verification', 'api.json'],
    ]) {
      const added = await req(app, `/api/v1/reality/capabilities/${capId}/evidence`, { method: 'POST', body: evidence(dimension, evidenceType, reference) });
      assert.equal(added.status, 201, JSON.stringify(added.body));
    }
    assert.equal((await req(app, `/api/v1/reality/capabilities/${capId}`)).body.state, 'connected');

    const observedAt = new Date().toISOString();
    const receipt = {
      kind: 'test', command: 'node --test apps/local-runtime/test/v5-swarm-wiring-2-api.test.js', exitCode: 0,
      outputDigest: 'A'.repeat(64), outputExcerpt: '4 tests, 4 pass', observedAt, sourceRevision: 'rev-1', environment: 'synthetic-test',
      freshnessTtlSeconds: 86400, confidence: 0.9,
      provenance: { source: 'owner-terminal', recordedBy: 'owner@shall.local', note: 'synthetic local run' },
    };
    const path = `/api/v1/reality/capabilities/${capId}/receipts`;

    // Explicit project / validation failures write nothing.
    assert.equal((await req(app, `/api/v1/reality/capabilities/missing/receipts`, { method: 'POST', body: receipt })).status, 404);
    assert.equal((await req(app, path, { method: 'POST', body: { ...receipt, projectId: other.id } })).status, 404);
    assert.equal((await req(app, `${path}?projectId=${other.id}`, { method: 'POST', body: receipt })).status, 404);
    assert.equal((await req(app, `${path}?projectId=${other.id}`, { method: 'POST', body: { ...receipt, projectId: project.id } })).status, 400);
    const { exitCode: _omitted, ...noExitCode } = receipt;
    assert.equal((await req(app, path, { method: 'POST', body: noExitCode })).status, 400);
    assert.equal((await req(app, path, { method: 'POST', body: { ...receipt, outputDigest: 'not-a-digest' } })).status, 400);
    assert.equal((await req(app, path, { method: 'POST', body: { ...receipt, provenance: undefined } })).status, 400);
    assert.equal((await req(app, path, { method: 'POST', body: { ...receipt, shell: true } })).status, 400);
    assert.equal((await req(app, path, { method: 'POST', body: null })).status, 400);
    assert.equal((await req(app, path, { method: 'POST', body: [receipt] })).status, 400);
    assert.equal((await req(app, `/api/v1/reality/capabilities/${capId}/receipts`)).body.receipts.length, 0);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM reality_receipts').get().c, 0);

    // New receipt: projectId is stripped before the service whitelist runs.
    const first = await req(app, path, { method: 'POST', body: { ...receipt, projectId: project.id } });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.deduped, false);
    assert.equal(first.body.receipt.status, 'passed');
    assert.equal(first.body.receipt.countsAsEvidence, true);
    assert.ok(first.body.receipt.evidenceId);
    assert.equal(first.body.receipt.outputDigest, `sha256:${'a'.repeat(64)}`);
    assert.equal(first.body.capability.state, 'test_passing');
    const receiptId = first.body.receipt.id;

    // Identical replay dedupes (200); a changed payload for the same identity conflicts (400).
    const replay = await req(app, path, { method: 'POST', body: { ...receipt, projectId: project.id } });
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.deduped, true);
    assert.equal(replay.body.receipt.id, receiptId);
    assert.equal(replay.body.capability.evidence.length, 4);
    assert.equal((await req(app, path, { method: 'POST', body: { ...receipt, outputExcerpt: 'changed excerpt' } })).status, 400);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM reality_receipts').get().c, 1);

    // List / get with explicit project and filters.
    const list = await req(app, `${path}?projectId=${project.id}`);
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.equal(list.body.capabilityId, capId);
    assert.equal(list.body.receipts.length, 1);
    assert.equal((await req(app, `${path}?projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, `${path}?projectId=`)).status, 404);
    assert.equal((await req(app, `${path}?status=passed`)).body.receipts.length, 1);
    assert.equal((await req(app, `${path}?status=failed`)).body.receipts.length, 0);
    assert.equal((await req(app, `${path}?status=other`)).status, 400);
    assert.equal((await req(app, `${path}?incidentLinked=1`)).body.receipts.length, 0);
    assert.equal((await req(app, `${path}?incidentLinked=yes`)).status, 400);
    assert.equal((await req(app, `/api/v1/reality/receipts/${receiptId}`)).status, 200);
    assert.equal((await req(app, `/api/v1/reality/receipts/${receiptId}?projectId=${project.id}`)).status, 200);
    assert.equal((await req(app, `/api/v1/reality/receipts/${receiptId}?projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, '/api/v1/reality/receipts/nope')).status, 404);

    // Revision change makes the receipt stale; failed receipts never count as evidence.
    assert.equal((await req(app, `/api/v1/reality/capabilities/${capId}/revision`, { method: 'POST', body: { revision: 'rev-2' } })).status, 200);
    assert.equal((await req(app, `/api/v1/reality/capabilities/${capId}`)).body.state, 'proposed');
    const stale = await req(app, `/api/v1/reality/receipts/${receiptId}`);
    assert.equal(stale.body.stale, true);
    assert.ok(stale.body.staleReasons.includes('source_revision_changed'));

    const failedObservedAt = new Date(Date.parse(observedAt) + 1000).toISOString();
    const failedBody = { ...receipt, observedAt: failedObservedAt, exitCode: 1, outputDigest: 'B'.repeat(64), outputExcerpt: '1 test failed', sourceRevision: 'rev-2' };
    const failed = await req(app, path, { method: 'POST', body: failedBody });
    assert.equal(failed.status, 201, JSON.stringify(failed.body));
    assert.equal(failed.body.receipt.status, 'failed');
    assert.equal(failed.body.receipt.countsAsEvidence, false);
    assert.equal(failed.body.receipt.evidenceId, null);
    assert.equal(failed.body.capability.state, 'proposed');
    assert.equal(failed.body.capability.evidence.length, 4);

    // An explicit incident on a failed receipt is the only thing that changes capability state.
    const incidentBody = {
      ...failedBody, observedAt: new Date(Date.parse(observedAt) + 2000).toISOString(), outputDigest: 'C'.repeat(64), outputExcerpt: 'browser run crashed',
      kind: 'browser_run', command: 'node scripts/browser-smoke.mjs',
      incident: { state: 'regressed', reason: 'Synthetic regression from a local run' },
    };
    const linked = await req(app, path, { method: 'POST', body: incidentBody });
    assert.equal(linked.status, 201, JSON.stringify(linked.body));
    assert.equal(linked.body.capability.state, 'regressed');
    assert.equal(linked.body.receipt.incident.state, 'regressed');
    assert.equal((await req(app, `${path}?status=failed`)).body.receipts.length, 2);
    assert.equal((await req(app, `${path}?status=passed`)).body.receipts.length, 1);
    const incidentOnly = await req(app, `${path}?incidentLinked=1`);
    assert.equal(incidentOnly.body.receipts.length, 1);
    assert.equal(incidentOnly.body.receipts[0].id, linked.body.receipt.id);
    assert.equal((await req(app, `${path}?incidentLinked=true`)).body.receipts.length, 1);
    assert.equal((await req(app, `${path}?incidentLinked=0`)).body.receipts.length, 3);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM reality_receipts').get().c, 3);
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// Prompt Autopilot execution ledger
// ---------------------------------------------------------------------------
test('V5 wave-2 wiring: autopilot execute binds the owner server-side and lists executions/steps with scope', async () => {
  const runtime = setup(); const { app, db } = runtime;
  try {
    const project = await newProject(app, 'Autopilot execute project');
    const other = await newProject(app, 'Autopilot other');
    const prompt = await req(app, '/api/v1/prompts', { method: 'POST', body: { projectId: project.id, promptText: 'Build autopilot gap list for execute wiring', mode: 'plan', queueOnly: true } });
    const promptId = prompt.body.id;
    assert.ok(promptId, JSON.stringify(prompt.body));
    db.prepare("UPDATE prompt_runs SET status='completed' WHERE id=?").run(promptId);
    db.prepare("INSERT INTO acceptance_criteria (id,prompt_id,project_id,criterion,weight,baseline_weight,status) VALUES ('ac_apx',?,?,'Must be verified',100,100,'pending')").run(promptId, project.id);
    db.prepare("INSERT INTO prompt_requirements (id,prompt_id,project_id,requirement_key,wording,status) VALUES ('rq_apx',?,?,'R1','Must have tests','implemented')").run(promptId, project.id);
    const analyzed = await req(app, '/api/v1/autopilot/analyze', { method: 'POST', body: { projectId: project.id, config: { maxCorrectionCycles: 3 } } });
    assert.equal(analyzed.status, 201, JSON.stringify(analyzed.body));
    const run = analyzed.body;
    assert.ok(run.gaps.length >= 2, JSON.stringify(run));
    const [gapA, gapB] = run.gaps;
    const ownerId = runtime.bootstrap.owner.id;
    const runPath = `/api/v1/autopilot/runs/${run.id}`;

    assert.deepEqual((await req(app, `${runPath}/executions?projectId=${project.id}`)).body.executions, []);
    assert.deepEqual((await req(app, `${runPath}/steps?projectId=${project.id}`)).body.steps, []);

    // Scope and validation errors.
    assert.equal((await req(app, '/api/v1/autopilot/runs/missing/execute', { method: 'POST', body: { authorizedGapIds: [gapA.id] } })).status, 404);
    assert.equal((await req(app, `${runPath}/execute`, { method: 'POST', body: { authorizedGapIds: [gapA.id], projectId: other.id } })).status, 404);
    assert.equal((await req(app, `${runPath}/execute?projectId=${other.id}`, { method: 'POST', body: { authorizedGapIds: [gapA.id] } })).status, 404);
    assert.equal((await req(app, `${runPath}/executions?projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, `${runPath}/executions?projectId=`)).status, 404);
    assert.equal((await req(app, `${runPath}/steps?projectId=not-a-project`)).status, 404);
    assert.equal((await req(app, `${runPath}/execute`, { method: 'POST', body: { authorizedGapIds: [] } })).status, 400);
    assert.equal((await req(app, `${runPath}/execute`, { method: 'POST', body: { authorizedGapIds: ['gap_foreign'] } })).status, 400);
    assert.equal((await req(app, `${runPath}/execute`, { method: 'POST', body: { authorizedGapIds: [gapA.id], maxSpendUsd: 1 } })).status, 400);
    assert.equal((await req(app, `${runPath}/execute`, { method: 'POST', body: { authorizedGapIds: [gapA.id], maxSteps: 11 } })).status, 400);
    assert.equal((await req(app, `${runPath}/execute`, { method: 'POST', body: { authorizedGapIds: [gapA.id], dryRun: 'yes' } })).status, 400);
    assert.equal((await req(app, `${runPath}/execute`, { method: 'POST', body: { authorizedGapIds: [gapA.id], projectId: other.id, authorizedBy: ownerId } })).status, 404);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_runs WHERE id = ?').get(`pr_ap_${gapA.id}`).c, 0);

    // Dry run previews without writing; a spoofed authorizedBy/actor is ignored.
    const dry = await req(app, `${runPath}/execute`, { method: 'POST', body: { authorizedGapIds: [gapA.id], maxSteps: 1, dryRun: true, authorizedBy: 'attacker', actor: 'attacker' } });
    assert.equal(dry.status, 200, JSON.stringify(dry.body));
    assert.equal(dry.body.dryRun, true);
    assert.equal(dry.body.authorizedBy, ownerId);
    assert.equal(dry.body.actor, ownerId);
    assert.notEqual(dry.body.authorizedBy, 'attacker');
    assert.equal(dry.body.counts.previewed, 1);
    assert.equal(dry.body.counts.queued, 0);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_runs WHERE id = ?').get(`pr_ap_${gapA.id}`).c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action='autopilot.execution'").get().c, 0);
    assert.equal((await req(app, `${runPath}/executions`)).body.executions.length, 0);
    assert.equal((await req(app, `${runPath}/steps`)).body.steps.length, 0);

    // Real execution queues exactly one bounded, read-only, $0 plan prompt.
    const applied = await req(app, `${runPath}/execute`, { method: 'POST', body: { authorizedGapIds: [gapA.id], maxSteps: 1, authorizedBy: 'attacker', actor: 'attacker', projectId: project.id } });
    assert.equal(applied.status, 201, JSON.stringify(applied.body));
    assert.equal(applied.body.status, 'completed');
    assert.equal(applied.body.authorizedBy, ownerId);
    assert.equal(applied.body.actor, ownerId);
    assert.equal(applied.body.maxSpendUsd, 0);
    assert.equal(applied.body.counts.queued, 1);
    assert.equal(applied.body.decisions[0].outcome, 'queued');
    assert.equal(applied.body.decisions[0].promptId, `pr_ap_${gapA.id}`);
    const queued = db.prepare('SELECT id,status,mode,project_id,prompt_text,metadata_json,work_item_id FROM prompt_runs WHERE id = ?').get(`pr_ap_${gapA.id}`);
    assert.ok(queued);
    assert.equal(queued.status, 'queued');
    assert.equal(queued.mode, 'plan');
    assert.equal(queued.project_id, project.id);
    assert.equal(queued.work_item_id, null);
    assert.match(queued.prompt_text, /read-only/i);
    assert.equal(JSON.parse(queued.metadata_json).autopilot.authorizedBy, ownerId);
    assert.equal(db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action='autopilot.execution'").get().c, 1);

    // Lists (scoped, filtered, limited).
    const executions = await req(app, `${runPath}/executions?projectId=${project.id}`);
    assert.equal(executions.status, 200);
    assert.equal(executions.body.executions.length, 1);
    assert.equal(executions.body.executions[0].authorizedBy, ownerId);
    assert.equal(executions.body.executions[0].executionId, applied.body.executionId);
    const steps = await req(app, `${runPath}/steps?gapId=${gapA.id}&outcome=queued&projectId=${project.id}`);
    assert.equal(steps.status, 200);
    assert.equal(steps.body.steps.length, 1);
    assert.equal(steps.body.steps[0].promptId, `pr_ap_${gapA.id}`);
    assert.equal(steps.body.steps[0].userId, ownerId);
    assert.equal((await req(app, `${runPath}/steps?outcome=queued`)).body.steps.length, 1);
    assert.equal((await req(app, `${runPath}/steps?outcome=failed`)).body.steps.length, 0);
    assert.equal((await req(app, `${runPath}/steps?outcome=bogus`)).status, 400);
    assert.equal((await req(app, `${runPath}/steps?gapId=missing`)).body.steps.length, 0);
    assert.equal((await req(app, `${runPath}/executions?limit=0`)).status, 400);
    assert.equal((await req(app, `${runPath}/executions?limit=abc`)).status, 400);
    assert.equal((await req(app, `${runPath}/executions?limit=101`)).status, 400);
    assert.equal((await req(app, `${runPath}/steps?limit=501`)).status, 400);
    assert.equal((await req(app, `${runPath}/executions?limit=1`)).body.executions.length, 1);
    assert.equal((await req(app, `${runPath}/steps?limit=1`)).body.steps.length, 1);
    assert.equal((await req(app, `${runPath}/executions?projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, `${runPath}/steps?projectId=${other.id}`)).status, 404);

    // A rerun skips the already-queued gap (idempotent) and can queue the second gap.
    const rerun = await req(app, `${runPath}/execute`, { method: 'POST', body: { authorizedGapIds: [gapA.id, gapB.id] } });
    assert.equal(rerun.status, 201, JSON.stringify(rerun.body));
    const decisionA = rerun.body.decisions.find((entry) => entry.gapId === gapA.id);
    assert.equal(decisionA.outcome, 'skipped');
    assert.equal(decisionA.reasonCode, 'already_queued');
    assert.equal(rerun.body.counts.queued, 1);
    assert.equal(rerun.body.counts.alreadyQueued, 1);
    const autopilotPrompts = db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND json_valid(metadata_json) AND json_extract(metadata_json, '$.autopilot.runId') = ?").get(project.id, run.id).c;
    assert.equal(autopilotPrompts, 2);
    assert.equal((await req(app, `${runPath}/executions`)).body.executions.length, 2);
    assert.equal((await req(app, `${runPath}/steps?outcome=queued`)).body.steps.length, 2);

    // Unknown run for both list routes is a 404 (and the route never leaks other runs).
    assert.equal((await req(app, '/api/v1/autopilot/runs/nope/executions')).status, 404);
    assert.equal((await req(app, '/api/v1/autopilot/runs/nope/steps')).status, 404);
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// Mission execution ledger
// ---------------------------------------------------------------------------
async function readyMission(app, projectId, title, extra = {}) {
  const created = await req(app, '/api/v1/missions', { method: 'POST', body: {
    projectId, title, businessJustification: 'Synthetic wiring mission', workforce: ['worker-a'],
    resourceLimits: { maxSpendUsd: 0 }, ...extra,
  } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  for (const to of ['planning', 'ready', 'active']) {
    const moved = await req(app, `/api/v1/missions/${created.body.id}/transition`, { method: 'POST', body: { to, note: `Advance to ${to} (wiring test)` } });
    assert.equal(moved.status, 200, `${to}: ${JSON.stringify(moved.body)}`);
  }
  return created.body;
}

test('V5 wave-2 wiring: mission execution HTTP owner binding, full step flow, $0 enforcement and stop', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = await newProject(app, 'Mission execution project');
    const other = await newProject(app, 'Mission execution other');
    const mission = await readyMission(app, project.id, 'Mission execution wiring');
    const id = mission.id;
    const base = `/api/v1/missions/${id}/execution`;

    const initial = await req(app, base);
    assert.equal(initial.status, 200, JSON.stringify(initial.body));
    assert.equal(initial.body.state, 'not_authorized');
    assert.equal(initial.body.authorized, false);
    assert.deepEqual(initial.body.steps, []);
    assert.deepEqual(initial.body.spend, { maxSpendUsd: 0, actualSpendUsd: 0 });
    assert.equal((await req(app, `${base}?projectId=${project.id}`)).status, 200);
    assert.equal((await req(app, `${base}?projectId=${other.id}`)).status, 404);
    assert.equal((await req(app, `${base}?projectId=`)).status, 404);
    assert.equal((await req(app, `/api/v1/missions/nope/execution`)).status, 404);

    // Validation + scope on mutations.
    assert.equal((await req(app, `${base}/steps`, { method: 'POST', body: { steps: [{ key: 'x', title: 'X' }] } })).status, 400);
    assert.equal((await req(app, `${base}/authorize`, { method: 'POST', body: { projectId: other.id } })).status, 404);
    assert.equal((await req(app, `${base}/authorize?projectId=${other.id}`, { method: 'POST', body: {} })).status, 404);
    assert.equal((await req(app, `${base}/authorize`, { method: 'POST', body: { limits: { maxSpendUsd: 5 } } })).status, 400);
    assert.equal((await req(app, `${base}/authorize`, { method: 'POST', body: { limits: { maxSteps: 0 } } })).status, 400);
    assert.equal((await req(app, `${base}/authorize`, { method: 'POST', body: { limits: { maxSteps: 999 } } })).status, 400);
    assert.equal((await req(app, `${base}/authorize`, { method: 'POST', body: { limits: { unknownLimit: 1 } } })).status, 400);
    assert.equal((await req(app, `/api/v1/missions/nope/execution/authorize`, { method: 'POST', body: {} })).status, 404);

    // Authorize: a spoofed body actor ('worker-a') must not become the mission owner.
    const authorized = await req(app, `${base}/authorize`, { method: 'POST', body: {
      actor: 'worker-a', projectId: project.id, note: 'Owner approves the $0 slice',
      limits: { maxSpendUsd: 0, maxSteps: 4, maxActiveSteps: 1, maxCorrectionCycles: 1 },
    } });
    assert.equal(authorized.status, 200, JSON.stringify(authorized.body));
    assert.equal(authorized.body.execution.authorization.authorizedBy, 'owner');
    assert.equal(authorized.body.execution.authorization.authorizedBy === 'worker-a', false);
    assert.equal(authorized.body.execution.limits.maxSpendUsd, 0);
    assert.equal(authorized.body.execution.state, 'active');
    assert.equal(authorized.body.history[authorized.body.history.length - 1].actor, 'owner');
    const authorizationId = authorized.body.execution.authorization.id;
    assert.equal((await req(app, `${base}/authorize`, { method: 'POST', body: {} })).status, 400);

    // Queue: validation then an owner-bound success.
    assert.equal((await req(app, `${base}/steps`, { method: 'POST', body: { steps: [{ key: 'draft-plan', title: 'Draft' }], authorizationId: 'ma_wrong' } })).status, 400);
    assert.equal((await req(app, `${base}/steps`, { method: 'POST', body: { steps: [{ key: 'bad', title: 'Bad', dependsOn: ['missing'] }], authorizationId } })).status, 400);
    assert.equal((await req(app, `${base}/steps`, { method: 'POST', body: { steps: [{ key: 'paid', title: 'Paid', estimatedCostUsd: 1 }], authorizationId } })).status, 400);
    const steps = [
      { key: 'draft-plan', title: 'Draft the bounded change plan', description: 'Owner-supplied', estimatedCostUsd: 0 },
      { key: 'verify-plan', title: 'Independently verify the plan', dependsOn: ['draft-plan'] },
    ];
    const queued = await req(app, `${base}/steps`, { method: 'POST', body: { steps, authorizationId, actor: 'worker-a' } });
    assert.equal(queued.status, 200, JSON.stringify(queued.body));
    assert.equal(queued.body.execution.steps.length, 2);
    assert.deepEqual(queued.body.execution.readyStepKeys, ['draft-plan']);
    assert.equal(queued.body.history[queued.body.history.length - 1].actor, 'owner');
    assert.equal((await req(app, `${base}/steps/verify-plan/start`, { method: 'POST', body: { authorizationId } })).status, 400);

    // Assign (owner-bound), then start/submit (bound to the persisted assignee).
    assert.equal((await req(app, `${base}/steps/draft-plan/assign`, { method: 'POST', body: { assignee: 'stranger', authorizationId } })).status, 400);
    assert.equal((await req(app, `${base}/steps/nope/assign`, { method: 'POST', body: { assignee: 'worker-a', authorizationId } })).status, 404);
    const assigned = await req(app, `${base}/steps/draft-plan/assign`, { method: 'POST', body: { assignee: 'worker-a', authorizationId, actor: 'worker-a' } });
    assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
    const assignedStep = assigned.body.execution.steps.find((step) => step.key === 'draft-plan');
    assert.equal(assignedStep.assignee, 'worker-a');
    assert.equal(assignedStep.assignedBy, 'owner');

    const started = await req(app, `${base}/steps/draft-plan/start`, { method: 'POST', body: { authorizationId, actor: 'owner' } });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal(started.body.execution.steps.find((step) => step.key === 'draft-plan').status, 'in_progress');
    const startedEvent = started.body.history.filter((event) => event.detail?.kind === 'step_started').at(-1);
    assert.equal(startedEvent.actor, 'worker-a', 'start must act as the persisted assignee, not the body actor');
    // Starting an already in_progress step by its assignee is an idempotent no-op.
    assert.equal((await req(app, `${base}/steps/draft-plan/start`, { method: 'POST', body: { authorizationId } })).status, 200);

    const submitted = await req(app, `${base}/steps/draft-plan/submit`, { method: 'POST', body: {
      evidence: 'Synthetic local test log: 4 pass, 0 fail', summary: 'Ready for independent check',
      actualCostUsd: 500, actor: 'owner', authorizationId,
    } });
    assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
    const submittedStep = submitted.body.execution.steps.find((step) => step.key === 'draft-plan');
    assert.equal(submittedStep.status, 'submitted');
    assert.equal(submittedStep.submission.evidence, 'Synthetic local test log: 4 pass, 0 fail');
    assert.deepEqual(submitted.body.execution.spend, { maxSpendUsd: 0, actualSpendUsd: 0 });
    const submittedEvent = submitted.body.history.filter((event) => event.detail?.kind === 'step_submitted').at(-1);
    assert.equal(submittedEvent.actor, 'worker-a');
    assert.equal(submittedEvent.detail.actualCostUsd, 0);

    // Verify: the body actor is ignored; the owner (not the assignee) verifies.
    assert.equal((await req(app, `${base}/steps/draft-plan/verify`, { method: 'POST', body: { decision: 'accept', authorizationId } })).status, 400);
    const verified = await req(app, `${base}/steps/draft-plan/verify`, { method: 'POST', body: {
      decision: 'accept', evidence: 'Independent local rerun passed', actor: 'worker-a', authorizationId,
    } });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    const verifiedStep = verified.body.execution.steps.find((step) => step.key === 'draft-plan');
    assert.equal(verifiedStep.status, 'verified');
    assert.equal(verifiedStep.verification.verifiedBy, 'owner');
    const verifiedEvent = verified.body.history.filter((event) => event.detail?.kind === 'step_verified').at(-1);
    assert.equal(verifiedEvent.actor, 'owner');

    // The dependent step unlocks only after verification and completes the same way.
    const second = await req(app, `${base}/steps/verify-plan/assign`, { method: 'POST', body: { assignee: 'worker-a', authorizationId } });
    assert.equal(second.status, 200);
    assert.equal((await req(app, `${base}/steps/verify-plan/start`, { method: 'POST', body: { authorizationId } })).status, 200);
    assert.equal((await req(app, `${base}/steps/verify-plan/submit`, { method: 'POST', body: { evidence: 'Independent check notes', authorizationId } })).status, 200);
    const final = await req(app, `${base}/steps/verify-plan/verify`, { method: 'POST', body: { decision: 'accept', evidence: 'Owner independently reran the plan check', authorizationId } });
    assert.equal(final.status, 200, JSON.stringify(final.body));
    assert.deepEqual(final.body.execution.counts, { total: 2, queued: 0, assigned: 0, in_progress: 0, submitted: 0, verified: 2, blocked: 0 });
    assert.deepEqual(final.body.execution.readyStepKeys, []);

    // Stop is recorded as the owner, is idempotent, and blocks later mutations.
    assert.equal((await req(app, `${base}/stop`, { method: 'POST', body: { condition: 'owner_request' } })).status, 400);
    const stopped = await req(app, `${base}/stop`, { method: 'POST', body: { condition: 'owner_request', reason: 'Owner halted the slice', actor: 'worker-a' } });
    assert.equal(stopped.status, 200, JSON.stringify(stopped.body));
    assert.equal(stopped.body.execution.state, 'stopped');
    assert.equal(stopped.body.execution.stop.stoppedBy, 'owner');
    assert.equal(stopped.body.execution.stop.stoppedBy === 'worker-a', false);
    assert.equal((await req(app, `${base}/stop`, { method: 'POST', body: { condition: 'owner_request', reason: 'Repeated stop' } })).status, 200);
    assert.equal((await req(app, `${base}/steps/draft-plan/verify`, { method: 'POST', body: { decision: 'accept', evidence: 'Late check', authorizationId } })).status, 400);
    assert.equal((await req(app, `${base}/escalations`, { method: 'POST', body: { reason: 'Late escalation', condition: 'owner_attention', authorizationId } })).status, 400);
    assert.equal((await req(app, `${base}/steps`, { method: 'POST', body: { steps: [{ key: 'late', title: 'Late' }], authorizationId } })).status, 400);
    assert.equal((await req(app, `${base}/stop`, { method: 'POST', body: { reason: 'missing condition' } })).status, 400);
    assert.equal((await req(app, `${base}/stop`, { method: 'POST', body: { condition: 'x' } })).status, 400);

    // Final view reflects the stop.
    const afterStop = await req(app, base);
    assert.equal(afterStop.status, 200);
    assert.equal(afterStop.body.state, 'stopped');
    assert.equal(afterStop.body.stop.reason, 'Owner halted the slice');
  } finally { runtime.db.close(); }
});

test('V5 wave-2 wiring: mission worker/verifier binding, escalation lifecycle and explicit owner label', async () => {
  const runtime = setup(); const { app } = runtime;
  try {
    const project = await newProject(app, 'Mission escalation project');
    const mission = await readyMission(app, project.id, 'Mission escalation wiring', { workforce: ['worker-a', 'owner'] });
    const id = mission.id;
    const base = `/api/v1/missions/${id}/execution`;
    const authorized = await req(app, `${base}/authorize`, { method: 'POST', body: { note: 'Owner approves', limits: { maxSteps: 4, maxActiveSteps: 2 } } });
    assert.equal(authorized.status, 200, JSON.stringify(authorized.body));
    const authorizationId = authorized.body.execution.authorization.id;
    const queued = await req(app, `${base}/steps`, { method: 'POST', body: { authorizationId, steps: [
      { key: 'check', title: 'Check the bounded change' },
      { key: 'self', title: 'Owner-owned step' },
    ] } });
    assert.equal(queued.status, 200, JSON.stringify(queued.body));

    // Worker-only start requires a recorded assignee (server-side binding).
    assert.equal((await req(app, `${base}/steps/check/start`, { method: 'POST', body: { authorizationId } })).status, 400);
    assert.equal((await req(app, `${base}/steps/check/submit`, { method: 'POST', body: { evidence: 'Too early', authorizationId } })).status, 400);
    assert.equal((await req(app, `${base}/steps/check/assign`, { method: 'POST', body: { assignee: 'worker-a', authorizationId } })).status, 200);
    assert.equal((await req(app, `${base}/steps/check/start`, { method: 'POST', body: { authorizationId } })).status, 200);
    assert.equal((await req(app, `${base}/steps/check/submit`, { method: 'POST', body: { evidence: 'Worker evidence: synthetic test log', authorizationId } })).status, 200);

    // Step escalation blocks the step; the owner-bound escalate route records the owner as raiser.
    const escalated = await req(app, `${base}/escalations`, { method: 'POST', body: {
      reason: 'Scope ambiguity needs an owner decision', condition: 'scope_ambiguity', stepKey: 'check', authorizationId, actor: 'worker-a',
    } });
    assert.equal(escalated.status, 200, JSON.stringify(escalated.body));
    assert.equal(escalated.body.execution.openEscalations.length, 1);
    const escalation = escalated.body.execution.openEscalations[0];
    assert.equal(escalation.raisedBy, 'owner');
    assert.equal(escalation.condition, 'scope_ambiguity');
    assert.equal(escalation.stepKey, 'check');
    const blockedStep = escalated.body.execution.steps.find((step) => step.key === 'check');
    assert.equal(blockedStep.status, 'blocked');
    assert.equal(blockedStep.blockedReason, 'escalated');
    assert.equal((await req(app, `${base}/steps/check/start`, { method: 'POST', body: { authorizationId } })).status, 400);
    assert.equal((await req(app, `${base}/steps/check/verify`, { method: 'POST', body: { decision: 'accept', evidence: 'Cannot verify blocked', authorizationId } })).status, 400);

    // Resolve: owner-only, restores the previous status (submitted), 404 for unknown id, 400 for empty resolution.
    assert.equal((await req(app, `${base}/escalations/nope/resolve`, { method: 'POST', body: { resolution: 'x' } })).status, 404);
    const resolved = await req(app, `${base}/escalations/${escalation.id}/resolve`, { method: 'POST', body: { resolution: 'Owner confirmed scope unchanged', actor: 'worker-a' } });
    assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
    assert.equal(resolved.body.execution.openEscalations.length, 0);
    assert.equal(resolved.body.execution.escalations[0].status, 'resolved');
    assert.equal(resolved.body.execution.escalations[0].resolvedBy, 'owner');
    assert.equal(resolved.body.execution.steps.find((step) => step.key === 'check').status, 'submitted');
    assert.equal((await req(app, `${base}/escalations/${escalation.id}/resolve`, { method: 'POST', body: { resolution: 'Again' } })).status, 400);
    assert.equal((await req(app, `${base}/escalations/${escalation.id}/resolve`, { method: 'POST', body: {} })).status, 400);

    // Owner independently verifies the worker's submitted step.
    const verified = await req(app, `${base}/steps/check/verify`, { method: 'POST', body: { decision: 'accept', evidence: 'Owner independently reran the check', authorizationId } });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    assert.equal(verified.body.execution.steps.find((step) => step.key === 'check').verification.verifiedBy, 'owner');

    // Owner assigned to their own step can start/submit (bound to persisted assignee) …
    assert.equal((await req(app, `${base}/steps/self/assign`, { method: 'POST', body: { assignee: 'owner', authorizationId } })).status, 200);
    assert.equal((await req(app, `${base}/steps/self/start`, { method: 'POST', body: { authorizationId } })).status, 200);
    const selfSubmitted = await req(app, `${base}/steps/self/submit`, { method: 'POST', body: { evidence: 'Owner-authored evidence', authorizationId } });
    assert.equal(selfSubmitted.status, 200, JSON.stringify(selfSubmitted.body));
    // … but independent verification cannot be recorded by the single authenticated owner.
    const selfVerify = await req(app, `${base}/steps/self/verify`, { method: 'POST', body: { decision: 'accept', evidence: 'Self check', authorizationId } });
    assert.equal(selfVerify.status, 403, JSON.stringify(selfVerify.body));
    assert.match(selfVerify.body.error, /independent verification/i);
    const stillSubmitted = await req(app, base);
    assert.equal(stillSubmitted.body.steps.find((step) => step.key === 'self').status, 'submitted');

    // An explicit persisted mission owner label is the server-side actor (not a body actor).
    const labelled = await readyMission(app, project.id, 'Mission explicit owner label', { owner: 'local-owner', workforce: ['worker-a'] });
    const labelledAuth = await req(app, `/api/v1/missions/${labelled.id}/execution/authorize`, { method: 'POST', body: { actor: 'worker-a', note: 'Owner approves' } });
    assert.equal(labelledAuth.status, 200, JSON.stringify(labelledAuth.body));
    assert.equal(labelledAuth.body.execution.authorization.authorizedBy, 'local-owner');
    assert.notEqual(labelledAuth.body.execution.authorization.authorizedBy, 'owner');
    assert.notEqual(labelledAuth.body.execution.authorization.authorizedBy, 'worker-a');
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// Personal memory export / import / retrieve
// ---------------------------------------------------------------------------
test('V5 wave-2 wiring: memory export/import/retrieve with scope, dry-run, audit and route precedence', async () => {
  const runtime = setup(); const { app, db } = runtime;
  let project; let approved; let proposed; let bundle;
  try {
    project = await newProject(app, 'Memory source');
    const target = await newProject(app, 'Memory target');
    approved = await req(app, '/api/v1/memory', { method: 'POST', body: {
      projectId: project.id, scope: 'project', title: 'Prefer WCAG contrast',
      content: 'Always verify WCAG 2.2 AA contrast and keyboard access.', kind: 'explicit_owner_instruction',
    } });
    assert.equal(approved.status, 201, JSON.stringify(approved.body));
    assert.equal(approved.body.status, 'approved');
    proposed = await req(app, '/api/v1/memory', { method: 'POST', body: {
      projectId: project.id, scope: 'project', title: 'Inferred density', content: 'Maybe compact spacing.',
      kind: 'inferred_preference', source: 'observation',
    } });
    assert.equal(proposed.status, 201, JSON.stringify(proposed.body));
    assert.equal(proposed.body.status, 'proposed');
    const deleted = await req(app, '/api/v1/memory', { method: 'POST', body: {
      projectId: project.id, scope: 'project', title: 'Old temporary note', content: 'Delete this note.', kind: 'explicit_owner_instruction',
    } });
    assert.equal(deleted.status, 201, JSON.stringify(deleted.body));
    assert.equal((await req(app, `/api/v1/memory/${deleted.body.id}/delete`, { method: 'POST', body: {} })).body.status, 'deleted');
    const otherProjectMemory = await req(app, '/api/v1/memory', { method: 'POST', body: {
      projectId: target.id, scope: 'project', title: 'Other project note', content: 'Unrelated other project content.', kind: 'explicit_owner_instruction',
    } });
    assert.equal(otherProjectMemory.status, 201, JSON.stringify(otherProjectMemory.body));

    // The literal routes are not captured as memory ids; legacy item routes still work.
    assert.equal((await req(app, `/api/v1/memory/${approved.body.id}?projectId=${project.id}`)).status, 200);
    assert.equal((await req(app, `/api/v1/memory/${approved.body.id}?projectId=${target.id}`)).status, 404);

    // Export: attachment, format, integrity, scoped entries, deleted excluded by default.
    const exported = await req(app, `/api/v1/memory/export?projectId=${project.id}`);
    assert.equal(exported.status, 200, JSON.stringify(exported.body));
    assert.equal(exported.headers.get('content-disposition'), 'attachment; filename="shall-memory-export.json"');
    assert.match(exported.headers.get('content-type') ?? '', /application\/json/);
    assert.equal(exported.body.format, 'shall-personal-memory-export');
    assert.equal(exported.body.version, 1);
    assert.equal(exported.body.filters.projectId, project.id);
    assert.deepEqual(exported.body.entries.map((entry) => entry.id).sort(), [approved.body.id, proposed.body.id].sort());
    assert.equal(exported.body.integrity.algorithm, 'sha256');
    assert.match(exported.body.integrity.digest, /^[0-9a-f]{64}$/);
    assert.equal(exported.body.entries.some((entry) => entry.id === deleted.body.id), false);
    const withDeleted = await req(app, `/api/v1/memory/export?projectId=${project.id}&includeDeleted=1`);
    assert.equal(withDeleted.body.entries.some((entry) => entry.id === deleted.body.id), true);
    const allScopes = await req(app, '/api/v1/memory/export');
    assert.equal(allScopes.status, 200);
    assert.equal(allScopes.body.entries.some((entry) => entry.id === approved.body.id), true);
    assert.equal(allScopes.body.entries.some((entry) => entry.projectId === target.id), true);
    assert.equal((await req(app, `/api/v1/memory/export?projectId=${project.id}&scope=personal`)).body.entries.length, 0);
    assert.equal((await req(app, '/api/v1/memory/export?projectId=missing')).status, 404);
    assert.equal((await req(app, '/api/v1/memory/export?projectId=')).status, 400);
    assert.equal((await req(app, '/api/v1/memory/export?scope=bogus')).status, 400);
    assert.equal((await req(app, '/api/v1/memory/export?includeDeleted=yes')).status, 400);

    // Lexical retrieval: approved-only boundary, deterministic envelope, limits.
    const found = await req(app, `/api/v1/memory/retrieve?projectId=${project.id}&q=contrast`);
    assert.equal(found.status, 200, JSON.stringify(found.body));
    assert.equal(found.body.mode, 'lexical');
    assert.equal(found.body.semantic, false);
    assert.equal(found.body.match, 'all');
    assert.equal(found.body.returned, 1);
    assert.equal(found.body.results[0].id, approved.body.id);
    assert.ok(found.body.results[0].score > 0);
    assert.ok(found.body.terms.includes('contrast'));
    const browse = await req(app, `/api/v1/memory/retrieve?projectId=${project.id}`);
    assert.equal(browse.status, 200);
    assert.equal(browse.body.results.every((entry) => entry.status === 'approved'), true);
    assert.equal(browse.body.results.some((entry) => entry.id === proposed.body.id), false);
    assert.equal((await req(app, `/api/v1/memory/retrieve?projectId=${project.id}&q=contrast%20keyboard`)).body.returned, 1);
    assert.equal((await req(app, `/api/v1/memory/retrieve?projectId=${project.id}&q=contrast%20nonexistentterm`)).body.returned, 0);
    assert.equal((await req(app, `/api/v1/memory/retrieve?projectId=${target.id}&q=contrast`)).body.returned, 0);
    assert.equal((await req(app, `/api/v1/memory/retrieve?projectId=${project.id}&limit=0`)).status, 400);
    assert.equal((await req(app, `/api/v1/memory/retrieve?projectId=${project.id}&limit=51`)).status, 400);
    assert.equal((await req(app, `/api/v1/memory/retrieve?projectId=${project.id}&limit=abc`)).status, 400);
    assert.equal((await req(app, `/api/v1/memory/retrieve?projectId=${project.id}&q=${'a'.repeat(501)}`)).status, 400);
    assert.equal((await req(app, '/api/v1/memory/retrieve')).status, 400);
    assert.equal((await req(app, '/api/v1/memory/retrieve?projectId=missing')).status, 404);

    // Same-runtime raw bundle upload (no wrapper) is accepted and reports
    // existing-id skips: import never overwrites entries that already exist.
    bundle = exported.body;
    const rawSame = await req(app, '/api/v1/memory/import', { method: 'POST', body: bundle });
    assert.equal(rawSame.status, 200, JSON.stringify(rawSame.body));
    assert.equal(rawSame.body.counts.imported, 0);
    assert.equal(rawSame.body.counts.skipped, 2);
    assert.equal(rawSame.body.skipped.every((entry) => entry.reason === 'existing-id'), true);
    assert.equal((await req(app, `/api/v1/memory/${approved.body.id}?projectId=${project.id}`)).status, 200);
    assert.equal((await req(app, '/api/v1/memory/summary?projectId=' + project.id)).status, 200);
    assert.equal((await req(app, '/api/v1/memory/resolve?projectId=' + project.id)).status, 200);

    // Declared oversize content-length is rejected before JSON parsing.
    const oversize = await req(app, '/api/v1/memory/import', { method: 'POST', body: '{}', headers: { 'content-length': String(64 * 1024 * 1024 + 1) } });
    assert.equal(oversize.status, 413);
  } finally { runtime.db.close(); }

  // Mapped import is a restore into a database that does not already own those
  // memory ids (id dedupe never overwrites, so a same-DB mapped import skips).
  const restored = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  try {
    const destination = await newProject(restored.app, 'Memory restore target');
    const auditCount = () => restored.db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action='memory.import'").get().c;
    const entryCount = () => restored.db.prepare('SELECT COUNT(*) c FROM memory_entries').get().c;
    const dry = await req(restored.app, '/api/v1/memory/import', { method: 'POST', body: { bundle, projectIdMap: { [project.id]: destination.id }, dryRun: true } });
    assert.equal(dry.status, 200, JSON.stringify(dry.body));
    assert.equal(dry.body.dryRun, true);
    assert.equal(dry.body.counts.imported, 2);
    assert.equal(dry.body.counts.skipped, 0);
    assert.equal(entryCount(), 0);
    assert.equal(auditCount(), 0);
    assert.equal((await req(restored.app, `/api/v1/memory/retrieve?projectId=${destination.id}&q=contrast`)).body.returned, 0);

    const commit = await req(restored.app, '/api/v1/memory/import', { method: 'POST', body: { bundle, projectIdMap: { [project.id]: destination.id } } });
    assert.equal(commit.status, 200, JSON.stringify(commit.body));
    assert.equal(commit.body.dryRun, false);
    assert.equal(commit.body.counts.imported, 2);
    assert.equal(commit.body.imported.every((entry) => entry.projectId === destination.id), true);
    assert.equal(entryCount(), 2);
    assert.equal(auditCount(), 1);
    const auditRow = restored.db.prepare("SELECT * FROM audit_events WHERE action='memory.import'").get();
    assert.equal(auditRow.user_id, restored.bootstrap.owner.id);
    const auditPayload = JSON.parse(auditRow.payload_json);
    assert.equal(auditPayload.counts.imported, 2);
    assert.equal(auditPayload.projectIdMap[project.id], destination.id);
    assert.equal(auditRow.payload_json.includes('Always verify WCAG'), false, 'audit must not copy memory content');

    // Imported approved memory is retrievable (and proposed stays proposed) in the mapped project.
    const afterRestore = await req(restored.app, `/api/v1/memory/retrieve?projectId=${destination.id}&q=contrast`);
    assert.equal(afterRestore.status, 200);
    assert.equal(afterRestore.body.returned, 1);
    assert.equal(afterRestore.body.results[0].id, approved.body.id);
    assert.equal((await req(restored.app, `/api/v1/memory/${proposed.body.id}?projectId=${destination.id}`)).body.status, 'proposed');
    assert.equal((await req(restored.app, `/api/v1/memory/retrieve?projectId=${destination.id}&q=compact`)).body.returned, 0);

    // Replay never overwrites: existing ids are reported as skipped.
    const replay = await req(restored.app, '/api/v1/memory/import', { method: 'POST', body: { bundle, projectIdMap: { [project.id]: destination.id } } });
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.counts.imported, 0);
    assert.equal(replay.body.counts.skipped, 2);
    assert.equal(replay.body.skipped.every((entry) => entry.reason === 'existing-id'), true);
    assert.equal(entryCount(), 2);
    assert.equal(auditCount(), 2);

    // Validation: tampering, invalid shapes and unknown mapping destinations write nothing.
    const tampered = JSON.parse(JSON.stringify(bundle));
    tampered.entries[0].title = 'Tampered approval';
    assert.equal((await req(restored.app, '/api/v1/memory/import', { method: 'POST', body: { bundle: tampered } })).status, 400);
    assert.equal((await req(restored.app, '/api/v1/memory/import', { method: 'POST', body: {} })).status, 400);
    assert.equal((await req(restored.app, '/api/v1/memory/import', { method: 'POST', body: [] })).status, 400);
    assert.equal((await req(restored.app, '/api/v1/memory/import', { method: 'POST', body: 'not-json' })).status, 400);
    assert.equal((await req(restored.app, '/api/v1/memory/import', { method: 'POST', body: { bundle, projectIdMap: { [project.id]: 'missing' } } })).status, 404);
    assert.equal((await req(restored.app, '/api/v1/memory/import', { method: 'POST', body: { bundle, dryRun: 'yes' } })).status, 400);
    assert.equal((await req(restored.app, '/api/v1/memory/import', { method: 'POST', body: { bundle, extra: true } })).status, 400);
    // Unmapped source project does not exist in the destination -> 400, no writes.
    assert.equal((await req(restored.app, '/api/v1/memory/import', { method: 'POST', body: { bundle } })).status, 400);
    assert.equal(entryCount(), 2);
  } finally { restored.db.close(); }
});

test('V5 wave-2 wiring: memory import enforces the actual raw body byte cap before parsing', async () => {
  const previous = process.env.SHALL_MEMORY_IMPORT_MAX_BYTES;
  process.env.SHALL_MEMORY_IMPORT_MAX_BYTES = '512';
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  try {
    const project = await newProject(runtime.app, 'Memory cap project');
    const big = JSON.stringify({ format: 'shall-personal-memory-export', version: 1, entries: [], padding: 'x'.repeat(600) });
    assert.ok(Buffer.byteLength(big, 'utf8') > 512);
    const capped = await req(runtime.app, '/api/v1/memory/import', { method: 'POST', body: big });
    assert.equal(capped.status, 413, JSON.stringify(capped.body));
    // Oversize was rejected before parsing: malformed JSON over the cap is still 413, while
    // a small malformed body reaches the parser and is a 400.
    const cappedMalformed = await req(runtime.app, '/api/v1/memory/import', { method: 'POST', body: `{${'x'.repeat(600)}` });
    assert.equal(cappedMalformed.status, 413);
    assert.equal((await req(runtime.app, '/api/v1/memory/import', { method: 'POST', body: 'not-json' })).status, 400);
    assert.ok(project.id);
  } finally {
    runtime.db.close();
    if (previous === undefined) delete process.env.SHALL_MEMORY_IMPORT_MAX_BYTES;
    else process.env.SHALL_MEMORY_IMPORT_MAX_BYTES = previous;
  }
});

// ---------------------------------------------------------------------------
// Product Intelligence snapshots / diff / history / linkage
// ---------------------------------------------------------------------------
test('V5 wave-2 wiring: product-intelligence snapshots, diff, price history, change summary and backlog linkage over HTTP', async () => {
  const runtime = setup(); const { app, db } = runtime;
  try {
    const project = await newProject(app, 'PI snapshots project');
    const other = await newProject(app, 'PI other project');
    const source = await req(app, '/api/v1/product-intelligence/sources', { method: 'POST', body: {
      projectId: project.id, url: 'https://example.invalid/pricing', title: 'Synthetic public pricing', publisher: 'Synthetic Publisher',
      sourceType: 'pricing_page', market: 'Egypt', currency: 'USD', reliability: 'medium',
    } });
    assert.equal(source.status, 201, JSON.stringify(source.body));
    const sourceId = source.body.id;
    const otherSource = await req(app, '/api/v1/product-intelligence/sources', { method: 'POST', body: {
      projectId: other.id, url: 'https://example.invalid/other-pricing', title: 'Other project pricing', publisher: 'Synthetic Publisher',
      sourceType: 'pricing_page', market: 'Egypt', currency: 'USD', reliability: 'medium',
    } });
    assert.equal(otherSource.status, 201, JSON.stringify(otherSource.body));
    const otherSourceId = otherSource.body.id;

    const t1 = '2026-12-20T10:00:00.000Z';
    const t2 = '2026-12-21T10:00:00.000Z';
    const observations1 = [
      { trackKey: 'pro-monthly', competitor: 'Acme', category: 'pricing', statement: 'Acme Pro is $10/month', evidenceExcerpt: 'Pricing page excerpt', priceAmount: 10, priceCurrency: 'usd', pricePeriod: 'month', confidence: 0.6 },
      { trackKey: 'pro-annual', competitor: 'Acme', category: 'pricing', statement: 'Acme Pro annual is $100/year', evidenceExcerpt: 'Annual pricing excerpt', priceAmount: 100, priceCurrency: 'USD', pricePeriod: 'year', confidence: 0.6 },
    ];
    const snapshotBody = { projectId: project.id, sourceId, observedAt: t1, method: 'manual_check', collectedBy: 'owner', observations: observations1 };

    // Explicit project scope and validation. Foreign source / project = 404, bad payload = 400.
    assert.equal((await req(app, '/api/v1/product-intelligence/snapshots', { method: 'POST', body: { ...snapshotBody, projectId: undefined } })).status, 400);
    assert.equal((await req(app, '/api/v1/product-intelligence/snapshots', { method: 'POST', body: { ...snapshotBody, projectId: 'missing' } })).status, 404);
    assert.equal((await req(app, '/api/v1/product-intelligence/snapshots', { method: 'POST', body: { ...snapshotBody, projectId: other.id } })).status, 404);
    assert.equal((await req(app, '/api/v1/product-intelligence/snapshots?projectId=' + other.id, { method: 'POST', body: snapshotBody })).status, 400);
    assert.equal((await req(app, '/api/v1/product-intelligence/snapshots', { method: 'POST', body: { ...snapshotBody, observations: [] } })).status, 400);
    assert.equal((await req(app, '/api/v1/product-intelligence/snapshots', { method: 'POST', body: { ...snapshotBody, observations: [{ ...observations1[0], category: 'made_up' }] } })).status, 400);
    assert.equal((await req(app, '/api/v1/product-intelligence/snapshots', { method: 'POST', body: { ...snapshotBody, observations: [observations1[0], observations1[0]] } })).status, 400);
    assert.equal((await req(app, '/api/v1/product-intelligence/snapshots', { method: 'POST', body: { ...snapshotBody, observations: [{ ...observations1[0], trackKey: 'x', statement: 'No price currency', priceAmount: 5, priceCurrency: null }] } })).status, 400);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM product_observations').get().c, 0);

    const first = await req(app, '/api/v1/product-intelligence/snapshots', { method: 'POST', body: snapshotBody });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.replay, false);
    assert.equal(first.body.inserted, 2);
    assert.equal(first.body.itemCount, 2);
    assert.equal(first.body.counts.added, 2);
    assert.equal(first.body.previous, null);
    const firstMonthly = first.body.items.find((item) => item.trackKey === 'pro-monthly');
    assert.ok(firstMonthly, JSON.stringify(first.body.items));
    assert.equal(firstMonthly.evidenceExcerpt, 'Pricing page excerpt', 'API view must decode the snapshot envelope to the human excerpt');
    assert.ok(firstMonthly.snapshotId);
    const snap1 = first.body.snapshotId;

    const replay = await req(app, '/api/v1/product-intelligence/snapshots', { method: 'POST', body: snapshotBody });
    assert.equal(replay.status, 201, JSON.stringify(replay.body));
    assert.equal(replay.body.replay, true);
    assert.equal(replay.body.inserted, 0);
    assert.equal(replay.body.snapshotId, snap1);
    const conflict = await req(app, '/api/v1/product-intelligence/snapshots', { method: 'POST', body: {
      ...snapshotBody, observations: [{ ...observations1[0], priceAmount: 11 }, observations1[1]],
    } });
    assert.equal(conflict.status, 400);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM product_observations').get().c, 2);

    const second = await req(app, '/api/v1/product-intelligence/snapshots', { method: 'POST', body: {
      ...snapshotBody, observedAt: t2, observations: [
        { trackKey: 'pro-monthly', competitor: 'Acme', category: 'pricing', statement: 'Acme Pro is $12/month', evidenceExcerpt: 'Updated pricing page excerpt', priceAmount: 12, priceCurrency: 'USD', pricePeriod: 'month', confidence: 0.6 },
        { trackKey: 'team-monthly', competitor: 'Acme', category: 'pricing', statement: 'Acme Team is $25/month', evidenceExcerpt: 'Team pricing excerpt', priceAmount: 25, priceCurrency: 'USD', pricePeriod: 'month', confidence: 0.6 },
      ],
    } });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    assert.deepEqual(second.body.counts, { added: 1, removed: 1, changed: 1, unchanged: 0 });
    assert.equal(second.body.priceChanges.length, 1);
    assert.equal(second.body.priceChanges[0].amountDelta, 2);
    assert.equal(second.body.priceChanges[0].percentChange, 20);
    assert.equal(second.body.priceChanges[0].currencyChanged, false);
    const snap2 = second.body.snapshotId;
    assert.notEqual(snap1, snap2);

    // List snapshots (required project, filters, includeItems).
    assert.equal((await req(app, '/api/v1/product-intelligence/snapshots')).status, 400);
    assert.equal((await req(app, '/api/v1/product-intelligence/snapshots?projectId=')).status, 400);
    assert.equal((await req(app, '/api/v1/product-intelligence/snapshots?projectId=missing')).status, 404);
    const list = await req(app, `/api/v1/product-intelligence/snapshots?projectId=${project.id}`);
    assert.equal(list.status, 200);
    assert.equal(list.body.total, 2);
    assert.deepEqual(list.body.snapshots.map((snapshot) => snapshot.snapshotId), [snap1, snap2]);
    assert.equal(list.body.snapshots[0].items, undefined);
    const withItems = await req(app, `/api/v1/product-intelligence/snapshots?projectId=${project.id}&sourceId=${sourceId}&includeItems=true`);
    assert.equal(withItems.status, 200);
    assert.equal(withItems.body.snapshots.length, 2);
    assert.equal(Array.isArray(withItems.body.snapshots[0].items), true);
    assert.equal((await req(app, `/api/v1/product-intelligence/snapshots?projectId=${project.id}&includeItems=maybe`)).status, 400);
    assert.equal((await req(app, `/api/v1/product-intelligence/snapshots?projectId=${project.id}&sourceId=${otherSourceId}`)).status, 404);
    assert.equal((await req(app, `/api/v1/product-intelligence/snapshots?projectId=${other.id}`)).body.total, 0);
    assert.equal((await req(app, `/api/v1/product-intelligence/snapshots?projectId=${other.id}&sourceId=${sourceId}`)).status, 404);

    // Diff: default previous→latest, explicit ids, validation and scope.
    const diff = await req(app, `/api/v1/product-intelligence/snapshot-diff?projectId=${project.id}&sourceId=${sourceId}`);
    assert.equal(diff.status, 200, JSON.stringify(diff.body));
    assert.equal(diff.body.from.snapshotId, snap1);
    assert.equal(diff.body.to.snapshotId, snap2);
    assert.deepEqual(diff.body.counts, { added: 1, removed: 1, changed: 1, unchanged: 0 });
    assert.equal(diff.body.changed[0].trackKey, 'pro-monthly');
    assert.ok(diff.body.changed[0].fields.includes('priceAmount'));
    assert.ok(diff.body.changed[0].fields.includes('statement'));
    assert.equal(diff.body.priceChanges[0].from.amount, 10);
    assert.equal(diff.body.priceChanges[0].to.amount, 12);
    const explicitDiff = await req(app, `/api/v1/product-intelligence/snapshot-diff?projectId=${project.id}&sourceId=${sourceId}&fromSnapshotId=${snap1}&toSnapshotId=${snap2}`);
    assert.equal(explicitDiff.status, 200);
    assert.deepEqual(explicitDiff.body.counts, diff.body.counts);
    assert.equal((await req(app, `/api/v1/product-intelligence/snapshot-diff?projectId=${project.id}&sourceId=${sourceId}&fromSnapshotId=${snap2}&toSnapshotId=${snap1}`)).status, 400);
    assert.equal((await req(app, `/api/v1/product-intelligence/snapshot-diff?projectId=${project.id}&sourceId=${sourceId}&fromSnapshotId=nope`)).status, 404);
    assert.equal((await req(app, `/api/v1/product-intelligence/snapshot-diff?projectId=${project.id}`)).status, 400);
    assert.equal((await req(app, '/api/v1/product-intelligence/snapshot-diff')).status, 400);
    assert.equal((await req(app, `/api/v1/product-intelligence/snapshot-diff?projectId=${other.id}&sourceId=${sourceId}`)).status, 404);

    // Price history.
    const history = await req(app, `/api/v1/product-intelligence/price-history?projectId=${project.id}&sourceId=${sourceId}`);
    assert.equal(history.status, 200, JSON.stringify(history.body));
    assert.equal(history.body.totals.tracks, 3);
    assert.equal(history.body.totals.points, 4);
    assert.equal(history.body.totals.priceChanges, 1);
    assert.equal(history.body.totals.priceIncreases, 1);
    const track = history.body.tracks.find((entry) => entry.trackKey === 'pro-monthly');
    assert.ok(track);
    assert.equal(track.points.length, 2);
    assert.equal(track.points[0].observedAt, t1);
    assert.equal(track.points[1].observedAt, t2);
    assert.ok(track.points[1].changedFields.includes('priceAmount'));
    assert.equal(track.currentPrice.amount, 12);
    assert.equal(track.currentPrice.currency, 'USD');
    const filtered = await req(app, `/api/v1/product-intelligence/price-history?projectId=${project.id}&trackKey=pro-monthly`);
    assert.equal(filtered.status, 200);
    assert.equal(filtered.body.tracks.length, 1);
    assert.equal(filtered.body.totals.points, 2);
    const windowed = await req(app, `/api/v1/product-intelligence/price-history?projectId=${project.id}&sourceId=${sourceId}&from=${encodeURIComponent(t2)}`);
    assert.equal(windowed.status, 200);
    assert.equal(windowed.body.tracks.length, 2);
    assert.equal(windowed.body.totals.points, 2);
    assert.equal(windowed.body.tracks.every((entry) => entry.points.every((point) => point.observedAt === t2)), true);
    assert.equal((await req(app, `/api/v1/product-intelligence/price-history?projectId=${project.id}&competitor=Nobody`)).body.tracks.length, 0);
    assert.equal((await req(app, '/api/v1/product-intelligence/price-history')).status, 400);
    assert.equal((await req(app, '/api/v1/product-intelligence/price-history?projectId=missing')).status, 404);
    assert.equal((await req(app, `/api/v1/product-intelligence/price-history?projectId=${project.id}&sourceId=${otherSourceId}`)).status, 404);
    assert.equal((await req(app, `/api/v1/product-intelligence/price-history?projectId=${project.id}&from=not-a-date`)).status, 400);
    assert.equal((await req(app, `/api/v1/product-intelligence/price-history?projectId=${project.id}&from=${encodeURIComponent(t2)}&to=${encodeURIComponent(t1)}`)).status, 400);
    assert.equal((await req(app, `/api/v1/product-intelligence/price-history?projectId=${other.id}&sourceId=${otherSourceId}`)).body.tracks.length, 0);

    // Change summary.
    const summary = await req(app, `/api/v1/product-intelligence/change-summary?projectId=${project.id}&sourceId=${sourceId}`);
    assert.equal(summary.status, 200, JSON.stringify(summary.body));
    assert.deepEqual(summary.body.counts, { added: 3, removed: 1, changed: 1, unchanged: 0 });
    assert.equal(summary.body.snapshots.included, 2);
    assert.equal(summary.body.snapshots.baselines, 1);
    assert.equal(summary.body.price.changes, 1);
    assert.equal(summary.body.price.increases, 1);
    assert.equal(summary.body.byField.priceAmount, 1);
    assert.equal(summary.body.events.length, 2);
    assert.equal(summary.body.events[0].baseline, true);
    assert.equal(summary.body.latest.snapshotId, snap2);
    const windowSummary = await req(app, `/api/v1/product-intelligence/change-summary?projectId=${project.id}&sourceId=${sourceId}&from=${encodeURIComponent(t2)}`);
    assert.equal(windowSummary.status, 200);
    assert.equal(windowSummary.body.snapshots.included, 1);
    assert.deepEqual(windowSummary.body.counts, { added: 1, removed: 1, changed: 1, unchanged: 0 }, 'window still diffs against the prior baseline');
    const fieldSummary = await req(app, `/api/v1/product-intelligence/change-summary?projectId=${project.id}&trackKey=pro-monthly`);
    assert.equal(fieldSummary.status, 200);
    assert.deepEqual(fieldSummary.body.counts, { added: 1, removed: 0, changed: 1, unchanged: 0 });
    assert.equal(fieldSummary.body.price.changes, 1);
    assert.equal((await req(app, `/api/v1/product-intelligence/change-summary?projectId=${project.id}&from=not-a-date`)).status, 400);
    assert.equal((await req(app, `/api/v1/product-intelligence/change-summary?projectId=missing`)).status, 404);

    // Backlog linkage: read-only explicit opportunity linkage and owner decision.
    const proMonthlyLatest = second.body.items.find((item) => item.trackKey === 'pro-monthly');
    assert.ok(proMonthlyLatest);
    const workItemsBefore = db.prepare('SELECT COUNT(*) c FROM work_items').get().c;
    const opp = await req(app, '/api/v1/product-intelligence/opportunities', { method: 'POST', body: {
      projectId: project.id, observationId: proMonthlyLatest.id, title: 'Review monthly pricing change',
      rationale: 'Manual pricing observation changed from $10 to $12.', proposedExperiment: 'Owner interview before any work',
    } });
    assert.equal(opp.status, 201, JSON.stringify(opp.body));
    const linkage = await req(app, `/api/v1/product-intelligence/backlog-linkage?projectId=${project.id}&sourceId=${sourceId}`);
    assert.equal(linkage.status, 200, JSON.stringify(linkage.body));
    assert.equal(linkage.body.totals.tracks, 3);
    assert.equal(linkage.body.totals.trackedObservations, 4);
    const linkedTrack = linkage.body.tracks.find((entry) => entry.trackKey === 'pro-monthly');
    assert.ok(linkedTrack);
    assert.equal(linkedTrack.observations.length, 2);
    assert.deepEqual(linkedTrack.linkedOpportunityIds, [opp.body.id]);
    assert.equal(linkedTrack.decisionCounts.proposed, 1);
    assert.equal(linkedTrack.latestObservationId, proMonthlyLatest.id);
    assert.equal(linkage.body.totals.linkedOpportunities, 1);
    const decided = await req(app, `/api/v1/product-intelligence/opportunities/${opp.body.id}/decide`, { method: 'POST', body: {
      status: 'accepted', ownerDecision: 'Run a small owner-led validation experiment; no automatic work.',
    } });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    const filteredLinkage = await req(app, `/api/v1/product-intelligence/backlog-linkage?projectId=${project.id}&trackKey=pro-monthly`);
    assert.equal(filteredLinkage.status, 200);
    assert.equal(filteredLinkage.body.tracks.length, 1);
    assert.equal(filteredLinkage.body.tracks[0].latestDecision.status, 'accepted');
    assert.equal(filteredLinkage.body.tracks[0].decisionCounts.accepted, 1);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM work_items').get().c, workItemsBefore, 'linkage must never create work items');
    const emptyLinkage = await req(app, `/api/v1/product-intelligence/backlog-linkage?projectId=${other.id}`);
    assert.equal(emptyLinkage.status, 200);
    assert.equal(emptyLinkage.body.totals.tracks, 0);
    assert.equal((await req(app, '/api/v1/product-intelligence/backlog-linkage')).status, 400);
    assert.equal((await req(app, '/api/v1/product-intelligence/backlog-linkage?projectId=missing')).status, 404);

    // Capability boundary + existing routes still work with snapshot observations present.
    const caps = await req(app, '/api/v1/product-intelligence/capabilities');
    assert.equal(caps.status, 200);
    assert.equal(caps.body.manualOnly, true);
    assert.equal(caps.body.networkCalls, false);
    assert.equal(caps.body.scheduler, false);
    assert.equal(caps.body.automaticWork, false);
    assert.equal((await req(app, `/api/v1/product-intelligence/summary?projectId=${project.id}`)).status, 200);
    assert.equal((await req(app, `/api/v1/product-intelligence/landscape?projectId=${project.id}`)).status, 200);
    assert.equal((await req(app, `/api/v1/product-intelligence/observations?projectId=${project.id}`)).body.observations.length, 4);
    assert.equal((await req(app, `/api/v1/product-intelligence/sources?projectId=${other.id}`)).body.sources.length, 1);
  } finally { runtime.db.close(); }
});
