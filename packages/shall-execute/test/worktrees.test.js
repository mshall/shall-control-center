import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
import {
  createIsolatedWorktree, releaseWorktree, listWorktrees, getWorktree, WorktreeError,
} from '../src/worktrees.js';

const TMP = realpathSync(tmpdir());

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
}

function gitResult(cwd, args) {
  return spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
}

function branchExists(repo, branch) {
  return gitResult(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).status === 0;
}

function branches(repo) {
  return git(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).trim().split('\n').filter(Boolean).sort();
}

function snapshot(repo) {
  return {
    head: git(repo, ['rev-parse', 'HEAD']).trim(),
    branch: git(repo, ['branch', '--show-current']).trim(),
    status: git(repo, ['status', '--porcelain=v1']).trim(),
    readme: readFileSync(join(repo, 'README.md'), 'utf8'),
  };
}

function commitFile(dir, name, content) {
  writeFileSync(join(dir, name), content);
  git(dir, ['add', name]);
  git(dir, ['commit', '-q', '-m', `add ${name}`, '--no-gpg-sign']);
}

function makeFixture(t) {
  const root = mkdtempSync(join(TMP, 'shall-worktree-test-'));
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'worker@example.test']);
  git(repo, ['config', 'user.name', 'Worker']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  git(repo, ['config', 'tag.gpgsign', 'false']);
  writeFileSync(join(repo, 'README.md'), 'hello worktree\n');
  git(repo, ['add', 'README.md']);
  git(repo, ['commit', '-q', '-m', 'initial commit', '--no-gpg-sign']);
  const baseSha = git(repo, ['rev-parse', 'HEAD']).trim();

  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();
  db.prepare(`INSERT INTO repositories (id, project_id, provider, name, url, default_branch, local_path)
              VALUES ('r1','p1','local','fixture','local://fixture','main',?)`).run(repo);

  t.after(() => {
    try { db.close(); } catch { /* already closed */ }
    try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  return { root, repo, db, baseSha, worktreeRoot: join(root, 'worktrees') };
}

function rowCount(db) {
  return db.prepare('SELECT COUNT(*) AS c FROM worktrees').get().c;
}

test('create: registers an active isolated worktree on a fresh branch and leaves the source checkout untouched', async (t) => {
  const fx = makeFixture(t);
  const before = snapshot(fx.repo);

  const row = await createIsolatedWorktree(fx.db, {
    repositoryId: 'r1', branch: 'feature/alpha', agentId: 'agent-7', worktreeRoot: fx.worktreeRoot,
  });

  assert.match(row.id, /^wt_[0-9a-f]{12}$/);
  assert.equal(row.repository_id, 'r1');
  assert.equal(row.branch, 'feature/alpha');
  assert.equal(row.state, 'active');
  assert.equal(row.created_by_agent_id, 'agent-7');
  assert.equal(row.released_at, null);
  assert.ok(row.created_at);
  assert.ok(row.path.startsWith(join(fx.worktreeRoot, 'r1') + sep), `path ${row.path} should live under the configured root`);
  assert.ok(statSync(row.path).isDirectory());

  assert.equal(git(row.path, ['branch', '--show-current']).trim(), 'feature/alpha');
  assert.equal(git(row.path, ['rev-parse', 'HEAD']).trim(), fx.baseSha);
  assert.ok(git(fx.repo, ['worktree', 'list', '--porcelain']).includes(row.path));
  assert.equal(git(row.path, ['for-each-ref', '--format=%(upstream)', 'refs/heads/feature/alpha']).trim(), '', 'new branch must not configure an upstream');

  assert.deepEqual(getWorktree(fx.db, row.id), row);
  assert.deepEqual(listWorktrees(fx.db), [row]);
  assert.deepEqual(listWorktrees(fx.db, 'r1'), [row]);
  assert.deepEqual(listWorktrees(fx.db, 'missing-repo'), []);
  assert.deepEqual(listWorktrees(fx.db, 'r1', { state: 'released' }), []);
  assert.deepEqual(listWorktrees(fx.db, 'r1', { state: 'active' }), [row]);
  assert.equal(getWorktree(fx.db, 'wt_missing'), null);

  // Creating a file in the worktree is visible only there, never in the source checkout.
  writeFileSync(join(row.path, 'scratch.txt'), 'worktree only\n');
  assert.match(git(row.path, ['status', '--porcelain=v1']), /scratch\.txt/);

  assert.deepEqual(snapshot(fx.repo), before);
  assert.deepEqual(branches(fx.repo), ['feature/alpha', 'main']);
  assert.equal(existsSync(join(fx.repo, 'scratch.txt')), false);
});

test('create: supports explicit paths, older baseRef commits and the SHALL_WORKTREE_ROOT env default', async (t) => {
  const fx = makeFixture(t);
  commitFile(fx.repo, 'later.txt', 'later\n');
  const newerSha = git(fx.repo, ['rev-parse', 'HEAD']).trim();
  assert.notEqual(newerSha, fx.baseSha);

  const explicitPath = join(fx.root, 'explicit', 'nested', 'wt-explicit');
  const explicit = await createIsolatedWorktree(fx.db, {
    repositoryId: 'r1', branch: 'feature/explicit', baseRef: fx.baseSha, path: explicitPath,
  });
  assert.equal(explicit.path, explicitPath);
  assert.equal(git(explicit.path, ['rev-parse', 'HEAD']).trim(), fx.baseSha, 'baseRef pins the new branch to the requested commit');
  assert.equal(git(fx.repo, ['rev-parse', 'HEAD']).trim(), newerSha, 'the source branch does not move');
  assert.equal(git(fx.repo, ['branch', '--show-current']).trim(), 'main');
  assert.equal(git(fx.repo, ['status', '--porcelain=v1']).trim(), '');
  assert.equal(existsSync(join(explicit.path, 'later.txt')), false);

  const envRoot = join(fx.root, 'env-root');
  const previous = process.env.SHALL_WORKTREE_ROOT;
  process.env.SHALL_WORKTREE_ROOT = envRoot;
  try {
    const viaEnv = await createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch: 'feature/env-root' });
    assert.ok(viaEnv.path.startsWith(join(envRoot, 'r1') + sep));
    assert.ok(statSync(viaEnv.path).isDirectory());
    assert.equal(git(viaEnv.path, ['rev-parse', 'HEAD']).trim(), newerSha, 'default baseRef HEAD follows the repository HEAD');
  } finally {
    if (previous === undefined) delete process.env.SHALL_WORKTREE_ROOT;
    else process.env.SHALL_WORKTREE_ROOT = previous;
  }
  assert.equal(listWorktrees(fx.db, 'r1').length, 2);
});

