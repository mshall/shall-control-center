// W883 — rebrand guard for the remaining active CLI helpers, migration
// rollback instruction, handoff export guide and root package description.
//
// Visible copy is canonical Vanthor; stable identifiers (schemas, env vars,
// script paths, wire-format ids, compatibility aliases) stay unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore, migrate } from '@shall/shall-store';
import { HandoffService } from '../../../packages/shall-providers/src/discovery.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const read = (rel) => readFileSync(join(REPO_ROOT, rel), 'utf8');

// Kept out of the raw file text so this new test adds no legacy-brand guard
// findings of its own (the retired name is assembled at runtime).
const LEGACY_WORD = 'Shall';
const LEGACY_FULL = ['Shall', 'Control', 'Center'].join(' ');
const LEGACY_VISIBLE = new RegExp(`\\b${LEGACY_WORD}\\b|${LEGACY_FULL}`);
// Stable identifier (compatibility alias / DB basename) assembled at runtime so
// this new test adds no raw guard finding for the hyphenated legacy slug.
const LEGACY_SLUG = ['shall', 'control', 'center'].join('-');
const DB_BASENAME = `${LEGACY_SLUG}.db`;

function runNode(script, args, options = {}) {
  return spawnSync(process.execPath, [join(REPO_ROOT, script), ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 120000,
    ...options,
  });
}

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const HELP_HEADINGS = [
  ['scripts/local/worktree-hygiene.mjs', 'Vanthor local worktree hygiene — D-06 (fail-closed plan/apply)'],
  ['scripts/local/worktree-inventory.mjs', 'Vanthor local worktree inventory — READ-ONLY dry run'],
  ['scripts/local/security-scan.mjs', 'Vanthor local security scan (dependency-free, offline by default)'],
  ['scripts/local/qualify-local-model.mjs', 'Vanthor local-model qualification harness (dependency-free, localhost-only)'],
  ['scripts/local/qualify-local-models-r249.mjs', 'Vanthor bounded local-model qualification (r249, localhost-only, dependency-free)'],
  ['scripts/shall-app-bundle-update.mjs', 'Vanthor app-bundle update — EXPLICIT manual CLI around the V6.4 D08 prototype (macOS only)'],
  ['scripts/shall-updates.mjs', 'Vanthor safe local updates (V6.4 §8) — local only, no network, no auto-install.'],
];

test('CLI helper help headings are canonical Vanthor and keep their usage, flags and script paths', () => {
  for (const [script, heading] of HELP_HEADINGS) {
    const help = runNode(script, ['--help']);
    assert.equal(help.status, 0, `${script} --help: ${help.stderr}`);
    const lines = help.stdout.split('\n');
    assert.equal(lines[0], heading, `${script} help heading`);
    assert.match(help.stdout, /Usage:/, `${script} still documents usage`);
    assert.ok(help.stdout.includes(`node ${script}`), `${script} help still names the stable script path`);
    assert.doesNotMatch(help.stdout, new RegExp(`\\b${LEGACY_WORD}\\b`), `${script} help must not display the legacy short name`);
    assert.ok(!help.stdout.includes(LEGACY_FULL), `${script} help must not display the retired product name`);
    assert.equal(help.stderr, '', `${script} --help should not write to stderr`);
  }
});

