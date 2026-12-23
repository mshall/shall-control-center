// V7.1 W298-D1 focused regressions — direct POST /api/v1/execute/:workItemId
// classification snapshot.
//
// W298-D1: the direct-execute synthetic prompt row had no work-item facts, so a
// work item whose classification is confidential via the canonical
// work_items.classification column or an owner /v7/egress/classifications
// { workItemId } declaration was ledgered as "internal"; an approval for that
// wrong internal digest then unlocked the remote provider sink.
//
// These tests pin:
//   1. the ONE boundary snapshot includes work_items.classification and
//      workItemId owner declarations (max with the execution-policy view);
//   2. unknown/restricted work-item facts stay unknown (fail closed) and are
//      not resolved by an owner declaration or the policy content view;
//   3. a lower boundary snapshot passed to the final egress gate can never
//      lower a higher egress source (max, not replace);
//   4. the direct-execute denial is ledgered with the authoritative
//      classification and no provider/context/checkpoint/audit work starts.
//
// Real createApp + temp SQLite FILE through all 68 migrations + temp dataDir +
// synthetic fixture repo + fake execution runner (counts calls). No IdP is
// needed: this runtime is the auth-unconfigured local instance owner path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { EGRESS_OUTBOUND_CHANNELS } from '../../../packages/shall-product/src/egressPolicy.js';

const BASE = Date.parse('2026-06-01T00:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w301-repo-'));
  writeFileSync(join(dir, 'notes.txt'), 'synthetic fixture repository\n');
  const git = (args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'test@shall.local']);
  git(['config', 'user.name', 'W301 Test']);
  git(['add', '.']);
  git(['commit', '-qm', 'fixture baseline']);
  return dir;
}

