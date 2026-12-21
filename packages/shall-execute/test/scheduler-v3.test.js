import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { DurablePromptScheduler } from '../src/index.js';

const tick = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) { if (await fn()) return; await tick(10); }
  throw new Error('condition not reached');
}
function baseDb() {
  const db = openStore(':memory:'); migrate(db);
  db.prepare("INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','o@synthetic.invalid','Owner','org_owner')").run();
  db.prepare("INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','owner')").run();
  db.prepare("INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Proj','greenfield')").run();
  return db;
}
function insert(db, id, { scheduledFor = null, dependencies = [], status = 'queued' } = {}) {
  db.prepare('INSERT INTO prompt_runs (id,project_id,prompt_text,priority,status,scheduled_for,dependencies_json,position) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, 'p1', `task ${id}`, 'medium', status, scheduledFor, JSON.stringify(dependencies), 1);
}

test('V3 scheduler: scheduled prompts are not claimed before due time and resume when due', async () => {
  const db = baseDb();
  const future = new Date(Date.now() + 60_000).toISOString();
  insert(db, 'scheduled', { scheduledFor: future });
  insert(db, 'ready');
  const ran = [];
  const s = new DurablePromptScheduler({ db, pollMs: 5, concurrency: 2, perProjectConcurrency: 2, leaseMs: 3000, heartbeatMs: 100, monitorMs: 10,
    worker: async (run) => { ran.push(run.id); return { status: 'completed', output: 'synthetic' }; } });
  s.start();
  await until(() => ran.includes('ready'));
  await tick(60);
  assert.deepEqual(ran, ['ready'], 'future-scheduled prompt stays queued');
  assert.equal(db.prepare("SELECT status FROM prompt_runs WHERE id='scheduled'").get().status, 'queued');
  db.prepare('UPDATE prompt_runs SET scheduled_for = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), 'scheduled');
  await until(() => ran.includes('scheduled'));
  await s.stop({ timeoutMs: 1000 });
  assert.equal(db.prepare("SELECT status FROM prompt_runs WHERE id='scheduled'").get().status, 'completed');
});

test('V3 scheduler: finish-to-start dependencies gate claims and unlock on completion', async () => {
  const db = baseDb();
  insert(db, 'parent');
  insert(db, 'child', { dependencies: ['parent'] });
  insert(db, 'independent');
  const ran = [];
  let releaseParent;
  const s = new DurablePromptScheduler({ db, pollMs: 5, concurrency: 2, perProjectConcurrency: 2, leaseMs: 3000, heartbeatMs: 100, monitorMs: 10,
    worker: async (run) => {
      ran.push(run.id);
      if (run.id === 'parent') await new Promise((resolve) => { releaseParent = resolve; });
      return { status: 'completed', output: 'synthetic' };
    } });
  s.start();
  await until(() => ran.includes('parent') && ran.includes('independent'));
  await tick(60);
  assert.equal(ran.includes('child'), false, 'child must not start while parent is still running');
  releaseParent();
  await until(() => ran.includes('child'));
  await s.stop({ timeoutMs: 1000 });
  assert.ok(ran.indexOf('child') > ran.indexOf('parent'));
});

test('V3 scheduler: dependency on failed work keeps child queued and visible as waiting', async () => {
  const db = baseDb();
  insert(db, 'parent');
  insert(db, 'child', { dependencies: ['parent'] });
  const ran = [];
  const s = new DurablePromptScheduler({ db, pollMs: 5, concurrency: 2, perProjectConcurrency: 2, leaseMs: 3000, heartbeatMs: 100, monitorMs: 10,
    worker: async (run) => { ran.push(run.id); return run.id === 'parent' ? { status: 'failed', error: 'synthetic failure' } : { status: 'completed' }; } });
  s.start();
  await until(() => ran.includes('parent'));
  await tick(80);
  assert.equal(ran.includes('child'), false);
  assert.equal(db.prepare("SELECT status FROM prompt_runs WHERE id='child'").get().status, 'queued');
  await s.stop({ timeoutMs: 1000 });
});
