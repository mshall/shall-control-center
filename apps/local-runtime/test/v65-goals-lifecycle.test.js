// IMM-02 legacy compatibility: these tests exercise pre-existing goal behaviour that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_GOAL_EVIDENCE_GATE_MODE = 'compat';

// V6.5 §4 Goals lifecycle completeness — HTTP routes + v3-client UI.
//
// Part 1 (real store): a temp SQLite FILE + real migrations + the real Hono
// app + the real GoalService. Every state transition, refusal and audit row
// below is produced through the real HTTP routes; no service is mocked.
// Part 2 (UI): static wiring assertions plus a VM of the real
// apps/local-runtime/src/v3-client.js source with a mocked fetch, so the
// lifecycle dialogs and honest refusals are exercised without a live server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { createApp } from '../src/app.js';
import * as routeModel from '../src/experienceRoute.js';

const CLIENT_SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const STYLE_SOURCE = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');

function openTempRuntime() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v65-goals-lifecycle-'));
  const runtime = createApp({
    dbPath: join(dir, 'shall-control-center.db'),
    dataDir: dir,
    autoStartScheduler: false,
  });
  const cleanup = () => {
    try { runtime.proactiveScheduler?.stop?.(); } catch { /* best effort */ }
    try { runtime.db.close(); } catch { /* already closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  };
  return { runtime, dir, cleanup };
}

async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

async function createProject(app, name = 'V65 Goals Lifecycle') {
  const listed = await req(app, '/api/v1/workspaces');
  assert.equal(listed.status, 200, JSON.stringify(listed.body));
  const workspaceId = listed.body.workspaces[0].id;
  const created = await req(app, '/api/v1/projects', { method: 'POST', body: { name, workspaceId } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body.project;
}

async function createGoal(app, projectId, body = {}) {
  const created = await req(app, '/api/v1/goals', {
    method: 'POST',
    body: { projectId, title: body.title ?? 'Lifecycle goal', objective: body.objective ?? 'Exercise the goal lifecycle', ...body },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body.goal;
}

async function addEvidenceAndVerify(app, goalId, criterionId, { verdict = 'verified', title = 'Evidence' } = {}) {
  const evidence = await req(app, `/api/v1/goals/${goalId}/evidence`, {
    method: 'POST', body: { criterionId, kind: 'test', title },
  });
  assert.equal(evidence.status, 201, JSON.stringify(evidence.body));
  const verified = await req(app, `/api/v1/goals/${goalId}/verify`, {
    method: 'POST',
    body: { criterionId, evidenceId: evidence.body.evidence.id, verdict, note: 'checked by the lifecycle test' },
  });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  return evidence.body.evidence;
}

const ONE_CRITERION = [{ id: 'crit_ok', text: 'The criterion is verifiably true', weight: 1 }];

test('V6.5 Goals lifecycle HTTP: transition → verifying → gated complete → history/integrity → archive/restore', async () => {
  const { runtime, cleanup } = openTempRuntime();
  const { app } = runtime;
  try {
    const project = await createProject(app, 'Lifecycle HTTP');
    const goal = await createGoal(app, project.id, {
      title: 'Complete the lifecycle', objective: 'Prove gated completion over HTTP',
      acceptanceCriteria: [
        { id: 'crit_one', text: 'First criterion', weight: 2 },
        { id: 'crit_two', text: 'Second criterion', weight: 1 },
      ],
      checkpoints: [{ id: 'cp_review', title: 'Review the diff', required: true }],
    });

    // Invalid transitions never mutate state.
    const early = await req(app, `/api/v1/goals/${goal.id}/complete`, { method: 'POST', body: { note: 'premature' } });
    assert.equal(early.status, 409);
    assert.equal(early.body.code, 'goals/invalid-transition');
    assert.equal(early.body.details.state, 'draft');
    assert.equal((await req(app, `/api/v1/goals/${goal.id}`)).body.goal.state, 'draft');
    assert.equal(early.body.goal, undefined, 'a refusal never returns a completed goal');
    const badTo = await req(app, `/api/v1/goals/${goal.id}/transition`, { method: 'POST', body: { to: 'nonsense' } });
    assert.equal(badTo.status, 400);
    assert.equal(badTo.body.code, 'goals/invalid-input');
    const draftToVerifying = await req(app, `/api/v1/goals/${goal.id}/transition`, { method: 'POST', body: { to: 'verifying' } });
    assert.equal(draftToVerifying.status, 409);
    assert.equal(draftToVerifying.body.code, 'goals/invalid-transition');

    assert.equal((await req(app, `/api/v1/goals/${goal.id}/activate`, { method: 'POST', body: {} })).status, 200);
    const toVerifying = await req(app, `/api/v1/goals/${goal.id}/transition`, {
      method: 'POST', body: { to: 'verifying', reason: 'implementation done; verifying evidence' },
    });
    assert.equal(toVerifying.status, 200, JSON.stringify(toVerifying.body));
    assert.equal(toVerifying.body.goal.state, 'verifying');
    assert.equal(toVerifying.body.goal.dispatch.allowed, false);

    // Completion is gated by real criteria weight, never forced.
    const incomplete = await req(app, `/api/v1/goals/${goal.id}/complete`, { method: 'POST', body: { note: 'ship it' } });
    assert.equal(incomplete.status, 409);
    assert.equal(incomplete.body.code, 'goals/incomplete');
    assert.equal(incomplete.body.details.percent, 0);
    assert.deepEqual([...incomplete.body.details.unverified].sort(), ['crit_one', 'crit_two']);
    assert.equal((await req(app, `/api/v1/goals/${goal.id}`)).body.goal.state, 'verifying', 'the refusal leaves the goal Verifying');

    await addEvidenceAndVerify(app, goal.id, 'crit_one');
    const partial = await req(app, `/api/v1/goals/${goal.id}/complete`, { method: 'POST', body: { note: 'ship it' } });
    assert.equal(partial.status, 409);
    assert.equal(partial.body.code, 'goals/incomplete');
    assert.equal(partial.body.details.percent, 66.67, 'weighted verified progress is honest');
    assert.deepEqual(partial.body.details.unverified, ['crit_two']);

    await addEvidenceAndVerify(app, goal.id, 'crit_two');
    const checkpointRefusal = await req(app, `/api/v1/goals/${goal.id}/complete`, { method: 'POST', body: { note: 'ship it' } });
    assert.equal(checkpointRefusal.status, 409);
    assert.equal(checkpointRefusal.body.code, 'goals/checkpoint-unmet');
    assert.deepEqual(checkpointRefusal.body.details.checkpoints, ['cp_review']);

    const unknownCheckpoint = await req(app, `/api/v1/goals/${goal.id}/meet-checkpoint`, { method: 'POST', body: { checkpointId: 'cp_nope' } });
    assert.equal(unknownCheckpoint.status, 400);
    assert.equal(unknownCheckpoint.body.code, 'goals/unknown-checkpoint');
    const met = await req(app, `/api/v1/goals/${goal.id}/meet-checkpoint`, {
      method: 'POST', body: { checkpointId: 'cp_review', note: 'reviewed the diff' },
    });
    assert.equal(met.status, 200, JSON.stringify(met.body));
    assert.equal(met.body.goal.checkpoints.find((c) => c.id === 'cp_review').met, true);

    const note = 'Both criteria verified and the review checkpoint is met.';
    const completed = await req(app, `/api/v1/goals/${goal.id}/complete`, { method: 'POST', body: { note } });
    assert.equal(completed.status, 200, JSON.stringify(completed.body));
    assert.equal(completed.body.goal.state, 'completed');
    assert.equal(completed.body.goal.isDone, true);
    assert.equal(completed.body.goal.stateReason, note, 'the explicit completion rationale is stored');
    assert.equal(completed.body.goal.progress.percent, 100);
    assert.ok(completed.body.goal.completedAt);
    assert.equal(completed.body.goal.dispatch.allowed, false);

    // Terminal state: no force-complete, no repeat, no pause/resume/revise.
    for (const [path, body] of [['complete', { note: 'again' }], ['pause', {}], ['resume', {}]]) {
      const res = await req(app, `/api/v1/goals/${goal.id}/${path}`, { method: 'POST', body });
      assert.equal(res.status, 409, `${path} after completion`);
      assert.equal(res.body.code, 'goals/invalid-transition', `${path} code`);
    }
    const revise = await req(app, `/api/v1/goals/${goal.id}/revise`, {
      method: 'POST', body: { expectedRevision: 1, changes: { title: 'rewrite a completed goal' } },
    });
    assert.equal(revise.status, 409);
    assert.equal(revise.body.code, 'goals/invalid-transition');

    // History: immutable revision content + chronological event trail.
    const historyRes = await req(app, `/api/v1/goals/${goal.id}/history`);
    assert.equal(historyRes.status, 200, JSON.stringify(historyRes.body));
    assert.equal(historyRes.body.goalId, goal.id);
    assert.equal(historyRes.body.revisions.length, 1);
    assert.equal(historyRes.body.revisions[0].version, 1);
    assert.equal(historyRes.body.revisions[0].content.title, 'Complete the lifecycle');
    assert.ok(historyRes.body.revisions[0].contentHash);
    const types = historyRes.body.events.map((e) => e.type);
    for (const type of ['created', 'activated', 'state_changed', 'criterion_verified', 'checkpoint_met', 'completed']) {
      assert.ok(types.includes(type), `history includes the ${type} event`);
    }
    assert.equal(types[0], 'created', 'events are chronological');
    const completedEvent = historyRes.body.events.find((e) => e.type === 'completed');
    assert.equal(completedEvent.detail.note, note);
    assert.equal(completedEvent.detail.percent, 100);

    const integrity = await req(app, `/api/v1/goals/${goal.id}/integrity`);
    assert.equal(integrity.status, 200);
    assert.equal(integrity.body.ok, true);
    assert.equal(integrity.body.revisionCount, 1);

    // Archive keeps the record; restore always returns Paused (never done/active).
    const archived = await req(app, `/api/v1/goals/${goal.id}/archive`, { method: 'POST', body: { reason: 'keep for the record' } });
    assert.equal(archived.status, 200, JSON.stringify(archived.body));
    assert.equal(archived.body.goal.state, 'archived');
    assert.equal(archived.body.goal.isDone, false);
    const archivedAgain = await req(app, `/api/v1/goals/${goal.id}/archive`, { method: 'POST', body: {} });
    assert.equal(archivedAgain.status, 200);
    assert.equal(archivedAgain.body.goal.state, 'archived', 'archive is idempotent');

    const hiddenByDefault = await req(app, `/api/v1/goals?projectId=${project.id}`);
    assert.equal(hiddenByDefault.status, 200);
    assert.equal(hiddenByDefault.body.total, 0, 'archived goals stay out of the default list');
    const withArchived = await req(app, `/api/v1/goals?projectId=${project.id}&includeArchived=1`);
    assert.equal(withArchived.body.total, 1, 'includeArchived=1 makes an archived goal restorable in the UI');

    const restored = await req(app, `/api/v1/goals/${goal.id}/restore`, { method: 'POST', body: {} });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.equal(restored.body.goal.state, 'paused');
    assert.equal(restored.body.goal.isDone, false);
    assert.equal(restored.body.goal.progress.percent, 100, 'verified weight survives, but the goal is NOT done');
    const restoreAgain = await req(app, `/api/v1/goals/${goal.id}/restore`, { method: 'POST', body: {} });
    assert.equal(restoreAgain.status, 409);
    assert.equal(restoreAgain.body.code, 'goals/invalid-transition');
    assert.equal((await req(app, `/api/v1/goals?projectId=${project.id}`)).body.total, 1, 'restored goal is listed again');

    // A restored goal can resume through the existing preflight (unmet criteria do not apply at 100%).
    const resume = await req(app, `/api/v1/goals/${goal.id}/resume`, { method: 'POST', body: {} });
    assert.equal(resume.status, 200, JSON.stringify(resume.body));
    assert.equal(resume.body.goal.state, 'active');

    // Unknown goal ids are a clean 404 on every new route.
    for (const [method, path, body] of [
      ['POST', '/api/v1/goals/goal_missing/complete', { note: 'x' }],
      ['POST', '/api/v1/goals/goal_missing/archive', {}],
      ['POST', '/api/v1/goals/goal_missing/transition', { to: 'verifying' }],
      ['POST', '/api/v1/goals/goal_missing/meet-checkpoint', { checkpointId: 'cp_x' }],
      ['POST', '/api/v1/goals/goal_missing/approve', { scope: 'complete' }],
      ['GET', '/api/v1/goals/goal_missing/history', undefined],
      ['GET', '/api/v1/goals/goal_missing/integrity', undefined],
    ]) {
      const res = await req(app, path, { method, body });
      assert.equal(res.status, 404, `${method} ${path}`);
      assert.equal(res.body.code, 'goals/not-found', `${method} ${path}`);
    }
  } finally { cleanup(); }
});

test('V6.5 Goals lifecycle HTTP: no-criteria, approval gating + approve route, predecessor gating, workflow states and cancel', async () => {
  const { runtime, cleanup } = openTempRuntime();
  const { app } = runtime;
  try {
    const project = await createProject(app, 'Lifecycle gates');

    // --- no measurable criteria: cannot complete -----------------------------
    const noCriteria = await createGoal(app, project.id, { title: 'Unmeasurable', acceptanceCriteria: [] });
    assert.equal((await req(app, `/api/v1/goals/${noCriteria.id}/activate`, { method: 'POST', body: {} })).status, 200);
    assert.equal((await req(app, `/api/v1/goals/${noCriteria.id}/transition`, { method: 'POST', body: { to: 'verifying' } })).status, 200);
    const refusedNoCriteria = await req(app, `/api/v1/goals/${noCriteria.id}/complete`, { method: 'POST', body: { note: 'looks done' } });
    assert.equal(refusedNoCriteria.status, 409);
    assert.equal(refusedNoCriteria.body.code, 'goals/no-criteria');
    assert.equal((await req(app, `/api/v1/goals/${noCriteria.id}`)).body.goal.state, 'verifying');
    // approvals are refused on an auto-policy goal (goals/approval-not-required)
    const notRequired = await req(app, `/api/v1/goals/${noCriteria.id}/approve`, { method: 'POST', body: { scope: 'complete' } });
    assert.equal(notRequired.status, 409);
    assert.equal(notRequired.body.code, 'goals/approval-not-required');

    // --- owner approval required for completion --------------------------------
    const gated = await createGoal(app, project.id, {
      title: 'Owner-gated completion', acceptanceCriteria: ONE_CRITERION,
      approvalPolicy: { mode: 'owner', approvers: [], requiredFor: ['complete'] },
    });
    assert.equal((await req(app, `/api/v1/goals/${gated.id}/activate`, { method: 'POST', body: {} })).status, 200);
    await addEvidenceAndVerify(app, gated.id, 'crit_ok');
    assert.equal((await req(app, `/api/v1/goals/${gated.id}/transition`, { method: 'POST', body: { to: 'verifying' } })).status, 200);
    const approvalRefusal = await req(app, `/api/v1/goals/${gated.id}/complete`, { method: 'POST', body: { note: 'done' } });
    assert.equal(approvalRefusal.status, 409);
    assert.equal(approvalRefusal.body.code, 'goals/approval-required');
    assert.ok(approvalRefusal.body.details.blockers.some((b) => b.code === 'approval_required' && b.scope === 'complete'));

    const wrongScope = await req(app, `/api/v1/goals/${gated.id}/approve`, { method: 'POST', body: { scope: 'dispatch' } });
    assert.equal(wrongScope.status, 400);
    assert.equal(wrongScope.body.code, 'goals/invalid-input');
    const rejected = await req(app, `/api/v1/goals/${gated.id}/approve`, {
      method: 'POST', body: { scope: 'complete', decision: 'rejected', note: 'not yet' },
    });
    assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
    const rejectedRefusal = await req(app, `/api/v1/goals/${gated.id}/complete`, { method: 'POST', body: { note: 'done' } });
    assert.equal(rejectedRefusal.status, 409);
    assert.equal(rejectedRefusal.body.code, 'goals/approval-required');
    assert.ok(rejectedRefusal.body.details.blockers.some((b) => b.code === 'approval_rejected'));

    const approved = await req(app, `/api/v1/goals/${gated.id}/approve`, {
      method: 'POST', body: { scope: 'complete', decision: 'approved', note: 'verified by the owner' },
    });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.ok(approved.body.goal.approvals.some((a) => a.scope === 'complete' && a.decision === 'approved'));
    const completedGated = await req(app, `/api/v1/goals/${gated.id}/complete`, { method: 'POST', body: { note: 'owner approved' } });
    assert.equal(completedGated.status, 200, JSON.stringify(completedGated.body));
    assert.equal(completedGated.body.goal.state, 'completed');
    assert.equal((await req(app, `/api/v1/goals/${gated.id}/history`)).body.events.some((e) => e.type === 'approval_approved'), true);

    // --- predecessor must be completed -----------------------------------------
    const predecessor = await createGoal(app, project.id, { title: 'Predecessor', acceptanceCriteria: ONE_CRITERION });
    assert.equal((await req(app, `/api/v1/goals/${predecessor.id}/activate`, { method: 'POST', body: {} })).status, 200);
    const successor = await createGoal(app, project.id, { title: 'Successor', acceptanceCriteria: ONE_CRITERION });
    assert.equal((await req(app, `/api/v1/goals/${successor.id}/activate`, { method: 'POST', body: {} })).status, 200);
    const addedDependency = await req(app, `/api/v1/goals/${successor.id}/revise`, {
      method: 'POST', body: { expectedRevision: 1, changes: { dependencies: [predecessor.id] }, summary: 'wait for the predecessor' },
    });
    assert.equal(addedDependency.status, 200, JSON.stringify(addedDependency.body));
    await addEvidenceAndVerify(app, successor.id, 'crit_ok');
    assert.equal((await req(app, `/api/v1/goals/${successor.id}/transition`, { method: 'POST', body: { to: 'verifying' } })).status, 200);
    const predecessorRefusal = await req(app, `/api/v1/goals/${successor.id}/complete`, { method: 'POST', body: { note: 'all verified' } });
    assert.equal(predecessorRefusal.status, 409);
    assert.equal(predecessorRefusal.body.code, 'goals/predecessor-incomplete');
    assert.equal(predecessorRefusal.body.details.dependencies[0].goalId, predecessor.id);

    await addEvidenceAndVerify(app, predecessor.id, 'crit_ok');
    assert.equal((await req(app, `/api/v1/goals/${predecessor.id}/transition`, { method: 'POST', body: { to: 'verifying' } })).status, 200);
    assert.equal((await req(app, `/api/v1/goals/${predecessor.id}/complete`, { method: 'POST', body: { note: 'predecessor done' } })).status, 200);
    const successorDone = await req(app, `/api/v1/goals/${successor.id}/complete`, { method: 'POST', body: { note: 'predecessor is complete; done' } });
    assert.equal(successorDone.status, 200, JSON.stringify(successorDone.body));
    assert.equal(successorDone.body.goal.state, 'completed');

    // --- workflow transitions: waiting / blocked / needs_action / verifying ----
    const wf = await createGoal(app, project.id, { title: 'Workflow states', acceptanceCriteria: ONE_CRITERION });
    assert.equal((await req(app, `/api/v1/goals/${wf.id}/activate`, { method: 'POST', body: {} })).status, 200);
    const walk = [
      ['needs_action', 'needs input from the owner'],
      ['blocked', 'waiting on a dependency'],
      ['waiting', 'paused by upstream work'],
      ['verifying', 'evidence is being checked'],
      ['active', 'upstream finished'],
    ];
    for (const [to, reason] of walk) {
      const moved = await req(app, `/api/v1/goals/${wf.id}/transition`, { method: 'POST', body: { to, reason } });
      assert.equal(moved.status, 200, `transition → ${to}: ${JSON.stringify(moved.body)}`);
      assert.equal(moved.body.goal.state, to);
      assert.equal(moved.body.goal.stateReason, reason);
      assert.equal(moved.body.goal.isDone, false);
    }
    // The service transition map does not allow blocked → verifying directly.
    await req(app, `/api/v1/goals/${wf.id}/transition`, { method: 'POST', body: { to: 'blocked' } });
    const blockedToVerifying = await req(app, `/api/v1/goals/${wf.id}/transition`, { method: 'POST', body: { to: 'verifying' } });
    assert.equal(blockedToVerifying.status, 409);
    assert.equal(blockedToVerifying.body.code, 'goals/invalid-transition');
    await req(app, `/api/v1/goals/${wf.id}/transition`, { method: 'POST', body: { to: 'waiting' } });
    assert.equal((await req(app, `/api/v1/goals/${wf.id}/transition`, { method: 'POST', body: { to: 'verifying' } })).status, 200);
    // verifying → complete is the allowed edge; here criterion is unverified so gated, not silent success
    const wfComplete = await req(app, `/api/v1/goals/${wf.id}/complete`, { method: 'POST', body: { note: 'not verified yet' } });
    assert.equal(wfComplete.status, 409);
    assert.equal(wfComplete.body.code, 'goals/incomplete');

    const cancelled = await req(app, `/api/v1/goals/${wf.id}/transition`, { method: 'POST', body: { to: 'cancelled', reason: 'no longer needed' } });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.equal(cancelled.body.goal.state, 'cancelled');
    assert.equal(cancelled.body.goal.isDone, false, 'cancelled is never done');
    assert.equal(cancelled.body.goal.dispatch.allowed, false);
    const pauseCancelled = await req(app, `/api/v1/goals/${wf.id}/pause`, { method: 'POST', body: {} });
    assert.equal(pauseCancelled.status, 409);
    assert.equal(pauseCancelled.body.code, 'goals/invalid-transition');
    const completeCancelled = await req(app, `/api/v1/goals/${wf.id}/complete`, { method: 'POST', body: { note: 'force?' } });
    assert.equal(completeCancelled.status, 409);
    assert.equal(completeCancelled.body.code, 'goals/invalid-transition');
    // Cancelled can still be archived and restored → Paused (never done).
    assert.equal((await req(app, `/api/v1/goals/${wf.id}/archive`, { method: 'POST', body: {} })).status, 200);
    const restored = await req(app, `/api/v1/goals/${wf.id}/restore`, { method: 'POST', body: {} });
    assert.equal(restored.status, 200);
    assert.equal(restored.body.goal.state, 'paused');
    assert.equal(restored.body.goal.isDone, false);

    // Existing pause / resume / delete routes are preserved.
    const keep = await createGoal(app, project.id, { title: 'Pause-resume-delete', acceptanceCriteria: ONE_CRITERION });
    assert.equal((await req(app, `/api/v1/goals/${keep.id}/activate`, { method: 'POST', body: {} })).status, 200);
    const paused = await req(app, `/api/v1/goals/${keep.id}/pause`, { method: 'POST', body: { reason: 'owner pause' } });
    assert.equal(paused.status, 200);
    assert.equal(paused.body.goal.state, 'paused');
    const resumed = await req(app, `/api/v1/goals/${keep.id}/resume`, { method: 'POST', body: {} });
    assert.equal(resumed.status, 200);
    assert.equal(resumed.body.goal.state, 'active');
    const deleted = await req(app, `/api/v1/goals/${keep.id}`, { method: 'DELETE', body: { reason: 'owner delete' } });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.goal.state, 'deleted');
    const deletedHistory = await req(app, `/api/v1/goals/${keep.id}/history`);
    assert.equal(deletedHistory.status, 200, 'history survives a soft delete');
    const deletedRestore = await req(app, `/api/v1/goals/${keep.id}/restore`, { method: 'POST', body: {} });
    assert.equal(deletedRestore.status, 200);
    assert.equal(deletedRestore.body.goal.state, 'paused');
    const hard = await req(app, `/api/v1/goals/${keep.id}/delete`, { method: 'POST', body: { hard: true } });
    assert.equal(hard.status, 400);
    assert.equal(hard.body.code, 'goals/hard-delete-forbidden');
  } finally { cleanup(); }
});

test('V6.5 Goals lifecycle HTTP: state moves hold + release attached queued prompts; archive holds; resume releases after restore', async () => {
  const { runtime, cleanup } = openTempRuntime();
  const { app } = runtime;
  try {
    const project = await createProject(app, 'Lifecycle prompt holds');
    const goal = await createGoal(app, project.id, {
      title: 'Gate prompt dispatch', acceptanceCriteria: ONE_CRITERION,
    });
    assert.equal((await req(app, `/api/v1/goals/${goal.id}/activate`, { method: 'POST', body: {} })).status, 200);

    const promptRes = await req(app, '/api/v1/prompts', {
      method: 'POST', body: { projectId: project.id, promptText: 'work attached to the goal', goalId: goal.id },
    });
    assert.equal(promptRes.status, 201, JSON.stringify(promptRes.body));
    const promptId = promptRes.body.id;
    assert.equal(promptRes.body.status, 'queued');

    const getPrompt = async () => {
      const res = await req(app, `/api/v1/prompts/${promptId}?projectId=${project.id}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body;
    };

    // active → verifying: new dispatch is frozen, the queued prompt moves to waiting with a hold.
    const verifying = await req(app, `/api/v1/goals/${goal.id}/transition`, { method: 'POST', body: { to: 'verifying' } });
    assert.equal(verifying.status, 200, JSON.stringify(verifying.body));
    assert.equal(verifying.body.heldPromptCount, 1, 'leaving Active holds attached queued prompts immediately');
    let prompt = await getPrompt();
    assert.equal(prompt.status, 'waiting');
    assert.equal(prompt.blockedReasons.some((r) => r.code === 'goal_not_active' && r.goalId === goal.id), true);
    const meta = JSON.parse(prompt.metadata_json || '{}');
    assert.ok(meta.goalHold && meta.goalHold[goal.id], 'the waiting prompt carries the goal hold');

    // verifying → active: the hold is released and the prompt returns to queued.
    const backToActive = await req(app, `/api/v1/goals/${goal.id}/transition`, { method: 'POST', body: { to: 'active' } });
    assert.equal(backToActive.status, 200, JSON.stringify(backToActive.body));
    assert.equal(backToActive.body.releasedPromptCount, 1);
    prompt = await getPrompt();
    assert.equal(prompt.status, 'queued');

    // complete holds; restore keeps it paused/held; resume releases.
    await addEvidenceAndVerify(app, goal.id, 'crit_ok');
    const reverifying = await req(app, `/api/v1/goals/${goal.id}/transition`, { method: 'POST', body: { to: 'verifying' } });
    assert.equal(reverifying.status, 200, JSON.stringify(reverifying.body));
    assert.equal(reverifying.body.heldPromptCount, 1, 'verifying holds the re-queued prompt again');
    const completed = await req(app, `/api/v1/goals/${goal.id}/complete`, { method: 'POST', body: { note: 'verified' } });
    assert.equal(completed.status, 200, JSON.stringify(completed.body));
    assert.equal(completed.body.heldPromptCount, 0, 'the prompt was already held by the verifying transition');
    assert.equal((await getPrompt()).status, 'waiting');

    const archived = await req(app, `/api/v1/goals/${goal.id}/archive`, { method: 'POST', body: { reason: 'record only' } });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.goal.state, 'archived');
    const restored = await req(app, `/api/v1/goals/${goal.id}/restore`, { method: 'POST', body: {} });
    assert.equal(restored.status, 200);
    assert.equal(restored.body.goal.state, 'paused');
    assert.equal((await getPrompt()).status, 'waiting', 'restore never auto-dispatches or auto-releases');
    const resumed = await req(app, `/api/v1/goals/${goal.id}/resume`, { method: 'POST', body: {} });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.releasedPromptCount, 1);
    assert.equal((await getPrompt()).status, 'queued');

    // A second prompt on an ACTIVE goal + archive also holds, then cancel-by-transition holds too.
    const prompt2 = await req(app, '/api/v1/prompts', {
      method: 'POST', body: { projectId: project.id, promptText: 'second attached prompt', goalId: goal.id },
    });
    assert.equal(prompt2.status, 201, JSON.stringify(prompt2.body));
    assert.equal(prompt2.body.status, 'queued');
    const archived2 = await req(app, `/api/v1/goals/${goal.id}/archive`, { method: 'POST', body: {} });
    assert.equal(archived2.status, 200);
    assert.equal(archived2.body.heldPromptCount, 2, 'archive holds every attached queued prompt');
    const p2 = await req(app, `/api/v1/prompts/${prompt2.body.id}?projectId=${project.id}`);
    assert.equal(p2.body.status, 'waiting');
    assert.ok(JSON.parse(p2.body.metadata_json || '{}').goalHold[goal.id]);
    assert.equal((await getPrompt()).status, 'waiting');

    // restore → paused → resume → active releases it again.
    assert.equal((await req(app, `/api/v1/goals/${goal.id}/restore`, { method: 'POST', body: {} })).status, 200);
    const resumed2 = await req(app, `/api/v1/goals/${goal.id}/resume`, { method: 'POST', body: {} });
    assert.equal(resumed2.status, 200, JSON.stringify(resumed2.body));
    assert.equal(resumed2.body.releasedPromptCount, 2);
    const p2After = await req(app, `/api/v1/prompts/${prompt2.body.id}?projectId=${project.id}`);
    assert.equal(p2After.body.status, 'queued');
    assert.equal((await getPrompt()).status, 'queued');
  } finally { cleanup(); }
});

test('V6.5 Goals lifecycle HTTP: unauthorized actors are refused (service membership + signed-out auth gate)', async () => {
  const { runtime, cleanup } = openTempRuntime();
  try {
    const { app, db, goals, bootstrap } = runtime;
    const project = await createProject(app, 'Lifecycle authz');
    const goal = await createGoal(app, project.id, {
      title: 'Authz goal', acceptanceCriteria: ONE_CRITERION,
      approvalPolicy: { mode: 'owner', approvers: [], requiredFor: ['complete'] },
    });
    assert.equal((await req(app, `/api/v1/goals/${goal.id}/activate`, { method: 'POST', body: {} })).status, 200);

    // A plain member of the same organization may read (history/proof) but may
    // never mutate via any lifecycle method (403 goals/forbidden).
    const owner = db.prepare('SELECT id, tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
    const workspace = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(goal.workspaceId);
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run('u_lifecycle_member', owner.tenant_id, 'lifecycle-member@example.invalid', 'Lifecycle Member', 'engineer', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(workspace.org_id, 'u_lifecycle_member', 'engineer');

    assert.equal(goals.get({ goalId: goal.id, actorId: 'u_lifecycle_member' }).id, goal.id, 'a member can read the goal');
    assert.equal(goals.history({ goalId: goal.id, actorId: 'u_lifecycle_member' }).goalId, goal.id, 'a member can read history');
    assert.equal(goals.verifyIntegrity({ goalId: goal.id, actorId: 'u_lifecycle_member' }).ok, true);

    for (const [label, fn] of [
      ['transition', () => goals.transition({ goalId: goal.id, actorId: 'u_lifecycle_member', to: 'verifying' })],
      ['complete', () => goals.complete({ goalId: goal.id, actorId: 'u_lifecycle_member', note: 'nope' })],
      ['archive', () => goals.archive({ goalId: goal.id, actorId: 'u_lifecycle_member', reason: 'nope' })],
      ['restore', () => goals.restore({ goalId: goal.id, actorId: 'u_lifecycle_member' })],
      ['meetCheckpoint', () => goals.meetCheckpoint({ goalId: goal.id, actorId: 'u_lifecycle_member', checkpointId: 'cp_x' })],
      ['approve', () => goals.approve({ goalId: goal.id, actorId: 'u_lifecycle_member', scope: 'complete' })],
      ['delete', () => goals.delete({ goalId: goal.id, actorId: 'u_lifecycle_member' })],
    ]) {
      assert.throws(fn, (error) => error?.name === 'GoalError' && error.code === 'goals/forbidden' && error.status === 403, `${label} must be forbidden for a plain member`);
    }
    assert.equal(goals.get({ goalId: goal.id, actorId: bootstrap.owner.id }).state, 'active', 'no refused mutation changed state');

    // A non-member cannot even read: 404 goals/not-found (no existence oracle).
    for (const [label, fn] of [
      ['get', () => goals.get({ goalId: goal.id, actorId: 'u_lifecycle_stranger' })],
      ['history', () => goals.history({ goalId: goal.id, actorId: 'u_lifecycle_stranger' })],
      ['integrity', () => goals.verifyIntegrity({ goalId: goal.id, actorId: 'u_lifecycle_stranger' })],
    ]) {
      assert.throws(fn, (error) => error?.name === 'GoalError' && error.code === 'goals/not-found' && error.status === 404, `${label} must be not-found for a non-member`);
    }
  } finally { cleanup(); }

  // Auth-configured runtime: the existing /api/v1/goals/:id gate covers every
  // new lifecycle route — no session cookie → 401 auth/not-signed-in before
  // any handler/GoalService code runs.
  const ENV_KEYS = ['SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI', 'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL'];
  const saved = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
  const authRuntime = (() => {
    process.env.SHALL_GOOGLE_CLIENT_ID = '1234567890-w119test.apps.googleusercontent.com';
    process.env.SHALL_GOOGLE_CLIENT_SECRET = 'w119-test-only-client-secret';
    process.env.SHALL_GOOGLE_REDIRECT_URI = 'http://127.0.0.1:43119/api/v1/auth/google/callback';
    delete process.env.SHALL_AUTH_TEST_IDP; delete process.env.SHALL_AUTH_TEST_DATA;
    delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL;
    return createApp({ dbPath: ':memory:', autoStartScheduler: false });
  })();
  try {
    const status = await (await authRuntime.app.request('http://localhost/api/v1/auth/status')).json();
    assert.equal(status.configured, true, 'Google auth is configured for this gate check');
    for (const [method, path, body] of [
      ['POST', '/api/v1/goals/goal_x/transition', { to: 'verifying' }],
      ['POST', '/api/v1/goals/goal_x/complete', { note: 'nope' }],
      ['POST', '/api/v1/goals/goal_x/archive', {}],
      ['POST', '/api/v1/goals/goal_x/restore', {}],
      ['POST', '/api/v1/goals/goal_x/meet-checkpoint', { checkpointId: 'cp_x' }],
      ['POST', '/api/v1/goals/goal_x/approve', { scope: 'complete' }],
      ['GET', '/api/v1/goals/goal_x/history', undefined],
      ['GET', '/api/v1/goals/goal_x/integrity', undefined],
    ]) {
      const res = await authRuntime.app.request(`http://localhost${path}`, {
        method, headers: body === undefined ? {} : { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      assert.equal(res.status, 401, `${method} ${path} must be gated`);
      assert.equal((await res.json()).code, 'auth/not-signed-in', `${method} ${path} code`);
    }
  } finally {
    try { authRuntime.db.close(); } catch { /* already closed */ }
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

// ---------------------------------------------------------------------------
// UI (static source assertions). Behaviour is exercised in the VM test below.
// ---------------------------------------------------------------------------
test('V6.5 Goals lifecycle UI: detail/strips offer state-appropriate Complete / Archive / Restore / History and confirm honestly', () => {
  for (const route of ['/transition', '/complete', '/archive', '/restore', '/history', '/integrity', '/meet-checkpoint', '/approve']) {
    assert.ok(CLIENT_SOURCE.includes(route), `client wires the ${route} goal route`);
  }
  const detail = CLIENT_SOURCE.slice(CLIENT_SOURCE.indexOf('function renderGoalDetailModal('), CLIENT_SOURCE.indexOf('async function openGoalDetailModal('));
  assert.ok(detail.includes('data-goal-complete='), 'detail offers Complete');
  assert.ok(detail.includes('data-goal-archive='), 'detail offers Archive');
  assert.ok(detail.includes('data-goal-restore='), 'detail offers Restore');
  assert.ok(detail.includes('data-goal-history='), 'detail offers History');
  assert.ok(detail.includes('goalWorkflowButtonsHtml'), 'detail renders the legal workflow transitions');
  assert.ok(CLIENT_SOURCE.includes('GOAL_WORKFLOW_FROM'), 'client mirrors the service transition map, not an invented one');
  const strip = CLIENT_SOURCE.slice(CLIENT_SOURCE.indexOf('function goalStripLifecycleButtonsHtml('), CLIENT_SOURCE.indexOf('function goalConversationStripHtml('));
  for (const attr of ['data-goal-complete', 'data-goal-archive', 'data-goal-restore', 'data-goal-history']) assert.ok(strip.includes(attr), `strips include ${attr}`);
  assert.ok(CLIENT_SOURCE.includes('function openGoalCompleteModal('), 'complete has a dedicated confirm dialog');
  assert.ok(CLIENT_SOURCE.includes('function openGoalArchiveModal('), 'archive has a dedicated confirm dialog');
  assert.ok(CLIENT_SOURCE.includes('function openGoalRestoreModal('), 'restore has a dedicated confirm dialog');
  assert.ok(CLIENT_SOURCE.includes('function openGoalHistoryModal('), 'history has a dedicated dialog');
  assert.ok(CLIENT_SOURCE.includes('function showGoalRefusalModal('), 'refusals use an honest refusal dialog');
  const complete = CLIENT_SOURCE.slice(CLIENT_SOURCE.indexOf('function openGoalCompleteModal('), CLIENT_SOURCE.indexOf('function openGoalArchiveModal('));
  assert.ok(complete.includes('Completion rationale'), 'completion requires an explicit rationale field');
  assert.ok(complete.includes('goalProgressHtml('), 'the completion dialog reuses the verified-progress bar (no fake %)');
  assert.ok(complete.includes('Assessing scope') || CLIENT_SOURCE.includes('Assessing scope'), 'criteria-empty goals render Assessing scope, not a %');
  assert.ok(CLIENT_SOURCE.includes('data-goal-meet-checkpoint='), 'checkpoints can be met from the detail dialog');
  assert.ok(CLIENT_SOURCE.includes('data-goal-approve-scope='), 'gated approvals can be granted from the detail dialog');
  assert.ok(CLIENT_SOURCE.includes('goals/incomplete') && CLIENT_SOURCE.includes('goals/checkpoint-unmet') && CLIENT_SOURCE.includes('goals/approval-required') && CLIENT_SOURCE.includes('goals/invalid-transition'), 'completion refusal codes are handled explicitly');
  assert.ok(CLIENT_SOURCE.includes('function goalHistoryEventText('), 'history events are rendered as readable entries');
  assert.ok(CLIENT_SOURCE.includes('goal-history-revision'), 'history revisions are rendered');
  assert.ok(CLIENT_SOURCE.includes('goalHistoryIntegrityHtml'), 'history shows the integrity check result');
  assert.ok(STYLE_SOURCE.includes('.goal-history-list') && STYLE_SOURCE.includes('.goal-history-event') && STYLE_SOURCE.includes('.goal-workflow-actions'), 'lifecycle dialog styles exist with theme tokens');
  assert.ok(STYLE_SOURCE.includes('.goal-refusal'), 'refusal dialog styling exists');
  assert.ok(CLIENT_SOURCE.includes('data-goal-history=') && CLIENT_SOURCE.includes('openGoalHistoryModal'), 'history is wired in click delegation');
  // delete / pause / resume / activate / edit remain wired.
  for (const attr of ['data-goal-pause', 'data-goal-resume', 'data-goal-activate', 'data-goal-delete', 'data-goal-edit', 'data-goal-progress']) {
    assert.ok(CLIENT_SOURCE.includes(attr), `existing goal control preserved: ${attr}`);
  }
});

// ---------------------------------------------------------------------------
// VM harness (adapted from the v65 queue/goals UI VM): real client source with
// imports stripped, DOM shim + fetch mock. No live server is started.
// ---------------------------------------------------------------------------
function createHarness(options = {}) {
  const elements = new Map();
  const missingSelectors = new Set(['#v3-header-tabs', '#v3-workspace-picker', '#v3-nav-alert', '#v3-route-status', '#v3-nav-style']);
  const focusedIds = [];
  let document;
  const register = (selector, el) => elements.set(selector, el);
  function makeElement(tag) {
    const listeners = new Map();
    const classes = new Set();
    let id = '';
    const el = {
      tagName: String(tag).toUpperCase(),
      innerHTML: '', textContent: '', value: '', hidden: false, className: '', disabled: false,
      style: {}, dataset: {}, scrollHeight: 0, scrollTop: 0, clientHeight: 0, offsetParent: null,
      firstChild: null, parentNode: null, checked: false, inert: false, selectionStart: 0, selectionEnd: 0,
      classList: {
        add(...names) { names.forEach((name) => classes.add(name)); },
        remove(...names) { names.forEach((name) => classes.delete(name)); },
        toggle(name, force) { const on = force === undefined ? !classes.has(name) : Boolean(force); if (on) classes.add(name); else classes.delete(name); return on; },
        contains(name) { return classes.has(name); },
      },
      setAttribute(name, value) { this[`attr:${name}`] = String(value); },
      getAttribute(name) { return this[`attr:${name}`] ?? null; },
      removeAttribute(name) { delete this[`attr:${name}`]; },
      addEventListener(type, fn) { const arr = listeners.get(type) || []; arr.push(fn); listeners.set(type, arr); },
      removeEventListener() {},
      dispatch(type, event = {}) { for (const fn of listeners.get(type) || []) fn(event); },
      appendChild() {}, insertBefore() {}, remove() {},
      focus() { focusedIds.push(el.id); if (document) document.activeElement = el; },
      blur() {}, click() {}, scrollIntoView() {},
      setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
      querySelector() { return null; }, querySelectorAll() { return []; },
      closest() { return null; }, contains() { return false; },
      getBoundingClientRect() { return { left: 12, top: 700, bottom: 740, right: 200, width: 188, height: 40 }; },
    };
    Object.defineProperty(el, 'id', {
      enumerable: true,
      get() { return id; },
      set(value) { id = value; if (value) register(`#${value}`, el); },
    });
    return el;
  }

  for (const id of ['v3-modal', 'v3-palette', 'v3-toast']) { const el = makeElement('div'); el.id = id; el.hidden = true; }
  const pageTitle = makeElement('title');
  function getOrCreate(selector) {
    if (elements.has(selector)) return elements.get(selector);
    if (missingSelectors.has(selector)) return null;
    const el = makeElement('div');
    el.id = selector.startsWith('#') ? selector.slice(1) : '';
    register(selector, el);
    return el;
  }
  const documentListeners = new Map();
  document = {
    documentElement: { lang: 'en', dir: 'ltr', dataset: {}, clientWidth: 1200, clientHeight: 800 },
    body: makeElement('body'), head: makeElement('head'), title: pageTitle,
    activeElement: null,
    createElement(tag) { return makeElement(tag); },
    querySelector(selector) { return getOrCreate(selector); },
    querySelectorAll() { return []; },
    getElementById(id) { return getOrCreate(`#${id}`); },
    addEventListener(type, fn) { const arr = documentListeners.get(type) || []; arr.push(fn); documentListeners.set(type, arr); },
    dispatch(type, event) { for (const fn of documentListeners.get(type) || []) fn(event); },
  };

  const loc = { pathname: '/v3', search: '', hash: '', href: 'http://127.0.0.1:3995/v3', origin: 'http://127.0.0.1:3995' };
  loc.assign = () => {}; loc.reload = () => {};
  function setUrl(value) {
    const u = new URL(value, 'http://127.0.0.1:3995');
    loc.pathname = u.pathname; loc.search = u.search; loc.hash = u.hash; loc.href = u.href; loc.origin = u.origin;
  }
  setUrl(options.url || '/v3');

  const storage = new Map(Object.entries(options.storage || {}));
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
    get length() { return storage.size; },
    key(index) { return [...storage.keys()][index] ?? null; },
  };
  const historyCalls = [];
  const history = {
    pushState(_state, _title, url) { historyCalls.push(['push', url]); setUrl(url); },
    replaceState(_state, _title, url) { historyCalls.push(['replace', url]); setUrl(url); },
    back() {}, forward() {},
  };

  const model = {
    workspaces: options.workspaces ?? [{ id: 'w1', name: 'Alpha', isDefault: true, status: 'active' }],
    projects: options.projects ?? [{ id: 'p1', workspaceId: 'w1', name: 'Alpha One' }],
    conversations: options.conversations ?? [{ id: 'c1', projectId: 'p1', title: 'First chat', folder: null }],
    messages: options.messages ?? [],
    runs: options.runs ?? [],
    goals: options.goals ?? [],
    postedPrompts: [], patchedPrompts: [], deletedPrompts: [], restoreCalls: [], sendNowCalls: [],
    createdGoals: [], revisedGoals: [], attached: [], detached: [], goalActions: [],
    queuePatchError: null, queueDeleteError: null, restoreError: null, sendNowErrors: {}, goalErrors: {},
    nextPromptId: 1,
  };
  function jsonResponse(payload, status = 200) {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return { ok: status >= 200 && status < 300, status, async text() { return text; } };
  }
  function respond(spec) {
    if (spec === undefined) return jsonResponse({ error: 'not found' }, 404);
    if (spec instanceof Error) throw spec;
    if (typeof spec === 'number') return jsonResponse({ error: `HTTP ${spec}` }, spec);
    if (spec && typeof spec === 'object' && ('httpStatus' in spec || 'body' in spec)) return jsonResponse(spec.body === undefined ? {} : spec.body, spec.httpStatus ?? 200);
    return jsonResponse(spec, 200);
  }
  const calls = [];
  const fetchCalls = [];
  const counts = () => {
    const c = { running: 0, queued: 0, waiting: 0 };
    for (const r of model.runs) if (!r.tombstoned && c[r.status] !== undefined) c[r.status] += 1;
    return c;
  };
  const visibleRuns = () => model.runs.filter((r) => !r.tombstoned);
  const findGoal = (id) => model.goals.find((g) => g.id === id) || null;
  const goalProgressPayload = (g) => ({
    goalId: g.id, state: g.state, isDone: g.state === 'completed', progress: g.progress ?? { assessing: true, percent: null },
    acceptanceCriteria: g.acceptanceCriteria ?? [], checkpoints: g.checkpoints ?? [], roundGuard: g.roundGuard ?? { maxRounds: 25, roundsUsed: 0 },
    dispatch: g.dispatch ?? { allowed: g.state === 'active', reasons: [] }, revision: g.revision ?? { number: 1 },
    proof: g.proof ?? { goalId: g.id, state: g.state, isDone: false, progress: g.progress ?? {}, criteria: [], evidence: [], verifications: [], checkpoints: [], checkpointEvents: [], approvals: [], acceptedResults: [] },
  });

  async function fetchMock(path, opts = {}) {
    const raw = String(path);
    fetchCalls.push(raw);
    let parsedBody = null; if (typeof opts.body === 'string') { try { parsedBody = JSON.parse(opts.body); } catch { parsedBody = opts.body; } }
    const method = (opts.method || 'GET').toUpperCase();
    calls.push({ path: raw, method, body: parsedBody });
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const pathname = u.pathname;
    if (options.onFetch) {
      const out = await options.onFetch({ pathname, method, body: parsedBody, u, model });
      if (out !== undefined) return respond(out);
    }
    if (pathname === '/api/v1/workspaces') return jsonResponse({ workspaces: model.workspaces });
    if (pathname === '/api/v1/projects') {
      const workspaceId = u.searchParams.get('workspaceId');
      if (!workspaceId) return jsonResponse({ error: 'workspaceId required' }, 400);
      return jsonResponse({ projects: model.projects.filter((p) => p.workspaceId === workspaceId) });
    }
    if (pathname === '/api/v1/conversations') return jsonResponse({ projectId: u.searchParams.get('projectId'), conversations: model.conversations });
    if (/^\/api\/v1\/conversations\/[^/]+\/messages$/.test(pathname)) {
      const id = decodeURIComponent(pathname.split('/')[5]);
      return jsonResponse({ messages: model.messages, conversation: model.conversations.find((c) => c.id === id) || { id } });
    }
    if (pathname === '/api/v1/permissions/status') return jsonResponse({ activeGrants: [] });
    if (pathname === '/api/v1/inbox') return jsonResponse({ counts: { open: 0 }, items: [] });
    if (pathname === '/api/v1/workforce/roles') return jsonResponse({ roles: [] });
    if (pathname === '/api/v1/models') return jsonResponse({ models: [] });
    if (pathname === '/api/v1/game-studio/games') return jsonResponse({ games: [] });
    if (pathname === '/api/v1/game-studio/engines') return jsonResponse({ engines: [] });
    if (pathname === '/api/v1/game-studio/creative-providers') return jsonResponse({ providers: [] });

    if (pathname === '/api/v1/prompts' && method === 'GET') {
      const c = counts();
      return jsonResponse({ projectId: u.searchParams.get('projectId'), runs: visibleRuns(), queued: c.queued, waiting: c.waiting, running: c.running, total: visibleRuns().length });
    }
    if (pathname === '/api/v1/prompts' && method === 'POST') {
      model.postedPrompts.push(parsedBody);
      const id = `pr_new_${model.nextPromptId++}`;
      const created = { id, promptId: id, conversationId: parsedBody.conversationId || 'c_new', projectId: parsedBody.projectId, status: parsedBody.queueOnly ? 'waiting' : 'queued' };
      return jsonResponse(created, 201);
    }
    let m = pathname.match(/^\/api\/v1\/prompts\/([^/]+)\/queue$/);
    if (m && method === 'PATCH') {
      const id = decodeURIComponent(m[1]);
      if (model.queuePatchError) return respond(model.queuePatchError);
      model.patchedPrompts.push({ id, body: parsedBody });
      const row = model.runs.find((r) => r.id === id);
      const version = Number(parsedBody.expectedRevision) + 1;
      if (row) { if (parsedBody.promptText !== undefined) row.prompt_text = parsedBody.promptText; if (parsedBody.title !== undefined) row.title = parsedBody.title; row.version = version; }
      return jsonResponse({ changed: true, promptId: id, version, expectedRevision: parsedBody.expectedRevision, status: 'queued', prompt: { id, promptText: parsedBody.promptText ?? row?.prompt_text ?? '', title: parsedBody.title ?? row?.title ?? null, status: 'queued', version }, queuePosition: row?.queuePosition ?? 1, counts: counts() });
    }
    if (m && method === 'DELETE') {
      const id = decodeURIComponent(m[1]);
      if (model.queueDeleteError) return respond(model.queueDeleteError);
      model.deletedPrompts.push({ id, body: parsedBody });
      const row = model.runs.find((r) => r.id === id);
      if (row) { row.tombstoned = true; row.status = 'cancelled'; row.version = Number(row.version ?? 1) + 1; }
      const expiresAt = new Date(Date.now() + 60000).toISOString();
      return jsonResponse({ deleted: true, promptId: id, version: row?.version ?? 1, tombstone: { id: `qt_${id}`, expiresAt, priorStatus: 'queued' }, undoToken: `qt_${id}`, undoWindowMs: 60000, counts: counts(), remainingOrder: [] });
    }
    m = pathname.match(/^\/api\/v1\/prompts\/([^/]+)\/queue\/restore$/);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]);
      if (model.restoreError) return respond(model.restoreError);
      model.restoreCalls.push({ id, body: parsedBody });
      const row = model.runs.find((r) => r.id === id);
      if (row) { row.tombstoned = false; row.status = 'queued'; row.version = Number(row.version ?? 1) + 1; }
      return jsonResponse({ restored: true, promptId: id, status: 'queued', priorStatus: 'queued', version: row?.version ?? 1, held: false, blockedReasons: [], queuePosition: 1, counts: counts(), remainingOrder: [] });
    }
    m = pathname.match(/^\/api\/v1\/prompts\/([^/]+)\/send-now$/);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]);
      const onBusy = parsedBody?.onBusy || 'block';
      if (model.sendNowErrors[onBusy]) return respond(model.sendNowErrors[onBusy]);
      model.sendNowCalls.push({ id, body: parsedBody });
      const row = model.runs.find((r) => r.id === id);
      // 'next' leaves the prompt queued; 'parallel' keeps the original queued;
      // a direct claim or a replace claim leaves the selected prompt running.
      if (row && (onBusy === 'block' || onBusy === 'replace')) row.status = 'running';
      const response = onBusy === 'next' ? { action: 'run_next_pending', accepted: true, promptId: id, status: row?.status || 'queued', queuePosition: 1, waitingFor: ['pr_running'], counts: counts() }
        : onBusy === 'parallel' ? { action: 'parallel_fork', sent: true, promptId: id, forkPromptId: 'pr_fork', fork: { id: 'pr_fork' }, originalPromptId: id, originalPromptStatus: 'queued', counts: counts(), remainingOrder: [] }
          : onBusy === 'replace' ? { action: 'replaced_and_claimed', replacedPromptId: 'pr_old', sent: true, promptId: id, status: 'running', counts: counts(), remainingOrder: [] }
            : { action: 'claimed', sent: true, promptId: id, status: 'running', leaseOwner: 'test', queuePosition: null, counts: counts(), remainingOrder: [] };
      return jsonResponse(response, onBusy === 'next' ? 202 : 200);
    }
    m = pathname.match(/^\/api\/v1\/prompts\/([^/]+)$/);
    if (m && method === 'GET') {
      const row = model.runs.find((r) => r.id === decodeURIComponent(m[1]));
      return row ? jsonResponse(row) : jsonResponse({ error: 'not found' }, 404);
    }

    if (pathname === '/api/v1/goals' && method === 'GET') {
      const stateFilter = u.searchParams.get('state');
      if (stateFilter === 'deleted') {
        const deleted = model.goals.filter((g) => g.state === 'deleted');
        return jsonResponse({ items: deleted, total: deleted.length });
      }
      const items = model.goals.filter((g) => g.state !== 'deleted');
      return jsonResponse({ items, total: items.length });
    }
    if (pathname === '/api/v1/goals' && method === 'POST') {
      model.createdGoals.push(parsedBody);
      const criteria = (parsedBody.acceptanceCriteria || []).map((c, i) => ({ id: c.id || `crit_new_${i}`, text: c.text, weight: c.weight ?? 1, status: 'unverified' }));
      const goal = {
        id: `goal_new_${model.createdGoals.length}`, projectId: parsedBody.projectId, title: parsedBody.title, objective: parsedBody.objective,
        state: 'draft', stateLabel: 'Draft', priority: parsedBody.priority || 'normal', acceptanceCriteria: criteria,
        checkpoints: [], attachments: [], revision: { number: 1 }, roundGuard: { maxRounds: parsedBody.maxRounds || 25, roundsUsed: 0 },
        progress: { assessing: criteria.length === 0, percent: null, criteriaVerified: 0, criteriaTotal: criteria.length },
        dispatch: { allowed: false, reasons: [{ code: 'goal_not_active', message: 'goal is draft; only an active goal may dispatch', state: 'draft' }] },
      };
      model.goals.push(goal);
      return jsonResponse({ goal }, 201);
    }
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)\/progress$/);
    if (m && method === 'GET') {
      const g = findGoal(decodeURIComponent(m[1]));
      if (!g) return jsonResponse({ error: 'goal not found' }, 404);
      return jsonResponse(goalProgressPayload(g));
    }
    for (const [action, mutate] of [
      ['activate', (g) => { g.state = 'active'; g.stateLabel = 'Active'; return { goal: g, releasedPromptCount: 1 }; }],
      ['pause', (g) => { g.state = 'paused'; g.stateLabel = 'Paused'; return { goal: g, heldPromptCount: 2 }; }],
      ['resume', (g) => { g.state = 'active'; g.stateLabel = 'Active'; return { goal: g, releasedPromptCount: 1 }; }],
    ]) {
      m = pathname.match(new RegExp(`^/api/v1/goals/([^/]+)/${action}$`));
      if (m && method === 'POST') {
        const id = decodeURIComponent(m[1]);
        model.goalActions.push({ id, action, body: parsedBody });
        if (model.goalErrors[action]) return respond(model.goalErrors[action]);
        const g = findGoal(id);
        if (!g) return jsonResponse({ error: 'goal not found' }, 404);
        return jsonResponse(mutate(g));
      }
    }
    // --- V6.5 Goals lifecycle completeness routes (VM mock) -----------------
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)\/complete$/);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]); const g = findGoal(id);
      if (!g) return jsonResponse({ error: 'goal not found', code: 'goals/not-found' }, 404);
      model.goalActions.push({ id, action: 'complete', body: parsedBody });
      if (model.goalErrors.complete) return respond(model.goalErrors.complete);
      g.state = 'completed'; g.stateLabel = 'Completed'; g.isDone = true;
      g.stateReason = parsedBody?.note ?? null; g.completedAt = '2026-12-22T00:00:00.000Z';
      return jsonResponse({ goal: g, heldPromptCount: 0 });
    }
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)\/archive$/);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]); const g = findGoal(id);
      if (!g) return jsonResponse({ error: 'goal not found', code: 'goals/not-found' }, 404);
      model.goalActions.push({ id, action: 'archive', body: parsedBody });
      if (model.goalErrors.archive) return respond(model.goalErrors.archive);
      g.state = 'archived'; g.stateLabel = 'Archived'; g.isDone = false;
      g.archivedAt = '2026-12-22T00:00:00.000Z';
      return jsonResponse({ goal: g, heldPromptCount: 1 });
    }
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)\/restore$/);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]); const g = findGoal(id);
      if (!g) return jsonResponse({ error: 'goal not found', code: 'goals/not-found' }, 404);
      model.goalActions.push({ id, action: 'restore', body: parsedBody });
      if (model.goalErrors.restore) return respond(model.goalErrors.restore);
      g.state = 'paused'; g.stateLabel = 'Paused'; g.isDone = false; g.pausedAt = '2026-12-22T00:00:00.000Z';
      return jsonResponse({ goal: g });
    }
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)\/transition$/);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]); const g = findGoal(id);
      if (!g) return jsonResponse({ error: 'goal not found', code: 'goals/not-found' }, 404);
      model.goalActions.push({ id, action: 'transition', body: parsedBody });
      if (model.goalErrors.transition) return respond(model.goalErrors.transition);
      const labels = { active: 'Active', waiting: 'Waiting', blocked: 'Blocked', needs_action: 'Needs action', verifying: 'Verifying', cancelled: 'Cancelled' };
      const to = parsedBody?.to;
      g.state = to; g.stateLabel = labels[to] || to; g.isDone = false; g.stateReason = parsedBody?.reason ?? null;
      return jsonResponse({
        goal: g,
        heldPromptCount: to === 'active' ? 0 : 1,
        releasedPromptCount: to === 'active' ? 1 : 0,
      });
    }
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)\/meet-checkpoint$/);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]); const g = findGoal(id);
      if (!g) return jsonResponse({ error: 'goal not found', code: 'goals/not-found' }, 404);
      model.goalActions.push({ id, action: 'meet-checkpoint', body: parsedBody });
      if (model.goalErrors['meet-checkpoint']) return respond(model.goalErrors['meet-checkpoint']);
      const cp = (g.checkpoints || []).find((c) => c.id === parsedBody?.checkpointId);
      if (!cp) return jsonResponse({ error: 'checkpoint is not part of the current revision', code: 'goals/unknown-checkpoint' }, 400);
      cp.met = true;
      return jsonResponse({ goal: g });
    }
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)\/approve$/);
    if (m && method === 'POST') {
      const id = decodeURIComponent(m[1]); const g = findGoal(id);
      if (!g) return jsonResponse({ error: 'goal not found', code: 'goals/not-found' }, 404);
      model.goalActions.push({ id, action: 'approve', body: parsedBody });
      if (model.goalErrors.approve) return respond(model.goalErrors.approve);
      g.approvals = g.approvals || [];
      g.approvals.push({ id: `gapr_${g.approvals.length + 1}`, scope: parsedBody?.scope, decision: parsedBody?.decision || 'approved', note: parsedBody?.note || null, revisionNumber: g.revision?.number ?? 1 });
      return jsonResponse({ goal: g });
    }
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)\/history$/);
    if (m && method === 'GET') {
      const id = decodeURIComponent(m[1]);
      if (model.goalErrors.history) return respond(model.goalErrors.history);
      model.historyCalls = (model.historyCalls || 0) + 1;
      return jsonResponse(model.history || { goalId: id, revisions: [], events: [] });
    }
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)\/integrity$/);
    if (m && method === 'GET') {
      const id = decodeURIComponent(m[1]);
      if (model.goalErrors.integrity) return respond(model.goalErrors.integrity);
      return jsonResponse(model.integrity || { goalId: id, ok: true, errors: [], revisionCount: 1, currentRevision: 1 });
    }
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)\/revise$/);
    if (m && method === 'POST') {
      const g = findGoal(decodeURIComponent(m[1]));
      if (!g) return jsonResponse({ error: 'goal not found' }, 404);
      model.revisedGoals.push({ id: g.id, body: parsedBody });
      if (model.goalErrors.revise) return respond(model.goalErrors.revise);
      const changes = parsedBody.changes || {};
      if (changes.title) g.title = changes.title;
      if (changes.objective) g.objective = changes.objective;
      if (changes.acceptanceCriteria) g.acceptanceCriteria = changes.acceptanceCriteria.map((c, i) => ({ id: c.id || `crit_${i}`, text: c.text, weight: c.weight ?? 1, status: 'unverified' }));
      if (changes.priority) g.priority = changes.priority;
      if (changes.maxRounds) g.roundGuard = { ...(g.roundGuard || { roundsUsed: 0 }), maxRounds: changes.maxRounds };
      if ('deadlineAt' in changes) g.deadlineAt = changes.deadlineAt;
      g.revision = { number: Number(g.revision?.number ?? 1) + 1 };
      return jsonResponse({ goal: g });
    }
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)\/attach$/);
    if (m && method === 'POST') {
      const g = findGoal(decodeURIComponent(m[1]));
      if (!g) return jsonResponse({ error: 'goal not found' }, 404);
      model.attached.push({ id: g.id, body: parsedBody });
      g.attachments = g.attachments || [];
      if (parsedBody.conversationId) g.attachments.push({ id: `gatt_${g.attachments.length + 1}`, conversationId: parsedBody.conversationId, promptRunId: null });
      if (parsedBody.promptRunId) g.attachments.push({ id: `gatt_${g.attachments.length + 1}`, conversationId: null, promptRunId: parsedBody.promptRunId });
      return jsonResponse({ attachment: { id: 'gatt_new' }, duplicate: false, heldPromptIds: [], goal: g }, 201);
    }
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)\/detach$/);
    if (m && method === 'POST') {
      const g = findGoal(decodeURIComponent(m[1]));
      if (!g) return jsonResponse({ error: 'goal not found' }, 404);
      model.detached.push({ id: g.id, body: parsedBody });
      g.attachments = (g.attachments || []).filter((a) => !(parsedBody.promptRunId && a.promptRunId === parsedBody.promptRunId) && !(parsedBody.conversationId && a.conversationId === parsedBody.conversationId));
      return jsonResponse({ detached: [{}], releasedPromptCount: 0, goal: g });
    }
    m = pathname.match(/^\/api\/v1\/goals\/([^/]+)$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      if (method === 'DELETE') {
        const g = findGoal(id);
        if (!g) return jsonResponse({ error: 'goal not found' }, 404);
        model.goalActions.push({ id, action: 'delete', body: parsedBody });
        g.state = 'deleted'; g.stateLabel = 'Deleted';
        return jsonResponse({ goal: g });
      }
      if (method === 'GET') {
        const g = findGoal(id);
        return g ? jsonResponse({ goal: g }) : jsonResponse({ error: 'goal not found' }, 404);
      }
    }
    return jsonResponse({});
  }

  const windowListeners = new Map();
  const window = {
    innerWidth: 1200, innerHeight: 800,
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined,
  };
  const timers = new Map(); let timerId = 0;
  const context = vm.createContext({
    ...routeModel, console, URL, URLSearchParams, document, location: loc, localStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) } }, FormData: class FormData {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    setTimeout(fn, ms) { timerId += 1; timers.set(timerId, { fn, ms }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    setInterval() { return 0; }, clearInterval() {},
    innerWidth: 1200, innerHeight: 800,
    confirm: () => true, prompt: () => null, alert() {},
    renderShallLogo: () => '<svg data-logo="stub"></svg>',
    requestAnimationFrame: (fn) => { fn(); return 0; },
  });
  const start = CLIENT_SOURCE.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = CLIENT_SOURCE.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client CLIENT_SOURCE boundaries found');
  const exportNames = [
    'state', 'init', 'bootNavigation', 'ensureShellNavigation', 'ensureQueueUi', 'ensureComposerGoalButton', 'bindStatic',
    'renderQueueUi', 'queueTrayHtml', 'queueCountsText', 'queueOrderedItems', 'loadQueueTray', 'loadGoals', 'refreshQueueContext',
    'resetWorkspaceMemory', 'handleViewClick', 'handleGoalActionClick', 'handleModalGoalClick', 'handleQueueUiClick',
    'beginQueueEdit', 'saveQueueEdit', 'submitQueueFallback', 'applyQueueMarkdown', 'deleteQueuePrompt', 'undoQueueDelete',
    'queueSendNow', 'openQueueSendNowBusyModal', 'openQueueReplaceConfirmModal', 'openGoalPickerModal', 'chooseGoalForNextPrompt',
    'attachGoalToConversation', 'attachGoalToPrompt', 'detachGoal', 'goalAction', 'openGoalDetailModal', 'openGoalProgressModal',
    'openGoalEditModal', 'saveGoalEdit', 'openGoalCreateModal', 'createGoalFromModal', 'deleteGoal', 'sendPrompt', 'renderChat',
    'renderMessage', 'openConversationMenuForPrompt', 'conversationGoals', 'goalsForMessage', 'selectedGoal', 'applyRouteChange',
    'openGoalCompleteModal', 'submitGoalComplete', 'openGoalArchiveModal', 'submitGoalArchive', 'openGoalRestoreModal',
    'submitGoalRestore', 'openGoalTransitionModal', 'submitGoalTransition', 'openGoalMeetCheckpointModal',
    'submitGoalMeetCheckpoint', 'openGoalApproveModal', 'submitGoalApprove', 'openGoalHistoryModal', 'goalRevisionSummaryHtml',
    'goalHistoryEventText', 'goalAllowedTransitions', 'renderGoalDetailModal', 'goalProofSectionHtml', 'loadGoalsView',
    'renderGoalsView', 'reloadAfterGoalLifecycle', 'showGoalRefusalModal', 'goalStripLifecycleButtonsHtml',
    'goalCompleteRequirementsHtml',
  ];
  const script = `${CLIENT_SOURCE.slice(start, stop)}\n;globalThis.__q = { ${exportNames.join(', ')}, getNav: () => nav, getNavContext: () => navContext };`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__q;
  api.ensureShellNavigation();
  api.ensureQueueUi();
  api.ensureComposerGoalButton();
  api.bindStatic();
  return { context, api, elements, document, loc, setUrl, storage, localStorage, historyCalls, fetchCalls, calls, windowListeners, model, timers, focusedIds, getElement: (sel) => elements.get(sel) };
}