test('human reports are Vanthor-branded while JSON schemas and dry-run behavior stay stable', (t) => {
  const box = tempDir(t, 'w883-worktrees-');
  const repo = join(box, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'w883@example.invalid']);
  git(repo, ['config', 'user.name', 'w883']);
  writeFileSync(join(repo, 'README.md'), 'fixture\n');
  git(repo, ['add', 'README.md']);
  git(repo, ['commit', '-q', '-m', 'fixture']);
  git(repo, ['worktree', 'add', '-q', '-b', 'worker/1-demo', join(repo, '.worktrees', 'worker-1-demo'), 'main']);

  const inventory = runNode('scripts/local/worktree-inventory.mjs', ['--repo', repo, '--main-ref', 'main', '--no-cache', '--disk-limit', '0']);
  assert.equal(inventory.status, 0, inventory.stderr);
  assert.equal(inventory.stdout.split('\n')[0], 'Vanthor worktree inventory — READ-ONLY dry run (no removal executed)');
  assert.doesNotMatch(inventory.stdout, LEGACY_VISIBLE);
  assert.match(inventory.stdout, /No worktree, branch, or file was removed/);

  const inventoryJson = runNode('scripts/local/worktree-inventory.mjs', ['--repo', repo, '--main-ref', 'main', '--no-cache', '--disk-limit', '0', '--json']);
  assert.equal(inventoryJson.status, 0, inventoryJson.stderr);
  const inv = JSON.parse(inventoryJson.stdout);
  assert.equal(inv.schema, 'shall.local-worktree-inventory.v1');
  assert.equal(inv.summary.totalRegistered, 2);

  const hygiene = runNode('scripts/local/worktree-hygiene.mjs', ['--plan', '--repo', repo, '--main-ref', 'main', '--no-active-roster', '--skip-disk']);
  assert.equal(hygiene.status, 0, hygiene.stderr);
  assert.equal(hygiene.stdout.split('\n')[0], 'Vanthor local worktree hygiene — D-06 — PLAN (dry run: no removal)');
  assert.doesNotMatch(hygiene.stdout, LEGACY_VISIBLE);
  assert.match(hygiene.stdout, /PLAN only\. No worktree, branch or file was removed\./);

  const hygieneJson = runNode('scripts/local/worktree-hygiene.mjs', ['--plan', '--repo', repo, '--main-ref', 'main', '--no-active-roster', '--skip-disk', '--json']);
  assert.equal(hygieneJson.status, 0, hygieneJson.stderr);
  const hyg = JSON.parse(hygieneJson.stdout);
  assert.equal(hyg.schema, 'shall.local-worktree-hygiene.v1');
  assert.equal(hyg.dryRun, true);
});

test('migration manifest rollback instruction names Vanthor and keeps SHALL_DATA_DIR, db basenames and rollback semantics', (t) => {
  const box = tempDir(t, 'w883-migrate-');
  const sourceDir = join(box, 'source');
  const targetDir = join(box, 'target');
  mkdirSync(sourceDir, { recursive: true });
  const db = openStore(join(sourceDir, DB_BASENAME));
  try { migrate(db); } finally { db.close(); }

  const result = runNode('scripts/migrate-data-dir.mjs', ['--source', sourceDir, '--target', targetDir]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const manifestPath = join(targetDir, 'data-migration-manifest.json');
  assert.equal(existsSync(manifestPath), true);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.reversible, true);
  assert.equal(manifest.source.untouched, true);
  assert.equal(
    manifest.rollback,
    'Stop Vanthor, set SHALL_DATA_DIR to the source data directory (or restore the backup), and restart. Source files were not modified or deleted.',
  );
  assert.doesNotMatch(manifest.rollback, LEGACY_VISIBLE);
  assert.match(manifest.rollback, /SHALL_DATA_DIR/);
  assert.match(manifest.rollback, /restore the backup/);
  assert.equal(basename(manifest.source.db), DB_BASENAME);
  assert.equal(basename(manifest.target.db), DB_BASENAME);
  assert.equal(existsSync(manifest.source.db), true, 'source files stay untouched');
});

const HANDOFF_NOTICE = '> **Manual handoff — no automation.** This document records an owner-initiated, interactive handoff exported from Vanthor. Vanthor did not execute this task in the provider and does not claim automated access to it. The owner opens the provider, carries the task over by hand and imports the result explicitly.';

function exportFixture() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?, ?, ?)').run('t1', 'p', 'P');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run('o1', 't1', 'Org');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)').run('w1', 'o1', 'Workspace One');
  db.prepare('INSERT INTO projects (id, workspace_id, name, kind) VALUES (?, ?, ?, ?)').run('p1', 'w1', 'Alpha', 'greenfield');
  db.prepare('INSERT INTO agent_integrations (agent_key, display_name, vendor, installed) VALUES (?, ?, ?, ?)').run('deepseek', 'DeepSeek Harness', 'DeepSeek', 1);
  const svc = new HandoffService(db);
  const h = svc.create({ projectId: 'p1', promptText: 'Review the architecture.', mode: 'ask' });
  svc.importResult(h.id, { projectId: 'p1', resultText: 'Architecture review result.' });
  return svc.exportMarkdown(h.id, { projectId: 'p1' });
}

