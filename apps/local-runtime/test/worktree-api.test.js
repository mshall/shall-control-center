// Worktree HTTP API, project workspace UI markers, and runtime hardening:
// D1 fresh-data cost safety, D2 Command Center loading/error states,
// D3 mobile active project reveal, D4 mobile active tab reveal,
// D5 mixed-direction message bubbles, and stable discovery card order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { createApp } from '../src/app.js';
import { localAIAdmissionTestOptions } from './localAIAdmissionFixture.js'; // W876: synthetic trusted evidence/telemetry for the allowed local-model path
import { resolveExecutionDirectory } from '@shall/shall-execute';

const TMP = realpathSync(tmpdir());

function boot(opts = {}) {
  const { scheduler, ...rest } = opts;
  return createApp({ ...localAIAdmissionTestOptions(['qwen3-coder:30b']),
    dbPath: ':memory:', ...rest,
    scheduler: { pollMs: 5, heartbeatMs: 200, leaseMs: 3000, monitorMs: 15, ...scheduler },
  });
}

/** Create an app, always stopping its scheduler and closing the store afterwards. */
function bootT(t, opts = {}) {
  const ctx = boot(opts);
  t.after(async () => {
    try { await ctx.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
    try { ctx.db.close(); } catch { /* already closed */ }
  });
  return ctx;
}

function tempRoot(t, label) {
  const root = realpathSync(mkdtempSync(join(TMP, `shall-${label}-`)));
  t.after(() => { try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ } });
  return root;
}

function setWorktreeRoot(t, root) {
  const prev = process.env.SHALL_WORKTREE_ROOT;
  process.env.SHALL_WORKTREE_ROOT = root;
  t.after(() => {
    if (prev === undefined) delete process.env.SHALL_WORKTREE_ROOT;
    else process.env.SHALL_WORKTREE_ROOT = prev;
  });
}

function makeGitRepo(root, name = 'repo') {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@shall.local'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Shall Test'], { cwd: dir });
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: dir });
  writeFileSync(join(dir, 'README.md'), '# fixture\n');
  execFileSync('git', ['add', 'README.md'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'initial', '--no-gpg-sign'], { cwd: dir });
  return dir;
}