// ---------------------------------------------------------------------------
// VM behaviour tests for the lifecycle UI (real client source, mocked fetch)
// ---------------------------------------------------------------------------
const VM_CHAT_URL = '/v3?workspaceId=w1&experience=chat&view=chat&projectId=p1&conversationId=c1';
const vmTick = async (n = 30) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
function vmGoal(id, extra = {}) {
  return {
    id, title: `Goal ${id}`, objective: `Objective ${id}`, state: 'active', stateLabel: 'Active', priority: 'normal',
    acceptanceCriteria: [{ id: `crit_${id}`, text: 'Tests pass', weight: 1, status: 'unverified' }],
    checkpoints: [], attachments: [], progress: { assessing: false, percent: 50, criteriaVerified: 1, criteriaTotal: 2 },
    dispatch: { allowed: true, reasons: [] }, roundGuard: { maxRounds: 25, roundsUsed: 1 }, revision: { number: 2 },
    approvals: [], approvalPolicy: { mode: 'auto', approvers: [], requiredFor: [] }, dependencies: [],
    stateReason: null, ...extra,
  };
}
async function bootVmChat(h) {
  h.setUrl(VM_CHAT_URL);
  const booted = await h.api.bootNavigation();
  await vmTick(45);
  assert.equal(booted, true, 'VM route booted');
}