async function withHarness({ facade }, run) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w301-'));
  const repo = fixtureRepo();
  const clock = { now: BASE };
  const executionCalls = [];
  const runtime = createApp({
    dbPath: join(dir, 'w301.db'), dataDir: dir, autoStartScheduler: false,
    v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
    v7BoundaryFacade: facade === true,
    // Egress enforcement without the facade for the final-gate max regression.
    v7EgressEnforcement: facade !== true,
    v7EgressRegion: 'test-region',
    v7PromptCostEstimator: () => ({
      pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 0,
      estimatedMaxTimeMs: 0, category: 'prompt', source: 'w301-fix-test',
    }),
    scheduler: { pollMs: 5, heartbeatMs: 500, leaseMs: 30000, monitorMs: 20 },
    executionRunner: async (args) => {
      executionCalls.push({ provider: args.provider, prompt: args.prompt, context: args.context });
      return { output: 'controlled sink reached', exitCode: 0, durationMs: 1 };
    },
    codingModelCall: async (args) => (args.chat ? 'W301 LOCAL MODEL SYNTHETIC ANSWER' : '{}'),
  });
  const cleanup = async () => {
    try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
    try { runtime.db.close(); } catch { /* already closed */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { rmSync(repo, { recursive: true, force: true }); } catch { /* ignore */ }
  };
  try {
    const { app, db, bootstrap } = runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 68, 'all 68 migrations applied');
    db.prepare("UPDATE providers SET auth_status='authenticated', eligibility_json='{\"unattendedEligible\":true}' WHERE kind='codex'").run();

    const request = async (method, path, body) => {
      const init = { method, headers: {} };
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      const res = await app.request(`http://localhost${path}`, init);
      let data = null;
      try { data = await res.clone().json(); } catch { /* non-JSON */ }
      return { status: res.status, body: data };
    };
    const get = (path) => request('GET', path);
    const post = (path, body) => request('POST', path, body ?? {});
    const createProject = async () => {
      const res = await post('/api/v1/projects', { workspaceId: bootstrap.workspaceId, name: 'W301 W298-D1 fix regression project', repoPath: repo });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.project;
    };
    const seedWorkItem = (projectId, { id, title = 'W301 work item', description = 'W301 ordinary work item description wording', classification = 'internal' }) => {
      db.prepare(`INSERT INTO work_items (id, project_id, kind, title, description, acceptance_json, priority, stage, classification)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(id, projectId, 'task', title, description, '[]', 'medium', 'backlog', classification);
      return id;
    };
    const ledger = async () => (await get('/api/v1/v7/egress/ledger?limit=500')).body;
    const ledgerFor = (body, workItemId) => (body.entries ?? []).filter((entry) => entry.operationId === `work-item:${workItemId}`).at(-1) ?? null;
    const executionCounts = () => ({
      contexts: db.prepare('SELECT COUNT(*) AS n FROM execution_contexts').get().n,
      checkpoints: db.prepare('SELECT COUNT(*) AS n FROM checkpoints').get().n,
      audits: db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'execution.dispatched'").get().n,
    });
    const drain = async (promptId) => {
      runtime.scheduler.start();
      let row;
      for (let i = 0; i < 600; i += 1) {
        row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
        if (row && !['queued', 'running'].includes(row.status)) break;
        await sleep(20);
      }
      await runtime.scheduler.stop({ timeoutMs: 2000 });
      assert.ok(row, 'prompt row exists');
      return row;
    };
    return await run({
      runtime, app, db, bootstrap, clock, executionCalls,
      request, get, post, createProject, seedWorkItem, ledger, ledgerFor, executionCounts, drain,
    });
  } finally { await cleanup(); }
}

// ===========================================================================
// 1. Direct execute snapshot: column + owner declaration + max + fail-closed.
// ===========================================================================
test('W298-D1 fix: direct-execute classification snapshot includes work_items.classification and workItemId owner declarations; restricted stays unknown; the deny is ledgered with no provider work', async () => {
  await withHarness({ facade: true }, async (h) => {
    const project = await h.createProject();
    h.seedWorkItem(project.id, { id: 'wi_w301_col_conf', classification: 'confidential', title: 'W301 column confidential' });
    h.seedWorkItem(project.id, { id: 'wi_w301_decl_conf', classification: 'internal', title: 'W301 declaration confidential' });
    h.seedWorkItem(project.id, { id: 'wi_w301_high', classification: 'highly_confidential', title: 'W301 column highly confidential' });
    h.seedWorkItem(project.id, { id: 'wi_w301_restricted', classification: 'restricted', title: 'W301 restricted column' });
    h.seedWorkItem(project.id, { id: 'wi_w301_plain', classification: 'internal', title: 'W301 plain internal' });

    // Owner workItemId declarations (via the real owner API).
    let res = await h.post('/api/v1/v7/egress/classifications', { classification: 'confidential', workItemId: 'wi_w301_decl_conf' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    res = await h.post('/api/v1/v7/egress/classifications', { classification: 'internal', workItemId: 'wi_w301_restricted' });
    assert.equal(res.status, 201, JSON.stringify(res.body));

    // The ONE snapshot: column, declaration, policy view max; unknown stays unknown.
    assert.equal(h.runtime.v7Boundary.resolveWorkItemClassification('wi_w301_col_conf'), 'confidential');
    assert.equal(h.runtime.v7Boundary.resolveWorkItemClassification('wi_w301_decl_conf'), 'confidential');
    assert.equal(h.runtime.v7Boundary.resolveWorkItemClassification('wi_w301_high'), 'highly_confidential');
    assert.equal(h.runtime.v7Boundary.resolveWorkItemClassification('wi_w301_restricted'), 'unknown',
      'a restricted (unknown) work_items.classification must NOT be resolved by an owner internal declaration');
    assert.equal(h.runtime.v7Boundary.resolveWorkItemClassification('wi_w301_plain'), 'internal');
    assert.equal(h.runtime.v7Boundary.resolveWorkItemClassification('wi_w301_missing'), 'unknown',
      'a missing work item classification fact must fail closed, not default to internal');

    for (const [id, expectedClass, expectedCode] of [
      ['wi_w301_col_conf', 'confidential', 'classification_remote_prohibited'],
      ['wi_w301_decl_conf', 'confidential', 'classification_remote_prohibited'],
      ['wi_w301_high', 'highly_confidential', 'classification_remote_prohibited'],
      ['wi_w301_restricted', 'unknown', 'classification_unknown'],
    ]) {
      const beforeCounts = h.executionCounts();
      const beforeCalls = h.executionCalls.length;
      const out = await h.post(`/api/v1/execute/${id}`, { projectId: project.id });
      assert.equal(out.status, 403, `${id}: expected a boundary deny, got ${out.status} ${JSON.stringify(out.body)}`);
      assert.equal(out.body.code, expectedCode, `${id}: policy decision code`);
      assert.equal(out.body.executionBoundary?.classification, expectedClass, `${id}: the ONE policy snapshot classification`);
      assert.deepEqual(h.executionCounts(), beforeCounts, `${id}: policy deny starts no context/checkpoint/audit work`);
      assert.equal(h.executionCalls.length, beforeCalls, `${id}: the controlled provider sink is never called`);

      const body = await h.ledger();
      const entry = h.ledgerFor(body, id);
      assert.ok(entry, `${id}: an egress ledger entry records the denied attempt (the exact gate decision)`);
      assert.equal(entry.classification, expectedClass, `${id}: ledger classification equals the authoritative snapshot`);
      if (expectedClass === 'unknown') {
        assert.equal(entry.decision, 'quarantine');
        assert.equal(entry.code, 'quarantine_unknown_classification');
      } else {
        assert.equal(entry.decision, 'deny');
        assert.equal(entry.code, 'deny_classification_remote_prohibited');
      }
    }

    // An owner approval for the (now correct) confidential digest must not
    // unlock the remote sink: confidential is local-only for remote egress.
    const ledgerBody = await h.ledger();
    const confidentialEntry = h.ledgerFor(ledgerBody, 'wi_w301_decl_conf');
    assert.equal(confidentialEntry.classification, 'confidential');
    const approval = await h.post('/api/v1/v7/egress/approvals', {
      operationDigest: confidentialEntry.operationDigest, classification: confidentialEntry.classification,
      destination: confidentialEntry.destination, channels: ['dispatch', 'retry'],
      basis: 'owner_explicit_authorization', expiresAt: iso(h.clock.now + 3600_000),
    });
    assert.equal(approval.status, 201, JSON.stringify(approval.body));
    const callCountAfterApproval = h.executionCalls.length;
    const again = await h.post('/api/v1/execute/wi_w301_decl_conf', { projectId: project.id });
    assert.equal(again.status, 403, 'a confidential work item stays blocked after an owner approval');
    assert.equal(h.executionCalls.length, callCountAfterApproval, 'the approval never unlocks the remote sink for confidential');
    const last = h.ledgerFor(await h.ledger(), 'wi_w301_decl_conf');
    assert.equal(last.classification, 'confidential');

    // Positive control: an internal work item is not over-classified — it passes
    // the policy gate and is denied only by the default local-only egress policy.
    const internal = await h.post('/api/v1/execute/wi_w301_plain', { projectId: project.id });
    assert.equal(internal.status, 403, JSON.stringify(internal.body));
    const internalEntry = h.ledgerFor(await h.ledger(), 'wi_w301_plain');
    assert.ok(internalEntry, 'the internal work item reaches the egress final gate');
    assert.equal(internalEntry.classification, 'internal', 'internal stays internal (no classification inflation)');
    assert.equal(internalEntry.code, 'deny_local_only_policy');
    assert.equal(h.executionCalls.length, 0, 'default local-only policy still blocks the remote sink');
  });
});

// ===========================================================================
// 2. The final egress gate takes MAX(boundary snapshot, egress sources): a
//    lower snapshot can never lower a higher egress classification.
// ===========================================================================
test('W298-D1 fix: a lower boundary classification snapshot cannot lower a higher egress source (MAX, unknown fail-closed)', async () => {
  await withHarness({ facade: false }, async (h) => {
    const project = await h.createProject();
    const policy = await h.post('/api/v1/v7/egress/policy', {
      localOnly: false,
      allowedDestinations: [{
        providerId: 'provider_cli:codex', region: 'test-region',
        maxClassification: 'highly_confidential', channels: [...EGRESS_OUTBOUND_CHANNELS],
      }],
    });
    assert.equal(policy.status, 200, JSON.stringify(policy.body));

    // Pure snapshot helpers (no ledger write).
    const rowWith = (classification) => ({
      id: 'pr_w301_unit', prompt_text: 'W301 classification snapshot unit row', mode: 'execute',
      metadata_json: JSON.stringify(classification === undefined ? {} : { egress: { classification } }),
    });
    assert.equal(h.runtime.v7Egress.promptBoundaryClassification(rowWith('confidential'), { promptClassification: 'internal' }), 'confidential',
      'a lower policy classification cannot lower the confidential egress source');
    assert.equal(h.runtime.v7Egress.promptBoundaryClassification(rowWith('internal'), { promptClassification: 'confidential' }), 'confidential',
      'a higher policy classification raises the snapshot');
    assert.equal(h.runtime.v7Egress.promptBoundaryClassification(rowWith(undefined), { promptClassification: 'internal' }), 'internal',
      'the policy view supplies the class when egress metadata has no class');
    assert.equal(h.runtime.v7Egress.promptBoundaryClassification(rowWith('RESTRICTED'), { promptClassification: 'unknown' }), 'unknown',
      'RESTRICTED stays unknown');

    // Direct execution_context facts for a work item still let the work-item
    // column raise a lower boundary snapshot at the final gate.
    h.seedWorkItem(project.id, { id: 'wi_w301_unit_conf', classification: 'confidential' });
    assert.equal(h.runtime.v7Egress.workItemBoundaryClassification('wi_w301_unit_conf', { classification: 'internal' }), 'confidential');
    assert.equal(h.runtime.v7Egress.workItemBoundaryClassification('wi_w301_unit_conf', { classification: 'public' }), 'confidential');
    h.seedWorkItem(project.id, { id: 'wi_w301_unit_plain', classification: 'internal' });
    assert.equal(h.runtime.v7Egress.workItemBoundaryClassification('wi_w301_unit_plain', { classification: 'confidential' }), 'confidential');
    assert.equal(h.runtime.v7Egress.workItemBoundaryClassification('wi_w301_unit_plain', { classification: 'unknown' }), 'unknown',
      'unknown on either side stays quarantine');

    // Integration: a confidential prompt (egress source confidential) whose
    // registered boundary resolver returns a LOWER snapshot ("internal") is
    // still denied and ledgered as confidential at the final provider gate.
    const created = await h.post('/api/v1/prompts', {
      projectId: project.id,
      promptText: 'W301 confidential prompt with a lower boundary snapshot resolver.',
      mode: 'execute',
      metadata: { egress: { classification: 'confidential' } },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    h.runtime.v7Egress.setBoundaryClassificationResolver(() => 'internal');
    const row = await h.drain(created.body.id);
    assert.equal(row.status, 'blocked', row.error ?? '');
    assert.match(String(row.error), /classification_remote_prohibited/);
    assert.equal(h.executionCalls.length, 0, 'the provider sink is never called');
    const entry = (await h.ledger()).entries.filter((item) => item.operationId === `prompt-run:${created.body.id}`).at(-1) ?? null;
    assert.ok(entry, 'the final gate wrote a ledger entry');
    assert.equal(entry.classification, 'confidential', 'the lower boundary snapshot did not lower the confidential egress source');
    assert.equal(entry.decision, 'deny');
    assert.equal(entry.code, 'deny_classification_remote_prohibited');
  });
});