test('create: self-development sourceRoot accepts feature branches and never allows main/master', async (t) => {
  const fx = makeFixture(t);
  const before = snapshot(fx.repo);
  const row = await createIsolatedWorktree(fx.db, {
    repositoryId: 'r1', branch: 'self/improve', sourceRoot: fx.repo, worktreeRoot: fx.worktreeRoot,
  });
  assert.equal(row.branch, 'self/improve');
  assert.notEqual(realpathSync(row.path), realpathSync(fx.repo));
  assert.equal(existsSync(join(fx.repo, 'README.md')), true);

  for (const forbidden of ['main', 'master']) {
    await assert.rejects(
      createIsolatedWorktree(fx.db, {
        repositoryId: 'r1', branch: forbidden, sourceRoot: fx.repo, worktreeRoot: fx.worktreeRoot,
      }),
      (error) => error instanceof WorktreeError && error.code === 'worktree/branch-forbidden',
    );
  }
  assert.deepEqual(snapshot(fx.repo), before);
  assert.deepEqual(branches(fx.repo), ['main', 'self/improve']);
  assert.equal(rowCount(fx.db), 1);
});

test('create: rejects duplicates, existing branches, bad branch names, bad repos and unsafe paths without side effects', async (t) => {
  const fx = makeFixture(t);
  const before = snapshot(fx.repo);

  const first = await createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch: 'feature/one', worktreeRoot: fx.worktreeRoot });
  assert.equal(listWorktrees(fx.db, 'r1').length, 1);

  // Same repository + branch again (active row exists).
  await assert.rejects(
    createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch: 'feature/one', worktreeRoot: fx.worktreeRoot }),
    (error) => error instanceof WorktreeError && error.code === 'worktree/active-exists'
      && error.details?.worktreeId === first.id,
  );

  // Branch exists in git even though no active row names it.
  git(fx.repo, ['branch', 'taken-branch']);
  await assert.rejects(
    createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch: 'taken-branch', worktreeRoot: fx.worktreeRoot }),
    (error) => error instanceof WorktreeError && error.code === 'worktree/branch-exists',
  );

  for (const branch of ['main', 'master']) {
    await assert.rejects(
      createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch, worktreeRoot: fx.worktreeRoot }),
      (error) => error instanceof WorktreeError && error.code === 'worktree/branch-forbidden',
    );
  }
  for (const branch of ['bad branch', 'feat..ure', '-oops', 'x.lock', 'HEAD', 'refs/heads/feature/x', 'a@{0}', 'trail/']) {
    await assert.rejects(
      createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch, worktreeRoot: fx.worktreeRoot }),
      (error) => error instanceof WorktreeError && error.code === 'worktree/branch-invalid',
      `branch ${JSON.stringify(branch)} must be rejected`,
    );
  }

  await assert.rejects(
    createIsolatedWorktree(fx.db, { repositoryId: 'no-such-repo', branch: 'feature/x', worktreeRoot: fx.worktreeRoot }),
    (error) => error instanceof WorktreeError && error.code === 'worktree/repository-not-found',
  );

  // Repository local_path that is not a git repository.
  mkdirSync(join(fx.root, 'plain-dir'), { recursive: true });
  fx.db.prepare(`INSERT INTO repositories (id, project_id, name, url, local_path) VALUES ('r-plain','p1','plain','local://plain',?)`)
    .run(join(fx.root, 'plain-dir'));
  await assert.rejects(
    createIsolatedWorktree(fx.db, { repositoryId: 'r-plain', branch: 'feature/x', worktreeRoot: fx.worktreeRoot }),
    (error) => error instanceof WorktreeError && error.code === 'worktree/repository-not-git',
  );

  fx.db.prepare(`INSERT INTO repositories (id, project_id, name, url, local_path) VALUES ('r-gone','p1','gone','local://gone',?)`)
    .run(join(fx.root, 'does-not-exist'));
  await assert.rejects(
    createIsolatedWorktree(fx.db, { repositoryId: 'r-gone', branch: 'feature/x', worktreeRoot: fx.worktreeRoot }),
    (error) => error instanceof WorktreeError && error.code === 'worktree/repository-missing',
  );

  // A subdirectory of a checkout is not the repository root.
  mkdirSync(join(fx.repo, 'subdir'), { recursive: true });
  fx.db.prepare(`INSERT INTO repositories (id, project_id, name, url, local_path) VALUES ('r-subdir','p1','subdir','local://subdir',?)`)
    .run(join(fx.repo, 'subdir'));
  await assert.rejects(
    createIsolatedWorktree(fx.db, { repositoryId: 'r-subdir', branch: 'feature/x', worktreeRoot: fx.worktreeRoot }),
    (error) => error instanceof WorktreeError && error.code === 'worktree/repository-not-root',
  );
  rmSync(join(fx.repo, 'subdir'), { recursive: true, force: true });

  await assert.rejects(
    createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch: 'feature/bad-base', baseRef: 'no-such-ref', worktreeRoot: fx.worktreeRoot }),
    (error) => error instanceof WorktreeError && error.code === 'worktree/base-ref-invalid',
  );

  // Existing target path.
  const existingPath = join(fx.root, 'already-exists');
  mkdirSync(existingPath);
  await assert.rejects(
    createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch: 'feature/existing-path', path: existingPath }),
    (error) => error instanceof WorktreeError && error.code === 'worktree/path-exists',
  );
  assert.equal(existsSync(existingPath), true, 'pre-existing directory must not be deleted');

  // Path inside the source checkout, via explicit path or worktreeRoot.
  await assert.rejects(
    createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch: 'feature/inside', path: join(fx.repo, 'nested-wt') }),
    (error) => error instanceof WorktreeError && error.code === 'worktree/path-inside-source',
  );
  await assert.rejects(
    createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch: 'feature/inside-root', worktreeRoot: fx.repo }),
    (error) => error instanceof WorktreeError && error.code === 'worktree/path-inside-source',
  );
  await assert.rejects(
    createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch: 'feature/relative', path: 'relative/wt' }),
    (error) => error instanceof WorktreeError && error.code === 'worktree/invalid-path',
  );

  // None of the rejected attempts created rows, branches or directories.
  assert.equal(rowCount(fx.db), 1);
  assert.deepEqual(branches(fx.repo), ['feature/one', 'main', 'taken-branch']);
  assert.equal(existsSync(join(fx.repo, 'nested-wt')), false);
  const rootEntries = fx.db.prepare('SELECT path FROM worktrees').all().map((r) => r.path);
  assert.deepEqual(rootEntries, [first.path]);
  assert.deepEqual(snapshot(fx.repo), before);
});

