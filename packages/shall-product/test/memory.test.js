import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { MemoryService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Memory project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  return db;
}

test('memory scope isolation and explicit vs inferred approval rules', () => {
  const db = setup(); const svc = new MemoryService(db);
  const explicit = svc.create({ projectId: 'p1', scope: 'project', title: 'Prefer shared components', content: 'Reuse shared components across screens.', kind: 'explicit_owner_instruction' });
  assert.equal(explicit.status, 'approved'); assert.equal(explicit.versions.length, 1);
  const inferred = svc.create({ projectId: 'p1', scope: 'project', title: 'Inferred style', content: 'Might prefer compact density.', kind: 'inferred_preference', source: 'observation', sourceRef: 'synthetic' });
  assert.equal(inferred.status, 'proposed');
  assert.deepEqual(svc.resolve({ projectId: 'p1' }).map((m) => m.id), [explicit.id]);
  const approved = svc.approve(inferred.id, { reason: 'Owner explicitly approves compact density' });
  assert.equal(approved.status, 'approved'); assert.equal(approved.versions.length, 2); assert.equal(approved.versions[1].changeReason, 'Owner explicitly approves compact density');
  assert.deepEqual(new Set(svc.resolve({ projectId: 'p1' }).map((m) => m.id)), new Set([explicit.id, inferred.id]));
  assert.equal(svc.resolve({ projectId: 'p2' }).length, 0);
  const global = svc.create({ scope: 'global_engineering', title: 'Independent verification', content: 'Require independent verification for critical work.', kind: 'explicit_owner_instruction' });
  assert.equal(global.projectId, null); assert.ok(svc.resolve({ projectId: 'p2' }).some((m) => m.id === global.id));
  const personal = svc.create({ scope: 'personal', title: 'Private note', content: 'Do not expose to unrelated projects.', kind: 'approved_preference' });
  assert.equal(svc.resolve({ projectId: 'p1' }).some((m) => m.id === personal.id), false);
  assert.throws(() => svc.create({ projectId: 'p1', scope: 'personal', title: 'Bad', content: 'Bad' }), /must not be project-scoped/);
  assert.throws(() => svc.create({ scope: 'project', title: 'Missing project', content: 'Bad' }), /requires projectId/);
});

test('memory approval, rejection, editing, expiry, soft delete and immutable versions', () => {
  const db = setup(); const svc = new MemoryService(db);
  const inferred = svc.create({ projectId: 'p1', scope: 'project', title: 'Inferred rule', content: 'Maybe use dark mode.', kind: 'historical_observation' });
  assert.throws(() => svc.reject(inferred.id), /reason/);
  const rejected = svc.reject(inferred.id, { reason: 'Not an owner preference' });
  assert.equal(rejected.status, 'rejected'); assert.equal(rejected.rejectionReason, 'Not an owner preference');
  assert.throws(() => svc.approve(inferred.id), /only proposed/);
  const m = svc.create({ projectId: 'p1', scope: 'project', title: 'Initial', content: 'Initial content', kind: 'approved_preference' });
  const edited = svc.update(m.id, { content: 'Edited content', pinned: true });
  assert.equal(edited.content, 'Edited content'); assert.equal(edited.pinned, true); assert.equal(edited.versions.length, 2);
  const demoted = svc.update(m.id, { kind: 'inferred_preference' });
  assert.equal(demoted.status, 'proposed'); assert.equal(demoted.approvedBy, null);
  assert.throws(() => db.prepare('UPDATE memory_versions SET content = ? WHERE memory_id = ?').run('tampered', m.id), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM memory_versions WHERE memory_id = ?').run(m.id), /append-only/);
  assert.throws(() => svc.create({ projectId: 'p1', scope: 'project', title: 'Temp', content: 'T', kind: 'temporary_context' }), /requires expiresAt/);
  const temp = svc.create({ projectId: 'p1', scope: 'temporary_session', title: 'Temporary', content: 'Only for this session', kind: 'temporary_context', expiresAt: new Date(Date.now() + 3600_000).toISOString() });
  assert.equal(temp.status, 'approved');
  db.prepare("UPDATE memory_entries SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(temp.id);
  const expired = svc.get(temp.id);
  assert.equal(expired.status, 'expired'); assert.equal(expired.versions[expired.versions.length - 1].changedBy, 'system:expiry');
  const removed = svc.delete(m.id);
  assert.equal(removed.status, 'deleted'); assert.equal(removed.pinned, false);
  assert.equal(svc.list({ projectId: 'p1' }).some((x) => x.id === m.id), false);
  assert.equal(svc.list({ projectId: 'p1', includeDeleted: true }).some((x) => x.id === m.id), true);
  assert.equal(svc.summary({ projectId: 'p1' }).byStatus.deleted, 1);
});
