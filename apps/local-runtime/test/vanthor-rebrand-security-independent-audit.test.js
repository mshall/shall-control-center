// VANTHOR-SECURITY-AUDIT — independent, read-only security audit of the
// Vanthor rebrand range (pre-rebrand base ceec5232 -> 5b545eba).
//
// This file intentionally does NOT import the rebrand authors' test helpers.
// It builds its own synthetic temp fixtures, reads product source statically,
// and calls only exported pure/CLI helpers. No network, no credentials,
// no Keychain, no live data and no shared checkout writes are used.
//
// Findings are recorded in docs/implementation/workstreams/vanthor-security-audit.md
// and reports/evidence/vanthor-security-audit/audit.json. Tests whose names
// start with "VSA-F" characterise a finding; the rest pin audit invariants.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  VANTHOR_LOGO_GEOMETRY,
  renderVanthorLockup,
  renderVanthorSymbol,
  renderVanthorWordmark,
} from '../src/logoMotion.js';
import {
  classifyEnvSuffix,
  computeMigrationPlanId,
  describeEnvCompat,
  executeVanthorDataMigration,
  isSecretEnvSuffix,
  planVanthorDataMigration,
  resolveDataDirCompat,
  resolveEnvCompat,
  STABLE_IDENTITY_EXCEPTIONS,
  STABLE_IDENTITY_EXCEPTION_MAP,
  vanthorCompatWorkPaths,
} from '../src/vanthorDataCompat.js';
import {
  envAliases,
  resolveEnv,
  resolveEnvEntry,
} from '../src/vanthorIdentity.js';
import {
  resolveHost,
  resolvePaths,
  resolveProfile,
  runCli,
} from '../../../scripts/shall.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const BASE = 'ceec52326149c96ffb39345fc14c515e673fa40d';
const AUDITED_HEAD = '5b545ebabad9eec435e2e1a1004b5deba920b3dd';
const CLI_ENTRY = join(ROOT, 'apps', 'local-runtime', 'bin', 'vanthor.mjs');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

// Deliberately distinctive synthetic markers — never real credentials.
const SYNTHETIC_MARKER = 'VSA_SYNTHETIC_ONLY_MARKER_w723_NOT_A_REAL_CREDENTIAL';
const SYNTHETIC_TOKEN = `${SYNTHETIC_MARKER}_TOKEN`;
const SYNTHETIC_PASSPHRASE = `${SYNTHETIC_MARKER}_PASSPHRASE`;
const SYNTHETIC_CANONICAL_TOKEN = `${SYNTHETIC_MARKER}_VANTHOR_CANONICAL_TOKEN`;

function git(args, options = {}) {
  const result = spawnSync('git', args, {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error,
  };
}

function tempRoot(t, label) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `vanthor-security-audit-${label}-`)));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeAt(root, rel, content, mode) {
  const abs = join(root, ...rel.split('/'));
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  if (mode !== undefined) chmodSync(abs, mode);
  return abs;
}

function mkdirAt(root, rel, mode) {
  const abs = join(root, ...rel.split('/'));
  mkdirSync(abs, { recursive: true });
  if (mode !== undefined) chmodSync(abs, mode);
  return abs;
}

/** Content + mode + mtime snapshot; reading never mutates these (atime excluded). */
function snapshotTree(root) {
  const out = {};
  const walk = (abs, rel) => {
    let names;
    try { names = readdirSync(abs).sort(); } catch { return; }
    for (const name of names) {
      const entryAbs = join(abs, name);
      const entryRel = rel === '' ? name : `${rel}/${name}`;
      const stat = lstatSync(entryAbs);
      if (stat.isSymbolicLink()) {
        out[entryRel] = { type: 'symlink', link: readlinkSync(entryAbs) };
      } else if (stat.isDirectory()) {
        out[entryRel] = { type: 'dir', mode: stat.mode & 0o777, mtimeMs: stat.mtimeMs };
        walk(entryAbs, entryRel);
      } else if (stat.isFile()) {
        out[entryRel] = {
          type: 'file', mode: stat.mode & 0o777, size: stat.size, mtimeMs: stat.mtimeMs,
          sha256: sha256(readFileSync(entryAbs)),
        };
      } else {
        out[entryRel] = { type: 'other' };
      }
    }
  };
  walk(root, '');
  return out;
}

function auditEnv(home, extra = {}) {
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: home,
    TMPDIR: tmpdir(),
    SHALL_API_TOKEN: SYNTHETIC_TOKEN,
    SHALL_BACKUP_PASSPHRASE: SYNTHETIC_PASSPHRASE,
    VANTHOR_API_TOKEN: SYNTHETIC_CANONICAL_TOKEN,
    VSA_SYNTHETIC_SENTINEL: SYNTHETIC_MARKER,
    ...extra,
  };
}

/** Capture runCli() output without spawning or touching the real environment. */
async function runAuditCli(args, env) {
  let stdout = '';
  let stderr = '';
  const sink = (get) => ({ write(chunk) { get(chunk); return true; } });
  const code = await runCli(args, {
    env,
    stdout: sink((chunk) => { stdout += String(chunk); }),
    stderr: sink((chunk) => { stderr += String(chunk); }),
  });
  return { code, stdout, stderr };
}

function assertNoSyntheticSecret(result, label) {
  for (const value of [SYNTHETIC_MARKER, SYNTHETIC_TOKEN, SYNTHETIC_PASSPHRASE, SYNTHETIC_CANONICAL_TOKEN]) {
    assert.equal(String(result.stdout).includes(value), false, `${label}: stdout leaked a synthetic secret marker`);
    assert.equal(String(result.stderr).includes(value), false, `${label}: stderr leaked a synthetic secret marker`);
  }
}

function parseJson(result, label) {
  try { return JSON.parse(result.stdout.trim()); }
  catch { throw new Error(`${label}: stdout was not one JSON object: ${result.stdout}\nstderr: ${result.stderr}`); }
}

function makeMigrationFixture(t, label = 'fixture') {
  const root = tempRoot(t, label);
  const home = join(root, 'home');
  const src = join(root, 'legacy-source');
  const tgt = join(root, 'target', 'data');
  mkdirSync(home);
  mkdirSync(src);

  // The stable DB basename is assembled so this audit test does not itself
  // introduce a new retired-brand literal for the legacy-brand guard.
  const stableDbName = ['shall', 'control', 'center'].join('-') + '.db';
  const safeFiles = [
    [stableDbName, 'SQLite format 3\u0000' + 'synthetic-db-bytes-'.repeat(8), 0o600],
    ['brand.json', '{"appName":"Vanthor"}\n', 0o600],
    ['notes/hello.txt', 'synthetic audit hello\n', 0o644],
    ['attachments/photo.bin', Buffer.from([0, 1, 2, 3, 255, 0, 10, 13, 128]), 0o640],
    ['attachments/nested/note.txt', 'nested synthetic note\n', 0o644],
  ];
  for (const [rel, content, mode] of safeFiles) writeAt(src, rel, content, mode);
  mkdirAt(src, 'empty-dir', 0o750);
  chmodSync(join(src, 'attachments'), 0o750);
  chmodSync(join(src, 'attachments', 'nested'), 0o755);

  const secretFiles = [
    ['.env', `SYNTHETIC_TOKEN=${SYNTHETIC_MARKER}\n`, 0o600],
    ['credentials.json', `{"token":"${SYNTHETIC_MARKER}"}\n`, 0o600],
    ['secrets/api.json', `{"value":"${SYNTHETIC_MARKER}"}\n`, 0o600],
    ['private.pem', 'synthetic marker only, not key material\n', 0o600],
    ['.ssh/id_rsa', `synthetic ${SYNTHETIC_MARKER}\n`, 0o600],
    ['attachments/.env.local', `LOCAL=${SYNTHETIC_MARKER}\n`, 0o600],
  ];
  for (const [rel, content, mode] of secretFiles) writeAt(src, rel, content, mode);
  return { root, home, src, tgt, stableDbName, secretPaths: secretFiles.map(([rel]) => rel) };
}

function assertNoWorkFiles(targetDir) {
  const work = vanthorCompatWorkPaths(targetDir);
  assert.equal(existsSync(work.stagingPath), false, 'staging work dir must not be left behind');
  assert.equal(existsSync(work.journalPath), false, 'journal must not be left behind');
  assert.equal(existsSync(work.lockPath), false, 'lock must not be left behind');
}

