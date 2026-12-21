import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { ArtifactService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Project A','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Project B','greenfield');`);
  return { db, svc: new ArtifactService(db) };
}

test('artifacts: create, immutable versions, restore as new version, download metadata and project isolation', () => {
  const { svc } = setup();
  const a = svc.create({ projectId: 'p1', title: 'Backup report', kind: 'markdown-report', content: '# Report v1', description: 'synthetic' });
  assert.equal(a.currentVersion, 1); assert.equal(a.content, '# Report v1'); assert.equal(a.versionCount, 1);
  const v2 = svc.addVersion(a.id, { projectId: 'p1', content: '# Report v2', title: 'Backup report updated' });
  assert.equal(v2.currentVersion, 2); assert.equal(v2.content, '# Report v2'); assert.equal(v2.versions.length, 2);
  assert.equal(svc.versions(a.id, { projectId: 'p1' })[0].content, undefined, 'version list omits content by default');
  const restored = svc.restore(a.id, 1, { projectId: 'p1' });
  assert.equal(restored.currentVersion, 3); assert.equal(restored.content, '# Report v1'); assert.equal(restored.versions.length, 3);
  assert.equal(svc.list({ projectId: 'p1' }).length, 1); assert.equal(svc.list({ projectId: 'p2' }).length, 0);
  assert.throws(() => svc.get(a.id, { projectId: 'p2' }), /not found/);
  assert.throws(() => svc.addVersion(a.id, { projectId: 'p2', content: 'x' }), /not found/);
  assert.throws(() => svc.create({ projectId: 'p1', title: 'Bad', kind: 'executable', content: 'x' }), /artifact kind/);
  assert.equal(svc.remove(a.id).removed, true);
  assert.equal(svc.list({ projectId: 'p1' }).length, 0);
});