test('release: a clean worktree is soft-released, its row evidence is kept and its branch is preserved by default', async (t) => {
  const fx = makeFixture(t);
  const before = snapshot(fx.repo);
  const row = await createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch: 'feature/clean', agentId: 'a1', worktreeRoot: fx.worktreeRoot });

  const released = await releaseWorktree(fx.db, row.id);
  assert.equal(released.id, row.id);
  assert.equal(released.repository_id, row.repository_id);
  assert.equal(released.branch, 'feature/clean');
  assert.equal(released.path, row.path);
  assert.equal(released.created_by_agent_id, 'a1');
  assert.equal(released.created_at, row.created_at);
  assert.equal(released.state, 'released');
  assert.ok(released.released_at);
  assert.equal(existsSync(row.path), false);
  assert.equal(branchExists(fx.repo, 'feature/clean'), true, 'branch must survive a release without deleteBranch');
  assert.ok(!git(fx.repo, ['worktree', 'list', '--porcelain']).includes(row.path));

  assert.deepEqual(getWorktree(fx.db, row.id), released);
  assert.deepEqual(listWorktrees(fx.db, 'r1', { state: 'active' }), []);
  assert.deepEqual(listWorktrees(fx.db, 'r1', { state: 'released' }), [released]);

  // Releasing again is an idempotent no-op that returns the same preserved row.
  const again = await releaseWorktree(fx.db, row.id, { deleteBranch: false });
  assert.deepEqual(again, released);
  assert.deepEqual(snapshot(fx.repo), before);

  // The released path remains recorded evidence and cannot be reused.
  await assert.rejects(
    createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch: 'feature/reuse', path: row.path }),
    (error) => error instanceof WorktreeError && error.code === 'worktree/path-recorded',
  );

  await assert.rejects(
    releaseWorktree(fx.db, 'wt_missing'),
    (error) => error instanceof WorktreeError && error.code === 'worktree/not-found',
  );
});

