import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
import {
  DurablePromptScheduler, createExecutionContext, persistExecutionContext, readExecutionContext,
  resolveExecutionDirectory, LocalCodingAgent, resolveInsideRoot, validateAllowedArgv,
  defaultVerificationCommand, defaultRunner,
} from '../src/index.js';

function baseDb() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','o@x.io','Owner','org_owner')").run();
  db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o1','u1','owner')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj A','greenfield')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p2','w1','Proj B','greenfield')").run();
  return db;
}

function insertQueued(db, id, projectId, { priority = 'medium', createdAt = '2026-01-01T00:00:00.000Z' } = {}) {
  db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, priority, status, created_at) VALUES (?,?,?,?,?,?)')
    .run(id, projectId, `task ${id}`, priority, 'queued', createdAt);
}

const tick = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, timeoutMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) { if (await fn()) return; await tick(10); }
  throw new Error('condition not reached');
}

test('scheduler: concurrency and per-project limit are enforced with durable leases', async () => {
  const db = baseDb();
  insertQueued(db, 'r1', 'p1');
  insertQueued(db, 'r2', 'p1');
  const resolvers = [];
  const s = new DurablePromptScheduler({
    db, pollMs: 5, concurrency: 2, perProjectConcurrency: 1, leaseMs: 3000, heartbeatMs: 100, monitorMs: 10,
    worker: async (run) => new Promise((resolve) => resolvers.push({ run, resolve })),
  });
  s.start();
  await until(() => resolvers.length === 1);
  await tick(30);
  assert.equal(resolvers.length, 1, 'second task for the same project must wait');
  assert.equal(s.active.size, 1);
  const running = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(resolvers[0].run.id);
  assert.equal(running.status, 'running');
  assert.ok(running.lease_owner);
  assert.ok(running.lease_expires_at);
  assert.equal(running.attempts, 1);
  resolvers[0].resolve({ status: 'completed' });
  await until(() => resolvers.length === 2);
  assert.equal(resolvers[1].run.id, 'r2');
  resolvers[1].resolve({ status: 'completed' });
  await s.whenIdle({ timeoutMs: 2000 });
  assert.equal(db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE status='completed'").get().c, 2);
  await s.stop();
});

test('scheduler: priority order plus least-recently-served fairness across projects', async () => {
  const db = baseDb();
  insertQueued(db, 'a_low', 'p1', { createdAt: '2026-01-01T00:00:01.000Z' });
  insertQueued(db, 'b_low', 'p2', { createdAt: '2026-01-01T00:00:02.000Z' });
  insertQueued(db, 'c_low', 'p1', { createdAt: '2026-01-01T00:00:03.000Z' });
  insertQueued(db, 'a_high', 'p1', { priority: 'high', createdAt: '2026-01-01T00:00:04.000Z' });
  const order = [];
  const s = new DurablePromptScheduler({
    db, pollMs: 5, concurrency: 1, perProjectConcurrency: 1, leaseMs: 3000, heartbeatMs: 100, monitorMs: 10,
    worker: async (run) => { order.push(run.id); return { status: 'completed' }; },
  });
  s.start();
  await s.whenIdle({ timeoutMs: 3000 });
  await s.stop();
  assert.equal(order[0], 'a_high', 'high priority runs first');
  // Within the remaining equal-priority band p2 had never been served, so it
  // precedes p1's backlog; then p1 takes its remaining task.
  assert.deepEqual(order.slice(1), ['b_low', 'a_low', 'c_low']);
});

test('scheduler: expired leases recover after a crash and are not executed twice', async () => {
  const db = baseDb();
  db.prepare(`INSERT INTO prompt_runs (id, project_id, prompt_text, status, lease_owner, lease_expires_at, attempts)
              VALUES ('stale','p1','recover me','running','dead-worker','2000-01-01T00:00:00.000Z',1)`).run();
  const calls = [];
  const s = new DurablePromptScheduler({
    db, pollMs: 5, concurrency: 1, leaseMs: 3000, heartbeatMs: 100, monitorMs: 10,
    worker: async (run) => { calls.push(run.id); return { status: 'completed' }; },
  });
  s.start();
  await s.whenIdle({ timeoutMs: 3000 });
  await s.stop();
  assert.deepEqual(calls, ['stale']);
  const row = db.prepare("SELECT status, attempts FROM prompt_runs WHERE id='stale'").get();
  assert.equal(row.status, 'completed');
  assert.equal(row.attempts, 2);
});

test('scheduler: queued and running cancellation are durable and cooperative', async () => {
  const db = baseDb();
  insertQueued(db, 'queued1', 'p1');
  let aborted = false;
  let startedResolve;
  const started = new Promise((resolve) => { startedResolve = resolve; });
  const s = new DurablePromptScheduler({
    db, pollMs: 5, concurrency: 1, leaseMs: 3000, heartbeatMs: 100, monitorMs: 10,
    worker: async (run, { signal }) => {
      startedResolve();
      return new Promise((resolve) => {
        signal.addEventListener('abort', () => { aborted = true; resolve({ status: 'cancelled' }); }, { once: true });
      });
    },
  });
  // Waiting/queued rows cancel synchronously even before the scheduler starts.
  s.start();
  await started;
  const result = s.cancel('queued1', 'owner stopped the task');
  assert.equal(result.cancelling, true);
  await until(() => db.prepare("SELECT status FROM prompt_runs WHERE id='queued1'").get().status === 'cancelled');
  assert.equal(aborted, true);
  await s.whenIdle({ timeoutMs: 2000 });
  await s.stop();
});

test('scheduler: graceful shutdown aborts active work back to a resumable queued state', async () => {
  const db = baseDb();
  insertQueued(db, 'shutdown1', 'p1');
  let startedResolve;
  const started = new Promise((resolve) => { startedResolve = resolve; });
  const s = new DurablePromptScheduler({
    db, pollMs: 5, concurrency: 1, leaseMs: 3000, heartbeatMs: 100, monitorMs: 10,
    worker: async (run, { signal }) => {
      startedResolve();
      return new Promise((resolve) => signal.addEventListener('abort', () => resolve({ status: 'cancelled', error: 'stop requested' }), { once: true }));
    },
  });
  s.start();
  await started;
  await s.stop({ timeoutMs: 1000 });
  const row = db.prepare("SELECT status, cancel_requested, lease_owner, error FROM prompt_runs WHERE id='shutdown1'").get();
  assert.equal(row.status, 'queued');
  assert.equal(row.cancel_requested, 0);
  assert.equal(row.lease_owner, null);
  assert.equal(row.error, null);
});

test('provider runner: abort terminates the detached child process group and reports cancelled', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'shall-provider-cancel-')));
  const bin = join(dir, 'slow-agent.sh');
  writeFileSync(bin, '#!/bin/sh\nsleep 30\n');
  chmodSync(bin, 0o755);
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'shall-provider-cwd-')));
  const controller = new AbortController();
  const started = Date.now();
  setTimeout(() => controller.abort(), 120);
  const result = await defaultRunner({ provider: bin, prompt: 'ignored', cwd, timeoutMs: 5000, signal: controller.signal });
  assert.equal(result.cancelled, true);
  assert.equal(result.exitCode, 130);
  assert.ok(Date.now() - started < 2500, 'abort should settle promptly');
});

