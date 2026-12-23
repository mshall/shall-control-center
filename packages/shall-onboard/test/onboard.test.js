import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { openStore, migrate } from '@shall/shall-store';
import { KnowledgeService } from '@shall/shall-knowledge';
import { scanRepo, importRepo } from '../src/index.js';

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-repo-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'docs'));
  writeFileSync(join(dir, 'README.md'), '# Demo Repo\n\nA demo project for onboarding tests.\n');
  writeFileSync(join(dir, 'package.json'), '{"name":"demo"}');
  writeFileSync(join(dir, 'src', 'index.js'), 'console.log(1)');
  writeFileSync(join(dir, 'src', 'util.ts'), 'export const x = 1;');
  writeFileSync(join(dir, 'src', 'tool.py'), 'print(1)');
  mkdirSync(join(dir, '.github'));
  mkdirSync(join(dir, '.github', 'workflows'));
  writeFileSync(join(dir, '.github', 'workflows', 'ci.yml'), 'name: ci');
  return dir;
}

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','existing')").run();
  return { db, knowledge: new KnowledgeService(db) };
}

test('scanRepo reads structure, languages, manifests and git identity', () => {
  const repo = makeRepo();
  const s = scanRepo(repo);
  assert.equal(s.name.length > 0, true);
  assert.ok(s.files >= 5);
  assert.ok(s.topDirs.includes('src'));
  assert.ok(s.languages.some((l) => l.lang === 'JavaScript'));
  assert.ok(s.manifests.includes('package.json'));
  assert.ok(s.ci.includes('.github/workflows'));
  assert.ok(s.readmeExcerpt.includes('Demo Repo'));
  assert.equal(s.git.branch.length > 0, true);
});

test('scanRepo rejects non-repo paths honestly', () => {
  assert.throws(() => scanRepo('/definitely/not/here'), /does not exist/);
  const plain = mkdtempSync(join(tmpdir(), 'shall-plain-'));
  assert.throws(() => scanRepo(plain), /not a git repository/);
  assert.throws(() => scanRepo('/'), /concrete repository path/);
});

test('importRepo seeds §87 knowledge records and audits the authorization', () => {
  const repo = makeRepo();
  const { db, knowledge } = setup();
  const { seeded, scan } = importRepo(db, knowledge, { projectId: 'p1', repoPath: repo });
  assert.ok(seeded.length >= 2);
  assert.ok(seeded.some((s) => s.category === 'architecture'));
  assert.ok(seeded.some((s) => s.category === 'product_context'));
  const audit = db.prepare("SELECT payload_json FROM audit_events WHERE action = 'onboard.repo_imported'").get();
  assert.ok(audit.payload_json.includes(repo));
});

test('importRepo is idempotent on re-import of unchanged repo', () => {
  const repo = makeRepo();
  const { db, knowledge } = setup();
  importRepo(db, knowledge, { projectId: 'p1', repoPath: repo });
  const second = importRepo(db, knowledge, { projectId: 'p1', repoPath: repo });
  assert.ok(second.seeded.every((s) => s.changed === false));
});