test('release: dirty worktrees are refused unless force is explicit', async (t) => {
  const fx = makeFixture(t);
  const before = snapshot(fx.repo);
  const row = await createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch: 'feature/dirty', worktreeRoot: fx.worktreeRoot });

  writeFileSync(join(row.path, 'README.md'), 'dirty tracked change\n');
  writeFileSync(join(row.path, 'untracked.txt'), 'untracked\n');

  await assert.rejects(
    releaseWorktree(fx.db, row.id, { deleteBranch: true }),
    (error) => error instanceof WorktreeError && error.code === 'worktree/dirty'
      && error.details?.count >= 2
      && Array.isArray(error.details?.changedFiles),
  );

  // Nothing changed: row active, directory and changes intact, branch still there.
  assert.equal(getWorktree(fx.db, row.id).state, 'active');
  assert.equal(getWorktree(fx.db, row.id).released_at, null);
  assert.equal(readFileSync(join(row.path, 'README.md'), 'utf8'), 'dirty tracked change\n');
  assert.equal(readFileSync(join(row.path, 'untracked.txt'), 'utf8'), 'untracked\n');
  assert.equal(branchExists(fx.repo, 'feature/dirty'), true);
  assert.equal(existsSync(row.path), true);
  assert.deepEqual(snapshot(fx.repo), before);

  const forced = await releaseWorktree(fx.db, row.id, { force: true });
  assert.equal(forced.state, 'released');
  assert.ok(forced.released_at);
  assert.equal(existsSync(row.path), false);
  assert.equal(branchExists(fx.repo, 'feature/dirty'), true, 'force without deleteBranch keeps the branch');
  assert.equal(git(fx.repo, ['status', '--porcelain=v1']).trim(), '');
  assert.equal(readFileSync(join(fx.repo, 'README.md'), 'utf8'), 'hello worktree\n');
  assert.equal(existsSync(join(fx.repo, 'untracked.txt')), false);
});