test('V6.5 Goals lifecycle VM: detail/strip affordances, gated completion refusal then success, history + integrity', async () => {
  const gv = vmGoal('gv', {
    state: 'verifying', stateLabel: 'Verifying', title: 'Verifiable outcome',
    acceptanceCriteria: [{ id: 'crit_gv', text: 'Tests pass', weight: 1, status: 'verified' }],
    progress: { assessing: false, percent: 100, criteriaVerified: 1, criteriaTotal: 1, verifiedWeight: 1, totalWeight: 1 },
    checkpoints: [
      { id: 'cp_done', title: 'Review done', required: true, met: true },
      { id: 'cp_todo', title: 'Deploy check', required: true, met: false },
    ],
    attachments: [{ id: 'a_gv', goalId: 'gv', conversationId: 'c1', promptRunId: null, attachedAt: '2026-12-21T10:00:00.000Z' }],
    revision: { number: 2, contentHash: 'hash2' },
    dispatch: { allowed: false, reasons: [{ code: 'goal_not_active', message: 'goal is verifying; only an active goal may dispatch', state: 'verifying' }] },
  });
  const h = createHarness({ goals: [gv] });
  h.model.history = {
    goalId: 'gv',
    revisions: [
      { version: 1, createdAt: '2026-12-21T10:00:00.000Z', changeSummary: 'Initial revision', contentHash: 'hash1', prevHash: null, content: { title: 'Verifiable outcome', objective: 'Prove it', acceptanceCriteria: [{ text: 'Tests pass', weight: 1 }], checkpoints: [], priority: 'normal', maxRounds: 25 } },
      { version: 2, createdAt: '2026-12-21T11:00:00.000Z', changeSummary: 'Tightened criterion', contentHash: 'hash2', prevHash: 'hash1', content: { title: 'Verifiable outcome', objective: 'Prove it', acceptanceCriteria: [{ text: 'Tests pass', weight: 1 }], checkpoints: [{ title: 'Review done', required: true }], priority: 'high', maxRounds: 25 } },
    ],
    events: [
      { id: 'e1', type: 'created', actorUserId: 'u1', revisionNumber: 1, detail: { title: 'Verifiable outcome' }, createdAt: '2026-12-21T10:00:00.000Z' },
      { id: 'e2', type: 'state_changed', actorUserId: 'u1', revisionNumber: 2, detail: { fromState: 'active', toState: 'verifying', reason: 'evidence is being checked' }, createdAt: '2026-12-21T11:00:00.000Z' },
    ],
  };
  h.model.integrity = { goalId: 'gv', ok: true, errors: [], revisionCount: 2, currentRevision: 2 };
  await bootVmChat(h);

  // Strips offer the state-appropriate lifecycle controls for a Verifying goal.
  const strip = h.getElement('#v3-queue-ui').innerHTML;
  assert.ok(strip.includes('data-goal-complete="gv"'), 'strip offers Complete for a Verifying goal');
  assert.ok(strip.includes('data-goal-archive="gv"'), 'strip offers Archive');
  assert.ok(strip.includes('data-goal-history="gv"'), 'strip offers History');
  assert.ok(!strip.includes('data-goal-restore="gv"'), 'no Restore while the goal is not archived');

  await h.api.openGoalDetailModal('gv');
  await vmTick(20);
  let box = h.getElement('#v3-modal-box').innerHTML;
  for (const label of ['Complete goal…', 'Archive goal…', 'History &amp; revisions', 'View progress &amp; proof']) assert.ok(box.includes(label), `detail shows ${label}`);
  assert.ok(box.includes('data-goal-meet-checkpoint="cp_todo"'), 'unmet checkpoint has a Mark met control');
  assert.ok(!box.includes('data-goal-meet-checkpoint="cp_done"'), 'already-met checkpoint offers no control');
  for (const to of ['waiting', 'blocked', 'needs_action', 'active', 'cancelled']) assert.ok(box.includes(`data-goal-workflow="${to}"`), `verifying can move to ${to}`);
  assert.ok(!box.includes('data-goal-workflow="verifying"'), 'no self-transition to verifying is offered');
  assert.ok(box.includes('ready to move') === false && box.includes('Only transitions the goal service allows'), 'workflow copy attributes legal moves to the service');

  // Completion dialog: shows the verified criteria and requirement checklist, requires a rationale.
  await h.api.openGoalCompleteModal('gv');
  await vmTick(20);
  box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('Completion rationale'), 'completion requires an explicit rationale field');
  assert.ok(box.includes('Completion requirements'), 'completion dialog lists requirements');
  assert.ok(box.includes('Goal is in Verifying') && box.includes('Acceptance criteria verified: 1 / 1'), 'requirement checklist is concrete');
  assert.ok(box.includes('Required checkpoints met: 1 / 2') && box.includes('Deploy check: not met'), 'unmet required checkpoint shown');
  assert.ok(box.includes('required') && box.includes('progressbar') && box.includes('aria-valuenow="100"'), 'verified progress is the real 100% (progressbar)');
  const before = h.model.goalActions.length;
  h.document.querySelector('#goal-complete-note').value = '   ';
  await h.api.submitGoalComplete('gv');
  assert.equal(h.model.goalActions.length, before, 'an empty rationale sends no completion request');

  // Honest refusal: the server 409 is rendered with its own code + details; no fake success.
  h.model.goalErrors.complete = {
    httpStatus: 409,
    body: { error: 'every acceptance criterion must be verified before completion', code: 'goals/incomplete', details: { percent: 50, unverified: ['crit_gv'] } },
  };
  h.document.querySelector('#goal-complete-note').value = 'All criteria verified.';
  await h.api.submitGoalComplete('gv');
  await vmTick(20);
  box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('Goal completion refused'), 'refusal has its own dialog');
  assert.ok(box.includes('goals/incomplete'), 'refusal shows the runtime code');
  assert.ok(box.includes('Unverified criteria') && box.includes('crit_gv'), 'refusal lists the unverified criterion from details');
  assert.ok(box.includes('Verified weight') && box.includes('50%'), 'refusal reports the runtime verified weight');
  assert.ok(box.includes('Nothing was forced'), 'refusal copy is explicit that nothing was forced');
  assert.equal(h.model.goals.find((g) => g.id === 'gv').state, 'verifying', 'the goal state is unchanged after refusal');
  const recorded = h.model.goalActions.filter((a) => a.action === 'complete');
  assert.equal(recorded[recorded.length - 1].body.note, 'All criteria verified.', 'the rationale is sent with the complete request');
  assert.ok(!(h.api.state.queueNotice?.text || '').includes('Goal completed'), 'no success notice after refusal');
  h.getElement('#goal-refusal-close').onclick();
  await vmTick(30);

  // Success path actually completes through the route and reloads the detail.
  h.model.goalErrors.complete = null;
  await h.api.openGoalCompleteModal('gv');
  await vmTick(20);
  h.document.querySelector('#goal-complete-note').value = 'All criteria verified and the review is recorded.';
  await h.api.submitGoalComplete('gv');
  await vmTick(40);
  assert.equal(h.model.goals.find((g) => g.id === 'gv').state, 'completed', 'successful complete changes the goal state');
  assert.equal(h.model.goalActions.filter((a) => a.action === 'complete').length, 2, 'two completion attempts: one refused, one accepted');
  assert.ok((h.api.state.queueNotice?.text || '').includes('Goal completed'), 'a success notice appears only after the route accepts');
  box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('data-goal-state="completed"'), 'the reloaded detail shows Completed');

  // History dialog: revisions + events + integrity, readable event details.
  const historyCallsBefore = h.model.historyCalls;
  await h.api.openGoalHistoryModal('gv');
  await vmTick(20);
  box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('Goal history — Verifiable outcome'), 'history dialog names the goal');
  assert.ok(box.includes('Integrity OK') && box.includes('2 revisions'), 'history shows the integrity check result');
  assert.ok(box.includes('Revision 2') && box.includes('Revision 1'), 'all revisions are listed');
  assert.ok(box.includes('Initial revision') && box.includes('Tightened criterion'), 'revision change summaries are shown');
  assert.ok(box.includes('goal-history-event') && box.includes('state_changed') && box.includes('active → verifying'), 'events are readable entries with state change');
  assert.ok(box.includes('goal-history-json') && box.includes('&quot;title&quot;') || box.includes('"title"'), 'revision content JSON is rendered');
  assert.ok((h.model.historyCalls || 0) > (historyCallsBefore || 0), 'history was fetched from the real route path');
  assert.ok(box.includes('View progress &amp; proof'), 'history links to the proof view');
});

