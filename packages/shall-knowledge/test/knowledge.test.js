import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { openStore, migrate } from '@shall/shall-store';
import { KnowledgeService, CONTEXT_CATEGORIES } from '../src/index.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p2','w1','Proj2','greenfield')").run();
  return new KnowledgeService(db);
}

test('§87 categories complete and enforced', () => {
  assert.equal(CONTEXT_CATEGORIES.length, 10);
  const svc = setup();
  assert.throws(() => svc.upsert({ projectId: 'p1', category: 'vibes', content: 'x' }), /unknown context category/);
});

test('upsert versions by lineage and is idempotent on identical content', () => {
  const svc = setup();
  const a = svc.upsert({ projectId: 'p1', category: 'architecture', content: 'v1 design', sourceUri: 'docs/arch.md' });
  assert.equal(a.docVersion, '1');
  assert.equal(a.changed, true);
  const b = svc.upsert({ projectId: 'p1', category: 'architecture', content: 'v1 design', sourceUri: 'docs/arch.md' });
  assert.equal(b.changed, false); // no new version for identical content
  const c = svc.upsert({ projectId: 'p1', category: 'architecture', content: 'v2 changed', sourceUri: 'docs/arch.md' });
  assert.equal(c.docVersion, '2');
  assert.equal(svc.list({ projectId: 'p1' }).length, 2); // lineage preserved
});

test('verification requires evidence and is audited', () => {
  const svc = setup();
  const { id } = svc.upsert({ projectId: 'p1', category: 'decisions', content: 'ADR-001: Cezar foundation' });
  assert.throws(() => svc.verify(id, { evidence: '' }), /evidence/);
  svc.verify(id, { evidence: 'docs/implementation/ARCHITECTURE_DECISIONS.md' });
  const r = svc.db.prepare('SELECT verification_status FROM knowledge_records WHERE id=?').get(id);
  assert.equal(r.verification_status, 'verified');
  assert.equal(svc.db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action='knowledge.verified'").get().c, 1);
});

test('export → import roundtrip with integrity validation', () => {
  const svc = setup();
  const { id } = svc.upsert({ projectId: 'p1', category: 'product_context', content: 'Personal AI Engineering OS' });
  svc.verify(id, { evidence: 'spec' });
  svc.upsert({ projectId: 'p1', category: 'recovery', content: 'backup via git + sqlite snapshot' });
  const pkg = svc.exportPackage('p1');
  assert.equal(pkg.format, 'shall-context-package');
  const svc2 = setup();
  const res = svc2.importPackage('p2', pkg);
  assert.deepEqual(res, { imported: 2, unchanged: 0, total: 2 });
  const cov = svc2.coverage('p2');
  assert.equal(cov.find((c) => c.category === 'product_context').status, 'verified');
  assert.equal(cov.find((c) => c.category === 'architecture').status, 'missing');
});

test('tampered packages and records are rejected', () => {
  const svc = setup();
  svc.upsert({ projectId: 'p1', category: 'operations', content: 'runbook v1' });
  const pkg = svc.exportPackage('p1');
  pkg.records[0].content = 'EVIL MODIFICATION';
  assert.throws(() => setup().importPackage('p2', pkg), /hash mismatch/);
  const pkg2 = svc.exportPackage('p1');
  pkg2.records[0].contentHash = 'deadbeef'; // inner tamper, outer hash recomputed to match
  pkg2.packageHash = createHash('sha256').update(JSON.stringify(pkg2.records)).digest('hex');
  assert.throws(() => setup().importPackage('p2', pkg2), /integrity failure/);
});

test('coverage reports missing vs verified honestly', () => {
  const svc = setup();
  const cov = svc.coverage('p1');
  assert.equal(cov.length, 10);
  assert.ok(cov.every((c) => c.status === 'missing'));
});
