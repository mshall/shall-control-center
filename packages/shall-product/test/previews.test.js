import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { PreviewService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Preview project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  return db;
}
const browserSession = (overrides = {}) => ({ projectId: 'p1', title: 'Synthetic browser preview', previewKind: 'browser', environment: 'synthetic-test', authorizedDomains: ['synthetic.example.invalid'], allowedOperations: ['navigate','read'], authorizationProfile: 'synthetic-profile', dataClassification: 'project_confidential', agentName: 'agent-a', currentOperation: 'Open test page', ...overrides });

test('preview sessions enforce authorized scope and owner/agent control handover', () => {
  const svc = new PreviewService(setup());
  assert.throws(() => svc.createSession(browserSession({ authorizedDomains: [] })), /at least one authorized domain/);
  assert.throws(() => svc.createSession(browserSession({ previewKind: 'desktop' })), /requires authorizedApplication/);
  assert.throws(() => svc.createSession(browserSession({ dataClassification: 'public' })), /invalid data classification/);
  const s = svc.createSession(browserSession({ authorizedProfile: 'synthetic-profile' }));
  assert.equal(s.status, 'active'); assert.equal(s.controlOwner, 'agent'); assert.equal(s.labels.streamingImplemented, false);
  assert.deepEqual(s.authorizedDomains, ['synthetic.example.invalid']); assert.equal(s.events[0].type, 'started');
  assert.equal(svc.assertAgentCanOperate(s.id, { agent: 'agent-a' }).valid, true);
  assert.throws(() => svc.assertAgentCanOperate(s.id, { agent: 'agent-b' }), /not authorized/);
  const taken = svc.takeover(s.id);
  assert.equal(taken.status, 'owner_control'); assert.equal(taken.controlOwner, 'owner');
  assert.throws(() => svc.assertAgentCanOperate(s.id, { agent: 'agent-a' }), /owner_control/);
  const instructed = svc.addInstruction(s.id, { instruction: 'Complete the manual action, then return control.' });
  assert.equal(instructed.currentOperation, 'Complete the manual action, then return control.');
  assert.equal(instructed.events.at(-1).type, 'instruction'); assert.equal(instructed.events.at(-1).detail.controlOwner, 'owner');
  const paused = svc.pause(s.id);
  assert.equal(paused.status, 'paused');
  assert.throws(() => svc.takeover(s.id), /paused; resume/);
  assert.equal(svc.resume(s.id).status, 'owner_control');
  const returned = svc.returnControl(s.id);
  assert.equal(returned.status, 'active'); assert.equal(returned.controlOwner, 'agent');
  assert.equal(svc.assertAgentCanOperate(s.id, { agent: 'agent-a' }).valid, true);
  const ended = svc.end(s.id, { reason: 'Synthetic session complete' });
  assert.equal(ended.status, 'ended'); assert.ok(ended.endedAt);
  assert.throws(() => svc.pause(s.id), /control state cannot change/);
});

test('preview events are append-only; revoke needs a reason and sessions stay project-scoped', () => {
  const db = setup(); const svc = new PreviewService(db);
  const s = svc.createSession(browserSession({ previewKind: 'terminal', authorizedDomains: [], agentName: 'agent-a' }));
  assert.equal(s.previewKind, 'terminal');
  assert.throws(() => svc.revoke(s.id), /reason/);
  const revoked = svc.revoke(s.id, { reason: 'Synthetic test profile revoked' });
  assert.equal(revoked.status, 'revoked'); assert.equal(revoked.endedReason, 'Synthetic test profile revoked');
  assert.throws(() => svc.addInstruction(s.id, { instruction: 'late' }), /control state cannot change/);
  assert.deepEqual(svc.listSessions({ projectId: 'p2' }).length, 0);
  assert.equal(svc.listSessions({ projectId: 'p1' }).length, 1);
  const event = revoked.events[0];
  assert.throws(() => db.prepare('UPDATE preview_events SET actor = ? WHERE id = ?').run('tampered', event.id), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM preview_events WHERE id = ?').run(event.id), /append-only/);
});