test('context: explicit project/repository ownership, immutable hash, and missing-directory fail closed', () => {
  const db = baseDb();
  const repoA = realpathSync(mkdtempSync(join(tmpdir(), 'shall-repo-a-')));
  const repoB = realpathSync(mkdtempSync(join(tmpdir(), 'shall-repo-b-')));
  db.prepare("INSERT INTO repositories (id, project_id, name, url, local_path) VALUES ('r1','p1','a','local://a',?)").run(repoA);
  db.prepare("INSERT INTO repositories (id, project_id, name, url, local_path) VALUES ('r2','p2','b','local://b',?)").run(repoB);
  assert.throws(() => createExecutionContext(db, { projectId: 'p1', repositoryId: 'r2', mode: 'execute' }, { ownerId: 'u1' }),
    /does not belong to the explicitly selected project/);
  const ctx = createExecutionContext(db, { projectId: 'p1', mode: 'execute' }, { ownerId: 'u1' });
  assert.equal(ctx.repositoryId, 'r1');
  assert.equal(ctx.projectId, 'p1');
  const id = persistExecutionContext(db, ctx);
  assert.equal(persistExecutionContext(db, ctx), id); // idempotent for the same execution id
  assert.equal(readExecutionContext(db, ctx.executionId).contextHash, ctx.contextHash);
  db.prepare('UPDATE execution_contexts SET context_hash = ? WHERE id = ?').run('0'.repeat(64), id);
  assert.throws(() => readExecutionContext(db, ctx.executionId), /integrity check/);
  const target = resolveExecutionDirectory(db, ctx);
  assert.equal(target.directory, repoA);
  // Missing directory is not replaced by cwd.
  const missing = realpathSync(mkdtempSync(join(tmpdir(), 'shall-missing-')));
  db.prepare("UPDATE repositories SET local_path = ? WHERE id='r1'").run(join(missing, 'deleted'));
  assert.throws(() => resolveExecutionDirectory(db, ctx), /missing, inaccessible or not a directory/);
});

