import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
import { ensureShallWorkspace } from '../src/index.js';

function repo() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'shall-onboard-ws-')));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  return dir;
}

function store() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','owner@shall.local','Mohamed Shall','org_owner')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Personal')").run();
  db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o1','u1','owner')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_default','o1','Default')").run();
  return db;
}

test('ensureShallWorkspace reuses and moves the legacy repo-linked project, idempotently', () => {
  const db = store();
  const root = repo();
  db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, repo_path) VALUES ('p_legacy','w_default','Personal Engineering','existing',?)`).run(root);
  const first = ensureShallWorkspace(db, { repoPath: root, repoUrl: 'git@github.com:mshall/shall-control-center.git' });
  assert.equal(first.createdWorkspace, true);
  assert.equal(first.createdProject, false);
  assert.equal(first.movedProject, true);
  assert.equal(first.renamedProject, true);
  assert.equal(first.project.id, 'p_legacy'); // same project, no duplicate
  assert.equal(first.project.name, 'Shall Control Center');
  assert.equal(first.project.workspace_id, first.workspace.id);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM workspaces WHERE name='Shall'").get().c, 1);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM repositories WHERE local_path = ?').get(root).c, 1);
  const second = ensureShallWorkspace(db, { repoPath: root });
  assert.equal(second.changed, false);
  assert.equal(second.idempotent, true);
  assert.equal(second.workspace.id, first.workspace.id);
  assert.equal(second.project.id, first.project.id);
  assert.equal(second.repository.id, first.repository.id);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM projects').get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action='workspace.shall_ensured'").get().c, 1);
});

test('ensureShallWorkspace creates one project when none is linked, then no-ops', () => {
  const db = store();
  const root = repo();
  const first = ensureShallWorkspace(db, { repoPath: root });
  assert.equal(first.createdWorkspace, true);
  assert.equal(first.createdProject, true);
  const again = ensureShallWorkspace(db, { repoPath: root });
  assert.equal(again.changed, false);
  assert.equal(again.project.id, first.project.id);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM projects WHERE name='Shall Control Center'").get().c, 1);
});