test('V6.5 Goals lifecycle VM: transitions, approvals, checkpoints, archive + restore confirm modals and failures', async () => {
  const gw = vmGoal('gw', {
    state: 'active', stateLabel: 'Active', title: 'Gated goal',
    acceptanceCriteria: [{ id: 'crit_gw', text: 'Tests pass', weight: 2, status: 'verified' }],
    progress: { assessing: false, percent: 100, criteriaVerified: 1, criteriaTotal: 1, verifiedWeight: 2, totalWeight: 2 },
    checkpoints: [{ id: 'cp1', title: 'Review', required: true, met: false }],
    approvalPolicy: { mode: 'owner', approvers: [], requiredFor: ['complete'] },
    approvals: [],
    revision: { number: 3 },
  });
  const h = createHarness({ goals: [gw] });
  await bootVmChat(h);

  await h.api.openGoalDetailModal('gw');
  await vmTick(20);
  let box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('data-goal-approve-scope="complete"'), 'gated complete scope offers an Approve control');
  assert.ok(box.includes('Approvals (current revision)') && box.includes('Required'), 'approval state is shown');
  assert.ok(box.includes('data-goal-meet-checkpoint="cp1"'), 'checkpoint control present');

  // Workflow transition: opening requires confirmation; confirming posts the route.
  await h.api.openGoalTransitionModal('gw', 'verifying');
  await vmTick(15);
  box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('Start verification') && box.includes('Verifying freezes new dispatch'), 'transition confirm explains the freeze');
  h.document.querySelector('#goal-transition-reason').value = 'evidence ready for checking';
  await h.api.submitGoalTransition('gw', 'verifying');
  await vmTick(35);
  const transition = h.model.goalActions.find((a) => a.action === 'transition');
  assert.equal(transition.body.to, 'verifying');
  assert.equal(transition.body.reason, 'evidence ready for checking');
  assert.equal(h.model.goals.find((g) => g.id === 'gw').state, 'verifying', 'transition applied');
  assert.ok((h.api.state.queueNotice?.text || '').includes('held'), 'notice reports prompts held');
  box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('data-goal-state="verifying"'), 'detail reloaded with the new state');

  // A refusal with blockers is shown verbatim (never treated as success).
  h.model.goalErrors.transition = {
    httpStatus: 409,
    body: { error: 'goal reactivation preflight failed', code: 'goals/resume-blocked', details: { blockers: [{ code: 'checkpoint_unmet', message: 'required checkpoint "Review" is not met' }] } },
  };
  await h.api.openGoalTransitionModal('gw', 'active');
  await vmTick(15);
  await h.api.submitGoalTransition('gw', 'active');
  await vmTick(20);
  box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('Goal transition refused') && box.includes('goals/resume-blocked'), 'transition refusal shown');
  assert.ok(box.includes('checkpoint_unmet') && box.includes('Review'), 'blocker details rendered');
  assert.equal(h.model.goals.find((g) => g.id === 'gw').state, 'verifying', 'refused transition leaves state unchanged');
  h.model.goalErrors.transition = null;
  h.getElement('#goal-refusal-close').onclick();
  await vmTick(30);

  // Approve the gated scope for the current revision.
  await h.api.openGoalApproveModal('gw', 'complete');
  await vmTick(15);
  box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('Approve complete for this revision?') && box.includes('Any later edit invalidates it'), 'approval dialog explains revision binding');
  h.document.querySelector('#goal-approve-note').value = 'owner verified';
  await h.api.submitGoalApprove('gw', 'complete');
  await vmTick(35);
  const approval = h.model.goalActions.find((a) => a.action === 'approve');
  assert.equal(approval.body.scope, 'complete');
  assert.equal(approval.body.decision, 'approved');
  assert.equal(h.model.goals.find((g) => g.id === 'gw').approvals.length, 1, 'approval recorded');

  // Mark the checkpoint met (hash-bound service call, note optional).
  await h.api.openGoalMeetCheckpointModal('gw', 'cp1');
  await vmTick(15);
  h.document.querySelector('#goal-checkpoint-note').value = 'reviewed the diff';
  await h.api.submitGoalMeetCheckpoint('gw', 'cp1');
  await vmTick(35);
  assert.equal(h.model.goalActions.find((a) => a.action === 'meet-checkpoint').body.checkpointId, 'cp1');
  assert.equal(h.model.goals.find((g) => g.id === 'gw').checkpoints[0].met, true, 'checkpoint met');

  // Archive has an explicit confirm; success keeps history and offers Restore.
  await h.api.openGoalArchiveModal('gw');
  await vmTick(15);
  box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('Archive this goal?') && box.includes('never Active') && box.includes('history, revisions, evidence and attachments are kept'), 'archive confirm explains consequences');
  h.document.querySelector('#goal-archive-reason').value = 'record only';
  await h.api.submitGoalArchive('gw');
  await vmTick(40);
  assert.equal(h.model.goals.find((g) => g.id === 'gw').state, 'archived', 'archive applied');
  assert.equal(h.model.goalActions.find((a) => a.action === 'archive').body.reason, 'record only');
  assert.ok((h.api.state.queueNotice?.text || '').includes('Goal archived'), 'archive notice');
  box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('data-goal-restore="gw"') && box.includes('Restore goal…'), 'archived detail offers Restore');

  // Restore dialog promises Paused (never Active), and the route result is shown.
  await h.api.openGoalRestoreModal('gw');
  await vmTick(15);
  box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('Restore this goal?') && box.includes('always comes back <strong>Paused</strong>, never Active'), 'restore confirm explains Paused');
  assert.ok(box.includes('Restore to Paused'), 'restore button names the resulting state');
  await h.api.submitGoalRestore('gw');
  await vmTick(40);
  assert.equal(h.model.goals.find((g) => g.id === 'gw').state, 'paused', 'restore returns Paused');
  assert.ok((h.api.state.queueNotice?.text || '').includes('restored to Paused'), 'restore notice says Paused');
  box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('Resume goal'), 'restored detail offers Resume');
  assert.ok(box.includes('data-goal-state="paused"'), 'state is Paused');

  // Completing from Paused is honestly blocked before any request (not a fake success).
  await h.api.openGoalCompleteModal('gw');
  await vmTick(20);
  box = h.getElement('#v3-modal-box').innerHTML;
  assert.ok(box.includes('Only a goal in <strong>Verifying</strong> can be completed') && box.includes('Current state: Paused'), 'complete dialog states the state gate');
  assert.ok(box.includes('id="goal-complete-confirm" disabled'), 'Complete is disabled when the goal is not Verifying');
  const completeCount = h.model.goalActions.filter((a) => a.action === 'complete').length;
  await h.api.submitGoalComplete('gw');
  await vmTick(5);
  assert.equal(h.model.goalActions.filter((a) => a.action === 'complete').length, completeCount, 'no forced completion call from Paused');

  // Deleted goals are listed with a Restore affordance in the Goals view.
  h.api.state.goals = [];
  h.api.state.deletedGoals = [{ ...gw, state: 'deleted', stateLabel: 'Deleted', deletedAt: '2026-12-22T00:00:00.000Z', deleteReason: 'cleanup' }];
  h.api.renderGoalsView();
  await vmTick(5);
  const viewHtml = h.getElement('#v3-view').innerHTML;
  assert.ok(viewHtml.includes('Deleted goals (1)') && viewHtml.includes('data-goal-restore="gw"'), 'deleted goals are restorable from the Goals view');
  assert.ok(viewHtml.includes('history, revisions and evidence are preserved'), 'deleted list explains preservation');
});
