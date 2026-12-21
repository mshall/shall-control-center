import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { DesignStudioService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Design project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  return db;
}

test('design studio tracks tokens, components, annotations and explicit review checks', () => {
  const svc = new DesignStudioService(setup());
  const s = svc.createSystem({ projectId: 'p1', name: 'Shall Warm Neutral', description: 'Synthetic design system', direction: 'Calm warm neutral UI with accessible contrast' });
  assert.equal(s.status, 'draft'); assert.equal(s.review.readyForReview, false);
  assert.equal(s.review.checks.find((c) => c.id === 'tokens_present').status, 'warning');
  assert.throws(() => svc.createSystem({ projectId: 'p1', name: 'Shall Warm Neutral' }), /name already exists/);
  assert.throws(() => svc.addToken(s.id, { tokenType: 'made_up', name: 'x', value: '1' }), /invalid token type/);
  assert.throws(() => svc.addToken(s.id, { tokenType: 'color', name: 'empty' }), /value, lightValue or darkValue/);
  svc.addToken(s.id, { tokenType: 'color', name: 'brand.primary', lightValue: '#123456', description: 'Brand color' });
  let current = svc.addToken(s.id, { tokenType: 'color', name: 'brand.primary', lightValue: '#123456', darkValue: '#abcdef' });
  assert.equal(current.tokens.filter((t) => t.name === 'brand.primary').length, 1);
  assert.equal(current.review.checks.find((c) => c.id === 'color_light_dark').status, 'ok');
  current = svc.addToken(s.id, { tokenType: 'spacing', name: 'space.4', value: '16px' });
  current = svc.addComponent(s.id, { name: 'Button', purpose: 'Primary action', status: 'planned' });
  assert.equal(current.review.checks.find((c) => c.id === 'component_accessibility').status, 'warning');
  const component = current.components[0];
  current = svc.updateComponent(component.id, { status: 'implemented', accessibilityNotes: 'Focus ring, 44px target', rtlNotes: 'Mirrors action order' });
  assert.equal(current.components[0].status, 'implemented');
  assert.throws(() => svc.addComponent(s.id, { name: 'Button' }), /component name already exists/);
  current = svc.addAnnotation(s.id, { pageUrl: 'http://127.0.0.1/synthetic', componentName: 'Button', selector: '.btn', viewport: '390x844', theme: 'light', language: 'en', comment: 'Increase spacing and align numeric values', evidence: 'Synthetic screenshot reference' });
  assert.equal(current.annotations.length, 1); assert.equal(current.annotations[0].status, 'open');
  assert.equal(current.review.checks.find((c) => c.id === 'annotation_followups').status, 'info');
  assert.equal(current.review.readyForReview, false);
  current = svc.updateAnnotation(current.annotations[0].id, { status: 'resolved' });
  assert.equal(current.review.readyForReview, true);
  assert.match(current.review.policy, /no arbitrary design score/);
  const approved = svc.approveSystem(s.id); assert.equal(approved.status, 'approved');
  const exported = svc.exportTokens(s.id);
  assert.equal(exported.format, 'shall-design-tokens-v1'); assert.equal(exported.tokens.length, 2); assert.match(exported.policy, /no licensed assets/);
  assert.equal(svc.listSystems({ projectId: 'p2' }).length, 0);
  assert.throws(() => svc.addAnnotation(s.id, { theme: 'made_up', comment: 'x' }), /invalid annotation theme/);
  assert.throws(() => svc.updateAnnotation('missing', { status: 'resolved' }), /annotation not found/);
});
