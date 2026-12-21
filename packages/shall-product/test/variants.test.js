import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { VariantService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Variants project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');
    INSERT INTO repositories (id,project_id,name,url) VALUES ('r1','p1','Synthetic repo','https://example.invalid/repo');
    INSERT INTO repositories (id,project_id,name,url) VALUES ('r2','p2','Other repo','https://example.invalid/other');
    INSERT INTO worktrees (id,repository_id,path,branch,state) VALUES ('wt1','r1','/tmp/synthetic-variant-a','variant/a','active');
    INSERT INTO worktrees (id,repository_id,path,branch,state) VALUES ('wt2','r2','/tmp/synthetic-other','variant/other','active');`);
  return db;
}

test('variants keep isolated worktrees and compare measured results side by side', () => {
  const svc = new VariantService(setup());
  const group = svc.createGroup({ projectId: 'p1', title: 'Provider onboarding variants', objective: 'Compare three onboarding approaches', variantType: 'ui_design' });
  assert.equal(group.status, 'draft'); assert.equal(group.variants.length, 0);
  svc.addVariant(group.id, { label: 'A · concise', agentName: 'agent-a', providerName: 'local', worktreeId: 'wt1', branch: 'variant/a', commitRef: 'abc1234', previewUrl: 'http://127.0.0.1/preview/a' });
  svc.addVariant(group.id, { label: 'B · guided', agentName: 'agent-b', providerName: 'subscription', branch: 'variant/b' });
  svc.addVariant(group.id, { label: 'C · minimal', agentName: 'agent-c' });
  assert.equal(svc.getGroup(group.id).variants.length, 3);
  assert.throws(() => svc.addVariant(group.id, { label: 'A · concise' }), /label already exists/);
  assert.throws(() => svc.addVariant(group.id, { label: 'Wrong project worktree', worktreeId: 'wt2' }), /worktree not found in the explicit project/);
  assert.throws(() => svc.createGroup({ projectId: 'p2', title: 'Wrong type', objective: 'x', variantType: 'made_up' }), /invalid variant type/);
  const a = svc.getGroup(group.id).variants.find((v) => v.label.startsWith('A'));
  const b = svc.getGroup(group.id).variants.find((v) => v.label.startsWith('B'));
  svc.recordMeasurement(a.id, { metric: 'usability', value: 8, unit: '/10', subjective: true, evidence: '5 synthetic reviewer walkthroughs' });
  svc.recordMeasurement(a.id, { metric: 'implementation_complexity', value: 3, unit: 'points', evidence: 'Synthetic diff size + component count' });
  svc.recordMeasurement(a.id, { metric: 'test_coverage', value: 80, unit: '%', evidence: 'Synthetic coverage run 80%' });
  svc.recordMeasurement(b.id, { metric: 'usability', value: 9, unit: '/10', subjective: true, evidence: '5 synthetic reviewer walkthroughs' });
  svc.recordMeasurement(b.id, { metric: 'implementation_complexity', value: 5, unit: 'points', evidence: 'Synthetic diff size + component count' });
  svc.recordMeasurement(b.id, { metric: 'test_coverage', value: 95, unit: '%', evidence: 'Synthetic coverage run 95%' });
  const cmp = svc.compare(group.id);
  assert.equal(cmp.groupId, group.id); assert.equal(cmp.variants.length, 3);
  const usability = cmp.comparisons.find((c) => c.metric === 'usability');
  assert.deepEqual(usability.leaders, [b.id]); assert.equal(usability.subjective, true);
  const complexity = cmp.comparisons.find((c) => c.metric === 'implementation_complexity');
  assert.equal(complexity.higherIsBetter, false); assert.deepEqual(complexity.leaders, [a.id]);
  const coverage = cmp.comparisons.find((c) => c.metric === 'test_coverage');
  assert.deepEqual(coverage.leaders, [b.id]);
  assert.ok(cmp.missingMetricsByVariant[a.id].includes('visual_quality'));
  assert.match(cmp.policy, /No aggregate score/);
  assert.throws(() => svc.recordMeasurement(a.id, { metric: 'made_up', value: 1, evidence: 'x' }), /invalid variant metric/);
  assert.throws(() => svc.recordMeasurement(a.id, { metric: 'usability', value: 1 }), /evidence/);
});

test('variant selection and rejection need a reason and never auto-merge', () => {
  const db = setup(); const svc = new VariantService(db);
  const group = svc.createGroup({ projectId: 'p1', title: 'Architecture variants', objective: 'Compare two architectures', variantType: 'architecture_design' });
  svc.addVariant(group.id, { label: 'Monolith', agentName: 'agent-a' });
  const g2 = svc.addVariant(group.id, { label: 'Services', agentName: 'agent-b', branch: 'variant/services' });
  const b = g2.variants.find((v) => v.label === 'Services');
  assert.equal(svc.rejectVariant(b.id, { reason: 'Synthetic scope reduction' }).variants.find((v) => v.id === b.id).status, 'rejected');
  assert.throws(() => svc.select(group.id, { variantId: b.id, reason: 'Would violate rejection' }), /rejected variant/);
  const a = svc.getGroup(group.id).variants.find((v) => v.label === 'Monolith');
  assert.throws(() => svc.select(group.id, { variantId: a.id }), /reason/);
  const selected = svc.select(group.id, { variantId: a.id, reason: 'Lower operational complexity with measured coverage' });
  assert.equal(selected.group.status, 'selected'); assert.equal(selected.group.selectedVariantId, a.id);
  assert.equal(selected.group.variants.find((v) => v.id === a.id).status, 'selected');
  assert.match(selected.note, /No branch was merged/);
  assert.throws(() => svc.addVariant(group.id, { label: 'Late variant' }), /variant group is selected/);
  assert.throws(() => svc.recordMeasurement(a.id, { metric: 'performance', value: 1, evidence: 'late' }), /variant group is selected/);
  const decisions = svc.decisions(group.id);
  assert.deepEqual(decisions.map((d) => d.action), ['rejected','selected']);
  assert.throws(() => db.prepare('UPDATE variant_decisions SET reason = ?').run('tampered'), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM variant_decisions').run(), /append-only/);
  assert.equal(svc.listGroups({ projectId: 'p2' }).length, 0);
});
