import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { CollabService, EVENT_TYPES } from '../src/index.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','P')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','o@x.y','O','org_owner')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','Ws')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title, stage, classification) VALUES ('wi1','p1','task','T','backlog','internal')").run();
  return { db, collab: new CollabService(db) };
}

test('publish validates type and records full envelope', () => {
  const { collab } = setup();
  const { event } = collab.publish({ type: 'TASK_CREATED', projectId: 'p1', workItemId: 'wi1', payload: { title: 'T' } });
  assert.equal(event.type, 'TASK_CREATED');
  assert.equal(event.correlation_id, event.id); // root correlates to itself
  assert.equal(event.delegation_depth, 0);
  assert.throws(() => collab.publish({ type: 'CHITCHAT' }), (e) => e.reason === 'unknown_event_type');
});

test('dedup_key is idempotent — duplicate returns original', () => {
  const { collab } = setup();
  const a = collab.publish({ type: 'TASK_ASSIGNED', workItemId: 'wi1', dedupKey: 'assign-1' });
  const b = collab.publish({ type: 'TASK_ASSIGNED', workItemId: 'wi1', dedupKey: 'assign-1' });
  assert.equal(b.duplicated, true);
  assert.equal(a.event.id, b.event.id);
});

test('delegation depth is inherited and capped', () => {
  const { collab, db } = setup();
  db.prepare("UPDATE collab_limits SET max_delegation_depth = 2 WHERE id = 'default'").run();
  let parent = collab.publish({ type: 'TASK_CREATED', workItemId: 'wi1' }).event;
  const c1 = collab.publish({ type: 'REVIEW_REQUESTED', workItemId: 'wi1', causationId: parent.id }).event;
  assert.equal(c1.delegation_depth, 1);
  const c2 = collab.publish({ type: 'REVIEW_APPROVED', workItemId: 'wi1', causationId: c1.id }).event;
  assert.equal(c2.delegation_depth, 2);
  assert.throws(() => collab.publish({ type: 'TASK_ASSIGNED', workItemId: 'wi1', causationId: c2.id }),
    (e) => e.reason === 'delegation_depth_exceeded');
  assert.throws(() => collab.publish({ type: 'TASK_ASSIGNED', causationId: 'ev_missing' }),
    (e) => e.reason === 'causation_not_found');
});

test('per-item volume cap prevents uncontrolled loops', () => {
  const { collab, db } = setup();
  db.prepare("UPDATE collab_limits SET max_events_per_item = 3 WHERE id = 'default'").run();
  collab.publish({ type: 'TASK_CREATED', workItemId: 'wi1' });
  collab.publish({ type: 'TASK_ASSIGNED', workItemId: 'wi1' });
  collab.publish({ type: 'TASK_STARTED', workItemId: 'wi1' });
  assert.throws(() => collab.publish({ type: 'TEST_PASSED', workItemId: 'wi1' }),
    (e) => e.reason === 'event_volume_exceeded');
});

test('timeline and collaboration feed are human-readable', () => {
  const { collab } = setup();
  collab.publish({ type: 'TASK_CREATED', workItemId: 'wi1', payload: { title: 'T' } });
  collab.publish({ type: 'AGENT_BLOCKED', workItemId: 'wi1', payload: { reason: 'waiting for API contract' } });
  const tl = collab.timeline('wi1');
  assert.equal(tl.length, 2);
  assert.equal(tl[1].type, 'AGENT_BLOCKED');
  const feed = collab.feed();
  assert.equal(feed.blockers.length, 1);
  assert.equal(feed.blockers[0].payload.reason, 'waiting for API contract');
});

test('all §9 event types are registered', () => {
  assert.ok(EVENT_TYPES.length >= 22);
  for (const t of ['CONTRACT_PUBLISHED', 'HANDOVER_CREATED', 'DEPLOYMENT_APPROVAL_REQUESTED', 'POST_DEPLOYMENT_VERIFIED']) {
    assert.ok(EVENT_TYPES.includes(t), t);
  }
});
