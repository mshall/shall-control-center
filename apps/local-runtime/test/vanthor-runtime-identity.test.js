// VANTHOR-RUNTIME-IDENTITY — canonical Vanthor runtime identity, CLI aliases,
// environment prefix precedence, package metadata and secret-safe behaviour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SAFE_ENV_ALIAS_SUFFIXES, STABLE_IDENTITY_ENV_SUFFIXES, acceptedHealthAppNames, arabic,
  canonicalIdentity, channelAppNames, classifyEnvSuffix, cliCommands, cliInvokedAs,
  cliVersionText, descriptor, displayName, envAliases, envPrefix, isAcceptedHealthAppName,
  isSecretEnvSuffix,
  legacyAliasNotice, legacyAliases, legacyEnvPrefix, machineId, oldName, positioning, productName,
  resolveEnv, resolveEnvEntry, tagline, uppercase, userAgent,
} from '../src/vanthorIdentity.js';
import {
  VERSION, parsePortFromServerLog, resolveHost, resolvePaths, resolveProfile,
} from '../../../scripts/shall.mjs';
import { resolveDataDir } from '../src/brand.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNTIME_ROOT = resolve(HERE, '..');
const REPO_ROOT = resolve(HERE, '../../..');
const ROOT_PACKAGE_PATH = join(REPO_ROOT, 'package.json');
const LOCK_PATH = join(REPO_ROOT, 'package-lock.json');
const RUNTIME_PACKAGE_PATH = join(RUNTIME_ROOT, 'package.json');
const LAUNCHER = join(RUNTIME_ROOT, 'bin', 'vanthor.mjs');
const CLI_MODULE = join(REPO_ROOT, 'scripts', 'shall.mjs');

const ROOT_PACKAGE = JSON.parse(readFileSync(ROOT_PACKAGE_PATH, 'utf8'));
const RUNTIME_PACKAGE = JSON.parse(readFileSync(RUNTIME_PACKAGE_PATH, 'utf8'));

function runNode(scriptPath, args, env = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? tmpdir(), ...env },
  });
}

function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('canonical identity is Vanthor with legacy aliases kept for compatibility', () => {
  assert.equal(productName, 'Vanthor');
  assert.equal(displayName, 'Vanthor');
  assert.equal(uppercase, 'VANTHOR');
  assert.equal(machineId, 'vanthor');
  assert.equal(arabic, 'فانثور');
  assert.equal(oldName, 'Shall Control Center');
  assert.equal(tagline, 'Intelligence. Under Your Command.');
  assert.equal(positioning, 'The Unified AI Operating Platform');
  assert.equal(descriptor, 'Personal AI Engineering Operating System');
  assert.notEqual(tagline, descriptor, 'the former descriptor is not the canonical tagline');

  assert.ok(Object.isFrozen(canonicalIdentity));
  assert.deepEqual({ ...canonicalIdentity }, {
    productName: 'Vanthor',
    displayName: 'Vanthor',
    uppercase: 'VANTHOR',
    machineId: 'vanthor',
    arabic: 'فانثور',
    tagline,
    positioning,
    descriptor,
    oldName: 'Shall Control Center',
  });

  assert.ok(Object.isFrozen(legacyAliases));
  assert.equal(legacyAliases.oldName, 'Shall Control Center');
  assert.equal(legacyAliases.command, 'shall-control-center');
  assert.equal(legacyAliases.envPrefix, 'SHALL_');
  assert.equal(legacyAliases.packageScope, '@shall/*');
  assert.deepEqual(cliCommands, ['vanthor', 'shall-control-center']);

  assert.equal(envPrefix, 'VANTHOR_');
  assert.equal(legacyEnvPrefix, 'SHALL_');
});

