import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { proposeChildren, parseAssistLines, decompose } from '../src/index.js';

function freshDb() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Test Project','greenfield')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title, description, acceptance_json) VALUES ('w1','p1','initiative','Add authentication','Users must log in with SSO and the API must validate tokens','[\"SSO login works\",\"API rejects bad tokens\"]')").run();
  return db;
}

test('proposeChildren derives work streams from parent text', () => {
  const props = proposeChildren({ kind: 'initiative', title: 'Add authentication', description: 'SSO login plus API token validation and a settings UI screen', acceptance: [] });
  assert.ok(props.length >= 3);
  assert.ok(props.every(p => p.kind === 'epic'));
  assert.ok(props.some(p => p.title.includes('Authentication & access')));
  assert.ok(props.some(p => p.title.includes('API & integrations')));
  assert.ok(props.some(p => p.title.includes('User interface')));
});

test('proposeChildren returns empty for non-decomposable kinds', () => {
  assert.deepEqual(proposeChildren({ kind: 'task', title: 'x' }), []);
  assert.deepEqual(proposeChildren({ kind: 'bug', title: 'x' }), []);
});

test('parseAssistLines keeps only well-formed lines', () => {
  const parsed = parseAssistLines('- Rate limiting | protects the API\nnoise line\n-  \n- Audit log | compliance');
  assert.deepEqual(parsed, [
    { title: 'Rate limiting', rationale: 'protects the API' },
    { title: 'Audit log', rationale: 'compliance' },
  ]);
});

test('decompose persists children with parent_id in backlog stage', async () => {
  const db = freshDb();
  const { children, mode } = await decompose(db, 'w1');
  assert.equal(mode, 'rules');
  assert.ok(children.length >= 3);
  const rows = db.prepare("SELECT * FROM work_items WHERE parent_id = 'w1'").all();
  assert.equal(rows.length, children.length);
  assert.ok(rows.every(r => r.stage === 'backlog' && r.kind === 'epic'));
});

test('decompose is idempotent against existing children', async () => {
  const db = freshDb();
  const first = await decompose(db, 'w1');
  const second = await decompose(db, 'w1');
  assert.equal(second.children.length, 0);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM work_items WHERE parent_id = 'w1'").get().c, first.children.length);
});

test('assist function adds LLM suggestions and records mode', async () => {
  const db = freshDb();
  const { children, mode } = await decompose(db, 'w1', { assist: async () => '- Session revocation | users must be able to log out everywhere' });
  assert.equal(mode, 'rules+llm');
  assert.ok(children.some(ch => ch.title.includes('Session revocation')));
});

test('assist failure falls back to rules silently', async () => {
  const db = freshDb();
  const { children, mode } = await decompose(db, 'w1', { assist: async () => { throw new Error('ollama down'); } });
  assert.equal(mode, 'rules');
  assert.ok(children.length >= 3);
});

test('decompose rejects unknown parent and terminal kinds', async () => {
  const db = freshDb();
  await assert.rejects(() => decompose(db, 'nope'));
  db.prepare("INSERT INTO work_items (id, project_id, kind, title) VALUES ('t1','p1','task','Leaf task')").run();
  const res = await decompose(db, 't1');
  assert.equal(res.skipped, true);
  assert.equal(res.children.length, 0);
});
