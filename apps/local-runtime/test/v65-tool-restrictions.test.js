// V6.5 local tools — end-to-end wiring of the composer Tools picker
// selection: pure policy gate, prompt creation validation + metadata
// persistence, scheduler → worker context propagation, claim-time plugin
// disabled / scope drift denial, legacy prompts unchanged, and the UI payload
// / queue-render / clear-on-send behaviour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createApp } from '../src/app.js';
import { toPluginManifest } from '../../../packages/shall-plugins/src/catalog.js';
import {
  TOOL_SELECTION_METADATA_KEY, MAX_ALLOWED_TOOLS, ToolPolicyError,
  normalizeToolRestrictions, parseToolSelectionInput, readToolSelection, toolSelectionsEqual,
  validateToolSelection, createToolPolicy, createInvalidToolPolicy, toolPolicyFromMetadata,
  evaluateToolAccess, assertToolAllowed, describeToolPolicy, describeToolRestrictions,
} from '../../../packages/shall-execute/src/toolPolicy.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(check, { timeoutMs = 4000, intervalMs = 15, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}`);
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

function runtime(options = {}) {
  return createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */ dbPath: ':memory:', autoStartScheduler: false, pluginHealthTimeoutMs: 60, pluginHealthCacheTtlMs: 0, ...options });
}