test('release: branch deletion is opt-in, uses -d without force and -D only with force', async (t) => {
  const fx = makeFixture(t);

  // Clean, merged-into-HEAD branch: `git branch -d` succeeds.
  const merged = await createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch: 'feature/merged', worktreeRoot: fx.worktreeRoot });
  const mergedReleased = await releaseWorktree(fx.db, merged.id, { deleteBranch: true });
  assert.equal(mergedReleased.state, 'released');
  assert.equal(mergedReleased.released_at != null, true);
  assert.equal(branchExists(fx.repo, 'feature/merged'), false);

  // Unmerged commit: release without force deletes the directory but `-d` refuses the branch.
  const unmerged = await createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch: 'feature/unmerged', worktreeRoot: fx.worktreeRoot });
  commitFile(unmerged.path, 'new-file.txt', 'unmerged work\n');
  const unmergedSha = git(unmerged.path, ['rev-parse', 'HEAD']).trim();
  await assert.rejects(
    releaseWorktree(fx.db, unmerged.id, { deleteBranch: true }),
    (error) => error instanceof WorktreeError && error.code === 'worktree/branch-delete-failed',
  );
  assert.equal(getWorktree(fx.db, unmerged.id).state, 'released', 'release itself completed before the branch delete failed');
  assert.equal(existsSync(unmerged.path), false);
  assert.equal(branchExists(fx.repo, 'feature/unmerged'), true, '-d must not force-delete unmerged work');
  assert.equal(git(fx.repo, ['rev-parse', 'feature/unmerged']).trim(), unmergedSha, 'the unmerged commit stays reachable through its branch');

  // A second call with force deletes the preserved unmerged branch.
  const forced = await releaseWorktree(fx.db, unmerged.id, { force: true, deleteBranch: true });
  assert.equal(forced.state, 'released');
  assert.equal(branchExists(fx.repo, 'feature/unmerged'), false);
  assert.equal(git(fx.repo, ['status', '--porcelain=v1']).trim(), '');
  assert.equal(readFileSync(join(fx.repo, 'README.md'), 'utf8'), 'hello worktree\n');
  assert.equal(existsSync(join(fx.repo, 'new-file.txt')), false);

  // force+deleteBranch on a dirty worktree discards changes and force-deletes the branch.
  const dirty = await createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch: 'feature/dirty-delete', worktreeRoot: fx.worktreeRoot });
  writeFileSync(join(dirty.path, 'README.md'), 'throwaway\n');
  await releaseWorktree(fx.db, dirty.id, { force: true, deleteBranch: true });
  assert.equal(branchExists(fx.repo, 'feature/dirty-delete'), false);
  assert.equal(existsSync(dirty.path), false);

  // Protected default branches are refused before any mutation.
  const fakePath = join(fx.root, 'not-a-worktree');
  fx.db.prepare("INSERT INTO worktrees (id, repository_id, path, branch, state) VALUES ('wt_main','r1',?,'main','active')").run(fakePath);
  await assert.rejects(
    releaseWorktree(fx.db, 'wt_main', { deleteBranch: true }),
    (error) => error instanceof WorktreeError && error.code === 'worktree/branch-protected',
  );
  assert.equal(getWorktree(fx.db, 'wt_main').state, 'active');
  fx.db.prepare("DELETE FROM worktrees WHERE id = 'wt_main'").run();
});