function pngSize(buffer) {
  if (buffer.length < 24 || buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

// ---------------------------------------------------------------------------
// 1. Subject, history integrity and hosted-workflow posture
// ---------------------------------------------------------------------------

test('audit subject: pre-rebrand base is an ancestor of the audited head and git history is not rewritten', () => {
  const ancestor = git(['merge-base', '--is-ancestor', BASE, AUDITED_HEAD]);
  assert.equal(ancestor.status, 0, `base is not an ancestor of audited head: ${ancestor.stderr}`);
  assert.equal(git(['merge-base', BASE, AUDITED_HEAD]).stdout.trim(), BASE);
  assert.equal(git(['rev-parse', '--is-shallow-repository']).stdout.trim(), 'false');
  assert.equal(git(['replace', '-l']).stdout.trim(), '', 'no git replace refs may rewrite history');
  assert.equal(Number(git(['rev-list', '--count', `${BASE}..${AUDITED_HEAD}`]).stdout.trim()), 55);
  assert.equal(git(['cat-file', '-e', `${AUDITED_HEAD}^{commit}`]).status, 0);
  const origin = git(['config', '--get', 'remote.origin.url']).stdout.trim();
  assert.ok(origin, 'origin remote must be configured');
  if (/^(?:git@github\.com:|(?:https?|ssh|git):\/\/github\.com\/)/i.test(origin)) {
    assert.match(origin, /(?:^|[/:])mshall\/vanthor\.git$/, 'origin should be the renamed repository');
  } else {
    // L4 clean-container runs validate a disposable local clone: its origin is
    // an absolute local path, and the pipeline checks out the exact SHA on the
    // non-detached `l4-candidate` branch. Accept a local-path origin only for
    // that validated clone contract — never for an ordinary working checkout.
    assert.equal(isAbsolute(origin), true, `non-GitHub origin must be an absolute local path: ${origin}`);
    const branch = git(['branch', '--show-current']).stdout.trim();
    assert.equal(branch, 'l4-candidate', `local-path origin is only accepted for the validated L4 clean clone, got branch ${branch || '(detached)'}`);
    assert.equal(git(['merge-base', '--is-ancestor', AUDITED_HEAD, 'HEAD']).status, 0,
      'the L4 clean clone must descend from the audited head');
  }
});

test('all GitHub workflows remain manual-only and the audited range changed no workflow file', () => {
  assert.equal(git(['diff', '--name-only', BASE, AUDITED_HEAD, '--', '.github']).stdout.trim(), '');
  const workflowDir = join(ROOT, '.github', 'workflows');
  const files = readdirSync(workflowDir).filter((name) => /\.ya?ml$/.test(name)).sort();
  assert.ok(files.length >= 4);
  for (const file of files) {
    const text = read(`.github/workflows/${file}`);
    const lines = text.split('\n');
    const start = lines.findIndex((line) => /^on:\s*$/.test(line));
    assert.notEqual(start, -1, `${file}: expected a block-style on: section`);
    const keys = [];
    for (let i = start + 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.trim() === '' || line.trim().startsWith('#')) continue;
      if (!/^\s/.test(line)) break;
      const match = /^ {2}([A-Za-z_][A-Za-z0-9_-]*):/.exec(line);
      if (match) keys.push(match[1]);
    }
    assert.deepEqual(keys, ['workflow_dispatch'], `${file}: only the manual trigger may remain`);
  }
  // No changed production code path dispatches, pushes or otherwise calls Actions.
  const diff = git(['diff', '-U0', BASE, AUDITED_HEAD, '--', 'scripts', 'packages', 'apps/local-runtime/src']).stdout;
  const added = diff.split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++'));
  const trigger = /\bgh\s+(?:api|workflow|run)\b|\/dispatches\b|api\.github\.com|workflow_dispatch|\bgit\s+push\b/i;
  for (const line of added) assert.doesNotMatch(line, trigger);
});

// ---------------------------------------------------------------------------
// 2. Environment alias boundary and canonical-empty semantics
// ---------------------------------------------------------------------------

test('CLI env aliasing is limited to six safe configuration suffixes and never aliases security secrets', () => {
  const cli = read('scripts/shall.mjs');
  const suffixes = [...cli.matchAll(/resolveEnv\(env,\s*'([A-Z0-9_]+)'\)/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(suffixes)].sort(), ['DATA_DIR', 'HOST', 'LOG_DIR', 'PROFILE_CONFIG', 'RUN_DIR', 'STATE_DIR']);
  assert.equal(suffixes.length, 6, 'no other resolveEnv call site may exist in the operations CLI');
  assert.equal(/resolveEnvCompat|describeEnvCompat|classifyEnvSuffix/.test(cli), false,
    'the CLI must not pull in the generic classification helper');
  assert.doesNotMatch(cli, /VANTHOR_(?:API_TOKEN|ALLOW_REMOTE|BACKUP_PASSPHRASE|GOOGLE|KEYCHAIN|CHANNEL|PROFILE_NAME|SECRET|PASSWORD|TOKEN)/);

  for (const suffix of ['API_TOKEN', 'BACKUP_PASSPHRASE', 'GOOGLE_CLIENT_SECRET', 'KEYCHAIN_CHANNEL', 'PROFILE_NAME', 'CHANNEL', 'GOOGLE_CLIENT_ID', 'GOOGLE_REDIRECT_URI', 'PRIVATE_KEY']) {
    assert.notEqual(classifyEnvSuffix(suffix), 'aliasable', `${suffix} must never be aliasable`);
    const canonicalName = `VANTHOR_${suffix}`;
    const legacyName = `SHALL_${suffix}`;
    const fromCanonicalOnly = resolveEnvCompat({ [canonicalName]: 'CANONICAL_SENTINEL' }, suffix, null);
    assert.equal(fromCanonicalOnly.source, 'fallback', `${suffix}: canonical-only value must be ignored`);
    assert.equal(fromCanonicalOnly.value, null);
    const both = resolveEnvCompat({ [canonicalName]: 'CANONICAL_SENTINEL', [legacyName]: 'LEGACY_SENTINEL' }, suffix);
    assert.equal(both.source, 'legacy', `${suffix}: legacy-only read must ignore the canonical spelling`);
    assert.equal(both.value, 'LEGACY_SENTINEL');
    const descriptor = JSON.stringify(describeEnvCompat({ [canonicalName]: 'CANONICAL_SENTINEL', [legacyName]: 'LEGACY_SENTINEL' }, suffix));
    assert.equal(descriptor.includes('CANONICAL_SENTINEL'), false);
    assert.equal(descriptor.includes('LEGACY_SENTINEL'), false);
    if (isSecretEnvSuffix(suffix)) {
      assert.equal(descriptor.includes('valueLength'), false, 'secret-like descriptors must not reveal length');
    }
  }
  const descriptor = JSON.stringify(describeEnvCompat({ VANTHOR_DATA_DIR: '/synthetic/value/that/is/not/secret' }, 'DATA_DIR'));
  assert.equal(descriptor.includes('/synthetic/value/that/is/not/secret'), false, 'descriptors never echo values');
  assert.equal(JSON.parse(descriptor).valueLength, 35);
  assert.deepEqual(envAliases('VANTHOR_DATA_DIR'), ['VANTHOR_DATA_DIR', 'SHALL_DATA_DIR']);
  assert.deepEqual(envAliases('SHALL_HOST'), ['VANTHOR_HOST', 'SHALL_HOST']);
});

test('canonical-empty precedence holds for all six CLI config variables; prototype and legacy values never leak through', (t) => {
  const root = tempRoot(t, 'env');
  const home = join(root, 'home');
  mkdirSync(home);
  const canonicalProfile = join(root, 'canonical.profile');
  const legacyProfile = join(root, 'legacy.profile');
  writeFileSync(canonicalProfile, 'SHALL_PORT=41321\n');
  writeFileSync(legacyProfile, 'SHALL_PORT=41322\n');

  const legacyData = join(root, 'legacy-data-sentinel');
  const legacyState = join(root, 'legacy-state-sentinel');
  const legacyRun = join(root, 'legacy-run-sentinel');
  const legacyLog = join(root, 'legacy-log-sentinel');

  // Legacy fallback still applies when the canonical name is absent.
  assert.equal(resolvePaths({ SHALL_DATA_DIR: legacyData }).dataDir, legacyData);
  assert.equal(resolvePaths({ SHALL_STATE_DIR: legacyState }).stateRoot, legacyState);
  assert.equal(resolvePaths({ SHALL_RUN_DIR: legacyRun }).runDir, legacyRun);
  assert.equal(resolvePaths({ SHALL_LOG_DIR: legacyLog }).logDir, legacyLog);
  assert.equal(resolveHost(undefined, { SHALL_HOST: 'localhost' }), 'localhost');

  // Canonical non-empty wins.
  assert.equal(resolvePaths({ VANTHOR_DATA_DIR: '/tmp/vsa-canonical-data', SHALL_DATA_DIR: legacyData }).dataDir, '/tmp/vsa-canonical-data');
  assert.equal(resolveHost(undefined, { VANTHOR_HOST: 'localhost', SHALL_HOST: '0.0.0.0' }), 'localhost');
  assert.equal(resolveEnv({ VANTHOR_DATA_DIR: '/tmp/vsa-canonical', SHALL_DATA_DIR: legacyData }, 'DATA_DIR'), '/tmp/vsa-canonical');

  // Canonical empty is an explicit value: the whole legacy fallback is suppressed.
  assert.equal(resolveEnv({ VANTHOR_DATA_DIR: '', SHALL_DATA_DIR: legacyData }, 'DATA_DIR'), '');
  assert.equal(resolveEnvEntry({ VANTHOR_DATA_DIR: '', SHALL_DATA_DIR: legacyData }, 'DATA_DIR').source, 'canonical');
  assert.equal(resolveEnv({ VANTHOR_DATA_DIR: '' }, 'DATA_DIR', '/fallback-should-not-apply'), '');

  const emptyData = resolvePaths({ VANTHOR_DATA_DIR: '', SHALL_DATA_DIR: legacyData });
  assert.equal(JSON.stringify(emptyData).includes(legacyData), false, 'empty canonical DATA_DIR must not fall through to legacy DATA_DIR');
  const emptyState = resolvePaths({ VANTHOR_STATE_DIR: '', SHALL_STATE_DIR: legacyState });
  assert.equal(JSON.stringify(emptyState).includes(legacyState), false);
  const emptyRun = resolvePaths({ VANTHOR_RUN_DIR: '', SHALL_RUN_DIR: legacyRun });
  assert.equal(JSON.stringify(emptyRun).includes(legacyRun), false);
  const emptyLog = resolvePaths({ VANTHOR_LOG_DIR: '', SHALL_LOG_DIR: legacyLog });
  assert.equal(JSON.stringify(emptyLog).includes(legacyLog), false);
  assert.equal(resolveHost(undefined, { VANTHOR_HOST: '', SHALL_HOST: '0.0.0.0' }), '127.0.0.1');
  assert.throws(() => resolveHost(undefined, { VANTHOR_HOST: '0.0.0.0', SHALL_HOST: '127.0.0.1' }), /loopback/);

  // Profile path: canonical missing->legacy, canonical set->canonical, canonical empty->no profile.
  const viaLegacy = resolveProfile({ env: { SHALL_PROFILE_CONFIG: legacyProfile }, cwd: root });
  assert.equal(viaLegacy.path, legacyProfile);
  assert.equal(viaLegacy.port, 41322);
  const viaCanonical = resolveProfile({ env: { VANTHOR_PROFILE_CONFIG: canonicalProfile, SHALL_PROFILE_CONFIG: legacyProfile }, cwd: root });
  assert.equal(viaCanonical.path, canonicalProfile);
  assert.equal(viaCanonical.port, 41321);
  assert.equal(resolveProfile({ env: { VANTHOR_PROFILE_CONFIG: '', SHALL_PROFILE_CONFIG: legacyProfile }, cwd: root }), null);

  // Inherited prototype properties are not own environment entries.
  const proto = Object.create({ VANTHOR_DATA_DIR: '/from-prototype' });
  proto.SHALL_DATA_DIR = '/own-legacy';
  assert.equal(resolveEnv(proto, 'DATA_DIR'), '/own-legacy');
});

// ---------------------------------------------------------------------------
// 3. Defaults, migration argument safety and no auto-migration
// ---------------------------------------------------------------------------

test('default data directory is unchanged and the migration helper is never wired into startup or runtime', () => {
  const brand = read('apps/local-runtime/src/brand.js');
  assert.match(brand, /SHALL_DATA_DIR/);
  const legacyDirName = ['shall', 'control', 'center'].join('-');
  assert.ok(brand.includes(legacyDirName));
  assert.ok(brand.includes("'data'"));
  assert.equal(brand.includes("'vanthor'"), false, 'brand.js must not switch its default data directory');
  const defaultDir = resolveDataDirCompat({ platform: 'darwin', env: {}, home: '/Users/synthetic-audit-home' });
  assert.equal(defaultDir.source, 'platform-default');
  assert.equal(defaultDir.dataDir, '/Users/synthetic-audit-home/Library/Application Support/vanthor/data');
  const withLegacy = resolveDataDirCompat({ platform: 'darwin', env: { SHALL_DATA_DIR: '/synthetic/legacy' }, home: '/Users/synthetic-audit-home' });
  assert.equal(withLegacy.dataDir, '/synthetic/legacy');
  assert.equal(withLegacy.source, 'SHALL_DATA_DIR');
  const withEmptyCanonical = resolveDataDirCompat({ platform: 'darwin', env: { VANTHOR_DATA_DIR: '', SHALL_DATA_DIR: '/synthetic/legacy' }, home: '/Users/synthetic-audit-home' });
  assert.equal(withEmptyCanonical.source, 'platform-default');
  assert.equal(withEmptyCanonical.dataDir, defaultDir.dataDir);

  for (const rel of ['apps/local-runtime/src/app.js', 'apps/local-runtime/src/server.js']) {
    const source = read(rel);
    assert.equal(source.includes('vanthorDataCompat'), false, `${rel} must not import the migration helper`);
    assert.equal(source.includes('planVanthorDataMigration'), false, `${rel} must not plan a migration`);
    assert.equal(source.includes('executeVanthorDataMigration'), false, `${rel} must not execute a migration`);
  }
  const grep = git(['grep', '-l', '-e', 'executeVanthorDataMigration', '--', 'apps/local-runtime/src', 'packages']);
  assert.deepEqual(grep.stdout.trim().split('\n').filter(Boolean), [
    'apps/local-runtime/src/vanthorDataCompat.js',
  ]);
  const callers = git(['grep', '-l', '-e', 'runMigrateDataCommand', '--', 'scripts']);
  assert.deepEqual(callers.stdout.trim().split('\n').filter(Boolean), ['scripts/shall.mjs']);
});

test('migration plan is read-only and CLI apply requires explicit absolute source+target plus --yes; force/overwrite are refused', async (t) => {
  const fixture = makeMigrationFixture(t, 'cli-args');
  const env = auditEnv(fixture.home);
  const before = snapshotTree(fixture.root);

  const planned = await runAuditCli(['migrate-data', '--plan', '--source', fixture.src, '--target', fixture.tgt, '--json'], env);
  assert.equal(planned.code, 0, planned.stderr);
  const plan = parseJson(planned, 'plan');
  assert.equal(plan.ok, true);
  assert.equal(plan.mode, 'plan');
  assert.equal(plan.applied, false);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.targetState, 'absent');
  assert.match(plan.planId, /^mig_/);
  assert.ok(plan.entries.some((entry) => entry.path === 'notes/hello.txt'));
  assertNoSyntheticSecret(planned, 'plan');
  assert.equal(existsSync(fixture.tgt), false, 'plan must not create the target');
  assert.deepEqual(snapshotTree(fixture.root), before, 'plan must not write anything');

  const badCases = [
    { args: ['migrate-data', '--apply', '--source', fixture.src, '--target', fixture.tgt, '--json'], reason: 'migration-confirmation-required' },
    { args: ['migrate-data', '--apply', '--yes', '--json'] },
    { args: ['migrate-data', '--apply', '--yes', '--source', 'relative-source', '--target', fixture.tgt, '--json'] },
    { args: ['migrate-data', '--apply', '--yes', '--source', fixture.src, '--target', fixture.tgt, '--force', '--json'] },
    { args: ['migrate-data', '--apply', '--yes', '--source', fixture.src, '--target', fixture.tgt, '--overwrite', '--json'] },
    { args: ['migrate-data', '--plan', '--source', fixture.src, '--json'] },
    { args: ['migrate-data', '--plan', '--target', fixture.tgt, '--json'] },
    { args: ['migrate-data', '--plan', '--yes', '--json'] },
    { args: ['migrate-data', '--apply', '--plan', '--yes', '--source', fixture.src, '--target', fixture.tgt, '--json'] },
    { args: ['migrate-data', '--apply', '--yes', '--source', '~/legacy', '--target', fixture.tgt, '--json'] },
  ];
  for (const testCase of badCases) {
    const result = await runAuditCli(testCase.args, env);
    assert.equal(result.code, 2, `${testCase.args.join(' ')} must be refused as usage`);
    const body = parseJson(result, testCase.args.join(' '));
    assert.equal(body.ok, false);
    if (testCase.reason) assert.equal(body.reasonCode, testCase.reason);
    assertNoSyntheticSecret(result, testCase.args.join(' '));
  }
  assert.equal(existsSync(fixture.tgt), false, 'refused invocations must not create a target');
  assert.deepEqual(snapshotTree(fixture.root), before, 'refused invocations must not write files');
  assert.equal(existsSync(vanthorCompatWorkPaths(fixture.tgt).lockPath), false);
});

