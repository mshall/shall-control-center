// VANTHOR-DATA-CLI — CLI wiring tests for the explicit opt-in `migrate-data`
// command. Everything runs against synthetic files in throwaway temp dirs only:
// no network, no Keychain, no credentials, no live data, no shared checkout writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION } from '../../../scripts/shall.mjs';
import { platformCompatPaths, vanthorCompatWorkPaths } from '../src/vanthorDataCompat.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const CLI = join(REPO, 'scripts', 'shall.mjs');
const LAUNCHER = join(REPO, 'apps', 'local-runtime', 'bin', 'vanthor.mjs');

// Deliberately distinctive synthetic markers used to prove nothing secret is
// printed or copied. They are fixture-only strings, not credentials.
const SECRET_MARKER = 'SYNTHETIC_ONLY_MARKER_718_NOT_A_REAL_CREDENTIAL';
const SYNTHETIC_TOKEN = `${SECRET_MARKER}-TOKEN`;
const SYNTHETIC_PASSPHRASE = `${SECRET_MARKER}-PASSPHRASE`;

const SAFE_FILES = [
  ['shall-control-center.db', 'SQLite format 3\u0000' + 'legacy-db-bytes-'.repeat(24), 0o600],
  ['shall-control-center.db-wal', 'legacy-wal-bytes', 0o600],
  ['brand.json', JSON.stringify({ appName: 'Shall Control Center', tagline: 'legacy brand override' }, null, 2) + '\n', 0o600],
  ['capture-settings.json', '{"capture":true,"mode":"legacy"}\n', 0o644],
  ['.DS_Store', 'not-a-secret', 0o644],
  ['attachments/photo.bin', Buffer.from([0, 1, 2, 3, 255, 254, 0, 10, 13, 128, 0]), 0o640],
  ['attachments/nested/note.txt', 'nested attachment note\n', 0o644],
  ['previews/shot.png', 'synthetic-preview-bytes', 0o644],
  ['game-projects/example/game-project.json', '{"name":"example"}\n', 0o600],
];

const SAFE_DIRS = ['attachments', 'attachments/nested', 'previews', 'game-projects', 'game-projects/example', 'empty-dir'];

const SECRET_PATHS = [
  ['.env', `VANTHOR_SYNTHETIC_SECRET=${SECRET_MARKER}\n`, 0o600],
  ['credentials.json', `{"token":"${SECRET_MARKER}"}\n`, 0o600],
  ['secrets/api.json', `{"value":"${SECRET_MARKER}"}\n`, 0o600],
  ['private.pem', 'not a real private key; synthetic marker\n', 0o600],
  ['.ssh/id_rsa', `synthetic ${SECRET_MARKER}\n`, 0o600],
  ['attachments/.env.local', `LOCAL=${SECRET_MARKER}\n`, 0o600],
];

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function tempRoot(t, label) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `vanthor-data-cli-${label}-`)));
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

/** Full content + mode + mtime snapshot. Unreadable files are recorded, never read. */
function snapshot(root, { includeMtime = true } = {}) {
  const out = {};
  const timing = (stat) => (includeMtime ? { mtimeMs: stat.mtimeMs } : {});
  const walk = (abs, rel) => {
    let names;
    try { names = readdirSync(abs).sort(); } catch { return; }
    for (const name of names) {
      const entryAbs = join(abs, name);
      const entryRel = rel === '' ? name : `${rel}/${name}`;
      const stat = lstatSync(entryAbs);
      if (stat.isSymbolicLink()) {
        out[entryRel] = { type: 'symlink' };
      } else if (stat.isDirectory()) {
        out[entryRel] = { type: 'dir', mode: stat.mode & 0o777, ...timing(stat) };
        walk(entryAbs, entryRel);
      } else if (stat.isFile()) {
        let digest;
        try { digest = sha256(readFileSync(entryAbs)); } catch { digest = '<unreadable>'; }
        out[entryRel] = { type: 'file', mode: stat.mode & 0o777, size: stat.size, sha: digest, ...timing(stat) };
      } else {
        out[entryRel] = { type: 'other' };
      }
    }
  };
  walk(root, '');
  return out;
}

function cliEnv(root) {
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: home,
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    SHALL_API_TOKEN: SYNTHETIC_TOKEN,
    SHALL_BACKUP_PASSPHRASE: SYNTHETIC_PASSPHRASE,
    SYNTHETIC_ONLY_SECRET_ENV: SECRET_MARKER,
  };
}

