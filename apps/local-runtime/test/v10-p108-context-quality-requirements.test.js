// V10 SW-566-F1 / SW-569 — focused, keychain-free tests for observing real
// persisted prompt requirements in the wired Context Quality reader.
//
// Real createApp + temp SQLite file + temp dataDir + real HTTP routes for the
// owner's context entries, prompt and prompt requirements. No auth provider,
// Keychain/SecureStore/credential helper, scheduler, provider call, browser or
// external network is used. A non-owner prompt run is modelled by its persisted
// prompt_runs.context_json.initiatingUserId (the exact field the runtime's
// prompt-context authorization reads).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createApp } from '../src/app.js';
import { createV7ContextQualityReader } from '../src/v7ContextQualityWiring.js';
import {
  CONTEXT_QUALITY_REQUIREMENT_SOURCE,
  loadContextQualityRequirements,
} from '../src/contextQualityRequirements.js';
import {
  buildContextQualityBundle,
  loadPersistedContextState,
  mapContextQualityInput,
} from '../src/contextQualityAdapter.js';

const NOW = Date.parse('2026-12-23T10:00:00.000Z');
const REQUIREMENT_WORDING = 'W569_PERSISTED_REQUIREMENT_WORDING_MUST_NOT_LEAVE_THE_SERVER';
const OTHER_REQUIREMENT_WORDING = 'W569_OTHER_PROJECT_REQUIREMENT_WORDING_MUST_NOT_LEAVE';
const MEMORY_TEXT = 'W569 project memory on topic R1 that differs from the requirement';
const OTHER_MEMORY_TEXT = 'W569 other-project memory on topic R1 that must stay isolated';

async function http(runtime, method, path, body) {
  const headers = {};
  const init = { method, headers };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await runtime.app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  return { status: res.status, body: parsed, text };
}

function ok(res, label) {
  assert.ok(res.status >= 200 && res.status < 300,
    `${label}: expected 2xx, got ${res.status} ${String(res.text).slice(0, 500)}`);
  return res.body;
}