test('context: self-development is blocked in the running checkout but allowed in a registered non-main worktree', () => {
  const db = baseDb();
  const source = realpathSync(mkdtempSync(join(tmpdir(), 'shall-source-')));
  const wt = realpathSync(mkdtempSync(join(tmpdir(), 'shall-source-wt-')));
  db.prepare("INSERT INTO repositories (id, project_id, name, url, local_path, default_branch) VALUES ('r_self','p1','self','local://self',?,'main')").run(source);
  const plain = createExecutionContext(db, { projectId: 'p1', mode: 'execute' }, { ownerId: 'u1' });
  assert.throws(() => resolveExecutionDirectory(db, plain, { sourceRoot: source }), /self-development must run in a registered isolated worktree/);
  db.prepare("INSERT INTO worktrees (id, repository_id, path, branch, state) VALUES ('wt1','r_self',?,'self/improve','active')").run(wt);
  const isolated = createExecutionContext(db, { projectId: 'p1', mode: 'execute', worktreeId: 'wt1' }, { ownerId: 'u1' });
  assert.equal(isolated.branch, 'self/improve');
  const target = resolveExecutionDirectory(db, isolated, { sourceRoot: source });
  assert.equal(target.directory, wt);
  assert.equal(target.selfDevelopment, true);
});

function agentFixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'shall-agent-unit-')));
  mkdirSync(join(dir, 'test'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'agent-fixture', type: 'module', scripts: { test: 'node --test' } }));
  writeFileSync(join(dir, 'calc.js'), 'export function add(a,b){ return a-b; }\n');
  writeFileSync(join(dir, 'test', 'calc.test.js'), "import {test} from 'node:test';import assert from 'node:assert/strict';import {add} from '../calc.js';test('add',()=>assert.equal(add(2,3),5));\n");
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@shall.local'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Shall Test'], { cwd: dir });
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: dir });
  return dir;
}

test('controlled local coding agent: real edit + passing tests => verified; final answer without edit => not verified', async () => {
  const dir = agentFixture();
  const replies = [
    { tool: 'write_file', args: { path: 'calc.js', content: 'export function add(a,b){ return a+b; }\n' } },
    { tool: 'finish', args: { summary: 'fixed add' } },
  ];
  const agent = new LocalCodingAgent({ modelCall: async () => JSON.stringify(replies.shift()) });
  const ok = await agent.run({ task: 'Fix add', directory: dir });
  assert.equal(ok.status, 'verified');
  assert.equal(ok.verification.exitCode, 0);
  assert.ok(ok.changedFiles.includes('calc.js'));
  assert.match(ok.diffExcerpt, /return a\+b/);

  const dir2 = agentFixture();
  const noop = new LocalCodingAgent({ modelCall: async () => JSON.stringify({ tool: 'finish', args: { summary: 'Done' } }) });
  const failed = await noop.run({ task: 'Fix add', directory: dir2, limits: { maxIterations: 2 } });
  assert.equal(failed.status, 'failed');
  assert.match(failed.reason, /iteration limit/);
  assert.equal(failed.verified, undefined);
  assert.equal(execFileSync('git', ['-C', dir2, 'status', '--porcelain'], { encoding: 'utf8' }).trim(), '');
});

test('controlled local coding agent: no verification command yields implemented_unverified, not verified', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'shall-agent-untested-')));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const agent = new LocalCodingAgent({
    modelCall: async () => JSON.stringify({ tool: 'write_file', args: { path: 'notes.txt', content: 'changed\n' } }),
  });
  // Two turns: write, then finish.
  let n = 0;
  agent.modelCall = async () => JSON.stringify(++n === 1
    ? { tool: 'write_file', args: { path: 'notes.txt', content: 'changed\n' } }
    : { tool: 'finish', args: { summary: 'notes updated' } });
  assert.equal(defaultVerificationCommand(dir), null);
  const result = await agent.run({ task: 'Update notes', directory: dir });
  assert.equal(result.status, 'implemented_unverified');
  assert.equal(result.verification.passed, false);
  assert.equal(result.verification.command, null);
});

test('coding-agent tools enforce path/symlink boundaries and deny dangerous argv', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'shall-root-')));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'shall-outside-')));
  writeFileSync(join(outside, 'secret.txt'), 'not yours');
  symlinkSync(join(outside, 'secret.txt'), join(root, 'escape.txt'));
  assert.throws(() => resolveInsideRoot(root, '../escape.txt'), /escapes the authorized root/);
  assert.throws(() => resolveInsideRoot(root, 'escape.txt'), /symlink escapes the authorized root/);
  assert.throws(() => resolveInsideRoot(root, join(outside, 'secret.txt')), /absolute paths are not accepted/);
  assert.throws(() => resolveInsideRoot(root, '.git/config'), /protected/);
  assert.throws(() => validateAllowedArgv(['node', '-e', 'process.exit()']), /limited to --test and --check/);
  assert.throws(() => validateAllowedArgv(['git', 'reset', '--hard']), /read-only/);
  assert.throws(() => validateAllowedArgv(['sh', '-c', 'echo nope']), /not in the coding-agent allowlist/);
  assert.deepEqual(validateAllowedArgv(['npm', 'test']), ['npm', 'test']);
  assert.deepEqual(validateAllowedArgv(['node', '--test']), ['node', '--test']);
});
