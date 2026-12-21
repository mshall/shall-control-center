import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { TemplateService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Existing project','greenfield');`);
  return db;
}
const customConfig = {
  productBrief: 'A synthetic subscription product for dental clinics.',
  businessModelAssumptions: 'Monthly subscription validated with synthetic interviews only.',
  objectives: ['Verify a first appointment-to-invoice journey'],
  personas: ['Clinic receptionist', 'Clinic owner'],
  requirements: [{ wording: 'A synthetic clinic can sign up', classification: 'suggested_improvement' }, { wording: 'Owner-approved requirements remain explicit', classification: 'owner_requested' }],
  acceptanceCriteria: ['Synthetic signup journey is recorded'],
  architectureProposal: 'Modular monolith with explicit project boundaries.', repositoryStructure: 'apps/, packages/, docs/, tests/',
  engineeringStandards: ['Require evidence before verification'], designSystem: ['Use semantic tokens'], apiConventions: ['Version APIs'],
  databaseConventions: ['Forward-only migrations'], testingStrategy: ['Synthetic journeys only'], ciCd: ['No force-push'],
  environmentStructure: 'Separate test and production.', workforce: ['QA Engineer'], initialBacklog: ['Verify first journey'],
  roadmap: ['Specify', 'Implement', 'Verify'], documentation: ['README and ADR'], costAssumptions: ['$0 additional by default'],
};

test('built-in and custom templates support preview, version, duplicate, export/import and generic safety', () => {
  const svc = new TemplateService(setup());
  const list = svc.list();
  assert.ok(list.length >= 5); assert.ok(list.some((t) => t.name === 'SaaS Starter' && t.builtin));
  assert.ok(list.some((t) => t.category === 'healthcare_platform'));
  assert.equal(svc.list({ category: 'saas' }).length, 1);
  const saas = list.find((t) => t.name === 'SaaS Starter');
  const preview = svc.preview(saas.id);
  assert.equal(preview.sideEffects, 'none'); assert.equal(preview.wouldCreate.project.kind, 'greenfield');
  assert.ok(preview.template.config.requirements.every((r) => r.classification !== 'owner_requested'));
  const custom = svc.create({ name: 'Dental SaaS', category: 'saas', description: 'Synthetic custom', config: customConfig });
  assert.equal(custom.version, 1); assert.equal(custom.builtin, false);
  assert.throws(() => svc.create({ name: 'Bad', category: 'made_up', config: customConfig }), /invalid template category/);
  assert.throws(() => svc.create({ name: 'Bad key', category: 'custom', config: { madeUp: 'x' } }), /unknown template config key/);
  const version2 = svc.createVersion(custom.id, { config: { ...customConfig, productBrief: 'Updated synthetic brief' }, actor: 'owner' });
  assert.equal(version2.version, 2); assert.equal(version2.name, 'Dental SaaS');
  assert.equal(svc.list({ category: 'saas' }).find((t) => t.name === 'Dental SaaS').version, 2);
  const duplicate = svc.duplicate(custom.id, { name: 'Dental SaaS Copy' });
  assert.equal(duplicate.name, 'Dental SaaS Copy'); assert.equal(duplicate.version, 1); assert.equal(duplicate.builtin, false);
  const exported = svc.exportTemplate(custom.id);
  assert.equal(exported.format, 'shall-template-v1'); assert.equal(exported.name, 'Dental SaaS');
  const imported = svc.importTemplate({ template: exported, name: 'Imported Dental Template' });
  assert.equal(imported.name, 'Imported Dental Template'); assert.equal(imported.version, 1);
  assert.throws(() => svc.importTemplate({ template: { format: 'wrong' } }), /shall-template-v1/);
});

test('instantiating a template creates an isolated project and draft spec while keeping suggestions non-owner scope', () => {
  const db = setup(); const svc = new TemplateService(db);
  const builtin = svc.list().find((t) => t.name === 'SaaS Starter');
  const result = svc.instantiate(builtin.id, { name: 'Synthetic Company', workspaceId: 'w1' });
  assert.equal(result.project.name, 'Synthetic Company'); assert.equal(result.project.template_id, builtin.id); assert.equal(result.project.template_version, 1);
  assert.equal(result.specification.status, 'DRAFT'); assert.equal(result.specification.requirements.every((r) => r.classification !== 'owner_requested'), true);
  assert.equal(result.specification.projectId, result.project.id);
  assert.ok(result.specification.sections.objective.includes('B2B SaaS'));
  assert.ok(result.initialBacklog.length >= 1); assert.ok(result.roadmap.length >= 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM projects').get().c, 2);
  const custom = svc.create({ name: 'Owner Express', category: 'custom', config: customConfig });
  const second = svc.instantiate(custom.id, { name: 'Second Synthetic Project', workspaceId: 'w1' });
  assert.equal(second.specification.requirements.find((r) => r.wording === 'Owner-approved requirements remain explicit').classification, 'owner_requested');
  assert.equal(second.specification.requirements.find((r) => r.wording === 'A synthetic clinic can sign up').classification, 'suggested_improvement');
  assert.throws(() => svc.instantiate(builtin.id, { name: 'No workspace', workspaceId: 'missing' }), /workspace not found/);
  assert.throws(() => svc.instantiate('missing', { name: 'No template', workspaceId: 'w1' }), /template not found/);
  assert.equal(new Set(result.specification.requirements.map((r) => r.id)).size, result.specification.requirements.length);
});