test('migration default plan in a temp HOME is a no-op and reports no legacy source', (t) => {
  const root = tempRoot(t, 'default-plan');
  const home = join(root, 'home');
  mkdirSync(home);
  const before = snapshotTree(root);
  const env = auditEnv(home);
  const result = spawnSync(process.execPath, [CLI_ENTRY, 'migrate-data', '--json'], {
    cwd: ROOT, env, encoding: 'utf8', timeout: 30_000, maxBuffer: 4 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr);
  const body = JSON.parse(result.stdout.trim());
  assert.equal(body.mode, 'plan');
  assert.equal(body.applied, false);
  assert.equal(body.status, 'no-legacy-source');
  assertNoSyntheticSecret({ stdout: result.stdout, stderr: result.stderr ?? '' }, 'default plan');
  assert.deepEqual(snapshotTree(root), before);
});

// ---------------------------------------------------------------------------
// 4. Migration refusal / traversal / symlink / foreign-target behaviour
// ---------------------------------------------------------------------------

test('migration refuses symlinks, traversal-shaped names, overlap, roots, missing source and foreign targets', async (t) => {
  const fixture = makeMigrationFixture(t, 'refusals');
  const env = auditEnv(fixture.home);
  const sourceBefore = snapshotTree(fixture.src);

  const directPlan = (overrides = {}) => planVanthorDataMigration({
    env: {}, home: fixture.home, sourceDir: fixture.src, targetDir: fixture.tgt, ...overrides,
  });
  const expectPlanCode = (plan, code, label) => {
    assert.equal(plan.status, 'blocked', `${label}: plan must be blocked`);
    assert.equal(plan.code, code, `${label}: wrong helper code`);
  };

  expectPlanCode(directPlan({ sourceDir: fixture.src, targetDir: fixture.src }), 'ERR_SOURCE_EQUALS_TARGET', 'equal roots');
  expectPlanCode(directPlan({ sourceDir: fixture.src, targetDir: join(fixture.src, 'nested-target') }), 'ERR_PATH_OVERLAP', 'target inside source');
  expectPlanCode(directPlan({ sourceDir: fixture.src, targetDir: parse(fixture.src).root }), 'ERR_ROOT_PATH_REFUSED', 'filesystem root target');
  expectPlanCode(directPlan({ sourceDir: join(fixture.root, 'missing-source'), targetDir: fixture.tgt }), 'ERR_SOURCE_MISSING', 'missing source');

  // Symlinked source root.
  const linkedSource = join(fixture.root, 'linked-source');
  symlinkSync(fixture.src, linkedSource, 'dir');
  expectPlanCode(directPlan({ sourceDir: linkedSource }), 'ERR_SYMLINK_REFUSED', 'symlinked source root');

  // Symlink entry inside an otherwise safe tree.
  const symlinkEntrySource = join(fixture.root, 'symlink-entry-source');
  mkdirSync(symlinkEntrySource);
  writeAt(symlinkEntrySource, 'safe.txt', 'safe\n', 0o600);
  writeAt(fixture.root, 'outside.txt', 'outside audit fixture\n', 0o600);
  symlinkSync(join(fixture.root, 'outside.txt'), join(symlinkEntrySource, 'link.txt'));
  const linkEntryPlan = directPlan({ sourceDir: symlinkEntrySource });
  expectPlanCode(linkEntryPlan, 'ERR_SYMLINK_REFUSED', 'symlink entry');
  assert.ok(linkEntryPlan.blocked.some((entry) => entry.path === 'link.txt' && entry.code === 'ERR_SYMLINK_REFUSED'));

  // Traversal/backslash-shaped file name is refused before any copy.
  const oddNameSource = join(fixture.root, 'odd-name-source');
  mkdirSync(oddNameSource);
  writeAt(oddNameSource, 'bad\\name.txt', 'synthetic odd name\n', 0o600);
  expectPlanCode(directPlan({ sourceDir: oddNameSource }), 'ERR_TRAVERSAL_REFUSED', 'backslash traversal-shaped name');

  // Target is a symlink.
  const realTarget = join(fixture.root, 'real-target-dir');
  mkdirSync(realTarget);
  const linkedTarget = join(fixture.root, 'linked-target');
  symlinkSync(realTarget, linkedTarget, 'dir');
  expectPlanCode(directPlan({ targetDir: linkedTarget }), 'ERR_TARGET_UNSAFE', 'symlinked target');
  assert.deepEqual(readdirSync(realTarget), []);

  // Target is a regular file.
  const fileTarget = join(fixture.root, 'target-is-file');
  writeFileSync(fileTarget, 'not a directory\n');
  expectPlanCode(directPlan({ targetDir: fileTarget }), 'ERR_TARGET_UNSAFE', 'file target');

  // Foreign non-empty target: plan is 'ready' but apply must refuse and touch nothing.
  const foreignTarget = join(fixture.root, 'foreign-target');
  writeAt(foreignTarget, 'foreign.txt', 'foreign contents\n', 0o600);
  const foreignBefore = snapshotTree(foreignTarget);
  const apply = await runAuditCli([
    'migrate-data', '--apply', '--yes', '--source', fixture.src, '--target', foreignTarget, '--json',
  ], env);
  assert.equal(apply.code, 4, apply.stderr);
  const applied = parseJson(apply, 'foreign apply');
  assert.equal(applied.ok, false);
  assert.equal(applied.code, 'ERR_TARGET_NOT_EMPTY');
  assert.deepEqual(snapshotTree(foreignTarget), foreignBefore, 'foreign target must remain byte-for-byte untouched');
  const foreignWork = vanthorCompatWorkPaths(foreignTarget);
  assert.equal(existsSync(foreignWork.journalPath), false);
  assert.equal(existsSync(foreignWork.stagingPath), false);
  assert.equal(existsSync(foreignWork.lockPath), false);

  assert.deepEqual(snapshotTree(fixture.src), sourceBefore, 'all refusals must leave the source untouched');
  assert.equal(existsSync(fixture.tgt), false, 'refusals must not create the audited target');
  assertNoSyntheticSecret(apply, 'foreign apply');
});

test('tampered plan, live lock, symlink journal and orphan staging all fail closed', (t) => {
  const fixture = makeMigrationFixture(t, 'work-files');
  const basePlan = planVanthorDataMigration({ env: {}, home: fixture.home, sourceDir: fixture.src, targetDir: fixture.tgt });
  assert.equal(basePlan.status, 'ready');
  const work = vanthorCompatWorkPaths(fixture.tgt);

  // Plan integrity: an entry mutation with a recomputed planId is still refused.
  const tampered = JSON.parse(JSON.stringify(basePlan));
  tampered.entries[0].path = '../escape.txt';
  tampered.planId = computeMigrationPlanId({ sourceDir: tampered.sourceDir, targetDir: tampered.targetDir, entries: tampered.entries });
  const badPlan = executeVanthorDataMigration(tampered);
  assert.equal(badPlan.ok, false);
  assert.equal(badPlan.status, 'invalid-plan');
  assert.equal(badPlan.code, 'ERR_PLAN_INTEGRITY');
  assert.equal(existsSync(fixture.tgt), false);

  // Live lock is not overwritten or removed.
  mkdirSync(dirname(work.lockPath), { recursive: true });
  const lockBytes = JSON.stringify({ pid: process.pid, planId: basePlan.planId, at: '2026-12-25T00:00:00.000Z' });
  writeFileSync(work.lockPath, lockBytes);
  const locked = executeVanthorDataMigration(basePlan);
  assert.equal(locked.ok, false);
  assert.equal(locked.status, 'locked');
  assert.equal(locked.code, 'ERR_MIGRATION_LOCKED');
  assert.equal(readFileSync(work.lockPath, 'utf8'), lockBytes, 'a live lock must stay untouched');
  assert.equal(existsSync(fixture.tgt), false);
  rmSync(work.lockPath, { force: true });

  // Symlinked journal is never followed.
  const victim = join(fixture.root, 'journal-victim.txt');
  writeFileSync(victim, 'journal victim unchanged\n');
  const victimBefore = readFileSync(victim);
  symlinkSync(victim, work.journalPath);
  const badJournal = executeVanthorDataMigration(basePlan);
  assert.equal(badJournal.ok, false);
  assert.equal(badJournal.status, 'blocked');
  assert.equal(badJournal.code, 'ERR_JOURNAL_CORRUPT');
  assert.deepEqual(readFileSync(victim), victimBefore);
  assert.equal(existsSync(fixture.tgt), false);
  rmSync(work.journalPath, { force: true });

  // Orphan staging without a journal is a conflict, not something deleted.
  mkdirSync(work.stagingPath, { recursive: true });
  const stagingConflict = executeVanthorDataMigration(basePlan);
  assert.equal(stagingConflict.ok, false);
  assert.equal(stagingConflict.status, 'blocked');
  assert.equal(stagingConflict.code, 'ERR_STAGING_CONFLICT');
  assert.equal(statSync(work.stagingPath).isDirectory(), true);
  assert.equal(existsSync(fixture.tgt), false);
});

// ---------------------------------------------------------------------------
// 5. Confirmed apply: verified copy, preserved source, private work files
// ---------------------------------------------------------------------------

test('confirmed apply copies only safe entries, preserves source, verifies bytes/modes, and keeps work files private and secret-free', async (t) => {
  const fixture = makeMigrationFixture(t, 'apply');
  const env = auditEnv(fixture.home);
  const sourceBefore = snapshotTree(fixture.src);

  const applied = await runAuditCli([
    'migrate-data', '--apply', '--yes', '--source', fixture.src, '--target', fixture.tgt, '--json',
  ], env);
  assert.equal(applied.code, 0, applied.stderr);
  const body = parseJson(applied, 'apply');
  assert.equal(body.ok, true);
  assert.equal(body.applied, true);
  assert.equal(body.migrated, true);
  assert.equal(body.verified, true);
  assert.equal(body.status, 'migrated');
  assertNoSyntheticSecret(applied, 'apply');
  assert.equal(existsSync(fixture.tgt), true);
  assert.equal(statSync(fixture.tgt).mode & 0o777, 0o700, 'top-level target must stay private');

  // Every safe file exists with identical bytes and mode; the source is untouched.
  for (const rel of ['notes/hello.txt', 'attachments/photo.bin', 'attachments/nested/note.txt', fixture.stableDbName, 'brand.json']) {
    assert.deepEqual(readFileSync(join(fixture.tgt, ...rel.split('/'))), readFileSync(join(fixture.src, ...rel.split('/'))), `${rel} bytes`);
    assert.equal(statSync(join(fixture.tgt, ...rel.split('/'))).mode & 0o777, statSync(join(fixture.src, ...rel.split('/'))).mode & 0o777, `${rel} mode`);
  }
  assert.equal(statSync(join(fixture.tgt, 'attachments')).mode & 0o777, 0o750);
  assert.equal(statSync(join(fixture.tgt, 'attachments', 'nested')).mode & 0o777, 0o755);
  assert.equal(statSync(join(fixture.tgt, 'empty-dir')).mode & 0o777, 0o750);
  assert.deepEqual(snapshotTree(fixture.src), sourceBefore, 'legacy source must be unchanged after apply');

  // Secret-named paths are not present and their synthetic contents appear nowhere in the target.
  for (const rel of fixture.secretPaths) assert.equal(existsSync(join(fixture.tgt, ...rel.split('/'))), false, `${rel} must not be copied`);
  const targetNames = Object.keys(snapshotTree(fixture.tgt));
  for (const rel of targetNames) {
    const abs = join(fixture.tgt, ...rel.split('/'));
    if (lstatSync(abs).isFile()) assert.equal(readFileSync(abs).includes(SYNTHETIC_MARKER), false, `${rel} leaked synthetic secret content`);
  }

  const work = vanthorCompatWorkPaths(fixture.tgt);
  assert.equal(existsSync(work.journalPath), true);
  assert.equal(statSync(work.journalPath).mode & 0o777, 0o600, 'journal must be owner-only');
  assert.equal(existsSync(work.stagingPath), false, 'staging has been atomically renamed to target');
  assert.equal(existsSync(work.lockPath), false, 'lock must be released');
  const journalText = readFileSync(work.journalPath, 'utf8');
  const journal = JSON.parse(journalText);
  assert.equal(journal.phase, 'complete');
  assert.equal(journal.planId, body.planId);
  assert.equal(journalText.includes(SYNTHETIC_MARKER), false, 'journal must not contain secret content');
  assert.equal(journalText.includes(SYNTHETIC_TOKEN), false, 'journal must not contain env secret values');
  assert.equal('content' in journal, false);

  // Idempotent second apply is a no-op on target and source.
  const targetBefore = snapshotTree(fixture.tgt);
  const sourceSnapshotBefore = snapshotTree(fixture.src);
  const again = await runAuditCli([
    'migrate-data', '--apply', '--yes', '--source', fixture.src, '--target', fixture.tgt, '--json',
  ], env);
  assert.equal(again.code, 0, again.stderr);
  const second = parseJson(again, 'second apply');
  assert.equal(second.ok, true);
  assert.equal(second.applied, false);
  assert.equal(second.migrated, false);
  assert.equal(second.verified, true);
  assert.equal(second.status, 'already-migrated');
  assert.deepEqual(snapshotTree(fixture.tgt), targetBefore, 'second apply must not alter the target');
  assert.deepEqual(snapshotTree(fixture.src), sourceSnapshotBefore, 'second apply must not alter the source');
  assertNoSyntheticSecret(again, 'second apply');
});

// VSA-F1: migration exclusion is path-name based, not content based. This is
// a characterisation test for the Low documentation-accuracy finding.
test('VSA-F1 migration secret exclusion is path-name based: a content marker in a non-denylisted file is copied locally', async (t) => {
  const fixture = makeMigrationFixture(t, 'finding-f1');
  writeAt(fixture.src, 'ordinary-notes.txt', `not a denylisted name ${SYNTHETIC_MARKER}\n`, 0o600);
  const env = auditEnv(fixture.home);
  const applied = await runAuditCli([
    'migrate-data', '--apply', '--yes', '--source', fixture.src, '--target', fixture.tgt, '--json',
  ], env);
  assert.equal(applied.code, 0, applied.stderr);
  const body = parseJson(applied, 'F1 apply');
  assert.equal(body.ok, true);
  assert.equal(readFileSync(join(fixture.tgt, 'ordinary-notes.txt'), 'utf8').includes(SYNTHETIC_MARKER), true,
    'non-denylisted content is copied by design');
  assert.equal(existsSync(join(fixture.tgt, '.env')), false, 'denylisted names remain excluded');
  assert.equal(applied.stdout.includes(SYNTHETIC_MARKER), false, 'content is not echoed in CLI JSON');
  assert.equal(body.mode, 'apply');
});

// ---------------------------------------------------------------------------
// 6. Stable security, signing, device, OAuth, Keychain, DB and audit identifiers
// ---------------------------------------------------------------------------

test('stable identifier exception map is complete and every spot-checked identifier is present at both revisions with no occurrence drop', () => {
  assert.equal(STABLE_IDENTITY_EXCEPTIONS.length, 22);
  assert.deepEqual(
    [...new Set(STABLE_IDENTITY_EXCEPTIONS.map((entry) => entry.category))].sort(),
    ['application-bundle-id', 'database', 'device-pairing', 'keychain', 'oauth', 'persisted-state', 'security-audit', 'signing-identity'],
  );
  const seenIds = new Set();
  for (const entry of STABLE_IDENTITY_EXCEPTIONS) {
    assert.match(entry.id, /^[a-z0-9]+(?:[.-][a-z0-9]+)+$/);
    assert.equal(seenIds.has(entry.id), false, `duplicate exception id ${entry.id}`);
    seenIds.add(entry.id);
    assert.ok(Array.isArray(entry.identifiers) && entry.identifiers.length > 0, `${entry.id}: identifiers`);
    assert.ok(entry.identifiers.every((value) => typeof value === 'string' && value.length > 0));
    for (const field of ['reason', 'owner', 'migrationStrategy', 'reviewCondition']) {
      assert.ok(typeof entry[field] === 'string' && entry[field].length >= 8, `${entry.id}: ${field}`);
    }
    assert.ok(typeof entry.risk === 'string' && entry.risk.length >= 3, `${entry.id}: risk`);
    assert.equal(STABLE_IDENTITY_EXCEPTION_MAP[entry.id], entry);
  }
  for (const id of ['bundle-id.stable', 'keychain.service-prefix', 'oauth.google.credentials-env', 'device.pairing.state', 'database.filename', 'security-audit.actions']) {
    assert.ok(STABLE_IDENTITY_EXCEPTION_MAP[id], `missing exception ${id}`);
  }

  const stableDbName = ['shall', 'control', 'center'].join('-') + '.db';
  const tokens = [
    'com.shall.controlcenter.personal', 'com.shall.controlcenter.dev', 'com.shall.controlcenter.beta',
    'com.shall.controlcenter.credentials', 'shall.plugins.connections',
    'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
    '/api/v1/auth/google/start', '/api/v1/auth/google/callback', '/api/v1/plugins/connections/:provider/callback',
    'v7.remoteMobile.state.v1', 'shall.v7RemoteMobile.state.v1', 'shall-mobile-claim-session:v1:',
    'mobile-pairing-challenge', stableDbName, 'schema_migrations', 'shall_account_security_audit',
    'v7.boundary.sink', 'approval.context', 'scheduler.tick_failed', 'recovery-report.json', 'receipts.jsonl',
    'backup-verified', 'isolated-restore', 'v7.context.state.v1', 'v7.backup.state.v1',
    'SHALL_ROOT', 'SHALL_NODE_BIN', 'SHALL_PORT',
    'SHALL_API_TOKEN', 'SHALL_ALLOW_REMOTE', 'SHALL_BACKUP_PASSPHRASE',
    'x-shall-token', 'x-shall-runtime',
  ];
  function countAt(rev, token) {
    const result = git(['grep', '-F', '-o', '-e', token, rev, '--', 'apps', 'packages', 'scripts', 'packaging']);
    if (result.status === 1) return 0;
    assert.equal(result.status, 0, `git grep failed for ${token}: ${result.stderr}`);
    return result.stdout.split('\n').filter(Boolean).length;
  }
  for (const token of tokens) {
    const atBase = countAt(BASE, token);
    const atHead = countAt(AUDITED_HEAD, token);
    assert.ok(atBase > 0, `stable identifier missing at base: ${token}`);
    assert.ok(atHead >= atBase, `stable identifier occurrence dropped (${atBase} -> ${atHead}): ${token}`);
  }

  // The actual security/identity code still carries the legacy-only literal values.
  const app = read('apps/local-runtime/src/app.js');
  for (const literal of ['x-shall-token', 'SHALL_API_TOKEN', 'SHALL_BACKUP_PASSPHRASE']) {
    assert.ok(app.includes(literal), `app.js must still use ${literal}`);
  }
  const server = read('apps/local-runtime/src/server.js');
  assert.ok(server.includes('SHALL_ALLOW_REMOTE'));
  assert.ok(server.includes('SHALL_API_TOKEN'));
  assert.ok(read('apps/remote-relay/src/server.js').includes("'x-shall-runtime'"));
  assert.ok(git(['show', `${BASE}:docs/guides/SECURITY_AND_PRIVACY.md`]).stdout.includes('X-Shall-Api-Token'));
  assert.ok(read('docs/guides/SECURITY_AND_PRIVACY.md').includes('X-Shall-Api-Token'));
  // W879 renamed the canonical macOS app template; stable plist identifiers must survive.
  const plistDir = 'Vanthor.app';
  const plist = read(join('packaging', 'macos', plistDir, 'Contents', 'Info.plist'));
  assert.match(plist, /<key>CFBundleIdentifier<\/key>\s*<string>com\.shall\.controlcenter\.personal<\/string>/);
  const keychain = read('scripts/macos-keychain-vault.mjs');
  assert.ok(keychain.includes('com.shall.controlcenter.credentials'));
});

// ---------------------------------------------------------------------------
// 7. Brand SVG geometry and injection safety
// ---------------------------------------------------------------------------

test('Vanthor SVG masters and inline renderers use exact approved geometry, currentColor, and no active/external content', () => {
  const manifest = JSON.parse(read('brand/vanthor/manifest.json'));
  const geometry = manifest.geometry;
  assert.equal(geometry.symbol.viewBox, VANTHOR_LOGO_GEOMETRY.symbol.viewBox);
  assert.equal(geometry.symbol.fill, 'currentColor');
  assert.deepEqual(
    VANTHOR_LOGO_GEOMETRY.symbol.rects.map(({ x, y }) => ({ x, y })),
    geometry.symbol.rects.map(({ x, y }) => ({ x, y })),
  );
  assert.deepEqual({ ...VANTHOR_LOGO_GEOMETRY.symbol.rectSize }, { width: 38, height: 38, rx: 19 });
  assert.equal(VANTHOR_LOGO_GEOMETRY.symbol.path, geometry.symbol.path);
  assert.equal(VANTHOR_LOGO_GEOMETRY.wordmark.viewBox, geometry.wordmark.viewBox);
  assert.equal(VANTHOR_LOGO_GEOMETRY.wordmark.strokeWidth, String(geometry.wordmark.strokeWidth));
  assert.deepEqual(
    [...VANTHOR_LOGO_GEOMETRY.wordmark.paths],
    geometry.wordmark.shapes.filter((shape) => shape.type === 'path').map((shape) => shape.d),
  );
  const markRect = geometry.wordmark.shapes.find((shape) => shape.type === 'rect');
  assert.deepEqual({ ...VANTHOR_LOGO_GEOMETRY.wordmark.rect }, { x: markRect.x, y: markRect.y, width: markRect.width, height: markRect.height, rx: markRect.rx });

  const symbolSvg = read('brand/vanthor/svg/vanthor-symbol.svg');
  assert.ok(symbolSvg.includes('viewBox="0 0 84 84"'));
  assert.ok(symbolSvg.includes('fill="currentColor"'));
  for (const rect of geometry.symbol.rects) {
    assert.ok(symbolSvg.includes(`<rect x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" rx="${rect.rx}"/>`));
  }
  assert.ok(symbolSvg.includes(`<path d="${geometry.symbol.path}"/>`));

  // Only inert vector primitives; no scripts, styles, links, external resources or XML entities.
  const tags = new Set();
  const allSvg = [];
  const walkSvg = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      if (statSync(abs).isDirectory()) walkSvg(abs);
      else if (name.endsWith('.svg')) allSvg.push(abs);
    }
  };
  walkSvg(join(ROOT, 'brand', 'vanthor'));
  assert.ok(allSvg.length >= 24);
  for (const file of allSvg) {
    const text = readFileSync(file, 'utf8');
    const relative = file.slice(ROOT.length + 1);
    for (const match of text.matchAll(/<([A-Za-z][A-Za-z0-9-]*)/g)) tags.add(match[1]);
    assert.doesNotMatch(text, /<script|<foreignObject|<style|<iframe|<image|<!ENTITY|<!DOCTYPE/i, `${relative}: active content`);
    assert.doesNotMatch(text, /(?:xlink:)?href\s*=|javascript:|data:|url\s*\(|\son[a-z]+\s*=/i, `${relative}: active attribute`);
    const urls = [...text.matchAll(/https?:\/\/[^\s"'<>]+/g)].map((match) => match[0]);
    for (const url of urls) {
      assert.ok(url === 'http://www.w3.org/2000/svg' || url === 'http://schemas.android.com/apk/res/android', `${relative}: external URL ${url}`);
    }
    for (const hex of text.match(/#[0-9A-Fa-f]{3,8}/g) ?? []) {
      assert.ok(['#141614', '#F4F3EF'].includes(hex.toUpperCase()), `${relative}: unapproved colour ${hex}`);
    }
  }
  assert.deepEqual([...tags].sort(), ['g', 'path', 'rect', 'svg', 'title']);
  for (const file of allSvg.map((abs) => abs.slice(ROOT.length + 1)).filter((p) => p.startsWith('brand/vanthor/svg/') && !/-(?:light|dark)\.svg$/.test(p))) {
    assert.ok(read(file).includes('currentColor'), `${file}: canonical/mono artwork must use currentColor`);
  }

  // Inline renderers escape caller titles/classes and keep geometry stable.
  const evil = '<script>alert("x")</script><img src=x onerror=alert(1)>';
  for (const rendered of [
    renderVanthorSymbol({ title: evil }),
    renderVanthorWordmark({ title: evil }),
    renderVanthorLockup({ title: evil }),
    renderVanthorLockup({ layout: 'vertical', title: evil }),
  ]) {
    assert.equal(rendered.includes('<script'), false);
    assert.equal(rendered.includes('&lt;script&gt;'), true);
    assert.ok(rendered.includes('dir="ltr"'));
    assert.equal(/\son[a-z]+\s*=\s*"/i.test(rendered), false, 'no event-handler attribute may be emitted');
  }
  const withClass = renderVanthorSymbol({ className: 'safe" onload="alert(1)' });
  assert.equal(withClass.includes('onload="'), false, 'className is sanitised to a token subset');
  assert.equal(renderVanthorLockup({ layout: '<script>' }).includes('data-vanthor-logo="horizontal"'), true, 'layout is enum-constrained');
  assert.equal((renderVanthorSymbol().match(/<rect /g) ?? []).length, 3);
  assert.equal(renderVanthorLockup({ layout: 'vertical' }).includes('INTELLIGENCE. UNDER YOUR COMMAND.'), true);
});

// ---------------------------------------------------------------------------
// 8. PWA / manifest / OpenGraph metadata: same-origin local assets only
// ---------------------------------------------------------------------------

test('PWA manifest, PWA/OG metadata and asset routes reference only same-origin local existing files', (t) => {
  const remoteManifest = JSON.parse(read('apps/local-runtime/src/remote-mobile/manifest.webmanifest'));
  assert.equal(remoteManifest.id, '/remote/');
  assert.equal(remoteManifest.start_url, '/remote/');
  assert.equal(remoteManifest.scope, '/remote/');
  assert.equal(remoteManifest.icons.length, 4);
  for (const icon of remoteManifest.icons) {
    assert.match(icon.src, /^\/assets\/vanthor\//);
    assert.equal(icon.src.includes('//'), false);
    const sourceRel = icon.src.replace(/^\/assets\/vanthor\//, 'brand/vanthor/');
    const size = pngSize(readFileSync(join(ROOT, sourceRel)));
    assert.ok(size, `${icon.src} must be a PNG`);
    assert.equal(`${size.width}x${size.height}`, icon.sizes, `${icon.src} declared size`);
  }

  const html = read('apps/local-runtime/src/remote-mobile/index.html');
  for (const match of html.matchAll(/(?:href|src|content)="([^"]*)"/g)) {
    const value = match[1];
    if (/^(?:\/|#)/.test(value)) {
      if (value.startsWith('//')) assert.fail(`protocol-relative URL in remote page: ${value}`);
      continue;
    }
    // Non-URL content (sizes, colors, descriptions) is allowed only when it does not look like a URL.
    assert.doesNotMatch(value, /^(?:https?:|javascript:|data:|\/\/)/i, `external/data URL in remote page: ${value}`);
  }
  assert.ok(html.includes('<meta property="og:image" content="/assets/vanthor/social/og-1200x630.png">'));
  assert.ok(html.includes('<meta name="twitter:image" content="/assets/vanthor/social/og-1200x630.png">'));
  const og = pngSize(readFileSync(join(ROOT, 'brand', 'vanthor', 'social', 'og-1200x630.png')));
  assert.deepEqual(og, { width: 1200, height: 630 });
  assert.equal(html.includes('og:image:width" content="1200"'), true);
  assert.equal(html.includes('og:image:height" content="630"'), true);
  for (const match of html.matchAll(/<script\b([^>]*)>/g)) {
    assert.match(match[1], /\bsrc="\/remote\/app\.js"/, 'remote page must have no inline script');
  }
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'remote page must have no inline handlers');

  const shell = read('apps/local-runtime/src/v3-shell.js');
  assert.equal(shell.includes('content="/assets/vanthor/social/og-1200x630.png"'), true);
  assert.ok(shell.includes('<link rel="manifest" href="/manifest.webmanifest" />'));
  for (const asset of [
    '/assets/vanthor/favicon/favicon.ico', '/assets/vanthor/favicon/favicon-32.png',
    '/assets/vanthor/app-icons/pwa/apple-touch-icon-180.png',
  ]) {
    assert.ok(shell.includes(`"${asset}"`), `shell metadata missing ${asset}`);
    assert.equal(existsSync(join(ROOT, 'brand', 'vanthor', asset.replace(/^\/assets\/vanthor\//, ''))), true);
  }
  assert.doesNotMatch(shell, /https?:\/\//, 'shell metadata must stay same-origin');

  const app = read('apps/local-runtime/src/app.js');
  const assetBlock = app.slice(app.indexOf('export const VANTHOR_ASSET_ROUTES'), app.indexOf('// Old browser asset URLs'));
  const routes = [...assetBlock.matchAll(/'([^']+)': Object\.freeze\(\{ source: '([^']+)', contentType: '([^']+)', compatRoute: (null|'[^']+') \}\)/g)]
    .map((match) => ({ route: match[1], source: match[2], contentType: match[3], compatRoute: match[4] }));
  assert.ok(routes.length >= 8);
  for (const entry of routes) {
    assert.match(entry.route, /^\/assets\/vanthor\//);
    assert.match(entry.source, /^brand\/vanthor\//);
    assert.equal(entry.source.includes('..'), false);
    assert.equal(existsSync(join(ROOT, entry.source)), true, `asset source missing: ${entry.source}`);
    assert.match(entry.contentType, /^image\/(?:png|x-icon)$/);
  }
  const routeSet = new Set(routes.map((entry) => entry.route));
  const aliasStart = app.indexOf('export const VANTHOR_COMPAT_ALIASES');
  const aliasBlock = app.slice(aliasStart, app.indexOf('const VANTHOR_SW_ASSETS'));
  const aliases = [...aliasBlock.matchAll(/'([^']+)':\s*'([^']+)'/g)].map((match) => [match[1], match[2]]);
  assert.ok(aliases.length >= 15);
  for (const [legacyRoute, canonicalRoute] of aliases) {
    assert.match(legacyRoute, /^\//);
    assert.equal(routeSet.has(canonicalRoute), true, `alias target is not a static local asset route: ${canonicalRoute}`);
  }
  assert.equal(/Object\.keys\(VANTHOR_ASSET_ROUTES\), \.\.\.Object\.keys\(VANTHOR_COMPAT_ALIASES\)/.test(app), true);
  const manifestBlock = app.slice(app.indexOf("app.get('/manifest.webmanifest'"), app.indexOf('// VANTHOR canonical installable identity assets'));
  for (const match of manifestBlock.matchAll(/src: '([^']+)'/g)) {
    assert.match(match[1], /^\/assets\/vanthor\//);
    assert.equal(existsSync(join(ROOT, 'brand', 'vanthor', match[1].replace(/^\/assets\/vanthor\//, ''))), true);
  }
  assert.ok(manifestBlock.includes("start_url: '/'"));
  assert.ok(manifestBlock.includes("id: '/'"));
});

// ---------------------------------------------------------------------------
// 9. CSP and service-worker cache scope
// ---------------------------------------------------------------------------

test('CSP is self-only on the remote shell, no workspace CSP was weakened, and both service workers are cache-scoped', () => {
  const app = read('apps/local-runtime/src/app.js');
  const remoteRouteAt = app.indexOf("app.get('/remote/'");
  assert.notEqual(remoteRouteAt, -1);
  const remoteCsp = /'content-security-policy': "([^"]+)"/.exec(app.slice(remoteRouteAt, remoteRouteAt + 900))?.[1];
  assert.ok(remoteCsp);
  assert.match(remoteCsp, /default-src 'self'/);
  assert.match(remoteCsp, /script-src 'self'/);
  assert.match(remoteCsp, /style-src 'self'/);
  assert.match(remoteCsp, /img-src 'self' data:/);
  assert.match(remoteCsp, /connect-src 'self'/);
  assert.match(remoteCsp, /worker-src 'self'/);
  assert.match(remoteCsp, /manifest-src 'self'/);
  assert.match(remoteCsp, /base-uri 'none'/);
  assert.match(remoteCsp, /form-action 'self'/);
  assert.match(remoteCsp, /frame-ancestors 'none'/);
  assert.equal(/unsafe-inline|unsafe-eval|\*/.test(remoteCsp), false, 'remote CSP must not be relaxed');

  const remoteSw = read('apps/local-runtime/src/remote-mobile/sw.js');
  assert.ok(remoteSw.includes('if (url.origin !== self.location.origin) return;'));
  assert.ok(remoteSw.includes("if (url.pathname.startsWith('/api/')) return;"));
  assert.ok(remoteSw.includes("if (!url.pathname.startsWith('/remote')) return;"));
  assert.ok(remoteSw.includes("key.startsWith('shall-remote-shell-') || key.startsWith('vanthor-remote-shell-')"));
  assert.ok(remoteSw.includes("const CACHE = 'vanthor-remote-shell-v2';"));
  assert.equal(remoteSw.includes("caches.match('/api"), false);
  assert.equal(remoteSw.includes('cache.addAll'), true);

  const swAt = app.indexOf("app.get('/sw.js'");
  assert.notEqual(swAt, -1);
  const mainSw = app.slice(swAt, app.indexOf('let scheduleTickTimer', swAt));
  assert.ok(mainSw.includes("const CACHE = 'vanthor-shell-v7-brand';"));
  assert.ok(mainSw.includes("if (url.pathname.startsWith('/api/')) return;"));
  assert.ok(mainSw.includes("k.startsWith('shall-shell-') || k.startsWith('vanthor-shell-')"));
  assert.ok(mainSw.includes('const ASSETS = ${JSON.stringify(VANTHOR_SW_ASSETS)};'));

  const assetsBlock = app.slice(app.indexOf('const VANTHOR_SW_ASSETS'), app.indexOf('// V6.5 plugin icons'));
  const swAssets = [...assetsBlock.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.ok(swAssets.includes('/manifest.webmanifest'));
  assert.ok(swAssets.length >= 6);
  for (const asset of swAssets) {
    assert.match(asset, /^\/(?:manifest\.webmanifest|assets\/vanthor\/)/, `main SW must not cache external/API data: ${asset}`);
    assert.equal(asset.includes('..'), false);
    if (asset !== '/manifest.webmanifest') {
      assert.equal(existsSync(join(ROOT, 'brand', 'vanthor', asset.replace(/^\/assets\/vanthor\//, ''))), true, asset);
    }
  }
});

// ---------------------------------------------------------------------------
// 10. Dependencies / lockfile / generator supply chain
// ---------------------------------------------------------------------------

test('no dependency was added or changed; package and lockfile changes are metadata-only', () => {
  const basePkg = JSON.parse(git(['show', `${BASE}:package.json`]).stdout);
  const headPkg = JSON.parse(read('package.json'));
  assert.equal(headPkg.name, 'vanthor');
  assert.deepEqual(headPkg.dependencies, basePkg.dependencies);
  assert.deepEqual(headPkg.workspaces, basePkg.workspaces);
  assert.deepEqual(headPkg.engines, basePkg.engines);
  const legacyBinName = ['shall', 'control', 'center'].join('-');
  assert.deepEqual(headPkg.bin, {
    vanthor: 'apps/local-runtime/bin/vanthor.mjs',
    [legacyBinName]: 'apps/local-runtime/bin/vanthor.mjs',
  });

  const baseLock = JSON.parse(git(['show', `${BASE}:package-lock.json`]).stdout);
  const headLock = JSON.parse(read('package-lock.json'));
  // P0 compute/heartbeat security fix adds one internal workspace dependency (no external package).
  // Allow exactly that local workspace link in apps/local-runtime, and nothing else.
  const ALLOWED_LOCAL_DEP = '@shall/shall-remote';
  assert.equal(Object.prototype.hasOwnProperty.call(baseLock.packages['apps/local-runtime']?.dependencies || {}, ALLOWED_LOCAL_DEP), false);
  assert.equal(headLock.packages['apps/local-runtime']?.dependencies?.[ALLOWED_LOCAL_DEP], '*');
  delete headLock.packages['apps/local-runtime'].dependencies[ALLOWED_LOCAL_DEP];
  for (const lock of [baseLock, headLock]) {
    delete lock.name;
    delete lock.packages[''].name;
    delete lock.packages[''].bin;
    delete lock.packages['apps/local-runtime'].bin;
  }
  assert.deepEqual(headLock, baseLock, 'lockfile changed beyond package/bin metadata');
  assert.equal(Object.keys(headLock.packages).length, Object.keys(baseLock.packages).length);

  const changed = git(['diff', '--name-only', BASE, AUDITED_HEAD, '--', 'package.json', '*/package.json'])
    .stdout.split('\n').filter(Boolean);
  assert.ok(changed.length >= 6);
  for (const rel of changed) {
    const oldPkg = JSON.parse(git(['show', `${BASE}:${rel}`]).stdout);
    const newPkg = JSON.parse(read(rel));
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      let normalizedNew = newPkg[field];
      if (rel === 'apps/local-runtime/package.json' && field === 'dependencies' && newPkg[field] && oldPkg[field] && !Object.prototype.hasOwnProperty.call(oldPkg[field], '@shall/shall-remote') && newPkg[field]['@shall/shall-remote'] === '*') {
        normalizedNew = { ...newPkg[field] };
        delete normalizedNew['@shall/shall-remote'];
      }
      assert.deepEqual(normalizedNew, oldPkg[field], `${rel}: ${field} changed`);
    }
  }
  assert.equal(git(['diff', '--name-only', '--diff-filter=A', BASE, AUDITED_HEAD, '--', '*package.json']).stdout.trim(), '');
});

test('brand asset generator is deterministic by construction, network-free, and only invokes the two approved local raster tools', () => {
  const generator = read('scripts/branding/generate-brand-assets.mjs');
  assert.equal(/\bfetch\s*\(|node:(?:http|https|net|tls|dgram|dns)\b|https?\.request|net\.connect|\bcurl\b|\bwget\b|\beval\s*\(|new Function/.test(generator), false);
  assert.equal(/\bDate\b|Math\.random|randomUUID|randomBytes|process\.hrtime|performance\.now/.test(generator), false, 'no clock/random/time values');
  const commands = [...generator.matchAll(/spawnSync\(\s*(['"])([^'"]+)\1/g)].map((match) => match[2]);
  assert.deepEqual(commands, ['/usr/bin/sips', '/usr/bin/iconutil']);
  const urls = [...generator.matchAll(/https?:\/\/[^\s"'`<>]+/g)].map((match) => match[0]);
  for (const url of urls) {
    assert.ok(url === 'http://www.w3.org/2000/svg' || url === 'http://schemas.android.com/apk/res/android', `unexpected URL ${url}`);
  }

  const manifestText = read('brand/vanthor/manifest.json');
  const manifest = JSON.parse(manifestText);
  assert.equal('generatedAt' in manifest, false);
  assert.equal('timestamp' in manifest, false);
  assert.equal(/\b20\d\d-\d\d-\d\dT/.test(manifestText), false, 'manifest must not contain ISO timestamps');
  assert.equal(manifest.assetVersion, 'VANTHOR-1');
  assert.equal(manifest.determinism.includes('--check'), true);
  assert.equal(Object.keys(manifest.files).length, 124);
  for (const [rel, meta] of Object.entries(manifest.files)) {
    assert.match(rel, /^[A-Za-z0-9][A-Za-z0-9@/._-]*$/);
    assert.equal(rel.includes('..'), false);
    const bytes = readFileSync(join(ROOT, 'brand', 'vanthor', rel));
    assert.equal(bytes.length, meta.bytes, `${rel} bytes`);
    assert.equal(sha256(bytes), meta.sha256, `${rel} sha256`);
  }

  // All brand assets are non-executable regular files, never symlinks/scripts.
  const brandFiles = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      const stat = lstatSync(abs);
      assert.equal(stat.isSymbolicLink(), false, `${abs} must not be a symlink`);
      if (stat.isDirectory()) walk(abs);
      else { assert.equal(stat.isFile(), true); brandFiles.push(abs); }
    }
  };
  walk(join(ROOT, 'brand', 'vanthor'));
  const manifestPaths = new Set(Object.keys(manifest.files));
  const extraBrandFiles = new Set(['README.md', 'brand-guidelines.md', 'design-tokens.json', 'manifest.json', 'tagline-outlines.json']);
  const actualBrandFiles = new Set(brandFiles.map((abs) => abs.slice(join(ROOT, 'brand', 'vanthor').length + 1)));
  assert.equal(actualBrandFiles.size, brandFiles.length);
  assert.deepEqual([...actualBrandFiles].filter((rel) => !manifestPaths.has(rel)).sort(), [...extraBrandFiles].sort());
  for (const abs of brandFiles) assert.equal(statSync(abs).mode & 0o111, 0, `${abs} must not be executable`);
});

test('added files are only inert asset/code/doc types; screenshots carry no text metadata or synthetic credential tokens', () => {
  const added = git(['diff', '--name-only', '--diff-filter=A', BASE, AUDITED_HEAD]).stdout.split('\n').filter(Boolean);
  const allowed = new Set(['png', 'svg', 'md', 'js', 'mjs', 'json', 'xml', 'ico', 'icns', 'webmanifest']);
  for (const rel of added) {
    const ext = rel.slice(rel.lastIndexOf('.') + 1).toLowerCase();
    assert.equal(allowed.has(ext), true, `unexpected added file type: ${rel}`);
    assert.doesNotMatch(rel, /\.(?:env|log|pem|key|sqlite|db|bak|tmp)$/i);
  }
  const tokenPatterns = [
    /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
    /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
    /\bgh[pousr]_[A-Za-z0-9_]{36,}\b/,
    /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/,
    /\bAIza[0-9A-Za-z_-]{35}\b/,
    /\bsk-[A-Za-z0-9_-]{32,}\b/,
    /Authorization\s*[:=]\s*['"]Bearer\s+[A-Za-z0-9._-]{24,}/i,
  ];
  let newPngs = 0;
  for (const rel of added.filter((name) => name.endsWith('.png'))) {
    const bytes = readFileSync(join(ROOT, rel));
    newPngs += 1;
    let offset = 8;
    while (offset + 12 <= bytes.length) {
      const length = bytes.readUInt32BE(offset);
      const type = bytes.toString('ascii', offset + 4, offset + 8);
      if (['tEXt', 'iTXt', 'zTXt'].includes(type)) assert.fail(`${rel}: PNG text metadata chunk ${type} is unexpected`);
      offset += 12 + length;
    }
    assert.equal(bytes.includes(Buffer.from('/Users/')), false, `${rel}: absolute user path leaked in image bytes`);
    for (const pattern of tokenPatterns) {
      assert.equal(pattern.test(bytes.toString('latin1')), false, `${rel}: credential-shaped bytes`);
    }
  }
  assert.ok(newPngs >= 100);

  const scan = spawnSync(process.execPath, ['scripts/secret-scan.mjs'], {
    cwd: ROOT, encoding: 'utf8', timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
  });
  assert.equal(scan.status, 0, scan.stderr || scan.stdout);
  assert.match(scan.stdout, /secret scan passed: .* 0 findings/);
});