async function withRuntime(run) {
  const saved = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  const dir = mkdtempSync(join(tmpdir(), 'shall-w569-cq-req-'));
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const dbPath = join(dir, 'runtime.sqlite');
  let runtime;
  try {
    runtime = createApp({
      dbPath, dataDir, autoStartScheduler: false, v7Now: () => NOW,
      v7HostResourceFacts: () => ({}), v7WatchdogTickMs: 0,
    });
    return await run({ runtime, dbPath, dir });
  } finally {
    if (runtime) {
      try { await runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of saved) process.env[key] = value;
  }
}

async function createProject(runtime, name) {
  const created = ok(await http(runtime, 'POST', '/api/v1/projects', {
    workspaceId: runtime.bootstrap.workspaceId, name,
  }), `create project ${name}`);
  return created.project;
}

async function createMemory(runtime, { id, projectId, topic, content }) {
  const created = ok(await http(runtime, 'POST', '/api/v1/v7/context/entries', {
    id, layer: 'project_knowledge', category: 'decision', scope: { projectId },
    topic, title: `W569 ${id}`, content, approved: true, pinned: false,
  }), `create context entry ${id}`);
  assert.equal(created.entry.id, id);
}

async function createPromptRequirement(runtime, { projectId, key = 'R1', wording = REQUIREMENT_WORDING }) {
  const prompt = ok(await http(runtime, 'POST', '/api/v1/prompts', {
    projectId, promptText: 'W569 persisted current requirement prompt', mode: 'plan',
  }), 'create prompt');
  const added = ok(await http(runtime, 'POST', `/api/v1/prompts/${prompt.id}/requirements`, {
    projectId, requirements: [{ key, wording }],
  }), 'add prompt requirement');
  assert.equal(added.requirements.length, 1);
  return { promptId: prompt.id, requirement: added.requirements[0] };
}

function readerFor(runtime, dbPath) {
  return createV7ContextQualityReader({ databasePath: dbPath, db: runtime.db, now: () => NOW });
}

test('W569 scope: a persisted requirement keeps its project scope and only overrides same-project memory; the other project is untouched; wording never leaks', async () => {
  await withRuntime(async ({ runtime, dbPath }) => {
    const projectA = await createProject(runtime, 'W569 Scope A');
    const projectB = await createProject(runtime, 'W569 Scope B');
    await createMemory(runtime, { id: 'w569-mem-a', projectId: projectA.id, topic: 'R1', content: MEMORY_TEXT });
    await createMemory(runtime, { id: 'w569-mem-b', projectId: projectB.id, topic: 'R1', content: OTHER_MEMORY_TEXT });
    const { promptId, requirement } = await createPromptRequirement(runtime, { projectId: projectA.id });

    const observation = loadContextQualityRequirements(runtime.db);
    assert.equal(observation.source, CONTEXT_QUALITY_REQUIREMENT_SOURCE);
    assert.equal(observation.observed, true);
    assert.equal(observation.total, 1);
    assert.equal(observation.requirements[0].id, requirement.id);
    assert.equal(observation.requirements[0].authorized, true);
    assert.deepEqual(observation.requirements[0].scope, { projectId: projectA.id });

    const bundle = readerFor(runtime, dbPath)();
    assert.equal(bundle.report.currentRequirements.length, 1);
    assert.equal(bundle.report.currentRequirements[0].id, requirement.id);
    assert.deepEqual(bundle.report.currentRequirements[0].scope, { projectId: projectA.id });
    assert.equal(bundle.report.currentRequirements[0].source.ref, `prompt_requirement:${requirement.id}`);
    assert.equal(bundle.provenance.requirements.total, 1);
    assert.equal(bundle.provenance.requirements.observed, true);
    assert.equal(bundle.provenance.requirements.source, CONTEXT_QUALITY_REQUIREMENT_SOURCE);
    assert.equal(bundle.provenance.requirements.contentHash.derived, 1);
    assert.deepEqual(bundle.report.ignoredRequirements, []);

    const contradictions = bundle.report.contradictions.filter((item) => item.kind === 'current_requirement_overrides_memory');
    assert.equal(contradictions.length, 1, 'only the same-project memory is overridden');
    assert.equal(contradictions[0].winnerId, requirement.id);
    assert.deepEqual(contradictions[0].entries.map((entry) => entry.id), ['w569-mem-a']);
    assert.equal(bundle.report.outdated.some((entry) => entry.id === 'w569-mem-b'), false);
    assert.ok(bundle.report.corrections.some((item) =>
      item.reason === 'overridden_by_current_requirement' && item.entryId === 'w569-mem-a'));
    assert.equal(bundle.report.corrections.some((item) => item.entryId === 'w569-mem-b'), false,
      'the other project memory is not treated as contradicted');
    assert.equal(bundle.report.coverageGaps.some((gap) =>
      gap.kind === 'requirement_without_memory' && gap.requirementId === requirement.id), false,
      'same-project, same-topic memory covers the requirement');

    const serialized = JSON.stringify(bundle);
    for (const marker of [REQUIREMENT_WORDING, MEMORY_TEXT, OTHER_MEMORY_TEXT]) {
      assert.equal(serialized.includes(marker), false, `bundle must not contain raw text: ${marker.slice(0, 20)}`);
    }
    // The helper's adapter input is the only place wording exists (it is what
    // the adapter hashes); the built bundle above is content-free.
    assert.equal(observation.requirements[0].text, REQUIREMENT_WORDING);
    void promptId;
  });
});

test('W569 non-owner: a requirement from a prompt run initiated by a different user is observed only as ignored not_authorized, never current', async () => {
  await withRuntime(async ({ runtime, dbPath }) => {
    const project = await createProject(runtime, 'W569 Non-owner project');
    await createMemory(runtime, { id: 'w569-mem-nonowner', projectId: project.id, topic: 'R1', content: MEMORY_TEXT });
    const { promptId, requirement } = await createPromptRequirement(runtime, { projectId: project.id });
    const row = runtime.db.prepare('SELECT context_json FROM prompt_runs WHERE id = ?').get(promptId);
    const context = JSON.parse(row.context_json);
    context.initiatingUserId = 'u_w569_not_the_instance_owner';
    runtime.db.prepare('UPDATE prompt_runs SET context_json = ? WHERE id = ?').run(JSON.stringify(context), promptId);

    const observation = loadContextQualityRequirements(runtime.db);
    assert.equal(observation.total, 1);
    assert.equal(observation.requirements[0].authorized, false);

    const bundle = readerFor(runtime, dbPath)();
    assert.equal(bundle.report.currentRequirements.length, 0);
    assert.deepEqual(bundle.report.ignoredRequirements, [{ id: requirement.id, reason: 'not_authorized' }]);
    assert.equal(bundle.provenance.requirements.total, 1);
    assert.equal(bundle.report.contradictions.some((item) => item.kind === 'current_requirement_overrides_memory'), false);
    assert.equal(JSON.stringify(bundle).includes(REQUIREMENT_WORDING), false);
  });
});

test('W569 absent: the wired reader reports an observed zero (observed true, total 0), distinct from no observation at all', async () => {
  await withRuntime(async ({ runtime, dbPath }) => {
    const bundle = readerFor(runtime, dbPath)();
    assert.deepEqual(bundle.report.currentRequirements, []);
    assert.deepEqual(bundle.report.ignoredRequirements, []);
    assert.equal(bundle.provenance.requirements.total, 0);
    assert.equal(bundle.provenance.requirements.observed, true, 'the reader observed the persisted table and found zero');
    assert.equal(bundle.provenance.requirements.source, CONTEXT_QUALITY_REQUIREMENT_SOURCE);

    const loaded = loadPersistedContextState(runtime.db);
    const noObservation = mapContextQualityInput(loaded.document, {});
    assert.equal(noObservation.provenance.requirements.observed, false,
      'an adapter call with no currentRequirements input is not an observation');
    assert.equal(noObservation.provenance.requirements.source, null);
  });
});

test('W569 retired requirement: a persisted superseded requirement is observed as ignored status_superseded and never current; an adapter-supplied revoked requirement is also ignored', async () => {
  await withRuntime(async ({ runtime, dbPath }) => {
    const project = await createProject(runtime, 'W569 Superseded project');
    await createMemory(runtime, { id: 'w569-mem-retired', projectId: project.id, topic: 'R1', content: MEMORY_TEXT });
    const { requirement } = await createPromptRequirement(runtime, { projectId: project.id });
    const updated = ok(await http(runtime, 'PATCH', `/api/v1/requirements/${requirement.id}`, { status: 'superseded' }), 'supersede requirement');
    assert.equal(updated.status, 'superseded');

    const bundle = readerFor(runtime, dbPath)();
    assert.equal(bundle.report.currentRequirements.length, 0);
    assert.deepEqual(bundle.report.ignoredRequirements, [{ id: requirement.id, reason: 'status_superseded' }]);
    assert.equal(bundle.provenance.requirements.total, 1);
    assert.equal(bundle.provenance.requirements.observed, true);
    assert.equal(bundle.report.contradictions.some((item) => item.kind === 'current_requirement_overrides_memory'), false);
    assert.equal(JSON.stringify(bundle).includes(REQUIREMENT_WORDING), false);

    // prompt_requirements has no revoked column/status. If a caller supplies a
    // revoked requirement to the adapter/core it must still be ignored (never
    // current), and the persisted reader must not invent that state.
    const loaded = loadPersistedContextState(runtime.db);
    const observation = loadContextQualityRequirements(runtime.db);
    const revoked = { ...observation.requirements[0], status: 'revoked' };
    const direct = buildContextQualityBundle(loaded.document, {
      currentRequirements: [revoked], requirementSource: CONTEXT_QUALITY_REQUIREMENT_SOURCE,
    }, { now: NOW });
    assert.equal(direct.report.currentRequirements.length, 0);
    assert.deepEqual(direct.report.ignoredRequirements, [{ id: requirement.id, reason: 'status_revoked' }]);
    assert.equal(direct.provenance.requirements.observed, true);
    assert.equal(loaded.document.managerState.entries.some((entry) => entry.status === 'revoked'), false);
  });
});

test('W569 stale: age is not invented as expiry — an old persisted row stays current; an explicit past expiresAt is ignored; missing same-topic memory is an honest coverage gap', async () => {
  await withRuntime(async ({ runtime, dbPath }) => {
    const project = await createProject(runtime, 'W569 Stale project');
    const { promptId, requirement } = await createPromptRequirement(runtime, { projectId: project.id, key: 'R1', wording: REQUIREMENT_WORDING });
    runtime.db.prepare('UPDATE prompt_requirements SET updated_at = ? WHERE id = ?')
      .run('2000-01-01T00:00:00.000Z', requirement.id);

    const bundle = readerFor(runtime, dbPath)();
    assert.equal(bundle.report.currentRequirements.length, 1,
      'prompt_requirements has no stale/expiry column: age alone does not retire a requirement');
    assert.equal(bundle.report.currentRequirements[0].id, requirement.id);
    assert.equal(bundle.report.currentRequirements[0].updatedAt, '2000-01-01T00:00:00.000Z');
    const gap = bundle.report.coverageGaps.find((item) =>
      item.kind === 'requirement_without_memory' && item.requirementId === requirement.id);
    assert.ok(gap, 'no same-scope/same-topic memory exists, so the report says so');
    assert.equal(gap.topic, 'R1');
    assert.equal(JSON.stringify(bundle).includes(REQUIREMENT_WORDING), false);

    // Core contract for an explicit expiry: it is ignored with reason expired.
    const loaded = loadPersistedContextState(runtime.db);
    const observation = loadContextQualityRequirements(runtime.db);
    const expired = { ...observation.requirements[0], expiresAt: '2000-01-01T00:00:00.000Z' };
    const direct = buildContextQualityBundle(loaded.document, {
      currentRequirements: [expired], requirementSource: CONTEXT_QUALITY_REQUIREMENT_SOURCE,
    }, { now: NOW });
    assert.equal(direct.report.currentRequirements.length, 0);
    assert.deepEqual(direct.report.ignoredRequirements, [{ id: requirement.id, reason: 'expired' }]);
    void promptId;
  });
});

test('W569 second project keeps its own requirement scope: a same-topic requirement without memory is reported without cross-project coverage', async () => {
  await withRuntime(async ({ runtime, dbPath }) => {
    const projectA = await createProject(runtime, 'W569 Isolated A');
    const projectB = await createProject(runtime, 'W569 Isolated B');
    await createMemory(runtime, { id: 'w569-mem-a2', projectId: projectA.id, topic: 'R1', content: MEMORY_TEXT });
    const a = await createPromptRequirement(runtime, { projectId: projectA.id, key: 'R1', wording: REQUIREMENT_WORDING });
    const b = await createPromptRequirement(runtime, { projectId: projectB.id, key: 'R1', wording: OTHER_REQUIREMENT_WORDING });
    assert.notEqual(a.requirement.id, b.requirement.id);

    const bundle = readerFor(runtime, dbPath)();
    assert.equal(bundle.report.currentRequirements.length, 2);
    assert.deepEqual(bundle.report.currentRequirements.map((item) => item.scope.projectId).sort(), [projectA.id, projectB.id].sort());
    const override = bundle.report.contradictions.filter((item) => item.kind === 'current_requirement_overrides_memory');
    assert.equal(override.length, 1);
    assert.equal(override[0].winnerId, a.requirement.id);
    assert.deepEqual(override[0].entries.map((entry) => entry.id), ['w569-mem-a2']);
    const gap = bundle.report.coverageGaps.find((item) =>
      item.kind === 'requirement_without_memory' && item.requirementId === b.requirement.id);
    assert.ok(gap, 'project B requirement is not covered by project A memory');
    assert.equal(bundle.report.coverageGaps.some((item) =>
      item.kind === 'requirement_without_memory' && item.requirementId === a.requirement.id), false);
    const serialized = JSON.stringify(bundle);
    assert.equal(serialized.includes(REQUIREMENT_WORDING), false);
    assert.equal(serialized.includes(OTHER_REQUIREMENT_WORDING), false);
  });
});