function runCli(args, env, { entry = CLI, cwd = REPO } = {}) {
  const result = spawnSync(process.execPath, [entry, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    code: result.status,
    signal: result.signal,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error,
  };
}

function parseJson(result, label) {
  try {
    return JSON.parse(result.stdout.trim());
  } catch {
    throw new Error(`${label}: stdout was not JSON.\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
  }
}

function assertNoSyntheticSecret(result, label) {
  assert.equal(result.stdout.includes(SECRET_MARKER), false, `${label}: stdout leaked a synthetic secret marker`);
  assert.equal(result.stderr.includes(SECRET_MARKER), false, `${label}: stderr leaked a synthetic secret marker`);
  assert.equal(result.stdout.includes(SYNTHETIC_TOKEN), false, `${label}: stdout leaked a synthetic token env value`);
  assert.equal(result.stderr.includes(SYNTHETIC_TOKEN), false, `${label}: stderr leaked a synthetic token env value`);
  assert.equal(result.stdout.includes(SYNTHETIC_PASSPHRASE), false, `${label}: stdout leaked a synthetic passphrase env value`);
  assert.equal(result.stderr.includes(SYNTHETIC_PASSPHRASE), false, `${label}: stderr leaked a synthetic passphrase env value`);
}

function makeLegacy(root, legacyDir = join(root, 'legacy-profile', 'data')) {
  mkdirSync(legacyDir, { recursive: true });
  for (const [rel, content, mode] of SAFE_FILES) writeAt(legacyDir, rel, content, mode);
  for (const [rel, content, mode] of SECRET_PATHS) writeAt(legacyDir, rel, content, mode);
  for (const rel of SAFE_DIRS) mkdirAt(legacyDir, rel);
  chmodSync(join(legacyDir, 'attachments'), 0o750);
  chmodSync(join(legacyDir, 'attachments', 'nested'), 0o755);
  chmodSync(join(legacyDir, 'empty-dir'), 0o750);
  return legacyDir;
}

function deadPid() {
  const probe = spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' });
  assert.ok(Number.isInteger(probe.pid) && probe.pid > 1, 'could not obtain an exited synthetic process pid');
  return probe.pid;
}

test('help and version expose explicit opt-in migrate-data while the legacy alias keeps working', (t) => {
  const root = tempRoot(t, 'help');
  const env = cliEnv(root);

  const help = runCli(['--help'], env);
  assert.equal(help.code, 0, help.stderr);
  assert.equal(help.stderr, '');
  for (const needle of ['migrate-data', '--source', '--target', '--apply', '--yes', '--plan', 'never started automatically', '--force is never accepted for migrate-data']) {
    assert.ok(help.stdout.includes(needle), `global help missing ${needle}`);
  }

  const commandHelp = runCli(['migrate-data', '--help'], env);
  assert.equal(commandHelp.code, 0, commandHelp.stderr);
  assert.equal(commandHelp.stderr, '');
  assert.match(commandHelp.stdout, /^Usage: vanthor migrate-data/);
  for (const needle of ['--apply --yes', 'no --use-default-paths', 'Exit codes', 'vanthor.data-compat', 'BACKUP_AND_RECOVERY.md', 'vanthor-data-cli.md']) {
    assert.ok(commandHelp.stdout.includes(needle) || commandHelp.stdout.toLowerCase().includes(needle.toLowerCase()), `migrate-data help missing ${needle}`);
  }
  const topicHelp = runCli(['help', 'migrate-data'], env);
  assert.equal(topicHelp.code, 0, topicHelp.stderr);
  assert.equal(topicHelp.stdout, commandHelp.stdout);

  const version = runCli(['--version'], env);
  assert.equal(version.code, 0, version.stderr);
  assert.equal(version.stdout, `Vanthor operations CLI ${VERSION}\n`);
  const launcherVersion = runCli(['--version'], env, { entry: LAUNCHER });
  assert.equal(launcherVersion.code, 0, launcherVersion.stderr);
  assert.equal(launcherVersion.stdout, version.stdout);

  const legacyLink = join(root, 'shall-control-center');
  symlinkSync(LAUNCHER, legacyLink);
  const legacyHelp = runCli(['migrate-data', '--help'], env, { entry: legacyLink });
  assert.equal(legacyHelp.code, 0, legacyHelp.stderr);
  assert.equal(legacyHelp.stdout, commandHelp.stdout);
  assert.match(legacyHelp.stderr, /deprecated compatibility alias/i);
  assertNoSyntheticSecret(help, 'help');
  assertNoSyntheticSecret(commandHelp, 'migrate-data help');
  assertNoSyntheticSecret(legacyHelp, 'legacy help');
});

test('plan (explicit and default) is read-only, structured, and never prints secret paths contents or env values', (t) => {
  const root = tempRoot(t, 'plan');
  const env = cliEnv(root);
  const legacyDir = makeLegacy(root);
  const target = join(root, 'target');
  const before = snapshot(root);

  const planned = runCli(['migrate-data', '--plan', '--source', legacyDir, '--target', target, '--json'], env);
  assert.equal(planned.code, 0, planned.stderr);
  assert.equal(planned.stderr, '');
  const plan = parseJson(planned, 'plan json');
  assert.equal(plan.ok, true);
  assert.equal(plan.command, 'migrate-data');
  assert.equal(plan.mode, 'plan');
  assert.equal(plan.applied, false);
  assert.equal(plan.exitCode, 0);
  assert.equal(plan.cliVersion, VERSION);
  assert.equal(plan.schema, 'vanthor.data-compat.migrationPlan.v1');
  assert.equal(plan.version, 1);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.sourceKind, 'explicit');
  assert.equal(plan.sourceDir, legacyDir);
  assert.equal(plan.targetDir, target);
  assert.equal(plan.targetState, 'absent');
  assert.match(plan.planId, /^mig_[0-9a-f]{24}$/);
  assert.equal(plan.counts.files, SAFE_FILES.length);
  assert.equal(plan.counts.directories, SAFE_DIRS.length);
  assert.equal(plan.counts.excluded, plan.excluded.length);
  assert.equal(plan.counts.blocked, 0);
  assert.deepEqual(plan.blocked, []);
  assert.deepEqual(plan.entries.map((entry) => entry.path).sort(), [...SAFE_FILES.map(([rel]) => rel), ...SAFE_DIRS].sort());
  for (const entry of plan.entries) {
    if (entry.type === 'file') {
      const source = readFileSync(join(legacyDir, ...entry.path.split('/')));
      assert.equal(entry.size, source.length);
      assert.equal(entry.sha256, sha256(source));
    }
  }
  for (const secretPath of ['.env', 'credentials.json', 'private.pem', 'secrets/api.json', '.ssh/id_rsa', 'attachments/.env.local']) {
    assert.equal(plan.entries.some((entry) => entry.path === secretPath), false, `secret path entered plan entries: ${secretPath}`);
  }
  assert.ok(plan.excluded.some((entry) => entry.path === '.env'), 'excluded list should name .env by path without content');
  assertNoSyntheticSecret(planned, 'plan json');
  assert.equal(existsSync(target), false, 'plan must not create the target');
  assert.deepEqual(snapshot(root), before, 'plan must not write anything under the synthetic root');

  // Default mode (no --plan) with explicit paths behaves identically and is read-only.
  const defaultPlanHuman = runCli(['migrate-data', '--source', legacyDir, '--target', target], env);
  assert.equal(defaultPlanHuman.code, 0, defaultPlanHuman.stderr);
  assert.equal(defaultPlanHuman.stderr, '');
  assert.match(defaultPlanHuman.stdout, /read-only plan/);
  assert.match(defaultPlanHuman.stdout, /status: ready/);
  assert.match(defaultPlanHuman.stdout, /planId: mig_/);
  assert.match(defaultPlanHuman.stdout, /Excluded secret-named paths/);
  assertNoSyntheticSecret(defaultPlanHuman, 'default plan human');
  assert.deepEqual(snapshot(root), before, 'default (no flags) plan must not write anything');

  // Default paths: with a synthetic HOME and no data-dir env override, the plan
  // resolves the platform legacy -> canonical paths and still writes nothing.
  const paths = platformCompatPaths({ platform: process.platform, env, home: env.HOME });
  const defaultLegacyDir = paths.legacy.find((profile) => profile.id === 'stable').dataDir;
  const beforeDefault = snapshot(root);
  const freshDefault = runCli(['migrate-data', '--json'], env);
  assert.equal(freshDefault.code, 0, freshDefault.stderr);
  assert.equal(freshDefault.stderr, '');
  const freshJson = parseJson(freshDefault, 'fresh default plan json');
  assert.equal(freshJson.mode, 'plan');
  assert.equal(freshJson.status, 'no-legacy-source');
  assert.equal(freshJson.targetDir, paths.canonicalDataDir);
  assert.equal(existsSync(paths.canonicalDataDir), false);
  assert.deepEqual(snapshot(root), beforeDefault, 'fresh default plan must be side-effect free');

  writeAt(defaultLegacyDir, 'only-safe.txt', 'synthetic default-path fixture\n', 0o600);
  const beforeDefaultWithLegacy = snapshot(root);
  const defaultPlan = runCli(['migrate-data', '--json'], env);
  assert.equal(defaultPlan.code, 0, defaultPlan.stderr);
  assert.equal(defaultPlan.stderr, '');
  const defaultJson = parseJson(defaultPlan, 'default plan json');
  assert.equal(defaultJson.mode, 'plan');
  assert.equal(defaultJson.status, 'ready');
  assert.equal(defaultJson.sourceKind, 'legacy-default');
  assert.equal(defaultJson.sourceDir, defaultLegacyDir);
  assert.equal(defaultJson.targetDir, paths.canonicalDataDir);
  assert.equal(defaultJson.targetState, 'absent');
  assert.equal(defaultJson.counts.files, 1);
  assert.deepEqual(defaultJson.entries.map((entry) => entry.path), ['only-safe.txt']);
  assertNoSyntheticSecret(defaultPlan, 'default plan json');
  assert.equal(existsSync(paths.canonicalDataDir), false, 'default plan must not create the canonical target');
  assert.deepEqual(snapshot(root), beforeDefaultWithLegacy, 'default plan must be side-effect free');

  // An explicit data-dir override is honoured read-only: the helper reports
  // explicit-data-dir-in-use instead of inventing a default-path migration.
  const overrideDir = join(root, 'override-data');
  const overridePlan = runCli(['migrate-data', '--json'], { ...env, VANTHOR_DATA_DIR: overrideDir });
  assert.equal(overridePlan.code, 0, overridePlan.stderr);
  assert.equal(overridePlan.stderr, '');
  const overrideJson = parseJson(overridePlan, 'override default plan json');
  assert.equal(overrideJson.mode, 'plan');
  assert.equal(overrideJson.status, 'explicit-data-dir-in-use');
  assert.equal(overrideJson.dataDir, overrideDir);
  assert.equal(overrideJson.dataDirSource, 'VANTHOR_DATA_DIR');
  assert.equal(existsSync(overrideDir), false);
  assert.deepEqual(snapshot(root), beforeDefaultWithLegacy, 'override default plan must be side-effect free');
});

test('invalid and unconfirmed apply arguments are refused before any filesystem effect', (t) => {
  const root = tempRoot(t, 'invalid');
  const env = cliEnv(root);
  const legacyDir = makeLegacy(root);
  const target = join(root, 'target');
  const before = snapshot(root);

  const cases = [
    {
      label: 'apply missing --yes',
      args: ['migrate-data', '--apply', '--source', legacyDir, '--target', target, '--json'],
      pattern: /--yes/,
      reasonCode: 'migration-confirmation-required',
    },
    {
      label: 'apply missing explicit paths',
      args: ['migrate-data', '--apply', '--json'],
      pattern: /explicit --source/,
    },
    {
      label: 'apply partial explicit paths',
      args: ['migrate-data', '--apply', '--yes', '--source', legacyDir, '--json'],
      pattern: /must be supplied together/,
    },
    {
      label: 'plan partial explicit paths',
      args: ['migrate-data', '--plan', '--source', legacyDir, '--json'],
      pattern: /must be supplied together/,
    },
    {
      label: 'yes without apply',
      args: ['migrate-data', '--plan', '--source', legacyDir, '--target', target, '--yes', '--json'],
      pattern: /--yes is only valid together with --apply/,
    },
    {
      label: 'plan and apply together',
      args: ['migrate-data', '--plan', '--apply', '--source', legacyDir, '--target', target, '--yes', '--json'],
      pattern: /not both/,
    },
    {
      label: 'relative source',
      args: ['migrate-data', '--plan', '--source', 'relative/source', '--target', target, '--json'],
      pattern: /absolute directory path/,
    },
    {
      label: 'tilde source is not expanded',
      args: ['migrate-data', '--plan', '--source', '~/legacy', '--target', target, '--json'],
      pattern: /absolute directory path/,
    },
    {
      label: 'destructive force flag',
      args: ['migrate-data', '--apply', '--source', legacyDir, '--target', target, '--yes', '--force', '--json'],
      pattern: /--force is only valid with stop or restart/,
    },
    {
      label: 'runtime port flag',
      args: ['migrate-data', '--plan', '--source', legacyDir, '--target', target, '--port', '0', '--json'],
      pattern: /--port is not valid/,
    },
    {
      label: 'extra positional',
      args: ['migrate-data', '--plan', '--source', legacyDir, '--target', target, 'extra', '--json'],
      pattern: /Unexpected extra argument/,
    },
    {
      label: 'empty source value',
      args: ['migrate-data', '--plan', '--source=', '--target', target, '--json'],
      pattern: /--source requires/,
    },
  ];
  for (const entry of cases) {
    const result = runCli(entry.args, env);
    assert.equal(result.code, 2, `${entry.label}: expected usage exit 2; stdout=${result.stdout} stderr=${result.stderr}`);
    assert.equal(result.stderr, '', `${entry.label}: --json errors stay on stdout`);
    const payload = parseJson(result, entry.label);
    assert.equal(payload.ok, false, entry.label);
    assert.equal(payload.code, 2, entry.label);
    assert.match(payload.error, entry.pattern, entry.label);
    if (entry.reasonCode) assert.equal(payload.reasonCode, entry.reasonCode, entry.label);
    assertNoSyntheticSecret(result, entry.label);
  }
  assert.equal(existsSync(target), false, 'refused arguments must not create the target');
  assert.deepEqual(snapshot(root), before, 'refused arguments must not write anything');
});

test('confirmed apply makes a verified copy, preserves the legacy source, is idempotent and prints no secrets', (t) => {
  const root = tempRoot(t, 'apply');
  const env = cliEnv(root);
  const legacyDir = makeLegacy(root);
  const target = join(root, 'target');
  const sourceBefore = snapshot(legacyDir);

  const applied = runCli(['migrate-data', '--apply', '--yes', '--source', legacyDir, '--target', target, '--json'], env);
  assert.equal(applied.code, 0, `${applied.stdout}\n${applied.stderr}`);
  assert.equal(applied.stderr, '');
  const result = parseJson(applied, 'apply json');
  assert.equal(result.ok, true);
  assert.equal(result.command, 'migrate-data');
  assert.equal(result.mode, 'apply');
  assert.equal(result.applied, true);
  assert.equal(result.exitCode, 0);
  assert.equal(result.cliVersion, VERSION);
  assert.equal(result.schema, 'vanthor.data-compat.execution.v1');
  assert.equal(result.version, 1);
  assert.equal(result.status, 'migrated');
  assert.equal(result.migrated, true);
  assert.equal(result.verified, true);
  assert.equal(result.phase, 'complete');
  assert.equal(result.code, null);
  assert.match(result.planId, /^mig_[0-9a-f]{24}$/);
  assert.equal(result.sourceDir, legacyDir);
  assert.equal(result.targetDir, target);
  assert.equal(result.counts.files, SAFE_FILES.length);
  assert.equal(result.counts.directories, SAFE_DIRS.length);
  assert.equal(result.counts.copied, SAFE_FILES.length);
  assert.equal(result.counts.verifiedExisting, 0);
  assert.equal(result.counts.excluded, result.plan.counts.excluded);
  assert.equal(result.plan.status, 'ready');
  assertNoSyntheticSecret(applied, 'apply json');

  assert.equal(existsSync(target), true, 'apply should create the verified target');
  assert.equal(typeof result.journalPath, 'string');
  assert.equal(existsSync(result.journalPath), true, 'completed journal should exist beside the target');
  assert.equal(dirname(result.journalPath), root, 'journal should live beside the target');
  const journalText = readFileSync(result.journalPath, 'utf8');
  assert.equal(journalText.includes(SECRET_MARKER), false, 'journal must not contain synthetic secret markers');
  const journal = JSON.parse(journalText);
  assert.equal(journal.phase, 'complete');
  assert.equal(journal.planId, result.planId);

  // Legacy source: exact bytes, modes and mtimes stay untouched.
  assert.deepEqual(snapshot(legacyDir), sourceBefore, 'apply must preserve the legacy source byte-for-byte');

  // Target: every safe file matches content+mode; no secret path or content appears.
  for (const [rel, content, mode] of SAFE_FILES) {
    const abs = join(target, ...rel.split('/'));
    assert.equal(existsSync(abs), true, `missing copied file ${rel}`);
    const copied = readFileSync(abs);
    const expected = Buffer.isBuffer(content) ? content : Buffer.from(content);
    assert.deepEqual(copied, expected, `content mismatch for ${rel}`);
    assert.equal(statSync(abs).mode & 0o777, mode, `mode mismatch for ${rel}`);
  }
  for (const rel of SAFE_DIRS) assert.equal(statSync(join(target, ...rel.split('/'))).isDirectory(), true, `missing copied dir ${rel}`);
  assert.equal(statSync(join(target, 'attachments')).mode & 0o777, 0o750);
  assert.equal(statSync(join(target, 'empty-dir')).mode & 0o777, 0o750);
  for (const secret of ['.env', 'credentials.json', 'secrets', 'private.pem', '.ssh', 'attachments/.env.local']) {
    assert.equal(existsSync(join(target, ...secret.split('/'))), false, `secret path was copied: ${secret}`);
  }
  const targetEntries = Object.keys(snapshot(target)).sort();
  const expectedEntries = [...SAFE_FILES.map(([rel]) => rel), ...SAFE_DIRS].sort();
  assert.deepEqual(targetEntries, expectedEntries, 'target should contain exactly the safe manifest entries');
  for (const rel of targetEntries) {
    const abs = join(target, ...rel.split('/'));
    if (statSync(abs).isFile()) assert.equal(readFileSync(abs).toString('latin1').includes(SECRET_MARKER), false, `secret content leaked into ${rel}`);
  }

  // A second identical apply is an idempotent no-op: target unchanged, source unchanged.
  const targetAfterFirst = snapshot(target);
  const again = runCli(['migrate-data', '--apply', '--yes', '--source', legacyDir, '--target', target, '--json'], env);
  assert.equal(again.code, 0, `${again.stdout}\n${again.stderr}`);
  assert.equal(again.stderr, '');
  const repeat = parseJson(again, 'repeat apply json');
  assert.equal(repeat.ok, true);
  assert.equal(repeat.status, 'already-migrated');
  assert.equal(repeat.applied, false);
  assert.equal(repeat.migrated, false);
  assert.equal(repeat.verified, true);
  assert.equal(repeat.exitCode, 0);
  assert.equal(repeat.planId, result.planId);
  assert.equal(repeat.counts.copied, 0);
  assert.equal(repeat.counts.verifiedExisting, SAFE_FILES.length);
  assertNoSyntheticSecret(again, 'repeat apply json');
  assert.deepEqual(snapshot(target), targetAfterFirst, 'idempotent apply must not rewrite the target');
  assert.deepEqual(snapshot(legacyDir), sourceBefore, 'idempotent apply must still preserve the legacy source');
});

test('foreign non-empty targets and unsafe source content are refused with helper codes and no damage', (t) => {
  const root = tempRoot(t, 'refuse');
  const env = cliEnv(root);
  const legacyDir = makeLegacy(root, join(root, 'legacy-a', 'data'));
  const sourceBefore = snapshot(legacyDir);

  // Foreign non-empty target: refused, left byte-for-byte untouched.
  const foreignTarget = join(root, 'foreign-target');
  mkdirAt(foreignTarget, 'nested');
  writeAt(foreignTarget, 'keep.txt', 'foreign user data that must survive\n', 0o600);
  writeAt(foreignTarget, 'nested/also-keep.txt', 'more foreign data\n', 0o640);
  const foreignBefore = snapshot(foreignTarget);
  const foreign = runCli(['migrate-data', '--apply', '--yes', '--source', legacyDir, '--target', foreignTarget, '--json'], env);
  assert.equal(foreign.code, 4, `${foreign.stdout}\n${foreign.stderr}`);
  assert.equal(foreign.stderr, '');
  const foreignJson = parseJson(foreign, 'foreign target json');
  assert.equal(foreignJson.ok, false);
  assert.equal(foreignJson.mode, 'apply');
  assert.equal(foreignJson.applied, false);
  assert.equal(foreignJson.migrated, false);
  assert.equal(foreignJson.exitCode, 4);
  assert.equal(foreignJson.status, 'blocked');
  assert.equal(foreignJson.code, 'ERR_TARGET_NOT_EMPTY');
  assert.equal(foreignJson.plan.status, 'ready');
  assertNoSyntheticSecret(foreign, 'foreign target json');
  assert.deepEqual(snapshot(foreignTarget), foreignBefore, 'foreign target must not be modified');
  assert.deepEqual(snapshot(legacyDir), sourceBefore, 'legacy source must not be modified on refusal');

  // Explicit symlinked source root: blocked without being followed.
  const sourceLink = join(root, 'legacy-link');
  symlinkSync(legacyDir, sourceLink);
  const targetLinkTest = join(root, 'target-link-test');
  const linkPlan = runCli(['migrate-data', '--plan', '--source', sourceLink, '--target', targetLinkTest, '--json'], env);
  assert.equal(linkPlan.code, 4, `${linkPlan.stdout}\n${linkPlan.stderr}`);
  const linkJson = parseJson(linkPlan, 'symlink source plan');
  assert.equal(linkJson.ok, false);
  assert.equal(linkJson.mode, 'plan');
  assert.equal(linkJson.status, 'blocked');
  assert.equal(linkJson.code, 'ERR_SYMLINK_REFUSED');
  assert.equal(linkJson.exitCode, 4);
  assert.equal(existsSync(targetLinkTest), false);
  assertNoSyntheticSecret(linkPlan, 'symlink source plan');

  // Symlink inside the tree: the whole plan is blocked and the link is never followed.
  const symlinkedTree = join(root, 'legacy-symlink-entry');
  writeAt(symlinkedTree, 'safe.txt', 'safe before the symlink\n', 0o600);
  const outside = writeAt(root, 'outside-secret.txt', `outside ${SECRET_MARKER}\n`, 0o600);
  symlinkSync(outside, join(symlinkedTree, 'escape.txt'));
  const beforeSymlinked = snapshot(symlinkedTree);
  const symlinkTarget = join(root, 'target-symlink-entry');
  const entryPlan = runCli(['migrate-data', '--plan', '--source', symlinkedTree, '--target', symlinkTarget, '--json'], env);
  assert.equal(entryPlan.code, 4, `${entryPlan.stdout}\n${entryPlan.stderr}`);
  const entryJson = parseJson(entryPlan, 'symlink entry plan');
  assert.equal(entryJson.status, 'blocked');
  assert.equal(entryJson.code, 'ERR_SYMLINK_REFUSED');
  assert.ok(Array.isArray(entryJson.blocked));
  assert.ok(entryJson.blocked.some((entry) => entry.path === 'escape.txt' && entry.code === 'ERR_SYMLINK_REFUSED'));
  assertNoSyntheticSecret(entryPlan, 'symlink entry plan');
  assert.deepEqual(snapshot(symlinkedTree), beforeSymlinked);
  assert.equal(existsSync(symlinkTarget), false);

  // Traversal-shaped relative name (backslash is rejected before any join).
  if (process.platform !== 'win32') {
    const traversalTree = join(root, 'legacy-traversal');
    writeAt(traversalTree, 'good.txt', 'good\n', 0o600);
    writeFileSync(join(traversalTree, 'bad\\name.txt'), 'traversal-shaped name\n');
    const traversalTarget = join(root, 'target-traversal');
    const traversalPlan = runCli(['migrate-data', '--plan', '--source', traversalTree, '--target', traversalTarget, '--json'], env);
    assert.equal(traversalPlan.code, 4, `${traversalPlan.stdout}\n${traversalPlan.stderr}`);
    const traversalJson = parseJson(traversalPlan, 'traversal plan');
    assert.equal(traversalJson.status, 'blocked');
    assert.equal(traversalJson.code, 'ERR_TRAVERSAL_REFUSED');
    assert.ok(traversalJson.blocked.some((entry) => entry.code === 'ERR_TRAVERSAL_REFUSED'));
    assertNoSyntheticSecret(traversalPlan, 'traversal plan');
    assert.equal(existsSync(traversalTarget), false);
  }
});

test('live lock, stale lock reclaim, staging conflict and corrupt journal surface helper errors safely', (t) => {
  // --- live lock: refused with code + lockPath; lock and target untouched ---
  const liveRoot = tempRoot(t, 'live-lock');
  const liveEnv = cliEnv(liveRoot);
  const liveLegacy = makeLegacy(liveRoot, join(liveRoot, 'legacy', 'data'));
  const liveSourceBefore = snapshot(liveLegacy);
  const liveTarget = join(liveRoot, 'target');
  const liveWork = vanthorCompatWorkPaths(liveTarget);
  mkdirSync(liveWork.workDir, { recursive: true });
  const liveLockDocument = JSON.stringify({ pid: process.pid, planId: 'synthetic-live-lock', at: new Date().toISOString() });
  writeFileSync(liveWork.lockPath, liveLockDocument, { mode: 0o600 });
  const live = runCli(['migrate-data', '--apply', '--yes', '--source', liveLegacy, '--target', liveTarget, '--json'], liveEnv);
  assert.equal(live.code, 4, `${live.stdout}\n${live.stderr}`);
  assert.equal(live.stderr, '');
  const liveJson = parseJson(live, 'live lock json');
  assert.equal(liveJson.ok, false);
  assert.equal(liveJson.applied, false);
  assert.equal(liveJson.migrated, false);
  assert.equal(liveJson.status, 'locked');
  assert.equal(liveJson.code, 'ERR_MIGRATION_LOCKED');
  assert.equal(liveJson.exitCode, 4);
  assert.equal(liveJson.lockPath, liveWork.lockPath);
  assert.equal(typeof liveJson.planId, 'string');
  assertNoSyntheticSecret(live, 'live lock json');
  assert.equal(readFileSync(liveWork.lockPath, 'utf8'), liveLockDocument, 'a live lock must not be overwritten or removed');
  assert.equal(existsSync(liveTarget), false);
  assert.deepEqual(snapshot(liveLegacy), liveSourceBefore);
  unlinkSync(liveWork.lockPath);

  // --- stale lock: recorded PID is dead, so the helper reclaims it and succeeds ---
  const dead = deadPid();
  const staleDocument = JSON.stringify({ pid: dead, planId: 'synthetic-stale-lock', at: new Date().toISOString() });
  writeFileSync(liveWork.lockPath, staleDocument, { mode: 0o600 });
  const reclaimed = runCli(['migrate-data', '--apply', '--yes', '--source', liveLegacy, '--target', liveTarget, '--json'], liveEnv);
  assert.equal(reclaimed.code, 0, `${reclaimed.stdout}\n${reclaimed.stderr}`);
  assert.equal(reclaimed.stderr, '');
  const reclaimedJson = parseJson(reclaimed, 'reclaimed stale lock json');
  assert.equal(reclaimedJson.ok, true);
  assert.equal(reclaimedJson.status, 'migrated');
  assert.equal(reclaimedJson.applied, true);
  assert.equal(reclaimedJson.verified, true);
  assert.equal(existsSync(liveWork.lockPath), false, 'the helper should release its acquired lock');
  assert.deepEqual(snapshot(liveLegacy), liveSourceBefore);
  assert.equal(existsSync(join(liveTarget, 'shall-control-center.db')), true);

  // --- partial restart conflict: staging exists without its journal -> safe refusal + human summary ---
  const partialRoot = tempRoot(t, 'partial');
  const partialEnv = cliEnv(partialRoot);
  const partialLegacy = makeLegacy(partialRoot, join(partialRoot, 'legacy', 'data'));
  const partialSourceBefore = snapshot(partialLegacy);
  const partialTarget = join(partialRoot, 'target');
  const partialWork = vanthorCompatWorkPaths(partialTarget);
  mkdirSync(partialWork.stagingPath, { recursive: true });
  writeAt(partialWork.stagingPath, 'partial-from-interrupted-run.bin', 'synthetic partial staging content\n', 0o600);
  const partialStagingBefore = snapshot(partialWork.stagingPath);
  const partial = runCli(['migrate-data', '--apply', '--yes', '--source', partialLegacy, '--target', partialTarget, '--json'], partialEnv);
  assert.equal(partial.code, 4, `${partial.stdout}\n${partial.stderr}`);
  assert.equal(partial.stderr, '');
  const partialJson = parseJson(partial, 'staging conflict json');
  assert.equal(partialJson.ok, false);
  assert.equal(partialJson.applied, false);
  assert.equal(partialJson.migrated, false);
  assert.equal(partialJson.status, 'blocked');
  assert.equal(partialJson.code, 'ERR_STAGING_CONFLICT');
  assert.equal(partialJson.exitCode, 4);
  assert.equal(partialJson.journalPath, partialWork.journalPath);
  assert.equal(partialJson.phase, 'preflight');
  assertNoSyntheticSecret(partial, 'staging conflict json');
  assert.equal(existsSync(partialTarget), false);
  assert.deepEqual(snapshot(partialWork.stagingPath), partialStagingBefore, 'partial staging must be left in place for the operator');
  assert.deepEqual(snapshot(partialLegacy), partialSourceBefore);

  const partialHuman = runCli(['migrate-data', '--apply', '--yes', '--source', partialLegacy, '--target', partialTarget], partialEnv);
  assert.equal(partialHuman.code, 4);
  assert.equal(partialHuman.stdout, '');
  assert.match(partialHuman.stderr, /status: blocked/);
  assert.match(partialHuman.stderr, /code: ERR_STAGING_CONFLICT/);
  assert.match(partialHuman.stderr, /phase: preflight/);
  assert.match(partialHuman.stderr, /journal: /);
  assert.match(partialHuman.stderr, /staging\/journal work is preserved|helper work files beside the target were left in place/i);
  assertNoSyntheticSecret(partialHuman, 'staging conflict human');
  assert.equal(existsSync(partialTarget), false);

  // --- corrupt journal: surfaced without overwriting the journal or target ---
  const corruptRoot = tempRoot(t, 'corrupt-journal');
  const corruptEnv = cliEnv(corruptRoot);
  const corruptLegacy = makeLegacy(corruptRoot, join(corruptRoot, 'legacy', 'data'));
  const corruptTarget = join(corruptRoot, 'target');
  const corruptWork = vanthorCompatWorkPaths(corruptTarget);
  mkdirSync(corruptWork.workDir, { recursive: true });
  writeFileSync(corruptWork.journalPath, '{"schema":"not-a-real-journal"\n', { mode: 0o600 });
  const corrupt = runCli(['migrate-data', '--apply', '--yes', '--source', corruptLegacy, '--target', corruptTarget, '--json'], corruptEnv);
  assert.equal(corrupt.code, 4, `${corrupt.stdout}\n${corrupt.stderr}`);
  const corruptJson = parseJson(corrupt, 'corrupt journal json');
  assert.equal(corruptJson.ok, false);
  assert.equal(corruptJson.status, 'blocked');
  assert.equal(corruptJson.code, 'ERR_JOURNAL_CORRUPT');
  assert.equal(corruptJson.exitCode, 4);
  assert.equal(corruptJson.journalPath, corruptWork.journalPath);
  assertNoSyntheticSecret(corrupt, 'corrupt journal json');
  assert.equal(readFileSync(corruptWork.journalPath, 'utf8'), '{"schema":"not-a-real-journal"\n');
  assert.equal(existsSync(corruptTarget), false);
});
