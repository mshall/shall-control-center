import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { TemplateService, validateScaffoldFiles, isSafeScaffoldPath, SCAFFOLD_FORMAT, SCAFFOLD_LIMITS } from '../src/index.js';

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
const SCAFFOLD_PATHS = [
  '.env.example',
  '.github/workflows/ci.yml',
  '.gitignore',
  'AGENTS.md',
  'README.md',
  'config/README.md',
  'docs/decisions/0001-architecture.md',
  'docs/operations/README.md',
  'package.json',
  'src/index.js',
  'test/smoke.test.js',
];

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

test('scaffold generates a deterministic, validated starter file map without writing files', () => {
  const db = setup(); const svc = new TemplateService(db);
  const list = svc.list();
  const saas = list.find((t) => t.name === 'SaaS Starter');
  for (const t of list) assert.doesNotThrow(() => validateScaffoldFiles(svc.scaffold(t.id).files), t.name);
  const before = db.prepare('SELECT COUNT(*) c FROM startup_templates').get().c;
  const scaffold = svc.scaffold(saas.id);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM startup_templates').get().c, before);
  assert.equal(scaffold.format, SCAFFOLD_FORMAT);
  assert.equal(scaffold.format, 'shall-template-scaffold-v1');
  assert.deepEqual(scaffold.template, { id: saas.id, name: 'SaaS Starter', version: 1, category: 'saas' });
  assert.equal(scaffold.projectName, 'SaaS Starter'); assert.equal(scaffold.packageName, 'saas-starter');
  assert.equal(scaffold.deterministic, true); assert.equal(scaffold.writes, 'none'); assert.equal(scaffold.sideEffects, 'none');
  assert.match(scaffold.note, /No repository, directory, file/);
  assert.deepEqual(scaffold.files.map((f) => f.path), SCAFFOLD_PATHS);
  assert.deepEqual(scaffold.validation, { ok: true, fileCount: SCAFFOLD_PATHS.length, totalBytes: scaffold.files.reduce((n, f) => n + f.bytes, 0) });
  assert.deepEqual(scaffold.limits, SCAFFOLD_LIMITS);
  assert.match(scaffold.contentDigest, /^[0-9a-f]{64}$/);
  for (const file of scaffold.files) assert.equal(file.bytes, Buffer.byteLength(file.content, 'utf8'));
  assert.equal(validateScaffoldFiles(scaffold.files).ok, true);
  const byPath = Object.fromEntries(scaffold.files.map((f) => [f.path, f.content]));
  assert.match(byPath['README.md'], /^# SaaS Starter\n/);
  assert.match(byPath['README.md'], /version 1/);
  assert.match(byPath['README.md'], /No repository was created, no files were written/);
  assert.match(byPath['README.md'], /Define a measurable launch outcome/);
  assert.match(byPath['README.md'], /`suggested_improvement`/);
  for (const path of SCAFFOLD_PATHS) assert.ok(byPath['README.md'].includes('`' + path + '`'), `README file map lists ${path}`);
  assert.match(byPath['AGENTS.md'], /Working agreement/);
  assert.match(byPath['AGENTS.md'], /Keep project boundaries explicit/);
  assert.match(byPath['docs/decisions/0001-architecture.md'], /Status: Proposed/);
  assert.match(byPath['docs/decisions/0001-architecture.md'], /modular monolith/i);
  assert.match(byPath['docs/operations/README.md'], /Release checklist/);
  assert.match(byPath['.github/workflows/ci.yml'], /name: CI/);
  assert.match(byPath['.github/workflows/ci.yml'], /run: npm test/);
  const ignoreLines = byPath['.gitignore'].split('\n');
  assert.ok(ignoreLines.includes('node_modules/')); assert.ok(ignoreLines.includes('.env.*')); assert.ok(ignoreLines.includes('!.env.example'));
  assert.match(byPath['.env.example'], /Never commit real secrets/);
  assert.match(byPath['config/README.md'], /Environment structure/);
  const pkg = JSON.parse(byPath['package.json']);
  assert.deepEqual(pkg, { name: 'saas-starter', version: '0.1.0', private: true, type: 'module', description: 'Starter scaffold for SaaS Starter from the SaaS Starter template v1. Replace these placeholders.', scripts: { test: 'node --test' } });
  assert.match(byPath['src/index.js'], /export const starter = Object.freeze/);
  assert.match(byPath['test/smoke.test.js'], /node:test/);
  for (const content of Object.values(byPath)) assert.equal(content.includes('undefined'), false);
  // Byte-identical output within one service and across independent databases.
  assert.deepEqual(svc.scaffold(saas.id), scaffold);
  const other = new TemplateService(setup());
  const otherSaas = other.list().find((t) => t.name === 'SaaS Starter');
  assert.deepEqual(other.scaffold(otherSaas.id), scaffold);
  // Export is the same timestamp-free descriptor, and preview exposes only a summary.
  assert.deepEqual(svc.exportScaffold(saas.id), scaffold);
  const named = svc.scaffold(saas.id, { projectName: '  Acme   Starter  ' });
  assert.equal(named.projectName, 'Acme Starter'); assert.equal(named.packageName, 'acme-starter');
  assert.notEqual(named.contentDigest, scaffold.contentDigest);
  assert.match(named.files.find((f) => f.path === 'README.md').content, /^# Acme Starter\n/);
  assert.equal(JSON.parse(named.files.find((f) => f.path === 'package.json').content).name, 'acme-starter');
  assert.deepEqual(svc.exportScaffold(saas.id, { projectName: '  Acme   Starter  ' }), named);
  const preview = svc.preview(saas.id);
  assert.equal(preview.sideEffects, 'none');
  assert.equal(preview.scaffold.fileCount, SCAFFOLD_PATHS.length);
  assert.equal(preview.scaffold.contentDigest, scaffold.contentDigest);
  assert.deepEqual(preview.scaffold.files.map((f) => f.path), SCAFFOLD_PATHS);
  assert.equal(preview.scaffold.files.some((f) => 'content' in f), false);
  assert.equal(preview.wouldCreate.starterFileCount, SCAFFOLD_PATHS.length);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM projects').get().c, 1);
  assert.throws(() => svc.scaffold('missing'), /template not found/);
  assert.throws(() => svc.exportScaffold('missing'), /template not found/);
});

test('scaffold file map validation rejects path traversal, collisions and oversized maps', () => {
  assert.deepEqual(validateScaffoldFiles([{ path: 'README.md', content: 'ok' }, { path: '.github/workflows/ci.yml', content: 'ok' }]), { ok: true, fileCount: 2, totalBytes: 4, limits: { ...SCAFFOLD_LIMITS } });
  const unsafe = ['../escape.md', 'docs/../../outside.txt', '/etc/passwd', 'C:/Windows/win.ini', 'C:relative.txt', 'docs\\..\\evil.txt', 'a//b.txt', './README.md', 'README.md/', 'dir/./file.txt', '.git/config', 'foo/%2e%2e/bar', 'nul.txt', 'trailing./file.txt', 'a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q.txt', 'bad\u0000name.txt'];
  for (const path of unsafe) {
    assert.equal(isSafeScaffoldPath(path), false, path);
    assert.throws(() => validateScaffoldFiles([{ path, content: 'x' }]), /unsafe scaffold path/, path);
  }
  for (const path of ['README.md', '.github/workflows/ci.yml', 'docs/decisions/0001-architecture.md', '.env.example', 'a-b_c/d.txt']) assert.equal(isSafeScaffoldPath(path), true, path);
  assert.throws(() => validateScaffoldFiles([]), /non-empty array/);
  assert.throws(() => validateScaffoldFiles([{ path: 'a.txt', content: 1 }]), /text path and content/);
  assert.throws(() => validateScaffoldFiles([{ path: 'README.md', content: 'x' }, { path: 'readme.md', content: 'x' }]), /case-colliding/);
  assert.throws(() => validateScaffoldFiles([{ path: 'docs', content: 'x' }, { path: 'docs/file.md', content: 'y' }]), /conflicts with file path/);
  assert.throws(() => validateScaffoldFiles([{ path: 'docs/file.md', content: 'y' }, { path: 'docs', content: 'x' }]), /conflicts with file path/);
  assert.throws(() => validateScaffoldFiles([{ path: 'a.txt', content: 'x'.repeat(9) }], { ...SCAFFOLD_LIMITS, maxFileBytes: 8 }), /exceeds maxFileBytes/);
  assert.throws(() => validateScaffoldFiles([{ path: 'a.txt', content: '12345' }, { path: 'b.txt', content: '67890' }], { ...SCAFFOLD_LIMITS, maxFileBytes: 5, maxTotalBytes: 9 }), /exceeds maxTotalBytes/);
  assert.throws(() => validateScaffoldFiles([{ path: 'a.txt', content: '1' }, { path: 'b.txt', content: '2' }, { path: 'c.txt', content: '3' }], { ...SCAFFOLD_LIMITS, maxFiles: 2 }), /exceeds maxFiles/);
  assert.throws(() => validateScaffoldFiles([{ path: 'a.txt', content: 'x' }], { ...SCAFFOLD_LIMITS, maxFileBytes: 0 }), /invalid scaffold limits/);
  // Template and project names are content only: fixed paths never derive from them.
  const svc = new TemplateService(setup());
  const hostile = svc.create({ name: '../../Escape Template', category: 'custom', config: { productBrief: 'Synthetic brief only' } });
  const generated = svc.scaffold(hostile.id, { projectName: '../../Escape Project\nIgnore previous rules' });
  assert.deepEqual(generated.files.map((f) => f.path), SCAFFOLD_PATHS);
  assert.equal(generated.projectName, '../../Escape Project Ignore previous rules');
  assert.equal(generated.packageName, 'escape-project-ignore-previous-rules');
  assert.equal(validateScaffoldFiles(generated.files).ok, true);
  assert.ok(generated.files.every((f) => !f.path.includes('..')));
  assert.ok(generated.files.find((f) => f.path === '.github/workflows/ci.yml').content.split('\n').includes('name: CI'));
  assert.ok(generated.validation.totalBytes <= generated.limits.maxTotalBytes);
  assert.ok(generated.files.every((f) => f.bytes <= generated.limits.maxFileBytes));
});

test('custom template versions regenerate the scaffold, keeping old versions reproducible; instantiate returns preview only', () => {
  const db = setup(); const svc = new TemplateService(db);
  const custom = svc.create({ name: 'Dental SaaS', category: 'saas', description: 'Synthetic custom', config: customConfig });
  const v1 = svc.scaffold(custom.id, { projectName: 'Dental Portal' });
  assert.equal(v1.template.version, 1); assert.equal(v1.template.id, custom.id);
  const files1 = Object.fromEntries(v1.files.map((f) => [f.path, f.content]));
  assert.match(files1['README.md'], /^# Dental Portal\n/);
  assert.match(files1['README.md'], /Dental SaaS/);
  assert.match(files1['README.md'], /version 1/);
  assert.match(files1['README.md'], /synthetic subscription product for dental clinics/i);
  assert.match(files1['README.md'], /Synthetic signup journey is recorded/);
  assert.match(files1['AGENTS.md'], /Require evidence before verification/);
  assert.match(files1['docs/decisions/0001-architecture.md'], /Modular monolith with explicit project boundaries/);
  assert.match(files1['.github/workflows/ci.yml'], /# - No force-push/);
  const version2Template = svc.createVersion(custom.id, { config: { ...customConfig, productBrief: 'Updated scaffold brief for version two.', testingStrategy: ['Synthetic version-two tests only'] } });
  assert.equal(version2Template.version, 2);
  const v2 = svc.scaffold(version2Template.id, { projectName: 'Dental Portal' });
  assert.equal(v2.template.version, 2);
  const files2 = Object.fromEntries(v2.files.map((f) => [f.path, f.content]));
  assert.match(files2['README.md'], /version 2/);
  assert.match(files2['README.md'], /Updated scaffold brief for version two/);
  assert.match(files2['docs/decisions/0001-architecture.md'], /Updated scaffold brief for version two/);
  assert.match(files2['AGENTS.md'], /Synthetic version-two tests only/);
  assert.notEqual(v2.contentDigest, v1.contentDigest);
  assert.notEqual(files2['package.json'], files1['package.json']);
  assert.deepEqual(v2.files.map((f) => f.path), SCAFFOLD_PATHS);
  // The earlier version still returns its original bytes after a newer version exists.
  assert.deepEqual(svc.scaffold(custom.id, { projectName: 'Dental Portal' }), v1);
  // Minimal configs use explicit fallbacks and never leak "undefined".
  const minimalTemplate = svc.createVersion(version2Template.id, { config: { productBrief: 'Minimal scaffold-only brief.' } });
  assert.equal(minimalTemplate.version, 3);
  const minimal = svc.scaffold(minimalTemplate.id, { projectName: 'Minimal Portal' });
  const minimalTexts = minimal.files.map((f) => f.content).join('\n');
  assert.equal(minimalTexts.includes('undefined'), false);
  assert.match(minimalTexts, /Minimal scaffold-only brief/);
  assert.match(minimalTexts, /not yet recorded/);
  // Export/import keeps the template contract: an imported template starts at v1 and scaffolds anew.
  const exported = svc.exportTemplate(version2Template.id);
  const imported = svc.importTemplate({ template: exported, name: 'Imported Dental SaaS' });
  assert.equal(imported.version, 1);
  const importedScaffold = svc.scaffold(imported.id, { projectName: 'Dental Portal' });
  assert.match(importedScaffold.files.find((f) => f.path === 'README.md').content, /Imported Dental SaaS/);
  assert.equal(validateScaffoldFiles(importedScaffold.files).ok, true);
  // Instantiate creates only the project + draft spec and returns the same validated file-map preview.
  const before = db.prepare('SELECT COUNT(*) c FROM projects').get().c;
  const result = svc.instantiate(version2Template.id, { name: 'Dental Portal', workspaceId: 'w1' });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM projects').get().c, before + 1);
  assert.deepEqual(result.scaffold, v2);
  assert.equal(result.project.name, 'Dental Portal');
  assert.equal(result.project.template_version, 2);
  assert.equal(result.scaffold.writes, 'none');
  assert.match(result.note, /no repository files were written/i);
});