test('root and runtime package metadata is canonical; workspaces and @shall scopes are intact', () => {
  assert.equal(ROOT_PACKAGE.name, 'vanthor');
  assert.equal(ROOT_PACKAGE.displayName, 'Vanthor');
  assert.match(ROOT_PACKAGE.description, /^Vanthor\b/);
  assert.match(ROOT_PACKAGE.description, /The Unified AI Operating Platform/);
  assert.match(ROOT_PACKAGE.description, /Intelligence\. Under Your Command\./);
  assert.doesNotMatch(ROOT_PACKAGE.description, /\bShall\b|Control Center/, 'current package description must not carry the legacy name as a subtitle');
  assert.equal(ROOT_PACKAGE.private, true);
  assert.equal(ROOT_PACKAGE.version, VERSION);
  assert.deepEqual(ROOT_PACKAGE.workspaces, ['packages/*', 'apps/*']);
  assert.equal(ROOT_PACKAGE.type, 'module');

  assert.deepEqual(Object.keys(ROOT_PACKAGE.bin).sort(), ['shall-control-center', 'vanthor']);
  assert.equal(ROOT_PACKAGE.bin.vanthor, ROOT_PACKAGE.bin['shall-control-center']);
  assert.equal(realpathSync(resolve(REPO_ROOT, ROOT_PACKAGE.bin.vanthor)), realpathSync(LAUNCHER));
  assert.ok((statSync(LAUNCHER).mode & 0o111) !== 0, 'launcher must be executable');
  assert.match(readFileSync(LAUNCHER, 'utf8').split('\n')[0], /^#!\/usr\/bin\/env node/);

  assert.equal(RUNTIME_PACKAGE.name, '@shall/local-runtime');
  assert.equal(RUNTIME_PACKAGE.version, ROOT_PACKAGE.version);
  assert.match(RUNTIME_PACKAGE.description, /^Vanthor\b/);
  assert.deepEqual(RUNTIME_PACKAGE.bin, {
    vanthor: './bin/vanthor.mjs',
    'shall-control-center': './bin/vanthor.mjs',
  });
  assert.equal(realpathSync(resolve(RUNTIME_ROOT, RUNTIME_PACKAGE.bin.vanthor)), realpathSync(LAUNCHER));
  assert.equal(realpathSync(resolve(RUNTIME_ROOT, RUNTIME_PACKAGE.bin['shall-control-center'])), realpathSync(LAUNCHER));

  // Internal package names and scopes are deliberately NOT renamed in this slice.
  let workspaceCount = 0;
  for (const parent of ['packages', 'apps']) {
    for (const entry of readdirSync(join(REPO_ROOT, parent), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkg = JSON.parse(readFileSync(join(REPO_ROOT, parent, entry.name, 'package.json'), 'utf8'));
      assert.match(pkg.name, /^@shall\//, `${parent}/${entry.name} must keep its @shall scope`);
      workspaceCount += 1;
    }
  }
  assert.ok(workspaceCount > 20, `expected the workspace packages to still be present, found ${workspaceCount}`);

  const lock = JSON.parse(readFileSync(LOCK_PATH, 'utf8'));
  assert.equal(lock.name, 'vanthor');
  assert.equal(lock.packages[''].name, 'vanthor');
  assert.deepEqual(lock.packages[''].workspaces, ROOT_PACKAGE.workspaces);
  assert.deepEqual(lock.packages[''].dependencies, ROOT_PACKAGE.dependencies);
  assert.deepEqual(lock.packages[''].bin, ROOT_PACKAGE.bin);
  assert.equal(lock.packages['apps/local-runtime'].name, '@shall/local-runtime');
  assert.deepEqual(lock.packages['apps/local-runtime'].bin, {
    vanthor: 'bin/vanthor.mjs',
    'shall-control-center': 'bin/vanthor.mjs',
  });
});

test('envAliases yields the canonical name first and accepts a bare suffix or either full name', () => {
  const expected = ['VANTHOR_DATA_DIR', 'SHALL_DATA_DIR'];
  assert.deepEqual(envAliases('DATA_DIR'), expected);
  assert.deepEqual(envAliases('VANTHOR_DATA_DIR'), expected);
  assert.deepEqual(envAliases('SHALL_DATA_DIR'), expected);
  assert.ok(Object.isFrozen(envAliases('DATA_DIR')));

  for (const bad of ['', 'data dir', 'vanthor_data_dir', 'SHALL_', null, 42]) {
    assert.throws(() => envAliases(bad), TypeError, `invalid suffix ${JSON.stringify(bad)} must be rejected`);
  }
});

test('envAliases is default-deny: only the six explicit safe suffixes alias; secret-like and stable-identity suffixes refused', () => {
  assert.ok(Object.isFrozen(SAFE_ENV_ALIAS_SUFFIXES));
  assert.deepEqual([...SAFE_ENV_ALIAS_SUFFIXES].sort(), ['DATA_DIR', 'HOST', 'LOG_DIR', 'PROFILE_CONFIG', 'RUN_DIR', 'STATE_DIR']);
  for (const suffix of SAFE_ENV_ALIAS_SUFFIXES) {
    assert.deepEqual(envAliases(suffix), [`VANTHOR_${suffix}`, `SHALL_${suffix}`]);
    assert.deepEqual(envAliases(`VANTHOR_${suffix}`), [`VANTHOR_${suffix}`, `SHALL_${suffix}`]);
    assert.deepEqual(envAliases(`SHALL_${suffix}`), [`VANTHOR_${suffix}`, `SHALL_${suffix}`]);
    assert.equal(classifyEnvSuffix(suffix), 'aliasable', suffix);
    assert.equal(isSecretEnvSuffix(suffix), false, suffix);
  }

  assert.ok(Object.isFrozen(STABLE_IDENTITY_ENV_SUFFIXES));
  for (const suffix of STABLE_IDENTITY_ENV_SUFFIXES) {
    assert.equal(classifyEnvSuffix(suffix), 'stable-identity', suffix);
    assert.throws(() => envAliases(suffix), TypeError, `${suffix} must be refused`);
    assert.throws(() => envAliases(`SHALL_${suffix}`), TypeError, `${suffix} must be refused by full name too`);
  }
  assert.equal(isSecretEnvSuffix('GOOGLE_CLIENT_SECRET'), true);

  const secretLike = [
    'API_TOKEN', 'TOKEN', 'PASSWORD', 'PASSWD', 'PASSPHRASE', 'PWD', 'SECRET', 'KEY', 'API_KEY',
    'APIKEY', 'CREDENTIALS', 'COOKIE', 'AUTH', 'PRIVATE_KEY', 'DB_PASSWORD', 'SIGNING_SECRET',
    'AWS_SECRET_ACCESS_KEY',
  ];
  for (const suffix of secretLike) {
    assert.equal(isSecretEnvSuffix(suffix), true, suffix);
    assert.equal(classifyEnvSuffix(suffix), 'secret', suffix);
    assert.throws(() => envAliases(suffix), TypeError, `${suffix} must be refused`);
  }
  // Default-deny applies to every name not explicitly allowlisted, even a harmless-looking one.
  assert.equal(classifyEnvSuffix('PORT'), 'aliasable');
  assert.throws(() => envAliases('PORT'), TypeError);

  // Refusal happens before any environment object/value is touched.
  let reads = 0;
  const env = new Proxy({ VANTHOR_API_TOKEN: 'SYNTHETIC-sentinel', SHALL_API_TOKEN: 'SYNTHETIC-sentinel' }, {
    get() { reads += 1; return undefined; },
    has() { reads += 1; return false; },
    ownKeys() { reads += 1; return []; },
  });
  for (const suffix of ['API_TOKEN', 'GOOGLE_CLIENT_SECRET', 'KEYCHAIN_CHANNEL', 'PORT']) {
    assert.throws(() => resolveEnv(env, suffix), TypeError);
    assert.throws(() => resolveEnvEntry(env, suffix), TypeError);
  }
  assert.equal(reads, 0, 'a refused suffix must not read any env value');
});

test('resolveEnv: canonical wins, legacy falls back, explicit empty never falls through', () => {
  assert.equal(resolveEnv({ VANTHOR_DATA_DIR: '/canonical', SHALL_DATA_DIR: '/legacy' }, 'DATA_DIR'), '/canonical');
  assert.equal(resolveEnv({ SHALL_DATA_DIR: '/legacy' }, 'DATA_DIR'), '/legacy');
  assert.equal(resolveEnv({}, 'DATA_DIR'), undefined);
  assert.equal(resolveEnv({}, 'DATA_DIR', '/fallback'), '/fallback');
  assert.equal(resolveEnv({ VANTHOR_DATA_DIR: '', SHALL_DATA_DIR: '/legacy' }, 'DATA_DIR'), '');
  assert.equal(resolveEnv({ VANTHOR_DATA_DIR: '', SHALL_DATA_DIR: '/legacy' }, 'DATA_DIR', '/fallback'), '');

  const canonical = resolveEnvEntry({ VANTHOR_DATA_DIR: '/canonical', SHALL_DATA_DIR: '/legacy' }, 'DATA_DIR');
  assert.equal(canonical.source, 'canonical');
  assert.equal(canonical.value, '/canonical');
  assert.equal(canonical.key, 'VANTHOR_DATA_DIR');
  assert.equal(canonical.canonicalKey, 'VANTHOR_DATA_DIR');
  assert.equal(canonical.legacyKey, 'SHALL_DATA_DIR');
  assert.deepEqual(Object.keys(canonical).sort(), ['canonicalKey', 'key', 'legacyKey', 'source', 'value']);

  const legacy = resolveEnvEntry({ SHALL_DATA_DIR: '/legacy' }, 'DATA_DIR');
  assert.equal(legacy.source, 'legacy');
  assert.equal(legacy.key, 'SHALL_DATA_DIR');
  assert.equal(legacy.value, '/legacy');

  const empty = resolveEnvEntry({ VANTHOR_DATA_DIR: '', SHALL_DATA_DIR: '/legacy' }, 'DATA_DIR');
  assert.equal(empty.source, 'canonical');
  assert.equal(empty.value, '');
  assert.equal(empty.key, 'VANTHOR_DATA_DIR');

  assert.equal(resolveEnvEntry({}, 'DATA_DIR').source, 'unset');
  assert.equal(resolveEnvEntry({}, 'DATA_DIR', '').source, 'default');

  // The helper is pure: it never mutates the object and ignores prototype keys.
  const env = { VANTHOR_DATA_DIR: '/canonical', SHALL_DATA_DIR: '/legacy', UNRELATED_TOKEN: 'keep-out-of-helper' };
  const before = { ...env };
  assert.equal(resolveEnv(env, 'DATA_DIR'), '/canonical');
  assert.deepEqual(env, before);
  const entry = resolveEnvEntry(env, 'DATA_DIR');
  assert.equal(JSON.stringify(entry).includes('keep-out-of-helper'), false);

  const inherited = Object.create({ VANTHOR_DATA_DIR: '/proto', SHALL_DATA_DIR: '/proto' });
  assert.equal(resolveEnv(inherited, 'DATA_DIR'), undefined);
  assert.equal(resolveEnv({ VANTHOR_DATA_DIR: undefined, SHALL_DATA_DIR: '/legacy' }, 'DATA_DIR'), '/legacy');
});

test('resolvePaths, resolveHost and resolveProfile honor VANTHOR_* first with legacy SHALL_* fallback', () => {
  const canonical = resolvePaths({ VANTHOR_DATA_DIR: '/tmp/vanthor-identity-canonical/data', SHALL_DATA_DIR: '/tmp/vanthor-identity-legacy/data' });
  assert.equal(canonical.dataDir, '/tmp/vanthor-identity-canonical/data');
  assert.equal(canonical.runDir, '/tmp/vanthor-identity-canonical/data/run');
  assert.equal(canonical.logDir, '/tmp/vanthor-identity-canonical/data/logs');
  assert.equal(canonical.pidFile, '/tmp/vanthor-identity-canonical/data/run/local-runtime.json');

  const legacyOnly = resolvePaths({ SHALL_DATA_DIR: '/tmp/vanthor-identity-legacy/data' });
  assert.equal(legacyOnly.dataDir, '/tmp/vanthor-identity-legacy/data');
  assert.equal(legacyOnly.runDir, '/tmp/vanthor-identity-legacy/data/run');

  const canonicalState = resolvePaths({ VANTHOR_STATE_DIR: '/tmp/vanthor-identity-state', SHALL_STATE_DIR: '/tmp/vanthor-identity-state-legacy' });
  assert.equal(canonicalState.dataDir, '/tmp/vanthor-identity-state/data');
  assert.equal(canonicalState.runDir, '/tmp/vanthor-identity-state/run');

  const dirs = resolvePaths({
    VANTHOR_DATA_DIR: '/tmp/vanthor-identity-data',
    SHALL_RUN_DIR: '/tmp/vanthor-identity-old-run',
    VANTHOR_RUN_DIR: '/tmp/vanthor-identity-run',
    VANTHOR_LOG_DIR: '/tmp/vanthor-identity-logs',
  });
  assert.equal(dirs.runDir, '/tmp/vanthor-identity-run');
  assert.equal(dirs.logDir, '/tmp/vanthor-identity-logs');

  // Explicit empty canonical value: platform default, never the legacy SHALL_ path.
  const defaultSupport = dirname(resolveDataDir({}));
  const explicitEmpty = resolvePaths({ VANTHOR_DATA_DIR: '', SHALL_DATA_DIR: '/tmp/vanthor-identity-legacy/data' });
  assert.equal(explicitEmpty.dataDir, join(defaultSupport, 'data'));
  assert.equal(explicitEmpty.runDir, join(defaultSupport, 'run'));

  assert.equal(resolveHost(undefined, { VANTHOR_HOST: 'localhost', SHALL_HOST: '0.0.0.0' }), 'localhost');
  assert.equal(resolveHost(undefined, { SHALL_HOST: 'localhost' }), 'localhost');
  assert.equal(resolveHost(undefined, { VANTHOR_HOST: '', SHALL_HOST: '0.0.0.0' }), '127.0.0.1');
  assert.throws(() => resolveHost(undefined, { VANTHOR_HOST: '0.0.0.0', SHALL_HOST: '127.0.0.1' }), /loopback/);

  withTempDir('vanthor-identity-profile-', (dir) => {
    const canonicalProfile = join(dir, 'canonical-profile');
    const legacyProfile = join(dir, 'legacy-profile');
    writeFileSync(canonicalProfile, 'SHALL_PORT=4123\n');
    writeFileSync(legacyProfile, 'SHALL_PORT=4987\n');

    const resolved = resolveProfile({ env: { VANTHOR_PROFILE_CONFIG: canonicalProfile, SHALL_PROFILE_CONFIG: legacyProfile }, cwd: dir });
    assert.equal(resolved.source, 'env');
    assert.equal(resolved.port, 4123);

    const legacyFallback = resolveProfile({ env: { SHALL_PROFILE_CONFIG: legacyProfile }, cwd: dir });
    assert.equal(legacyFallback.port, 4987);

    const explicitEmpty = resolveProfile({ env: { VANTHOR_PROFILE_CONFIG: '', SHALL_PROFILE_CONFIG: legacyProfile }, cwd: dir });
    assert.equal(explicitEmpty, null, 'explicit empty canonical config must not fall back to legacy');
  });
});

test('CLI helpers: invoked-name mapping, canonical version text, deprecation notice, USER_AGENT', () => {
  assert.deepEqual({ ...cliInvokedAs('/x/node_modules/.bin/vanthor') }, { name: 'vanthor', command: 'vanthor', canonical: true, legacy: false });
  assert.deepEqual({ ...cliInvokedAs('/x/apps/local-runtime/bin/vanthor.mjs') }, { name: 'vanthor', command: 'vanthor', canonical: true, legacy: false });
  assert.deepEqual({ ...cliInvokedAs('/x/node_modules/.bin/shall-control-center') }, { name: 'shall-control-center', command: 'shall-control-center', canonical: false, legacy: true });
  assert.equal(cliInvokedAs('/x/some-other-tool').canonical, false);
  assert.equal(cliInvokedAs('/x/some-other-tool').command, null);

  assert.equal(cliVersionText(VERSION), `Vanthor operations CLI ${VERSION}`);
  assert.throws(() => cliVersionText(''), TypeError);

  assert.match(legacyAliasNotice(), /shall-control-center/);
  assert.match(legacyAliasNotice(), /deprecated/);
  assert.match(legacyAliasNotice(), /vanthor/);

  assert.equal(userAgent('0.1.0'), 'Vanthor/0.1.0');
  assert.equal(userAgent('0.1.0', 'operations-cli'), 'Vanthor/0.1.0 (operations-cli)');
  const sanitized = userAgent('0.1.0', 'bad)\r\nX-Injected: yes(');
  assert.equal(/[\r\n]/.test(sanitized), false);
  assert.ok(sanitized.startsWith('Vanthor/0.1.0 ('));
});

test('both bin names map to the same launcher and print the canonical version', () => {
  const canonical = runNode(LAUNCHER, ['--version']);
  assert.equal(canonical.status, 0, canonical.stderr);
  assert.equal(canonical.stdout, `Vanthor operations CLI ${VERSION}\n`);
  assert.equal(canonical.stderr, '');

  const direct = runNode(CLI_MODULE, ['--version']);
  assert.equal(direct.status, 0, direct.stderr);
  assert.equal(direct.stdout, canonical.stdout);

  withTempDir('vanthor-identity-bin-', (dir) => {
    const canonicalLink = join(dir, 'vanthor');
    const legacyLink = join(dir, 'shall-control-center');
    symlinkSync(LAUNCHER, canonicalLink);
    symlinkSync(LAUNCHER, legacyLink);

    const viaCanonical = runNode(canonicalLink, ['--version']);
    assert.equal(viaCanonical.status, 0, viaCanonical.stderr);
    assert.equal(viaCanonical.stdout, canonical.stdout);
    assert.equal(viaCanonical.stderr, '');

    const viaLegacy = runNode(legacyLink, ['--version']);
    assert.equal(viaLegacy.status, 0, viaLegacy.stderr);
    assert.equal(viaLegacy.stdout, canonical.stdout, 'legacy alias must keep the same version output');
    assert.match(viaLegacy.stderr, /deprecated/i);
    assert.match(viaLegacy.stderr, /vanthor/);
  });
});

test('help text is canonical Vanthor and documents the deprecated alias and env precedence', () => {
  const help = runNode(LAUNCHER, ['--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.equal(help.stderr, '');
  assert.match(help.stdout, /^Vanthor operations CLI/);
  assert.ok(help.stdout.includes(tagline), 'help must print the canonical tagline');
  assert.ok(help.stdout.includes(positioning), 'help must print the canonical positioning');
  assert.equal(help.stdout.includes(descriptor), false, 'help must not print the former descriptor as the tagline');
  assert.ok(help.stdout.includes('vanthor <command> [options]'));
  assert.ok(help.stdout.includes('shall-control-center'));
  assert.match(help.stdout, /deprecated/i);
  assert.ok(!help.stdout.includes('Shall Control Center operations CLI'));
  assert.ok(!help.stdout.includes('node scripts/shall.mjs'));
  for (const suffix of ['DATA_DIR', 'STATE_DIR', 'RUN_DIR', 'LOG_DIR', 'HOST', 'PROFILE_CONFIG']) {
    assert.ok(help.stdout.includes(`VANTHOR_${suffix}`), `help must document VANTHOR_${suffix}`);
  }
  assert.ok(help.stdout.includes('SHALL_DATA_DIR'));
  assert.ok(help.stdout.includes('SHALL_STATE_DIR'));
  assert.ok(help.stdout.includes('SHALL_HOST'));
  assert.ok(help.stdout.includes('SHALL_PROFILE_CONFIG'));

  const startHelp = runNode(LAUNCHER, ['start', '--help']);
  assert.equal(startHelp.status, 0, startHelp.stderr);
  assert.match(startHelp.stdout, /^Usage: vanthor start/);
  assert.match(startHelp.stdout, /detached/i);
  assert.match(startHelp.stdout, /SHALL_COCKPIT_AUTOSTART=0/);
  assert.match(startHelp.stdout, /0600/);

  const helpLogs = runNode(LAUNCHER, ['help', 'logs']);
  assert.equal(helpLogs.status, 0, helpLogs.stderr);
  assert.match(helpLogs.stdout, /^Usage: vanthor logs/);

  withTempDir('vanthor-identity-help-', (dir) => {
    const legacyLink = join(dir, 'shall-control-center');
    symlinkSync(LAUNCHER, legacyLink);
    const legacyHelp = runNode(legacyLink, ['--help']);
    assert.equal(legacyHelp.status, 0, legacyHelp.stderr);
    assert.equal(legacyHelp.stdout, help.stdout);
    assert.match(legacyHelp.stderr, /deprecated/i);
  });
});

test('CLI status applies VANTHOR_* first, SHALL_* fallback, and never falls through an explicit empty value', () => {
  withTempDir('vanthor-identity-cli-env-', (dir) => {
    const home = join(dir, 'home');
    mkdirSync(home);
    const canonicalDir = join(dir, 'canonical');
    const legacyDir = join(dir, 'legacy');
    const base = { HOME: home };

    const both = runNode(LAUNCHER, ['status', '--json'], {
      ...base, VANTHOR_DATA_DIR: canonicalDir, SHALL_DATA_DIR: legacyDir,
    });
    assert.equal(both.status, 1, both.stderr);
    assert.equal(both.stderr, '');
    const bothJson = JSON.parse(both.stdout);
    assert.equal(bothJson.state, 'not-managed');
    assert.equal(bothJson.pidFile, join(canonicalDir, 'run', 'local-runtime.json'));
    assert.equal(bothJson.logFile, undefined);
    assert.equal(JSON.stringify(bothJson).includes(legacyDir), false);

    const legacyOnly = runNode(LAUNCHER, ['status', '--json'], { ...base, SHALL_DATA_DIR: legacyDir });
    assert.equal(legacyOnly.status, 1, legacyOnly.stderr);
    assert.equal(JSON.parse(legacyOnly.stdout).pidFile, join(legacyDir, 'run', 'local-runtime.json'));

    const explicitEmpty = runNode(LAUNCHER, ['status', '--json'], {
      ...base, VANTHOR_DATA_DIR: '', SHALL_DATA_DIR: legacyDir,
    });
    assert.equal(explicitEmpty.status, 1, explicitEmpty.stderr);
    const emptyJson = JSON.parse(explicitEmpty.stdout);
    assert.equal(String(emptyJson.pidFile).includes(legacyDir), false);
    assert.equal(String(emptyJson.pidFile).startsWith(home), true, 'explicit empty must use the platform default');
    assert.match(String(emptyJson.pidFile), /shall-control-center[\\/]run[\\/]local-runtime\.json$/);

    const human = runNode(LAUNCHER, ['status'], { ...base, VANTHOR_DATA_DIR: canonicalDir });
    assert.equal(human.status, 1, human.stderr);
    assert.match(human.stdout, /^Vanthor: not managed/);
    assert.equal(human.stdout.includes('Shall Control Center'), false);
    assert.equal(human.stderr, '');

    const legacyAliasNoticeOnJson = runNode(LAUNCHER, ['--version']).stderr;
    assert.equal(legacyAliasNoticeOnJson, '');
  });
});

test('secret env values are never printed or aliased by the CLI surface', () => {
  const sentinel = 'sentinel-secret-value-do-not-print-91c7';
  const secretEnv = {
    MY_API_TOKEN: sentinel,
    SHALL_API_TOKEN: sentinel,
    VANTHOR_API_TOKEN: sentinel,
    SHALL_GOOGLE_CLIENT_SECRET: sentinel,
    MY_PASSWORD: sentinel,
  };
  const cases = [
    ['--help'],
    ['--version'],
    ['status'],
    ['status', '--json'],
  ];
  for (const args of cases) {
    const result = runNode(LAUNCHER, args, secretEnv);
    assert.equal(result.stdout.includes(sentinel), false, `${args.join(' ')} printed a secret value on stdout`);
    assert.equal(result.stderr.includes(sentinel), false, `${args.join(' ')} printed a secret value on stderr`);
  }

  const help = runNode(LAUNCHER, ['--help'], secretEnv).stdout;
  for (const forbidden of ['VANTHOR_API_TOKEN', 'VANTHOR_GOOGLE_CLIENT_SECRET', 'VANTHOR_PASSWORD', 'VANTHOR_KEYCHAIN_CHANNEL', 'VANTHOR_PROFILE_NAME', 'VANTHOR_CHANNEL']) {
    assert.equal(help.includes(forbidden), false, `help must not advertise ${forbidden} as a canonical alias`);
  }
});

test('packaging Development-channel health rewrite stays applicable (single legacy predicate literal)', () => {
  const source = readFileSync(CLI_MODULE, 'utf8');
  const needle = "body.app !== 'Shall Control Center'";
  assert.equal(source.split(needle).length - 1, 1,
    'scripts/v64-package-helpers.mjs rewrites exactly one occurrence of the health predicate literal');
  assert.ok(source.includes("(!isAcceptedHealthAppName(body.app) && body.app !== 'Shall Control Center')"),
    'base source accepts the canonical/legacy allowlist and keeps the single legacy literal');
  assert.equal(source.includes('Shall Control Center Dev'), false,
    'the stable CLI source must not carry the Development legacy literal');
  const devSource = source.replace(needle, "body.app !== 'Vanthor Dev'");
  assert.ok(devSource.includes("(!isAcceptedHealthAppName(body.app) && body.app !== 'Vanthor Dev')"),
    'after the existing Development rewrite the staged CLI still accepts Vanthor Dev and Vanthor');
});

test('health app-name compatibility accepts canonical channel variants and legacy names only', () => {
  assert.deepEqual([...channelAppNames], ['Vanthor', 'Vanthor Dev', 'Vanthor Beta']);
  assert.deepEqual([...acceptedHealthAppNames], [
    'Vanthor', 'Vanthor Dev', 'Vanthor Beta',
    'Shall Control Center', 'Shall Control Center Dev', 'Shall Control Center Beta',
  ]);
  for (const name of acceptedHealthAppNames) assert.equal(isAcceptedHealthAppName(name), true, name);
  for (const name of ['', 'VanthorX', 'Vanthor Dev Extra', 'Shall Control CenterX', 'Other App', null, undefined, 42]) {
    assert.equal(isAcceptedHealthAppName(name), false, `must not accept ${JSON.stringify(name)}`);
  }
});

test('server startup/shutdown log identity follows brand.appName; CLI log port parser accepts all families', () => {
  const serverSource = readFileSync(join(RUNTIME_ROOT, 'src', 'server.js'), 'utf8');
  assert.match(serverSource, /const \{ app, scheduler, db, brand \} = createApp\(\);/);
  assert.ok(serverSource.includes('console.log(`${brand.appName} → http://${displayHost}:${info.port}/ (bound ${HOST})`);'));
  assert.ok(serverSource.includes('console.log(`${brand.appName} received ${signal}; pausing active runs for recovery…`);'));
  assert.equal(serverSource.includes("Shall Control Center'} → http://"), false,
    'the startup log must not hard-code the legacy display label');

  for (const [label, port] of [
    ['Vanthor', 3985],
    ['Vanthor Dev', 3996],
    ['Vanthor Beta', 3999],
    ['Shall Control Center', 3985],
    ['Shall Control Center Dev', 3996],
  ]) {
    assert.equal(parsePortFromServerLog(`${label} → http://localhost:${port}/ (bound 127.0.0.1)`), port, label);
  }
  assert.equal(parsePortFromServerLog('Unrelated Server → http://localhost:1234/ (bound 127.0.0.1)'), null);
});