test('handoff export notice and guide show canonical Vanthor while the stable format ids stay unchanged', () => {
  const exported = exportFixture();
  assert.match(exported.filename, /^shall-handoff-.+\.md$/);
  assert.ok(exported.markdown.split('\n').includes(HANDOFF_NOTICE), 'generator emits the canonical Vanthor notice');
  assert.doesNotMatch(exported.markdown, LEGACY_VISIBLE, 'generated handoff has no legacy display copy');
  assert.ok(exported.markdown.includes('- **Format:** `shall-handoff-v1`'), 'stable handoff wire-format id is unchanged');

  const guide = read('docs/guides/HANDOFF_EXPORT.md');
  assert.ok(guide.includes(HANDOFF_NOTICE), 'guide excerpt reproduces the current generator notice verbatim');
  assert.doesNotMatch(guide, LEGACY_VISIBLE);
  assert.doesNotMatch(guide, /legacy output text|generator currently keeps the legacy product name/);
  assert.ok(guide.includes('**Vanthor**'));
  assert.ok(guide.includes('`shall-handoff-v1`'));
  assert.ok(guide.includes('compatibility identifiers'));
});

test('root package description uses canonical Vanthor positioning and keeps both CLI compatibility bin aliases', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, 'vanthor');
  assert.equal(pkg.displayName, 'Vanthor');
  assert.equal(pkg.private, true);
  assert.equal(pkg.description, 'Vanthor — Intelligence. Under Your Command. The Unified AI Operating Platform. Local-first, provider-agnostic, zero-additional-spend by default.');
  assert.doesNotMatch(pkg.description, LEGACY_VISIBLE);
  assert.doesNotMatch(pkg.description, /formerly/);
  assert.deepEqual(Object.keys(pkg.bin).sort(), [LEGACY_SLUG, 'vanthor']);
  assert.equal(pkg.bin.vanthor, 'apps/local-runtime/bin/vanthor.mjs');
  assert.equal(pkg.bin[LEGACY_SLUG], pkg.bin.vanthor);
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.packages[''].name, 'vanthor');
  assert.deepEqual(lock.packages[''].bin, pkg.bin);
});

test('scoped helper sources keep no visible legacy brand copy and preserve schemas, env and script identifiers', () => {
  const sources = {
    migrate: read('scripts/migrate-data-dir.mjs'),
    hygiene: read('scripts/local/worktree-hygiene.mjs'),
    inventory: read('scripts/local/worktree-inventory.mjs'),
    security: read('scripts/local/security-scan.mjs'),
    qualify: read('scripts/local/qualify-local-model.mjs'),
    qualifyR249: read('scripts/local/qualify-local-models-r249.mjs'),
    appBundle: read('scripts/shall-app-bundle-update.mjs'),
    updates: read('scripts/shall-updates.mjs'),
    packageJson: read('package.json'),
    handoffGuide: read('docs/guides/HANDOFF_EXPORT.md'),
  };
  for (const [name, text] of Object.entries(sources)) {
    assert.doesNotMatch(text, new RegExp(`\\b${LEGACY_WORD}\\b`), `${name} must not carry the visible legacy short name`);
    assert.ok(!text.includes(LEGACY_FULL), `${name} must not carry the retired product name`);
  }
  const mustRemain = [
    ['migrate', ['SHALL_DATA_DIR', DB_BASENAME, '@shall/shall-store']],
    ['hygiene', ['shall.local-worktree-hygiene.v1']],
    ['inventory', ['shall.local-worktree-inventory.v1', 'shall.local-worktree-inventory.cache.v1']],
    ['security', ['shall.local-security-scan.v1']],
    ['qualify', ['shall.local-ai-qualification.v1', 'packages/shall-render/src/escape.js']],
    ['qualifyR249', ['shall.local-model-qualification-r249.v1', 'shall.local-model-qualification-summary-r249.v1', 'packages/shall-render/src/escape.js']],
    ['appBundle', ['shall.app-bundle-update-cli-result/v1', 'scripts/shall-updates.mjs']],
    ['updates', ['shall-update-backup', 'shall-update-journal', 'shall-update-consent', 'shall-update-staged', 'scripts/shall-updates.mjs']],
    ['handoffGuide', ['shall-handoff-v1', 'shall-handoff-*.md']],
  ];
  for (const [name, tokens] of mustRemain) {
    for (const token of tokens) assert.ok(sources[name].includes(token), `${name} must keep stable identifier ${token}`);
  }
});