test('release: never deletes the repository root or unregistered directories', async (t) => {
  const fx = makeFixture(t);
  const before = snapshot(fx.repo);

  fx.db.prepare("INSERT INTO worktrees (id, repository_id, path, branch, state) VALUES ('wt_root','r1',?,'main','active')").run(fx.repo);
  await assert.rejects(
    releaseWorktree(fx.db, 'wt_root'),
    (error) => error instanceof WorktreeError && error.code === 'worktree/refuse-repository-root',
  );
  assert.equal(getWorktree(fx.db, 'wt_root').state, 'active');
  assert.equal(existsSync(join(fx.repo, 'README.md')), true);
  assert.deepEqual(snapshot(fx.repo), before);

  // A path that exists but is not a registered linked worktree must not be deleted.
  const foreign = join(fx.root, 'foreign-dir');
  mkdirSync(foreign);
  writeFileSync(join(foreign, 'keep.txt'), 'keep me\n');
  fx.db.prepare("INSERT INTO worktrees (id, repository_id, path, branch, state) VALUES ('wt_foreign','r1',?,'feature/foreign','active')").run(foreign);
  await assert.rejects(
    releaseWorktree(fx.db, 'wt_foreign', { force: true }),
    (error) => error instanceof WorktreeError && error.code === 'worktree/not-registered',
  );
  assert.equal(readFileSync(join(foreign, 'keep.txt'), 'utf8'), 'keep me\n');
  assert.equal(getWorktree(fx.db, 'wt_foreign').state, 'active');
  assert.deepEqual(snapshot(fx.repo), before);
});

test('release: a row whose worktree directory is already gone is cleaned up and soft-released', async (t) => {
  const fx = makeFixture(t);
  const row = await createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch: 'feature/gone', worktreeRoot: fx.worktreeRoot });
  rmSync(row.path, { recursive: true, force: true });

  const released = await releaseWorktree(fx.db, row.id);
  assert.equal(released.state, 'released');
  assert.ok(released.released_at);
  assert.equal(branchExists(fx.repo, 'feature/gone'), true);
  assert.ok(!git(fx.repo, ['worktree', 'list', '--porcelain']).includes(row.path), 'stale git worktree metadata is removed');
});

test('create: a failed `git worktree add` rolls back the branch and only the directories it created', async (t) => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    t.skip('chmod-based fault injection does not restrict root');
    return;
  }
  const fx = makeFixture(t);
  const before = snapshot(fx.repo);
  const gitWorktreesDir = join(fx.repo, '.git', 'worktrees');
  mkdirSync(gitWorktreesDir, { recursive: true });
  const targetRoot = join(fx.root, 'attempt-root');
  let chmodded = false;
  t.after(() => { if (chmodded) { try { chmodSync(gitWorktreesDir, 0o755); } catch { /* best effort */ } } });

  chmodSync(gitWorktreesDir, 0o555);
  chmodded = true;
  try {
    await assert.rejects(
      createIsolatedWorktree(fx.db, { repositoryId: 'r1', branch: 'feature/fail', worktreeRoot: targetRoot }),
      (error) => error instanceof WorktreeError && error.code === 'worktree/git-add-failed',
    );
  } finally {
    chmodSync(gitWorktreesDir, 0o755);
    chmodded = false;
  }

  assert.equal(branchExists(fx.repo, 'feature/fail'), false, 'the branch created by the failed add is deleted');
  assert.equal(existsSync(targetRoot), false, 'parent directories created by this call are removed');
  assert.equal(rowCount(fx.db), 0, 'no worktrees row is recorded');
  assert.deepEqual(snapshot(fx.repo), before);
  assert.ok(git(fx.repo, ['worktree', 'list', '--porcelain']).includes(fx.repo));
  assert.ok(!git(fx.repo, ['worktree', 'list', '--porcelain']).includes(join(targetRoot, 'r1')));
});