async function json(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, {
    method,
    ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

async function createProject(app, name, extra = {}) {
  // V6.2: project creation names its workspace explicitly (fixture uses the
  // first workspace returned for the owner, never an implicit server fallback).
  const listed = await json(app, '/api/v1/workspaces');
  const workspaceId = listed.data?.workspaces?.[0]?.id;
  const res = await json(app, '/api/v1/projects', { method: 'POST', body: { name, workspaceId, ...extra } });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data.project;
}

let repoSeq = 0;
function addRepository(db, projectId, localPath, { name = 'fixture', branch = 'main' } = {}) {
  const id = `repo_s${++repoSeq}_${Math.random().toString(36).slice(2, 8)}`;
  db.prepare(`INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path)
              VALUES (?, ?, 'local', NULL, ?, ?, ?, ?)`)
    .run(id, projectId, name, `local://${name}`, branch, localPath);
  return id;
}

function seedLocalModel(db) {
  db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_test','ollama','qwen3-coder:30b','Qwen','active')").run();
  db.prepare("INSERT INTO model_scores (model_id, level, weights_profile, total, evidence_coverage, confidence) VALUES ('m_test','verified','balanced_engineering',92,1,1)").run();
}

async function waitForRun(app, projectId, runId, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await json(app, `/api/v1/prompts?projectId=${projectId}`);
    const run = r.data?.runs?.find((x) => x.id === runId);
    if (run && !['queued', 'running'].includes(run.status)) return run;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`prompt run ${runId} did not finish within ${timeoutMs}ms`);
}

test('worktree API: repositories, create, list filter and release are project-scoped', async (t) => {
  const root = tempRoot(t, 'wt-api');
  const repo = makeGitRepo(root);
  const worktreeRoot = join(root, 'worktrees');
  setWorktreeRoot(t, worktreeRoot);
  const { app, db } = bootT(t);
  const project = await createProject(app, 'Worktree API A');
  const repositoryId = addRepository(db, project.id, repo, { name: 'fixture-repo' });

  let res = await json(app, `/api/v1/projects/${project.id}/repositories`);
  assert.equal(res.status, 200);
  assert.equal(res.data.projectId, project.id);
  assert.equal(res.data.repositories.length, 1);
  assert.equal(res.data.repositories[0].id, repositoryId);
  assert.equal(res.data.repositories[0].name, 'fixture-repo');
  assert.equal(res.data.repositories[0].local_path, repo);

  // Explicit project is required and validated; query assertion must agree.
  assert.equal((await json(app, '/api/v1/projects/p_missing/repositories')).status, 404);
  assert.equal((await json(app, '/api/v1/projects/p_missing/worktrees')).status, 404);
  assert.equal((await json(app, `/api/v1/projects/${project.id}/repositories?projectId=p_missing`)).status, 400);
  assert.equal((await json(app, `/api/v1/projects/${project.id}/worktrees?projectId=p_missing`)).status, 400);

  const created = await json(app, `/api/v1/projects/${project.id}/worktrees`, {
    method: 'POST', body: { projectId: project.id, repositoryId, branch: 'feature/api-create' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const wt = created.data;
  assert.match(wt.id, /^wt_[0-9a-f]{12}$/);
  assert.equal(wt.repository_id, repositoryId);
  assert.equal(wt.branch, 'feature/api-create');
  assert.equal(wt.state, 'active');
  assert.equal(wt.released_at, null);
  assert.ok(wt.created_at);
  assert.ok(wt.path.startsWith(worktreeRoot + sep), `path ${wt.path} should live under the configured worktree root`);
  assert.equal(existsSync(wt.path), true);

  let list = await json(app, `/api/v1/projects/${project.id}/worktrees`);
  assert.equal(list.status, 200);
  assert.equal(list.data.projectId, project.id);
  assert.deepEqual(list.data.worktrees.map((w) => w.id), [wt.id]);
  list = await json(app, `/api/v1/projects/${project.id}/worktrees?repositoryId=${repositoryId}`);
  assert.equal(list.status, 200);
  assert.deepEqual(list.data.worktrees.map((w) => w.id), [wt.id]);
  assert.equal((await json(app, `/api/v1/projects/${project.id}/worktrees?repositoryId=repo_missing`)).status, 404);

  // body projectId that conflicts with the path is refused
  assert.equal((await json(app, `/api/v1/projects/${project.id}/worktrees`, {
    method: 'POST', body: { projectId: 'p_other', repositoryId, branch: 'feature/mismatch' },
  })).status, 400);

  // Release is a soft state change: directory removed, row preserved.
  const released = await json(app, `/api/v1/worktrees/${wt.id}/release`, { method: 'POST', body: { projectId: project.id } });
  assert.equal(released.status, 200, JSON.stringify(released.data));
  assert.equal(released.data.id, wt.id);
  assert.equal(released.data.state, 'released');
  assert.ok(released.data.released_at);
  assert.equal(existsSync(wt.path), false);
  list = await json(app, `/api/v1/projects/${project.id}/worktrees`);
  assert.equal(list.data.worktrees.length, 1);
  assert.equal(list.data.worktrees[0].state, 'released');
  // Idempotent release returns the preserved row.
  const again = await json(app, `/api/v1/worktrees/${wt.id}/release`, { method: 'POST', body: { projectId: project.id } });
  assert.equal(again.status, 200);
  assert.equal(again.data.state, 'released');
  // Release needs an explicit valid project target.
  assert.equal((await json(app, `/api/v1/worktrees/${wt.id}/release`, { method: 'POST', body: {} })).status, 400);
  assert.equal((await json(app, `/api/v1/worktrees/${wt.id}/release`, { method: 'POST', body: { projectId: 'p_missing' } })).status, 404);

  // baseRef and explicit path pass through the API.
  const explicitPath = join(root, 'explicit-wt');
  const second = await json(app, `/api/v1/projects/${project.id}/worktrees`, {
    method: 'POST', body: { projectId: project.id, repositoryId, branch: 'feature/api-explicit', baseRef: 'HEAD', path: explicitPath },
  });
  assert.equal(second.status, 201, JSON.stringify(second.data));
  assert.equal(second.data.path, explicitPath);
  assert.equal(existsSync(explicitPath), true);
  const releasedSecond = await json(app, `/api/v1/worktrees/${second.data.id}/release`, { method: 'POST', body: { projectId: project.id } });
  assert.equal(releasedSecond.status, 200, JSON.stringify(releasedSecond.data));
  assert.equal(releasedSecond.data.state, 'released');
});

test('worktree create: main refused (409), bad branch (400), duplicates (409), cross-project repository and agent rejected', async (t) => {
  const root = tempRoot(t, 'wt-rules');
  const repoA = makeGitRepo(root, 'repoA');
  const repoB = makeGitRepo(root, 'repoB');
  setWorktreeRoot(t, join(root, 'worktrees'));
  const { app, db } = bootT(t);
  const a = await createProject(app, 'Rules A');
  const b = await createProject(app, 'Rules B');
  const repoAId = addRepository(db, a.id, repoA, { name: 'repo-a' });
  const repoBId = addRepository(db, b.id, repoB, { name: 'repo-b' });

  const post = (projectId, body) => json(app, `/api/v1/projects/${projectId}/worktrees`, { method: 'POST', body });

  // Protected branches are refused with 409.
  let r = await post(a.id, { repositoryId: repoAId, branch: 'main' });
  assert.equal(r.status, 409, JSON.stringify(r.data));
  assert.equal(r.data.code, 'worktree/branch-forbidden');
  r = await post(a.id, { repositoryId: repoAId, branch: 'master' });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'worktree/branch-forbidden');

  // Malformed branch names are 400.
  r = await post(a.id, { repositoryId: repoAId, branch: 'bad branch' });
  assert.equal(r.status, 400);
  assert.equal(r.data.code, 'worktree/branch-invalid');
  r = await post(a.id, { repositoryId: repoAId, branch: '-oops' });
  assert.equal(r.status, 400);
  assert.equal(r.data.code, 'worktree/branch-invalid');

  // Missing body fields and missing repositories.
  assert.equal((await post(a.id, { branch: 'feature/x' })).status, 400);
  assert.equal((await post(a.id, { repositoryId: repoAId })).status, 400);
  assert.equal((await post(a.id, { repositoryId: 'repo_missing', branch: 'feature/x' })).status, 404);
  // Cross-project repository under A's explicit path is indistinguishable from missing.
  r = await post(a.id, { repositoryId: repoBId, branch: 'feature/cross' });
  assert.equal(r.status, 404, JSON.stringify(r.data));
  assert.match(r.data.error, /repository not found in project/i);
  // A cannot filter its worktree list with B's repository id either.
  assert.equal((await json(app, `/api/v1/projects/${a.id}/worktrees?repositoryId=${repoBId}`)).status, 404);

  // Rejected creates wrote nothing.
  assert.equal(db.prepare('SELECT COUNT(*) c FROM worktrees').get().c, 0);

  // Duplicate active branch -> 409 active-exists.
  const first = await post(a.id, { repositoryId: repoAId, branch: 'feature/dup' });
  assert.equal(first.status, 201, JSON.stringify(first.data));
  r = await post(a.id, { repositoryId: repoAId, branch: 'feature/dup' });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'worktree/active-exists');

  // After releasing without deleting the branch, the same branch still exists in git -> 409 branch-exists.
  assert.equal((await json(app, `/api/v1/worktrees/${first.data.id}/release`, { method: 'POST', body: { projectId: a.id } })).status, 200);
  r = await post(a.id, { repositoryId: repoAId, branch: 'feature/dup' });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'worktree/branch-exists');

  // A supplied agent must belong to the project's organization.
  const boot = await json(app, '/api/v1/agents/bootstrap', { method: 'POST', body: {} });
  assert.equal(boot.status, 201);
  const agents = (await json(app, '/api/v1/agents')).data.agents;
  assert.ok(agents.length > 0);
  const withAgent = await post(a.id, { repositoryId: repoAId, branch: 'feature/agent-ok', agentId: agents[0].id });
  assert.equal(withAgent.status, 201, JSON.stringify(withAgent.data));
  assert.equal(withAgent.data.created_by_agent_id, agents[0].id);

  const org = db.prepare(`
    SELECT o.id, o.tenant_id FROM organizations o
    JOIN workspaces w ON w.org_id = o.id JOIN projects p ON p.workspace_id = w.id WHERE p.id = ?`).get(a.id);
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('org_other_wt', ?, 'Other Org')").run(org.tenant_id);
  db.prepare("INSERT INTO agent_definitions (id, org_id, name, role) VALUES ('agent_other_wt', 'org_other_wt', 'Other Agent', 'backend_engineer')").run();
  r = await post(a.id, { repositoryId: repoAId, branch: 'feature/agent-other', agentId: 'agent_other_wt' });
  assert.equal(r.status, 400);
  assert.equal(r.data.code, 'worktree/agent-outside-organization');
  assert.match(r.data.error, /organization/i);
  assert.equal((await post(a.id, { repositoryId: repoAId, branch: 'feature/agent-missing', agentId: 'agent_missing' })).status, 400);
});

test('worktree release: dirty refusal (409) then explicit force, cross-project rejection, deleteBranch', async (t) => {
  const root = tempRoot(t, 'wt-dirty');
  const repo = makeGitRepo(root);
  setWorktreeRoot(t, join(root, 'worktrees'));
  const { app, db } = bootT(t);
  const a = await createProject(app, 'Dirty A');
  const b = await createProject(app, 'Dirty B');
  const repoAId = addRepository(db, a.id, repo, { name: 'repo-a' });

  const created = await json(app, `/api/v1/projects/${a.id}/worktrees`, {
    method: 'POST', body: { repositoryId: repoAId, branch: 'feature/dirty' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const wt = created.data;
  writeFileSync(join(wt.path, 'scratch.txt'), 'unstaged work\n');

  // Dirty worktree is refused without force and stays active on disk.
  let r = await json(app, `/api/v1/worktrees/${wt.id}/release`, { method: 'POST', body: { projectId: a.id } });
  assert.equal(r.status, 409, JSON.stringify(r.data));
  assert.equal(r.data.code, 'worktree/dirty');
  assert.ok(r.data.details?.count >= 1);
  assert.match(r.data.error, /uncommitted|untracked/i);
  assert.equal(db.prepare('SELECT state FROM worktrees WHERE id = ?').get(wt.id).state, 'active');
  assert.equal(existsSync(wt.path), true);
  assert.equal(existsSync(join(wt.path, 'scratch.txt')), true);

  // Cross-project release is indistinguishable from a missing worktree.
  r = await json(app, `/api/v1/worktrees/${wt.id}/release`, { method: 'POST', body: { projectId: b.id } });
  assert.equal(r.status, 404);
  assert.equal(db.prepare('SELECT state FROM worktrees WHERE id = ?').get(wt.id).state, 'active');
  assert.equal((await json(app, `/api/v1/projects/${b.id}/worktrees`)).data.worktrees.length, 0);
  assert.equal((await json(app, `/api/v1/projects/${a.id}/worktrees`)).data.worktrees.length, 1);
  // Unknown ids and non-boolean flags are refused.
  assert.equal((await json(app, `/api/v1/worktrees/wt_missing/release`, { method: 'POST', body: { projectId: a.id } })).status, 404);
  assert.equal((await json(app, `/api/v1/worktrees/${wt.id}/release`, { method: 'POST', body: { projectId: a.id, force: 'yes' } })).status, 400);
  assert.equal((await json(app, `/api/v1/worktrees/${wt.id}/release`, { method: 'POST', body: { projectId: a.id, deleteBranch: 'yes' } })).status, 400);

  // Explicit force discards the change, removes the directory, preserves the row.
  r = await json(app, `/api/v1/worktrees/${wt.id}/release`, { method: 'POST', body: { projectId: a.id, force: true } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.state, 'released');
  assert.ok(r.data.released_at);
  assert.equal(existsSync(wt.path), false);
  assert.equal(db.prepare('SELECT state FROM worktrees WHERE id = ?').get(wt.id).state, 'released');

  // Explicit deleteBranch removes the (merged) feature branch.
  const second = await json(app, `/api/v1/projects/${a.id}/worktrees`, {
    method: 'POST', body: { repositoryId: repoAId, branch: 'feature/delete-me' },
  });
  assert.equal(second.status, 201, JSON.stringify(second.data));
  r = await json(app, `/api/v1/worktrees/${second.data.id}/release`, { method: 'POST', body: { projectId: a.id, deleteBranch: true } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.state, 'released');
  const branchLeft = execFileSync('git', ['-C', repo, 'branch', '--list', 'feature/delete-me'], { encoding: 'utf8' }).trim();
  assert.equal(branchLeft, '');
});

test('prompt with explicit worktreeId passes execution-directory resolution and runs inside the worktree', async (t) => {
  const root = tempRoot(t, 'wt-prompt');
  const repo = makeGitRepo(root);
  setWorktreeRoot(t, join(root, 'worktrees'));
  let seenDirectory = null;
  const fakeAgent = {
    async run({ directory, onEvent }) {
      seenDirectory = directory;
      onEvent?.({ type: 'model_turn', iteration: 1 });
      return {
        status: 'verified', summary: 'Fixture agent ran in the authorized directory.',
        changedFiles: ['README.md'], verification: { command: ['node', '--test'], exitCode: 0 },
        iterations: 1, toolCalls: 0,
      };
    },
  };
  const { app, db, bootstrap } = bootT(t, { codingAgent: fakeAgent });
  seedLocalModel(db);
  const createdProject = await json(app, '/api/v1/projects', { method: 'POST', body: { workspaceId: bootstrap.workspaceId, name: 'Prompt Worktree', repoPath: repo } });
  assert.equal(createdProject.status, 201, JSON.stringify(createdProject.data));
  const project = createdProject.data.project;
  const repoRow = db.prepare('SELECT * FROM repositories WHERE project_id = ?').get(project.id);
  assert.ok(repoRow, 'importing the project repo must register the repository');

  const wtRes = await json(app, `/api/v1/projects/${project.id}/worktrees`, {
    method: 'POST', body: { repositoryId: repoRow.id, branch: 'feature/prompt-run' },
  });
  assert.equal(wtRes.status, 201, JSON.stringify(wtRes.data));
  const wt = wtRes.data;

  const promptRes = await json(app, '/api/v1/prompts', { method: 'POST', body: {
    projectId: project.id, repositoryId: repoRow.id, worktreeId: wt.id, mode: 'execute',
    promptText: 'Run the fixture agent inside the isolated worktree.',
  } });
  assert.equal(promptRes.status, 201, JSON.stringify(promptRes.data));
  const promptRunId = promptRes.data.id;

  const stored = db.prepare('SELECT context_json FROM prompt_runs WHERE id = ?').get(promptRunId);
  const context = JSON.parse(stored.context_json);
  assert.equal(context.projectId, project.id);
  assert.equal(context.repositoryId, repoRow.id);
  assert.equal(context.worktreeId, wt.id);
  assert.equal(context.branch, 'feature/prompt-run');
  assert.equal(context.environment, 'isolated-worktree');
  const ctxRow = db.prepare('SELECT worktree_id, branch, environment FROM execution_contexts WHERE prompt_run_id = ?').get(promptRunId);
  assert.equal(ctxRow.worktree_id, wt.id);
  assert.equal(ctxRow.branch, 'feature/prompt-run');
  assert.equal(ctxRow.environment, 'isolated-worktree');

  // resolveExecutionDirectory accepts the stored context and lands in the worktree, not the repo root.
  const target = resolveExecutionDirectory(db, context);
  assert.equal(target.directory, wt.path);
  assert.equal(target.worktreeId, wt.id);
  assert.notEqual(target.directory, repoRow.local_path);

  const run = await waitForRun(app, project.id, promptRunId);
  assert.equal(run.status, 'completed', run.error ?? '');
  assert.equal(seenDirectory, wt.path, 'the executed agent must run in the isolated worktree');
  assert.equal(seenDirectory, target.directory);

  // A worktree from another project cannot be attached at context creation.
  const other = await createProject(app, 'Prompt Worktree Other');
  const otherRepoId = addRepository(db, other.id, repo, { name: 'other-project-repo' });
  const forbidden = await json(app, '/api/v1/prompts', { method: 'POST', body: {
    projectId: other.id, repositoryId: otherRepoId, worktreeId: wt.id, mode: 'execute', promptText: 'cross project worktree',
  } });
  assert.equal(forbidden.status, 400, JSON.stringify(forbidden.data));
  assert.equal(forbidden.data.code, 'context/worktree-invalid');
});

test('D1: GET /api/v1/cost is 200 on a fresh data directory without cloud_connections', async (t) => {
  const { app, db } = bootT(t);
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='cloud_connections'").all().length, 0);
  const res = await app.request('/api/v1/cost');
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(data.aws.connections, []);
  assert.equal(data.aws.connectionsUnavailable, true);
  assert.ok(Array.isArray(data.providers));
  assert.ok(data.generatedAt);
  // The guarded read does not fabricate rows or create the table as a side effect.
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='cloud_connections'").all().length, 0);
});

test('shell: worktree manager UI + runtime hardening markers are rendered', async (t) => {
  const { app } = bootT(t);
  const res = await app.request('/classic');
  assert.equal(res.status, 200);
  const html = await res.text();

  // Worktrees UI: active-project manager in the Structure tab with create form and release action.
  assert.match(html, /id="worktrees-panel"/);
  assert.match(html, /data-wt-field="repositoryId"/);
  assert.match(html, /data-wt-field="branch"/);
  assert.match(html, /data-wt-field="baseRef"/);
  assert.match(html, /data-wt-action="create"/);
  assert.match(html, /data-wt-action="release"/);
  assert.match(html, /data-wt-action="refresh"/);
  assert.match(html, /function loadWorktrees/);
  assert.match(html, /structure: 'loadWorktrees'/);
  assert.match(html, /\/api\/v1\/projects\/' \+ encodeURIComponent\(projectId\) \+ '\/repositories'/);
  assert.match(html, /\/api\/v1\/projects\/' \+ encodeURIComponent\(projectId\) \+ '\/worktrees'/);
  assert.match(html, /\/api\/v1\/worktrees\/' \+ encodeURIComponent\(id\) \+ '\/release'/);
  assert.match(html, /data-goto="structure"/);

  // D2: immediate loading placeholder and in-thread retryable error handling.
  assert.match(html, /data-thread-loading/);
  assert.match(html, /Loading conversations for this project/);
  assert.match(html, /data-thread-retry/);
  assert.match(html, /function threadErrorHtml/);
  assert.match(html, /threadState\.rendered/);
  assert.match(html, /Could not reach the local runtime to load conversations/);
  assert.match(html, /Array\.isArray\(data\.runs\)/);

  // D3/D4: active project chip and active tab are scrolled into view in horizontal mobile scrollers.
  assert.match(html, /function revealInScroller\(scroller, target\)/);
  assert.match(html, /function revealActiveTab\(\)/);
  assert.match(html, /function revealActiveProject\(\)/);
  assert.match(html, /revealActiveTab\(\);/);
  assert.match(html, /revealActiveProject\(\);/);
  assert.match(html, /window\.revealActiveTab = revealActiveTab/);
  assert.match(html, /window\.revealActiveProject = revealActiveProject/);

  // D5: message content containers carry dir="auto"; code blocks stay LTR.
  assert.ok((html.match(/dir="auto"/g) ?? []).length >= 4, 'user/assistant/error containers need dir="auto"');
  assert.ok((html.match(/<pre dir="ltr"/g) ?? []).length >= 2, 'code blocks should keep dir="ltr"');

  // Discovery cards keep their on-screen order after Save (no alphabetical jump).
  assert.match(html, /function mergeAgentOrder\(next\)/);
  assert.match(html, /discoveredAgents = mergeAgentOrder\(data\.agents \?\? \[\]\)/);
});

test('rendered shell scripts parse with node --check', async (t) => {
  const { app } = bootT(t);
  const html = await (await app.request('/classic')).text();
  const dir = mkdtempSync(join(TMP, 'shall-shell-check-'));
  t.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
  const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length >= 3, 'expected the theme, classic and module scripts');
  scripts.forEach((m, i) => {
    const ext = /type=["']module/.test(m[1]) ? '.mjs' : '.js';
    const file = join(dir, `script-${i}${ext}`);
    writeFileSync(file, m[2]);
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  });
});
