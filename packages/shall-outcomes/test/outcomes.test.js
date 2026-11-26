import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { doraMetrics, outcomesReport, NotificationCenter } from '../src/index.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();
  return db;
}

function doneItem(db, id, title, { created = '2026-11-01 10:00:00', doneAt = '2026-11-20 10:00:00', reopen = false } = {}) {
  db.prepare("INSERT INTO work_items (id, project_id, kind, title, stage, created_at) VALUES (?,?,?,?,?,?)").run(id, 'p1', 'feature', title, 'done', created);
  const tr = db.prepare('INSERT INTO stage_transitions (id, work_item_id, from_stage, to_stage, actor, ts) VALUES (?,?,?,?,?,?)');
  tr.run(`t_${id}_1`, id, 'in_progress', 'done', 'test', doneAt);
  if (reopen) {
    tr.run(`t_${id}_2`, id, 'done', 'reopened', 'test', '2026-11-21 10:00:00');
    tr.run(`t_${id}_3`, id, 'reopened', 'in_progress', 'test', '2026-11-21 11:00:00');
    tr.run(`t_${id}_4`, id, 'in_progress', 'done', 'test', '2026-11-22 11:00:00');
  }
}

const NOW = new Date('2026-11-27T12:00:00Z').getTime();

test('doraMetrics computes frequency, lead time, change-fail rate, MTTR from real rows', () => {
  const db = setup();
  doneItem(db, 'w1', 'Shipped fine');
  doneItem(db, 'w2', 'Failed once', { reopen: true });
  const m = doraMetrics(db, 'p1', { windowDays: 30, now: NOW });
  assert.equal(m.completedInWindow >= 2, true);
  assert.ok(m.deploymentFrequency > 0);
  assert.ok(m.leadTimeHours.mean > 0);
  assert.equal(m.leadTimeHours.samples, 2);
  assert.equal(m.changeFailRate, 50);
  assert.ok(m.mttrHours.mean > 0);
  assert.equal(m.mttrHours.samples, 1);
});

test('empty history reports nulls with reasons, never fabricated zeros', () => {
  const db = setup();
  const m = doraMetrics(db, 'p1', { now: NOW });
  assert.equal(m.leadTimeHours.mean, null);
  assert.equal(m.changeFailRate, null);
  assert.equal(m.mttrHours.mean, null);
  assert.ok(m.mttrHours.reason);
});

test('outcomesReport lists items done in the window', () => {
  const db = setup();
  doneItem(db, 'w1', 'Recent win');
  doneItem(db, 'w2', 'Ancient win', { doneAt: '2020-01-01 00:00:00' });
  const r = outcomesReport(db, 'p1', { windowDays: 30, now: NOW });
  assert.deepEqual(r.doneItems.map((d) => d.title), ['Recent win']);
  assert.ok(r.stageDistribution.some((s) => s.stage === 'done'));
});

test('notification center lifecycle: notify, unread count, mark read', () => {
  const db = setup();
  const nc = new NotificationCenter(db);
  const { id } = nc.notify({ type: 'benchmark.completed', title: 'qwen3-coder scored 91.5', severity: 'info' });
  nc.notify({ type: 'budget.warning', title: 'Forecast at 50%', severity: 'warning' });
  assert.equal(nc.unreadCount(), 2);
  nc.markRead(id);
  assert.equal(nc.unreadCount(), 1);
  assert.equal(nc.list({ unreadOnly: true })[0].severity, 'warning');
  nc.markAllRead();
  assert.equal(nc.unreadCount(), 0);
});