async function createWorkspaceProject(app, name) {
  const listed = await req(app, '/api/v1/workspaces');
  const workspaceId = listed.body.workspaces[0].id;
  const created = await req(app, '/api/v1/projects', { method: 'POST', body: { name, workspaceId } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return { project: created.body.project, workspaceId };
}

async function createExtraWorkspace(app, name) {
  const listed = await req(app, '/api/v1/workspaces');
  const organizationId = listed.body.workspaces[0].organizationId;
  const created = await req(app, '/api/v1/workspaces', { method: 'POST', body: { name, organizationId } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body.workspace.id;
}

async function installAndEnable(app, id) {
  const installed = await req(app, '/api/v1/plugins/install', { method: 'POST', body: { manifest: toPluginManifest(id) } });
  assert.ok([200, 201].includes(installed.status), `install ${id}: ${JSON.stringify(installed.body)}`);
  const enabled = await req(app, `/api/v1/plugins/${id}/enable`, { method: 'POST', body: { acknowledgePermissions: true } });
  assert.equal(enabled.status, 200, `enable ${id}: ${JSON.stringify(enabled.body)}`);
}

const RESTRICTIONS = (workspaceId, projectId, labels = {}) => ({
  workspace: { id: workspaceId, label: labels.workspace || 'Workspace' },
  project: { id: projectId, label: labels.project || 'Project' },
  agent: null,
});

function promptMetaOf(db, id) {
  const row = db.prepare('SELECT metadata_json FROM prompt_runs WHERE id = ?').get(id);
  return JSON.parse(row.metadata_json || '{}');
}

// ---------------------------------------------------------------------------
// Pure policy gate
// ---------------------------------------------------------------------------
test('V6.5 local tools pure policy: request parsing, scope validation, legacy vs explicit allow-list, out-of-list denial', () => {
  // --- untrusted request shape ---
  assert.equal(parseToolSelectionInput('git.status').ok, false, 'a bare string is not a selection');
  assert.equal(parseToolSelectionInput({ allowedTools: 'git.status' }).code, 'tools/invalid-selection');
  assert.equal(parseToolSelectionInput({ allowedTools: [42] }).code, 'tools/invalid-selection');
  assert.equal(parseToolSelectionInput({ allowedTools: ['bash -c whoami'] }).code, 'tools/invalid-selection');
  assert.equal(parseToolSelectionInput({ allowedTools: ['run_command'] }).code, 'tools/invalid-selection');
  assert.equal(parseToolSelectionInput({ allowedTools: ['git.status; rm -rf /'] }).code, 'tools/invalid-selection');
  assert.equal(parseToolSelectionInput({ allowedTools: new Array(MAX_ALLOWED_TOOLS + 1).fill('git.status') }).code, 'tools/invalid-selection');
  assert.equal(parseToolSelectionInput({}).code, 'tools/invalid-selection');
  const parsed = parseToolSelectionInput({
    allowedTools: ['git.status', 'github.repos.list', 'git.status'],
    restrictions: { workspace: { id: 'w1', label: 'Alpha' }, project: 'p1', agent: { id: 'reviewer', label: 'Reviewer' } },
  });
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.selection.allowedTools, ['git.status', 'github.repos.list'], 'duplicates removed, order kept');
  assert.equal(parsed.selection.version, 1);
  assert.equal(parsed.selection.mode, 'allow-list');
  assert.deepEqual(parsed.selection.restrictions.project, { id: 'p1', label: 'p1' }, 'a bare string restriction is normalized');
  assert.deepEqual(normalizeToolRestrictions({ workspaceId: 'w9', workspaceName: 'Nine' }).workspace, { id: 'w9', label: 'Nine' });

  // --- legacy vs explicit allow-list vs deny-all ---
  const legacy = createToolPolicy(null);
  assert.equal(legacy.enforced, false);
  assert.equal(legacy.allowedTools, null);
  assert.equal(evaluateToolAccess(legacy, 'anything').allowed, true, 'legacy prompt is unrestricted (unchanged)');
  assert.equal(evaluateToolAccess(legacy, 'anything').decision, 'legacy');

  const policy = createToolPolicy(parsed.selection);
  assert.equal(policy.enforced, true);
  assert.deepEqual(policy.allowedTools, ['git.status', 'github.repos.list']);
  assert.deepEqual(evaluateToolAccess(policy, 'git.status'), { allowed: true, code: 'tools/allowed', decision: 'allow', tool: 'git.status' });
  const denied = evaluateToolAccess(policy, 'git.diff');
  assert.equal(denied.allowed, false);
  assert.equal(denied.code, 'tools/not-allowed');
  assert.match(denied.error, /not in this prompt's allowed tool list/);
  const shell = evaluateToolAccess(policy, 'run_command');
  assert.equal(shell.allowed, false, 'an arbitrary shell tool can never be allowed by a plugin selection');
  assert.equal(shell.code, 'tools/not-allowed');
  assert.throws(() => assertToolAllowed(policy, 'bash'), (error) => error instanceof ToolPolicyError && error.code === 'tools/not-allowed');

  const denyAll = createToolPolicy({ allowedTools: [], restrictions: {} });
  assert.equal(denyAll.enforced, true);
  assert.deepEqual(denyAll.allowedTools, []);
  assert.equal(evaluateToolAccess(denyAll, 'git.status').code, 'tools/not-allowed', 'explicit empty list denies every tool (not legacy)');

  assert.equal(evaluateToolAccess({}, 'git.status').code, 'tools/invalid-policy', 'a missing policy fails closed');
  assert.equal(evaluateToolAccess(createInvalidToolPolicy(), 'git.status').code, 'tools/invalid-selection');

  // live registry re-check
  const liveOk = evaluateToolAccess(policy, 'git.status', { enabledTools: [{ name: 'git.status' }] });
  assert.equal(liveOk.allowed, true);
  const liveMissing = evaluateToolAccess(policy, 'github.repos.list', { enabledTools: ['git.status'] });
  assert.equal(liveMissing.allowed, false);
  assert.equal(liveMissing.code, 'tools/not-enabled');

  // --- selection against registry + scope ---
  const enabledTools = ['git.status', 'git.diff'];
  assert.equal(validateToolSelection({ allowedTools: ['git.status'], restrictions: {} }, { enabledTools }).ok, true);
  const notEnabled = validateToolSelection({ allowedTools: ['git.status', 'github.repos.list'], restrictions: {} }, { enabledTools });
  assert.equal(notEnabled.ok, false);
  assert.equal(notEnabled.code, 'tools/not-enabled');
  assert.deepEqual(notEnabled.tools, ['github.repos.list']);
  const scopeSelection = {
    allowedTools: ['git.status'],
    restrictions: { workspace: { id: 'w1', label: 'Alpha' }, project: { id: 'p1', label: 'One' }, agent: { id: 'reviewer', label: 'Reviewer' } },
  };
  const inScope = { enabledTools, workspaceId: 'w1', projectId: 'p1', agentId: 'reviewer' };
  assert.equal(validateToolSelection(scopeSelection, inScope).ok, true);
  const wrongWorkspace = validateToolSelection(scopeSelection, { ...inScope, workspaceId: 'w2' });
  assert.equal(wrongWorkspace.code, 'tools/restriction-mismatch');
  assert.equal(wrongWorkspace.field, 'workspace');
  const wrongProject = validateToolSelection(scopeSelection, { ...inScope, projectId: 'p2' });
  assert.equal(wrongProject.field, 'project');
  const wrongAgent = validateToolSelection(scopeSelection, { ...inScope, agentId: 'engineer' });
  assert.equal(wrongAgent.field, 'agent');
  assert.equal(validateToolSelection(scopeSelection, { ...inScope, agentId: null }).field, 'agent');
  assert.equal(validateToolSelection(scopeSelection, { ...inScope, workspaceId: null }).code, 'tools/restriction-mismatch');

  // --- metadata round-trip ---
  assert.deepEqual(readToolSelection({}), { present: false, selection: null, error: null }, 'no metadata key = legacy');
  assert.deepEqual(readToolSelection(null), { present: false, selection: null, error: null });
  const round = readToolSelection({ [TOOL_SELECTION_METADATA_KEY]: parsed.selection });
  assert.equal(round.present, true);
  assert.deepEqual(round.selection, parsed.selection);
  const malformed = readToolSelection({ [TOOL_SELECTION_METADATA_KEY]: { allowedTools: 'nope' } });
  assert.equal(malformed.present, true);
  assert.equal(malformed.selection, null);
  assert.equal(malformed.error.code, 'tools/invalid-selection');
  assert.equal(toolPolicyFromMetadata({}).enforced, false);
  assert.equal(toolPolicyFromMetadata({ [TOOL_SELECTION_METADATA_KEY]: { allowedTools: 'nope' } }).valid, false, 'malformed metadata fails closed');
  assert.equal(toolPolicyFromMetadata(JSON.stringify({ [TOOL_SELECTION_METADATA_KEY]: parsed.selection })).enforced, true);
  assert.equal(toolSelectionsEqual(parsed.selection, { ...parsed.selection, allowedTools: [...parsed.selection.allowedTools].reverse() }), true, 'idempotency compare is order-insensitive');
  assert.equal(toolSelectionsEqual(parsed.selection, null), false);
  assert.equal(toolSelectionsEqual(null, null), true);
  assert.match(describeToolPolicy(legacy), /legacy/);
  assert.match(describeToolPolicy(policy), /2 allowed plugin tool/);
  assert.match(describeToolRestrictions(policy.restrictions), /restricted to workspace Alpha · project p1 · agent Reviewer/);
});

// ---------------------------------------------------------------------------
// Prompt creation route: validation + persistence + truthful exposure
// ---------------------------------------------------------------------------
test('V6.5 local tools route: validates against the enabled plugin registry + scope, persists metadata_json, exposes toolSelection per prompt', async () => {
  const rt = runtime();
  const { app, db } = rt;
  try {
    const { project, workspaceId } = await createWorkspaceProject(app, 'Tools Route Project');
    const otherWorkspaceId = await createExtraWorkspace(app, 'Other Workspace');
    await installAndEnable(app, 'git');
    // Installed but DISABLED local plugin whose tools must never validate.
    const installedSqlite = await req(app, '/api/v1/plugins/install', { method: 'POST', body: { manifest: toPluginManifest('sqlite') } });
    assert.ok([200, 201].includes(installedSqlite.status), JSON.stringify(installedSqlite.body));

    // The status route and the prompt validator use the same enabled registry.
    const status = await req(app, '/api/v1/plugins/adapters/status');
    assert.equal(status.status, 200, JSON.stringify(status.body));
    const enabledNames = status.body.tools.map((tool) => tool.name);
    assert.ok(enabledNames.includes('git.status') && enabledNames.includes('git.diff'), 'enabled plugin tools are discoverable');
    assert.ok(!enabledNames.includes('sqlite.schema.read'), 'disabled plugin tools are not discoverable');

    const restrictions = RESTRICTIONS(workspaceId, project.id, { workspace: 'Tools Route', project: 'Tools Route Project' });
    const created = await req(app, '/api/v1/prompts', {
      method: 'POST',
      body: {
        projectId: project.id, promptText: 'Inspect the working tree', commandId: 'tools-route-1',
        toolSelection: { allowedTools: ['git.status', 'git.diff'], restrictions },
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.toolSelection.mode, 'allow-list');
    assert.deepEqual(created.body.toolSelection.allowedTools, ['git.status', 'git.diff']);
    assert.equal(created.body.toolSelection.restrictions.workspace.id, workspaceId);

    // persisted in prompt_runs.metadata_json (no migration) next to commandId
    const meta = promptMetaOf(db, created.body.id);
    assert.equal(meta.commandId, 'tools-route-1');
    assert.deepEqual(meta.toolSelection.allowedTools, ['git.status', 'git.diff']);
    assert.equal(meta.toolSelection.restrictions.project.id, project.id);
    assert.equal(meta.toolSelection.restrictions.workspace.id, workspaceId);

    const list = await req(app, `/api/v1/prompts?projectId=${project.id}`);
    const listedRun = list.body.runs.find((run) => run.id === created.body.id);
    assert.ok(listedRun, 'created prompt is listed');
    assert.deepEqual(listedRun.toolSelection, created.body.toolSelection, 'list exposes the sent selection truthfully');
    const detail = await req(app, `/api/v1/prompts/${created.body.id}?projectId=${project.id}`);
    assert.equal(detail.status, 200);
    assert.deepEqual(detail.body.toolSelection, created.body.toolSelection, 'detail exposes the sent selection truthfully');
    const messages = await req(app, `/api/v1/conversations/${created.body.conversationId}/messages?projectId=${project.id}`);
    assert.equal(messages.status, 200, JSON.stringify(messages.body));
    const sentMessage = messages.body.messages.find((message) => message.id === created.body.id);
    assert.ok(sentMessage, 'prompt appears in its conversation messages');
    assert.deepEqual(sentMessage.toolSelection, created.body.toolSelection, 'chat prompt detail can show the sent selection');

    // explicit empty allow-list is persisted as a real deny-all selection
    const denyAll = await req(app, '/api/v1/prompts', {
      method: 'POST', body: { projectId: project.id, promptText: 'No tools please', toolSelection: { allowedTools: [] } },
    });
    assert.equal(denyAll.status, 201, JSON.stringify(denyAll.body));
    assert.deepEqual(denyAll.body.toolSelection.allowedTools, []);
    assert.equal(promptMetaOf(db, denyAll.body.id).toolSelection.allowedTools.length, 0);

    // legacy prompt: no toolSelection key at all, API field null, bytes unchanged behaviour
    const legacy = await req(app, '/api/v1/prompts', {
      method: 'POST', body: { projectId: project.id, promptText: 'Legacy prompt', commandId: 'legacy-1' },
    });
    assert.equal(legacy.status, 201, JSON.stringify(legacy.body));
    assert.equal(legacy.body.toolSelection, null);
    const legacyMeta = promptMetaOf(db, legacy.body.id);
    assert.equal(Object.prototype.hasOwnProperty.call(legacyMeta, 'toolSelection'), false, 'legacy prompt writes no toolSelection metadata');
    assert.equal(legacyMeta.commandId, 'legacy-1');
    const legacyDetail = await req(app, `/api/v1/prompts/${legacy.body.id}?projectId=${project.id}`);
    assert.equal(legacyDetail.body.toolSelection, null);
    assert.equal(JSON.parse(legacyDetail.body.metadata_json).toolSelection, undefined);

    // --- refused selections: nothing is persisted ---
    const countPrompts = () => db.prepare('SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ?').get(project.id).c;
    const before = countPrompts();
    const deny = async (toolSelection, expectedCode, expectedField, extra = {}) => {
      const res = await req(app, '/api/v1/prompts', {
        method: 'POST', body: { projectId: project.id, promptText: 'Refused selection', toolSelection, ...extra },
      });
      assert.equal(res.status, expectedCode === 'tools/invalid-selection' ? 400 : 403, JSON.stringify(res.body));
      assert.equal(res.body.code, expectedCode);
      if (expectedField) assert.equal(res.body.field, expectedField);
      assert.equal(countPrompts(), before, 'a refused selection writes no prompt row');
      return res;
    };
    await deny({ allowedTools: ['run_command'] }, 'tools/invalid-selection');
    await deny({ allowedTools: ['git.status; rm -rf /'] }, 'tools/invalid-selection');
    await deny({ allowedTools: ['shell.exec'] }, 'tools/not-enabled', 'allowedTools');
    await deny({ allowedTools: ['sqlite.schema.read'] }, 'tools/not-enabled', 'allowedTools');
    await deny({ allowedTools: ['git.status'], restrictions: { ...restrictions, workspace: { id: otherWorkspaceId, label: 'Other' } } }, 'tools/restriction-mismatch', 'workspace');
    await deny({ allowedTools: ['git.status'], restrictions: { ...restrictions, project: { id: 'pr_other_project', label: 'Other' } } }, 'tools/restriction-mismatch', 'project');
    await deny({ allowedTools: ['git.status'], restrictions: { ...restrictions, agent: { id: 'reviewer', label: 'Reviewer' } } }, 'tools/restriction-mismatch', 'agent');
    // agent restriction is satisfied by the explicit requested role
    const withAgent = await req(app, '/api/v1/prompts', {
      method: 'POST', body: {
        projectId: project.id, promptText: 'Reviewer scoped', requestedRole: 'reviewer',
        toolSelection: { allowedTools: ['git.status'], restrictions: { ...restrictions, agent: { id: 'reviewer', label: 'Reviewer' } } },
      },
    });
    assert.equal(withAgent.status, 201, JSON.stringify(withAgent.body));
    assert.equal(withAgent.body.toolSelection.restrictions.agent.id, 'reviewer');
    // scope-less selection is valid (no restriction slots set)
    const unscoped = await req(app, '/api/v1/prompts', {
      method: 'POST', body: { projectId: project.id, promptText: 'Unscoped allow list', toolSelection: { allowedTools: ['git.status'] } },
    });
    assert.equal(unscoped.status, 201, JSON.stringify(unscoped.body));

    // flat allowedTools + toolRestrictions shorthand is accepted and normalized
    const flat = await req(app, '/api/v1/prompts', {
      method: 'POST', body: { projectId: project.id, promptText: 'Flat shape', allowedTools: ['git.status'], toolRestrictions: restrictions },
    });
    assert.equal(flat.status, 201, JSON.stringify(flat.body));
    assert.deepEqual(flat.body.toolSelection.allowedTools, ['git.status']);
    assert.equal(flat.body.toolSelection.restrictions.project.id, project.id);
    // restrictions without an allow-list are refused, never silently ignored
    const restrictionsOnly = await req(app, '/api/v1/prompts', {
      method: 'POST', body: { projectId: project.id, promptText: 'Restrictions only', toolRestrictions: restrictions },
    });
    assert.equal(restrictionsOnly.status, 400);
    assert.equal(restrictionsOnly.body.code, 'tools/invalid-selection');

    // an unvalidated body.metadata.toolSelection is never persisted
    const viaMetadata = await req(app, '/api/v1/prompts', {
      method: 'POST', body: { projectId: project.id, promptText: 'Metadata smuggle', metadata: { note: 'kept', toolSelection: { allowedTools: ['run_command'] } } },
    });
    assert.equal(viaMetadata.status, 201);
    const smuggled = promptMetaOf(db, viaMetadata.body.id);
    assert.equal(smuggled.note, 'kept', 'ordinary metadata behaviour is preserved');
    assert.equal(smuggled.toolSelection, undefined, 'body.metadata cannot inject a tool selection');

    // idempotency: same commandId + same selection replays; a different selection conflicts
    const replaySame = await req(app, '/api/v1/prompts', {
      method: 'POST', body: { projectId: project.id, promptText: 'Inspect the working tree', commandId: 'tools-route-1', toolSelection: { allowedTools: ['git.diff', 'git.status'], restrictions } },
    });
    assert.equal(replaySame.status, 200, JSON.stringify(replaySame.body));
    assert.equal(replaySame.body.idempotent, true);
    assert.equal(replaySame.body.id, created.body.id);
    assert.deepEqual(replaySame.body.toolSelection.allowedTools, ['git.status', 'git.diff']);
    const replayConflict = await req(app, '/api/v1/prompts', {
      method: 'POST', body: { projectId: project.id, promptText: 'Inspect the working tree', commandId: 'tools-route-1', toolSelection: { allowedTools: ['git.status'], restrictions } },
    });
    assert.equal(replayConflict.status, 409);
    assert.equal(replayConflict.body.code, 'tools/idempotency-conflict');
    const replayLegacyVsSelected = await req(app, '/api/v1/prompts', {
      method: 'POST', body: { projectId: project.id, promptText: 'Inspect the working tree', commandId: 'tools-route-1' },
    });
    assert.equal(replayLegacyVsSelected.status, 409, 'omitting the selection on replay does not silently widen the prompt');

    // A disabled plugin remains selectable only after it is enabled again.
    const sqliteEnable = await req(app, '/api/v1/plugins/sqlite/enable', { method: 'POST', body: { acknowledgePermissions: true } });
    assert.equal(sqliteEnable.status, 200, JSON.stringify(sqliteEnable.body));
    const afterEnable = await req(app, '/api/v1/prompts', {
      method: 'POST', body: { projectId: project.id, promptText: 'Now enabled', toolSelection: { allowedTools: ['sqlite.schema.read'] } },
    });
    assert.equal(afterEnable.status, 201, JSON.stringify(afterEnable.body));
    assert.deepEqual(afterEnable.body.toolSelection.allowedTools, ['sqlite.schema.read']);
  } finally { db.close(); }
});

// ---------------------------------------------------------------------------
// Scheduler → worker execution context
// ---------------------------------------------------------------------------
test('V6.5 local tools queue → scheduler → worker: allowed tools + restrictions reach the worker context (legacy stays null)', async () => {
  const seen = [];
  const worker = async (run, ctx) => {
    seen.push({ runId: run.id, ctx });
    return { status: 'completed', output: 'synthetic tool-context completion' };
  };
  const rt = runtime({
    scheduler: {
      concurrency: 2, perProjectConcurrency: 2, pollMs: 60_000, leaseMs: 30_000, heartbeatMs: 5_000, monitorMs: 10, worker,
    },
  });
  const { app, db, scheduler } = rt;
  try {
    const { project, workspaceId } = await createWorkspaceProject(app, 'Tools Context Project');
    await installAndEnable(app, 'git');
    const restrictions = RESTRICTIONS(workspaceId, project.id);
    const selected = await req(app, '/api/v1/prompts', {
      method: 'POST', body: { projectId: project.id, promptText: 'selected tools prompt', toolSelection: { allowedTools: ['git.status'], restrictions } },
    });
    assert.equal(selected.status, 201, JSON.stringify(selected.body));
    const legacy = await req(app, '/api/v1/prompts', {
      method: 'POST', body: { projectId: project.id, promptText: 'legacy prompt' },
    });
    assert.equal(legacy.status, 201, JSON.stringify(legacy.body));
    const none = await req(app, '/api/v1/prompts', {
      method: 'POST', body: { projectId: project.id, promptText: 'deny all prompt', toolSelection: { allowedTools: [], restrictions } },
    });
    assert.equal(none.status, 201, JSON.stringify(none.body));

    scheduler.started = true;
    scheduler.tick();
    await waitFor(() => seen.length === 3, { label: 'all three claimed and delivered to the worker' });

    const byId = new Map(seen.map((entry) => [entry.runId, entry.ctx]));
    const selectedCtx = byId.get(selected.body.id);
    assert.ok(selectedCtx, 'selected prompt reached the injected worker');
    assert.deepEqual(selectedCtx.allowedTools, ['git.status'], 'scheduler passes allowedTools into the worker execution context');
    assert.equal(selectedCtx.toolSelectionEnforced, true);
    assert.equal(selectedCtx.toolPolicy.enforced, true);
    assert.equal(selectedCtx.toolPolicy.valid, true);
    assert.equal(selectedCtx.toolPolicy.mode, 'allow-list');
    assert.deepEqual(selectedCtx.toolPolicy.allowedTools, ['git.status']);
    assert.equal(selectedCtx.toolRestrictions.workspace.id, workspaceId);
    assert.equal(selectedCtx.toolRestrictions.project.id, project.id);
    assert.equal(selectedCtx.toolRestrictions.agent, null);
    // the policy the worker received really denies an out-of-list tool
    assert.equal(evaluateToolAccess(selectedCtx.toolPolicy, 'git.status').allowed, true);
    assert.equal(evaluateToolAccess(selectedCtx.toolPolicy, 'git.diff').code, 'tools/not-allowed');
    assert.equal(evaluateToolAccess(selectedCtx.toolPolicy, 'run_command').code, 'tools/not-allowed');

    const legacyCtx = byId.get(legacy.body.id);
    assert.equal(legacyCtx.allowedTools, null, 'legacy prompt context has no allow-list');
    assert.equal(legacyCtx.toolSelectionEnforced, false);
    assert.equal(legacyCtx.toolPolicy.enforced, false);
    assert.equal(legacyCtx.toolPolicy.allowedTools, null);
    assert.equal(evaluateToolAccess(legacyCtx.toolPolicy, 'git.status').allowed, true, 'legacy worker context stays unrestricted');

    const noneCtx = byId.get(none.body.id);
    assert.deepEqual(noneCtx.allowedTools, [], 'explicit empty selection is an empty array, not null');
    assert.equal(noneCtx.toolSelectionEnforced, true);
    assert.equal(evaluateToolAccess(noneCtx.toolPolicy, 'git.status').code, 'tools/not-allowed');

    await waitFor(async () => {
      const rows = db.prepare('SELECT id, status FROM prompt_runs WHERE project_id = ?').all(project.id);
      return rows.length === 3 && rows.every((row) => row.status === 'completed');
    }, { label: 'all three prompts completed by the injected worker' });
  } finally {
    try { await rt.scheduler.stop({ timeoutMs: 200 }); } catch { /* not started via start() */ }
    db.close();
  }
});

// ---------------------------------------------------------------------------
// Claim-time enforcement (real worker): plugin disabled / scope drift → blocked
// ---------------------------------------------------------------------------
test('V6.5 local tools enforcement: a prompt whose selected plugin is disabled after enqueue is BLOCKED at claim with no work side effects', async () => {
  const rt = runtime();
  const { app, db, scheduler } = rt;
  try {
    const { project, workspaceId } = await createWorkspaceProject(app, 'Tools Disabled Project');
    await installAndEnable(app, 'git');
    const restrictions = RESTRICTIONS(workspaceId, project.id);
    const created = await req(app, '/api/v1/prompts', {
      method: 'POST', body: {
        projectId: project.id, promptText: 'Use git status', mode: 'execute',
        toolSelection: { allowedTools: ['git.status'], restrictions },
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    // Disable the plugin AFTER the prompt was queued (and its selection validated).
    const disabled = await req(app, '/api/v1/plugins/git/disable', { method: 'POST', body: {} });
    assert.equal(disabled.status, 200, JSON.stringify(disabled.body));

    scheduler.started = true;
    scheduler.tick();
    const row = await waitFor(() => {
      const current = db.prepare('SELECT id, status, error, steps_json FROM prompt_runs WHERE id = ?').get(created.body.id);
      return current && current.status === 'blocked' ? current : null;
    }, { label: 'prompt blocked by the worker tool gate' });
    assert.match(row.error, /tools\/not-enabled/);
    assert.match(row.error, /not in the enabled plugin tool registry|not enabled/i);
    const steps = JSON.parse(row.steps_json || '[]');
    const toolStep = steps.find((step) => step.label === 'Tools');
    assert.ok(toolStep, 'worker records a Tools step');
    assert.match(toolStep.detail, /blocked: tools\/not-enabled/);
    assert.match(toolStep.detail, /git\.status/);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM work_items WHERE project_id = ?').get(project.id).c, 0, 'blocked before any work item was created');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM checkpoints').get().c, 0, 'no checkpoint written');
    const detail = await req(app, `/api/v1/prompts/${created.body.id}?projectId=${project.id}`);
    assert.equal(detail.body.status, 'blocked');
    assert.deepEqual(detail.body.toolSelection.allowedTools, ['git.status'], 'the sent selection is still exposed truthfully after the block');
  } finally { db.close(); }
});

test('V6.5 local tools enforcement: workspace/project scope drift after enqueue blocks the claim; a scope-less selection is unaffected', async () => {
  const rt = runtime();
  const { app, db, scheduler } = rt;
  try {
    const { project, workspaceId } = await createWorkspaceProject(app, 'Tools Drift Project');
    await installAndEnable(app, 'git');
    const restrictions = RESTRICTIONS(workspaceId, project.id);
    const scoped = await req(app, '/api/v1/prompts', {
      method: 'POST', body: {
        projectId: project.id, promptText: 'Scoped tool prompt', mode: 'execute',
        toolSelection: { allowedTools: ['git.status'], restrictions },
      },
    });
    assert.equal(scoped.status, 201, JSON.stringify(scoped.body));
    const unscoped = await req(app, '/api/v1/prompts', {
      method: 'POST', body: {
        projectId: project.id, promptText: 'Unscoped tool prompt', mode: 'execute',
        toolSelection: { allowedTools: ['git.status'] },
      },
    });
    assert.equal(unscoped.status, 201, JSON.stringify(unscoped.body));
    // Simulate the project moving to a different workspace after enqueue.
    const otherWorkspaceId = await createExtraWorkspace(app, 'Drift Target Workspace');
    db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ?').run(otherWorkspaceId, project.id);

    scheduler.started = true;
    scheduler.tick();
    const blockedRow = await waitFor(() => {
      const current = db.prepare('SELECT status, error, steps_json FROM prompt_runs WHERE id = ?').get(scoped.body.id);
      return current && current.status === 'blocked' ? current : null;
    }, { label: 'scoped prompt blocked by workspace drift' });
    assert.match(blockedRow.error, /tools\/restriction-mismatch/);
    assert.match(blockedRow.error, /another workspace/);
    const steps = JSON.parse(blockedRow.steps_json || '[]');
    assert.ok(steps.some((step) => step.label === 'Tools' && /tools\/restriction-mismatch/.test(step.detail)));
    assert.ok(!steps.some((step) => step.label === 'Work item created'), 'the tool-blocked run was stopped before creating a work item');
    // The scope-less selection passes the tool gate (it then moves on to the
    // ordinary execution-capacity path, which is irrelevant here: assert only
    // that it did NOT get blocked by the tool gate).
    const unscopedRow = await waitFor(() => {
      const current = db.prepare('SELECT status, error, steps_json FROM prompt_runs WHERE id = ?').get(unscoped.body.id);
      return current && current.status !== 'queued' && current.status !== 'running' ? current : null;
    }, { label: 'unscoped prompt passed the tool gate' });
    assert.ok(!/tools\//.test(unscopedRow.error || ''), `unscoped prompt must not be blocked by the tool gate: ${unscopedRow.error}`);
    assert.ok(JSON.parse(unscopedRow.steps_json || '[]').some((step) => step.label === 'Tools' && /allow-list enforced at claim/.test(step.detail)));
  } finally { db.close(); }
});

// ---------------------------------------------------------------------------
// UI: payload, display, clear-on-send (sliced real client functions in a VM)
// ---------------------------------------------------------------------------
test('V6.5 local tools UI: sendPrompt sends the chosen allow-list, shows it on queued rows, and clears only after send', async () => {
  // Static wiring: payload field, clear placement, queue rendering hooks.
  assert.ok(SOURCE.includes('toolSelection = toolsSelectionPayload();'), 'sendPrompt builds the selection payload');
  assert.ok(SOURCE.includes('...(toolSelection ? { toolSelection } : {}),'), 'an untouched picker omits toolSelection (legacy unchanged)');
  const send = SOURCE.slice(SOURCE.indexOf('async function sendPrompt()'), SOURCE.indexOf('async function handleSlash('));
  const postAt = send.indexOf("const created = await post('/api/v1/prompts', payload);");
  const clearAt = send.indexOf('if (toolSelection) clearToolsSelectionAfterSend();');
  assert.ok(postAt > 0 && clearAt > postAt, 'the picker selection is cleared only after the prompt was accepted');
  assert.ok(!send.slice(0, postAt).includes('clearToolsSelectionAfterSend()'), 'nothing clears the selection before the send succeeds');
  const sync = SOURCE.slice(SOURCE.indexOf('function syncToolsForRoute()'), SOURCE.indexOf('// --- Per-prompt tool selection (V6.5 local tools)'));
  assert.ok(!sync.includes('tools.reset'), 'route changes do not clear the selected tools');
  const outbox = send.slice(send.indexOf('isOutboxNetworkError(error) && payload && commandId'));
  assert.ok(outbox.includes('if (toolSelection) clearToolsSelectionAfterSend();'), 'the offline outbox path also clears after durable queueing');
  assert.ok(SOURCE.includes('queueToolSelectionHtml(row.toolSelection)'), 'queue row detail renders the sent selection');
  assert.ok(SOURCE.includes('data-queue-tools-count='), 'queue row head shows a compact tools badge');
  assert.ok(SOURCE.includes('Tools sent with this prompt'), 'queue detail labels the sent selection');
  assert.ok(SOURCE.includes('prompt-detail-tools') && SOURCE.includes('queueToolSelectionHtml(m.toolSelection)'), 'the prompt detail modal (Goal section included) shows the sent selection too');
  assert.ok(SOURCE.includes('Restricted: ${parts.join(\' · \')}.'), 'restrictions are rendered truthfully');
  assert.ok(SOURCE.includes('No per-prompt tool selection was sent (legacy).'), 'legacy rows say no selection was sent');
  for (const sel of ['.queue-row-tools', '.queue-tools-list', '.queue-tools-restrictions', '.queue-tools-sent']) {
    assert.ok(CSS.includes(sel), `tools queue CSS present: ${sel}`);
  }

  // Behaviour of the real sliced functions in a VM.
  const start = SOURCE.indexOf('// --- Per-prompt tool selection (V6.5 local tools)');
  const end = SOURCE.indexOf('function ensureToolsPickerUi()');
  assert.ok(start > 0 && end > start, 'tool selection helper slice found');
  let uiState = { open: false, query: '', included: ['git.status'], excluded: [], restrictions: {} };
  let resetCalls = 0;
  let renders = 0;
  let model = {
    allToolNames: ['git.status', 'git.diff', 'git.rescan'],
    restrictions: { restrictions: { workspace: { id: 'w1', label: 'Alpha' }, project: { id: 'p1', label: 'Alpha One' }, agent: null } },
  };
  const context = vm.createContext({
    esc: (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])),
    ensureToolsPickerUiState: () => uiState,
    toolsPickerReducer: (state, action) => {
      if (action.type === 'tools.reset') { resetCalls += 1; return { ...state, query: '', included: [], excluded: [] }; }
      return state;
    },
    renderToolsPickerHost: () => { renders += 1; },
    createToolsPickerState: () => uiState,
    get toolsPickerModel() { return model; },
    set toolsPickerModel(value) { model = value; },
  });
  vm.runInContext(`${SOURCE.slice(start, end)}\n;globalThis.__tools = { toolsSelectionPayload, clearToolsSelectionAfterSend, queueToolSelectionHtml, queueToolSelectionText };`, context, { filename: 'v3-client-tools-slice.js' });
  const api = context.__tools;

  // untouched picker → no payload (legacy)
  uiState = { open: false, query: '', included: [], excluded: [], restrictions: {} };
  assert.equal(api.toolsSelectionPayload(), null, 'untouched picker sends no toolSelection');
  // include-only → only the included tool, route-scope restrictions included
  uiState = { open: false, query: '', included: ['git.status'], excluded: [], restrictions: {} };
  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(api.toolsSelectionPayload()), {
    allowedTools: ['git.status'],
    restrictions: { workspace: { id: 'w1', label: 'Alpha' }, project: { id: 'p1', label: 'Alpha One' }, agent: null },
  });
  // exclude-only → all driven tools except the excluded one
  uiState = { open: false, query: '', included: [], excluded: ['git.diff'], restrictions: {} };
  assert.deepEqual(plain(api.toolsSelectionPayload().allowedTools), ['git.status', 'git.rescan']);
  // include + exclude → exclusion can never smuggle an excluded tool back in
  uiState = { open: false, query: '', included: ['git.status', 'git.diff'], excluded: ['git.diff'], restrictions: {} };
  assert.deepEqual(plain(api.toolsSelectionPayload().allowedTools), ['git.status']);
  // excluded wins and query text does not change the sent set (model.allToolNames is unfiltered)
  model = { ...model, query: 'rescan' };
  uiState = { open: false, query: 'rescan', included: [], excluded: ['git.status'], restrictions: {} };
  assert.deepEqual(plain(api.toolsSelectionPayload().allowedTools), ['git.diff', 'git.rescan'], 'a search query never narrows the sent allow-list');
  // clearing happens through the reducer reset and re-renders the tools host
  api.clearToolsSelectionAfterSend();
  assert.equal(resetCalls, 1);
  assert.equal(renders, 1);
  assert.deepEqual(plain(vm.runInContext('toolsPickerUi.included', context)), []);
  assert.deepEqual(plain(vm.runInContext('toolsPickerUi.excluded', context)), []);
  assert.equal(vm.runInContext('toolsPickerModel', context), null);

  // Truthful queue rendering: names escaped, restrictions labelled, legacy and invalid distinct.
  const legacyHtml = api.queueToolSelectionHtml(null);
  assert.ok(legacyHtml.includes('No per-prompt tool selection was sent (legacy).'));
  const html = api.queueToolSelectionHtml({
    allowedTools: ['git.status', '<script>alert(1)</script>'],
    restrictions: { workspace: { id: 'w1', label: 'Alpha <img onerror=x>' }, project: { id: 'p1', label: 'One' }, agent: { id: 'reviewer', label: 'Reviewer' } },
  });
  assert.ok(html.includes('<code>git.status</code>'));
  assert.ok(!html.includes('<script>') && !html.includes('<img'), 'tool names and labels are escaped');
  assert.ok(html.includes('Restricted: Workspace: Alpha &lt;img onerror=x&gt; · Project: One · Agent: Reviewer.'));
  assert.ok(api.queueToolSelectionHtml({ allowedTools: [], restrictions: {} }).includes('No plugin tools allowed (explicit empty selection)'));
  assert.ok(api.queueToolSelectionHtml({ invalid: true, allowedTools: [] }).includes('Invalid tool selection — blocked'));
  assert.equal(api.queueToolSelectionText({ allowedTools: ['git.status', 'git.diff'] }), '2 plugin tool(s) allowed');
});

// ---------------------------------------------------------------------------
// Follow-up regressions handed over by w129 (same v3-client.js / app.js scope)
// ---------------------------------------------------------------------------
test('V6.5 follow-up regression: resetWorkspaceMemory clears the hidden Tools picker host (no stale project name in aria-live text)', () => {
  const start = SOURCE.indexOf('function resetWorkspaceMemory()');
  const end = SOURCE.indexOf('// --- account state resolution');
  assert.ok(start > 0 && end > start, 'resetWorkspaceMemory slice found');
  const fn = SOURCE.slice(start, end);
  assert.ok(fn.includes("$('#v3-tools-picker')"), 'reset targets the tools picker host');
  assert.ok(fn.includes("toolsHost.innerHTML = ''") && fn.includes('toolsHost.hidden = true'), 'the hidden host markup is emptied and hidden on reset');

  // Behavioural VM slice of the real reset function: the host must lose its
  // stale restriction text and the cached model must be dropped.
  const hosts = new Map();
  const toolsHost = { innerHTML: 'Restricted: Workspace: Alpha · Project: Alpha One.', hidden: true };
  hosts.set('#v3-tools-picker', toolsHost);
  const $ = (selector) => hosts.get(selector) ?? null;
  const state = { auth: { epoch: 0 }, outbox: null };
  const context = vm.createContext({
    state, $, document: { body: { style: {} } }, innerWidth: 1200,
    clearTimeout() {}, resetEmergencyState() {}, stopApprovalsPolling() {}, renderOutboxIndicator() {}, sidebarModelAvailable: () => false,
    createSidebarDrawerState: () => ({}), console,
  });
  vm.runInContext(
    `let toolsPickerModel = { allToolNames: ['git.status'] };\n${fn}\n;globalThis.__resetWorkspaceMemory = resetWorkspaceMemory;globalThis.__getToolsPickerModel = () => toolsPickerModel;`,
    context,
    { filename: 'v3-client-reset-slice.js' },
  );
  context.__resetWorkspaceMemory();
  assert.equal(toolsHost.innerHTML, '', 'stale project name removed from the aria-live restriction text');
  assert.equal(toolsHost.hidden, true, 'the tools host stays hidden after reset');
  assert.equal(context.__getToolsPickerModel(), null, 'the cached picker model is dropped so the next render rebuilds it');
});

test('V6.5 follow-up regression: Google start forwards prompt=select_account for switch_account/add_account (and reauth), but not for plain sign-in', async () => {
  const envKeys = ['SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
    'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL'];
  const saved = {};
  for (const key of envKeys) saved[key] = process.env[key];
  const rt = (() => {
    try {
      process.env.SHALL_GOOGLE_CLIENT_ID = '1234567890-w128test.apps.googleusercontent.com';
      process.env.SHALL_GOOGLE_CLIENT_SECRET = 'w128-test-only-client-secret';
      process.env.SHALL_GOOGLE_REDIRECT_URI = 'http://127.0.0.1:43158/api/v1/auth/google/callback';
      delete process.env.SHALL_AUTH_TEST_IDP; delete process.env.SHALL_AUTH_TEST_DATA;
      delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL;
      return runtime();
    } finally {
      // restore after createApp has captured the configuration
      for (const key of envKeys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
    }
  })();
  const { app, db } = rt;
  try {
    const startGoogle = async (body) => {
      const res = await app.request('http://localhost/api/v1/auth/google/start', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
      });
      const data = await res.json();
      return { status: res.status, body: data };
    };
    const switchRes = await startGoogle({ returnTo: '/v3', channel: 'web', intent: 'switch_account', switchAccount: true, prompt: 'select_account' });
    assert.equal(switchRes.status, 200, JSON.stringify(switchRes.body));
    const switchUrl = new URL(switchRes.body.authorizationUrl);
    assert.equal(switchUrl.searchParams.get('prompt'), 'select_account', 'switch_account asks Google for an explicit account choice');
    assert.equal(switchRes.body.intent, undefined, 'switch_account is still an ordinary sign-in, not re-auth');

    const addRes = await startGoogle({ returnTo: '/v3', channel: 'web', intent: 'add_account', addAccount: true, prompt: 'select_account' });
    assert.equal(addRes.status, 200, JSON.stringify(addRes.body));
    assert.equal(new URL(addRes.body.authorizationUrl).searchParams.get('prompt'), 'select_account', 'add_account also opens Google account chooser');

    const reauthRes = await startGoogle({ returnTo: '/v3', channel: 'web', intent: 'reauth', reauth: true, prompt: 'select_account' });
    assert.equal(reauthRes.status, 200, JSON.stringify(reauthRes.body));
    assert.equal(reauthRes.body.intent, 'reauth');
    assert.equal(new URL(reauthRes.body.authorizationUrl).searchParams.get('prompt'), 'select_account', 're-auth prompt is unchanged');

    const plainRes = await startGoogle({ returnTo: '/v3', channel: 'web' });
    assert.equal(plainRes.status, 200, JSON.stringify(plainRes.body));
    assert.equal(new URL(plainRes.body.authorizationUrl).searchParams.get('prompt'), null, 'plain sign-in keeps its previous URL (no forced account chooser)');
  } finally { db.close(); }
});
