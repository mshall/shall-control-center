// VANTHOR-DATA-COMPAT — focused unit/executor tests.
// Everything runs against synthetic files in throwaway temp dirs. No network,
// no Keychain, no credentials, no live data, no shared checkout writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VANTHOR_DATA_COMPAT_VERSION, VANTHOR_DATA_COMPAT_SCHEMA, MIGRATION_PLAN_SCHEMA, MIGRATION_JOURNAL_SCHEMA,
  MIGRATION_EXECUTION_SCHEMA, VANTHOR_APP_DIR, VANTHOR_DATA_SUBDIR, VANTHOR_CONFIG_NAMESPACE,
  LEGACY_CONFIG_NAMESPACE, LEGACY_PROFILES, LEGACY_WINDOWS_VENDOR_DIR, STABLE_DB_BASENAME,
  ENV_NAMESPACE_CANONICAL, ENV_NAMESPACE_LEGACY, VANTHOR_COMPAT_CODES, STABLE_IDENTITY_ENV_SUFFIXES,
  isSecretEnvSuffix, classifyEnvSuffix, envAliasNames, resolveEnvCompat, describeEnvCompat,
  platformCompatPaths, resolveDataDirCompat, resolveVanthorDataDir, discoverLegacyDataSources,
  canonicalConfigKey, legacyConfigKey, isSecretConfigKey, readConfigCompat, describeConfigCompat,
  writeConfigCompat, normaliseCompatRelativePath, classifyCompatPath, scanVanthorTree,
  computeMigrationPlanId, planVanthorDataMigration, verifyTreeManifest, vanthorCompatWorkPaths,
  executeVanthorDataMigration, STABLE_IDENTITY_EXCEPTIONS, STABLE_IDENTITY_EXCEPTION_MAP,
  STABLE_IDENTITY_CATEGORIES, findStableIdentityException,
} from '../src/vanthorDataCompat.js';
import {
  SAFE_ENV_ALIAS_SUFFIXES,
  STABLE_IDENTITY_ENV_SUFFIXES as IDENTITY_STABLE_IDENTITY_ENV_SUFFIXES,
  classifyEnvSuffix as classifyIdentityEnvSuffix,
  envAliases as identityEnvAliases,
  isSecretEnvSuffix as identityIsSecretEnvSuffix,
} from '../src/vanthorIdentity.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function tempRoot(t, label) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `vanthor-compat-${label}-`)));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeFileAt(root, rel, content, mode) {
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

/** Full content+mode+mtime snapshot (unreadable files are recorded, never read). */
function snapshot(root, includeMtime = true) {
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
        let sha;
        try { sha = sha256(readFileSync(entryAbs)); } catch { sha = '<unreadable>'; }
        out[entryRel] = { type: 'file', mode: stat.mode & 0o777, size: stat.size, sha, ...timing(stat) };
      } else {
        out[entryRel] = { type: 'other' };
      }
    }
  };
  walk(root, '');
  return out;
}

/** Async child runner so several reclaimer processes can contend at once. */
function runNodeAsync(args) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, args, {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? tmpdir() },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('error', rejectPromise);
    child.on('close', (code, signal) => resolvePromise({ code, signal, stdout, stderr }));
  });
}

/**
 * Synthetic legacy data dir. `secretMarker` is deliberately distinctive so
 * the tests can prove no plan/result/journal contains it.
 */
function legacyFixture(t, label = 'legacy') {
  const root = tempRoot(t, label);
  const legacyDir = join(root, 'legacy-profile', 'data');
  mkdirSync(legacyDir, { recursive: true });
  const secretMarker = 'SYNTHETIC-ONLY-credential-marker-8a7c-not-real';
  const safeFiles = [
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
  for (const [rel, content, mode] of safeFiles) writeFileAt(legacyDir, rel, content, mode);
  const secretFiles = [
    ['.env', `VANTHOR_SYNTHETIC_SECRET=${secretMarker}\n`, 0o600],
    ['credentials.json', `{"token":"${secretMarker}"}\n`, 0o600],
    ['secrets/api.json', `{"value":"${secretMarker}"}\n`, 0o600],
    ['private.pem', 'synthetic-legacy-key-material\n', 0o600],
    ['.ssh/id_rsa', `synthetic ${secretMarker}\n`, 0o600],
    ['attachments/.env.local', `LOCAL=${secretMarker}\n`, 0o600],
  ];
  for (const [rel, content, mode] of secretFiles) writeFileAt(legacyDir, rel, content, mode);
  mkdirAt(legacyDir, 'empty-dir', 0o750);
  // Realistic mode bits on a few directories after all children exist.
  chmodSync(join(legacyDir, 'attachments'), 0o750);
  chmodSync(join(legacyDir, 'attachments', 'nested'), 0o755);
  chmodSync(join(legacyDir, 'empty-dir'), 0o750);
  return {
    root, legacyDir, secretMarker,
    safeFiles: safeFiles.map(([rel]) => rel),
    secretFiles: secretFiles.map(([rel]) => rel),
    counts: { files: 9, directories: 6 },
  };
}

function legacyPlan(fixture, extra = {}) {
  return planVanthorDataMigration({
    sourceDir: fixture.legacyDir,
    targetDir: join(fixture.root, 'canonical', 'vanthor', 'data'),
    clock: () => new Date('2026-12-25T00:00:00.000Z'),
    ...extra,
  });
}

// ---------------------------------------------------------------------------
// Contract, constants, exception map
// ---------------------------------------------------------------------------

test('versioned schemas, canonical/legacy names and frozen exception map', () => {
  assert.equal(VANTHOR_DATA_COMPAT_VERSION, 1);
  assert.equal(VANTHOR_DATA_COMPAT_SCHEMA, 'vanthor.data-compat.v1');
  assert.equal(MIGRATION_PLAN_SCHEMA, 'vanthor.data-compat.migrationPlan.v1');
  assert.equal(MIGRATION_JOURNAL_SCHEMA, 'vanthor.data-compat.journal.v1');
  assert.equal(MIGRATION_EXECUTION_SCHEMA, 'vanthor.data-compat.execution.v1');
  assert.equal(VANTHOR_APP_DIR, 'vanthor');
  assert.equal(VANTHOR_DATA_SUBDIR, 'data');
  assert.equal(VANTHOR_CONFIG_NAMESPACE, 'vanthor');
  assert.equal(LEGACY_CONFIG_NAMESPACE, 'shall');
  assert.equal(ENV_NAMESPACE_CANONICAL, 'VANTHOR_');
  assert.equal(ENV_NAMESPACE_LEGACY, 'SHALL_');
  assert.equal(STABLE_DB_BASENAME, 'shall-control-center.db');
  assert.equal(LEGACY_WINDOWS_VENDOR_DIR, 'ShallControlCenter');
  assert.deepEqual(LEGACY_PROFILES.map((profile) => profile.name), [
    'shall-control-center', 'shall-control-center-dev', 'shall-control-center-beta',
  ]);

  assert.ok(Object.isFrozen(STABLE_IDENTITY_EXCEPTIONS));
  assert.ok(Object.isFrozen(STABLE_IDENTITY_EXCEPTION_MAP));
  assert.ok(STABLE_IDENTITY_EXCEPTIONS.length >= 15);
  const ids = new Set();
  for (const entry of STABLE_IDENTITY_EXCEPTIONS) {
    assert.ok(entry.id && !ids.has(entry.id), `unique id ${entry.id}`);
    ids.add(entry.id);
    for (const field of ['category', 'identifier', 'reason', 'owner', 'risk', 'migrationStrategy', 'reviewCondition']) {
      assert.equal(typeof entry[field], 'string', `${entry.id}.${field} is a string`);
      assert.ok(entry[field].length > 0, `${entry.id}.${field} is non-empty`);
    }
    assert.ok(Array.isArray(entry.identifiers) && entry.identifiers.length > 0, `${entry.id}.identifiers`);
    assert.ok(Array.isArray(entry.surfaces) && entry.surfaces.length > 0, `${entry.id}.surfaces`);
    assert.ok(['low', 'medium', 'high'].includes(entry.risk), `${entry.id}.risk`);
    assert.equal(STABLE_IDENTITY_EXCEPTION_MAP[entry.id], entry);
    assert.ok(Object.isFrozen(entry));
  }
  for (const category of ['application-bundle-id', 'signing-identity', 'keychain', 'oauth', 'device-pairing', 'database', 'security-audit', 'persisted-state']) {
    assert.ok(STABLE_IDENTITY_CATEGORIES.includes(category), `category ${category}`);
  }
  assert.equal(findStableIdentityException('com.shall.controlcenter.personal').id, 'bundle-id.stable');
  assert.equal(findStableIdentityException('keychain.service-prefix').id, 'keychain.service-prefix');
  assert.equal(findStableIdentityException('not-an-identifier'), null);
  assert.equal(findStableIdentityException(null), null);
});

test('exception map identifies the exact identifiers that exist in the repository (read-only)', () => {
  const read = (rel) => readFileSync(join(REPO_ROOT, rel), 'utf8');
  const expectations = [
    ['packaging/macos/Shall Control Center.app/Contents/Info.plist', ['com.shall.controlcenter.personal']],
    ['packages/shall-product/src/releaseProvenance.js', ['com.shall.controlcenter.personal', 'com.shall.controlcenter.dev', 'com.shall.controlcenter.beta', 'shall-control-center-dev']],
    ['scripts/macos-keychain-vault.mjs', ['com.shall.controlcenter.credentials', 'shall-control-center-dev']],
    ['packages/shall-plugins/src/secure-store-contract.js', ["shall.plugins.connections"]],
    ['apps/local-runtime/src/app.js', ['/api/v1/auth/google/callback', '/api/v1/plugins/connections/:provider/callback', 'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_REDIRECT_URI', 'keychainChannel']],
    ['apps/local-runtime/src/remoteMobile.js', ['v7.remoteMobile.state.v1', 'shall.v7RemoteMobile.state.v1', 'shall-mobile-claim-session:v1:', 'mobile-pairing-challenge']],
    ['packages/shall-device/src/index.js', ['pairing_tokens', 'device_policies', "d_${randomBytes(8).toString('hex')}"]],
    ['packages/shall-store/src/migrate.js', ['shall-control-center.db', 'schema_migrations']],
    ['apps/local-runtime/src/boundarySinks.js', ["'v7.boundary.sink'"]],
    ['apps/local-runtime/src/isolatedRestoreService.js', ['restore-audit', 'recovery-report.json', 'receipts.jsonl']],
  ];
  for (const [rel, needles] of expectations) {
    const text = read(rel);
    for (const needle of needles) assert.ok(text.includes(needle), `${rel} still contains ${needle}`);
  }
  const plist = read('packaging/macos/Shall Control Center.app/Contents/Info.plist');
  assert.match(plist, /<key>CFBundleIdentifier<\/key>\s*<string>com\.shall\.controlcenter\.personal<\/string>/);
  // The map keeps those identifiers verbatim — no renamed variant is offered.
  const allIdentifiers = STABLE_IDENTITY_EXCEPTIONS.flatMap((entry) => entry.identifiers);
  assert.ok(allIdentifiers.includes('com.shall.controlcenter.personal'));
  assert.ok(allIdentifiers.includes('com.shall.controlcenter.credentials'));
  assert.ok(allIdentifiers.includes('shall-control-center.db'));
  assert.ok(allIdentifiers.includes('schema_migrations'));
});

// ---------------------------------------------------------------------------
// Path model, data-dir resolution, legacy discovery
// ---------------------------------------------------------------------------

test('platform path model: canonical vanthor dir and all real legacy profile names', () => {
  const home = '/Users/synthetic-home';
  const mac = platformCompatPaths({ platform: 'darwin', env: {}, home });
  assert.equal(mac.base, join(home, 'Library', 'Application Support'));
  assert.equal(mac.canonicalAppRoot, join(mac.base, 'vanthor'));
  assert.equal(mac.canonicalDataDir, join(mac.base, 'vanthor', 'data'));
  assert.deepEqual(mac.legacy.map((p) => p.dataDir), [
    join(mac.base, 'shall-control-center', 'data'),
    join(mac.base, 'shall-control-center-dev', 'data'),
    join(mac.base, 'shall-control-center-beta', 'data'),
  ]);

  const win = platformCompatPaths({ platform: 'win32', env: { LOCALAPPDATA: join(home, 'AppData', 'Local') }, home });
  assert.equal(win.canonicalDataDir, join(home, 'AppData', 'Local', 'vanthor', 'data'));
  assert.equal(win.legacy[0].appRoot, join(home, 'AppData', 'Local', 'ShallControlCenter', 'shall-control-center'));
  assert.equal(win.legacy[0].dataDir, join(home, 'AppData', 'Local', 'ShallControlCenter', 'shall-control-center', 'data'));

  const linux = platformCompatPaths({ platform: 'linux', env: { XDG_DATA_HOME: '/xdg' }, home });
  assert.equal(linux.canonicalDataDir, '/xdg/vanthor/data');
  assert.equal(linux.legacy[0].dataDir, '/xdg/shall-control-center/data');
  const linuxDefault = platformCompatPaths({ platform: 'linux', env: {}, home });
  assert.equal(linuxDefault.canonicalDataDir, join(home, '.local', 'share', 'vanthor', 'data'));
  assert.throws(() => platformCompatPaths({ platform: 'darwin', env: {}, home: '' }), TypeError);
});

test('resolveDataDirCompat: VANTHOR_DATA_DIR precedence, empty canonical blocks legacy, legacy fallback', () => {
  const home = '/Users/synthetic-home';
  const legacy = '/legacy/explicit/data';
  const canonical = '/canonical/explicit/data';
  const platformDefault = join(home, 'Library', 'Application Support', 'vanthor', 'data');

  const none = resolveDataDirCompat({ platform: 'darwin', env: {}, home });
  assert.equal(none.dataDir, platformDefault);
  assert.equal(none.source, 'platform-default');
  assert.equal(none.legacy, false);
  assert.equal(none.explicitOverride, false);

  const legacyOnly = resolveDataDirCompat({ platform: 'darwin', env: { SHALL_DATA_DIR: legacy }, home });
  assert.equal(legacyOnly.dataDir, resolve(legacy));
  assert.equal(legacyOnly.source, 'SHALL_DATA_DIR');
  assert.equal(legacyOnly.legacy, true);
  assert.equal(legacyOnly.explicitOverride, true);

  const both = resolveDataDirCompat({ platform: 'darwin', env: { VANTHOR_DATA_DIR: canonical, SHALL_DATA_DIR: legacy }, home });
  assert.equal(both.dataDir, resolve(canonical));
  assert.equal(both.source, 'VANTHOR_DATA_DIR');
  assert.equal(both.legacy, false);

  const emptyCanonical = resolveDataDirCompat({ platform: 'darwin', env: { VANTHOR_DATA_DIR: '', SHALL_DATA_DIR: legacy }, home });
  assert.equal(emptyCanonical.dataDir, platformDefault);
  assert.equal(emptyCanonical.source, 'platform-default');
  assert.equal(emptyCanonical.explicitOverride, false, 'explicit empty canonical must not resurrect legacy override');

  const whitespaceCanonical = resolveDataDirCompat({ platform: 'darwin', env: { VANTHOR_DATA_DIR: '   ', SHALL_DATA_DIR: legacy }, home });
  assert.equal(whitespaceCanonical.dataDir, platformDefault);

  const emptyLegacy = resolveDataDirCompat({ platform: 'darwin', env: { SHALL_DATA_DIR: '' }, home });
  assert.equal(emptyLegacy.source, 'platform-default');

  assert.equal(resolveVanthorDataDir({ platform: 'darwin', env: { VANTHOR_DATA_DIR: canonical }, home }), resolve(canonical));
});

test('discoverLegacyDataSources reports existing dirs, symlinks and env overrides without writing', (t) => {
  const root = tempRoot(t, 'discover');
  const home = join(root, 'home');
  const base = join(home, 'Library', 'Application Support');
  mkdirAt(base, 'shall-control-center/data', 0o700);
  mkdirAt(base, 'shall-control-center-dev/data', 0o700);
  mkdirAt(base, 'elsewhere', 0o700);
  mkdirAt(base, 'vanthor/data', 0o700);
  writeFileAt(base, 'shall-control-center/data/brand.json', '{}', 0o600);
  symlinkSync(join(base, 'elsewhere'), join(base, 'shall-control-center-beta'));
  const before = snapshot(root);

  const found = discoverLegacyDataSources({ platform: 'darwin', env: {}, home });
  const byId = Object.fromEntries(found.map((item) => [item.id, item]));
  assert.equal(byId.stable.state, 'directory');
  assert.equal(byId.stable.exists, true);
  assert.equal(byId.stable.eligibleForAutoPlan, true);
  assert.equal(byId.development.state, 'directory');
  assert.equal(byId.development.eligibleForAutoPlan, false, 'dev channel is never auto-merged into stable');
  assert.equal(byId.beta.state, 'symlink');
  assert.equal(byId.beta.eligibleForAutoPlan, false);
  assert.equal(found.some((item) => item.id === 'legacy-env-override'), false);

  const withEnv = discoverLegacyDataSources({ platform: 'darwin', env: { SHALL_DATA_DIR: join(root, 'override') }, home });
  const envEntry = withEnv.find((item) => item.id === 'legacy-env-override');
  assert.ok(envEntry);
  assert.equal(envEntry.explicitEnv, 'SHALL_DATA_DIR');
  assert.equal(envEntry.exists, false);
  assert.equal(withEnv.find((item) => item.id === 'stable').eligibleForAutoPlan, false);

  assert.deepEqual(snapshot(root), before, 'discovery is read-only');
});

// ---------------------------------------------------------------------------
// Env aliases
// ---------------------------------------------------------------------------

test('resolveEnvCompat: VANTHOR_* wins when own property present (even empty), else SHALL_*, else fallback', () => {
  const both = resolveEnvCompat({ VANTHOR_PORT: '4100', SHALL_PORT: '3995' }, 'PORT');
  assert.equal(both.value, '4100');
  assert.equal(both.source, 'canonical');
  assert.equal(both.present, true);
  assert.equal(both.aliasMode, 'aliased');

  const legacy = resolveEnvCompat({ SHALL_PORT: '3995' }, 'PORT');
  assert.equal(legacy.value, '3995');
  assert.equal(legacy.source, 'legacy');

  const emptyCanonical = resolveEnvCompat({ VANTHOR_PORT: '', SHALL_PORT: '3995' }, 'PORT');
  assert.equal(emptyCanonical.value, '');
  assert.equal(emptyCanonical.source, 'canonical');
  assert.equal(emptyCanonical.present, true, 'own empty canonical property wins (w704 resolveEnv contract)');

  const fallback = resolveEnvCompat({}, 'PORT', 7);
  assert.equal(fallback.value, 7);
  assert.equal(fallback.source, 'fallback');
  assert.equal(fallback.present, false);

  assert.deepEqual(envAliasNames('DATA_DIR'), { canonical: 'VANTHOR_DATA_DIR', legacy: 'SHALL_DATA_DIR' });
  assert.throws(() => resolveEnvCompat({}, 'port'), TypeError);
  assert.throws(() => resolveEnvCompat({}, 'VANTHOR_PORT'), TypeError);
  assert.throws(() => resolveEnvCompat(null, 'PORT'), TypeError);
});

test('stable-identity and secret-like env suffixes are legacy-only: canonical alias ignored, no value leaks', () => {
  for (const suffix of STABLE_IDENTITY_ENV_SUFFIXES) {
    assert.equal(classifyEnvSuffix(suffix), 'stable-identity', suffix);
    const env = { [`VANTHOR_${suffix}`]: 'vanthor-attacker-value', [`SHALL_${suffix}`]: 'stable-shall-value' };
    const resolved = resolveEnvCompat(env, suffix);
    assert.equal(resolved.value, 'stable-shall-value', suffix);
    assert.equal(resolved.source, 'legacy', suffix);
    assert.equal(resolved.aliasMode, 'legacy-only', suffix);
    const onlyCanonical = resolveEnvCompat({ [`VANTHOR_${suffix}`]: 'vanthor-attacker-value' }, suffix);
    assert.equal(onlyCanonical.source, 'fallback', suffix);
    assert.equal(onlyCanonical.present, false, suffix);
  }

  const secretMarker = 'SYNTHETIC-env-secret-value-not-real-44b1';
  for (const suffix of ['API_TOKEN', 'DB_PASSWORD', 'SIGNING_SECRET', 'GOOGLE_CLIENT_SECRET']) {
    assert.equal(isSecretEnvSuffix(suffix), true, suffix);
    assert.equal(classifyEnvSuffix(suffix), suffix === 'GOOGLE_CLIENT_SECRET' ? 'stable-identity' : 'secret');
    const env = { [`VANTHOR_${suffix}`]: `canonical-${secretMarker}`, [`SHALL_${suffix}`]: `legacy-${secretMarker}` };
    const resolved = resolveEnvCompat(env, suffix);
    assert.equal(resolved.value, `legacy-${secretMarker}`, suffix);
    assert.equal(resolved.source, 'legacy');
    const described = describeEnvCompat(env, suffix);
    const text = JSON.stringify(described);
    assert.equal(text.includes(secretMarker), false, `${suffix} value must not appear in descriptor`);
    assert.equal(text.includes(`canonical-${secretMarker}`), false);
    assert.equal(text.includes(`legacy-${secretMarker}`), false);
    assert.equal(described.secret, true);
    assert.equal(Object.hasOwn(described, 'value'), false);
    assert.equal(Object.hasOwn(described, 'valueLength'), false);
  }
  assert.equal(isSecretEnvSuffix('PORT'), false);
  assert.equal(isSecretEnvSuffix('DATA_DIR'), false);
  assert.equal(classifyEnvSuffix('PORT'), 'aliasable');
});

test('vanthorIdentity and vanthorDataCompat share one consistent suffix classification and safe allowlist', () => {
  assert.deepEqual(
    [...IDENTITY_STABLE_IDENTITY_ENV_SUFFIXES].sort(),
    [...STABLE_IDENTITY_ENV_SUFFIXES].sort(),
  );
  assert.deepEqual(
    [...SAFE_ENV_ALIAS_SUFFIXES].sort(),
    ['DATA_DIR', 'HOST', 'LOG_DIR', 'PROFILE_CONFIG', 'RUN_DIR', 'STATE_DIR'],
  );
  const suffixes = [
    'DATA_DIR', 'STATE_DIR', 'RUN_DIR', 'LOG_DIR', 'HOST', 'PROFILE_CONFIG', 'PORT',
    'API_TOKEN', 'TOKEN', 'DB_PASSWORD', 'PASSWORD', 'PASSWD', 'PASSPHRASE', 'PWD',
    'SIGNING_SECRET', 'SECRET', 'KEY', 'API_KEY', 'PRIVATE_KEY', 'CREDENTIALS', 'AUTH',
    'COOKIE', 'KEYCHAIN_CHANNEL', 'PROFILE_NAME', 'CHANNEL', 'GOOGLE_CLIENT_ID',
    'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI',
  ];
  for (const suffix of suffixes) {
    assert.equal(classifyEnvSuffix(suffix), classifyIdentityEnvSuffix(suffix), `${suffix} classification`);
    assert.equal(isSecretEnvSuffix(suffix), identityIsSecretEnvSuffix(suffix), `${suffix} secret flag`);
  }
  for (const suffix of SAFE_ENV_ALIAS_SUFFIXES) {
    assert.equal(classifyEnvSuffix(suffix), 'aliasable', suffix);
    assert.deepEqual(identityEnvAliases(suffix), [`VANTHOR_${suffix}`, `SHALL_${suffix}`]);
  }
  // Classification alone does not grant an alias: vanthorIdentity is default-deny.
  assert.equal(classifyIdentityEnvSuffix('PORT'), 'aliasable');
  assert.throws(() => identityEnvAliases('PORT'), TypeError);
  for (const suffix of suffixes.filter((name) => classifyEnvSuffix(name) !== 'aliasable')) {
    assert.throws(() => identityEnvAliases(suffix), TypeError, `${suffix} must be refused by vanthorIdentity.envAliases`);
  }
});

test('describeEnvCompat is value-free metadata for non-secret suffixes too', () => {
  const marker = 'SYNTHETIC-port-marker-9001';
  const env = { VANTHOR_PORT: marker, SHALL_PORT: '1111' };
  const described = describeEnvCompat(env, 'PORT');
  assert.equal(described.source, 'canonical');
  assert.equal(described.present, true);
  assert.equal(described.aliasMode, 'aliased');
  assert.equal(described.secret, false);
  assert.equal(described.hasValue, true);
  assert.equal(described.valueLength, marker.length);
  const text = JSON.stringify(described);
  assert.equal(text.includes(marker), false);
  assert.equal(text.includes('1111'), false);
  assert.equal(Object.hasOwn(described, 'value'), false);
});

// ---------------------------------------------------------------------------
// Config namespace
// ---------------------------------------------------------------------------

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  const calls = { get: [], set: [], remove: [] };
  return {
    map, calls,
    getItem(key) { calls.get.push(key); return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { calls.set.push(key); map.set(key, String(value)); },
    removeItem(key) { calls.remove.push(key); map.delete(key); },
  };
}

test('config namespace: canonical vanthor.* keys, read-only legacy fallback, canonical-only writes', () => {
  assert.equal(canonicalConfigKey('v3.theme'), 'vanthor.v3.theme');
  assert.equal(canonicalConfigKey('shall.v3.theme'), 'vanthor.v3.theme');
  assert.equal(canonicalConfigKey('vanthor.v3.theme'), 'vanthor.v3.theme');
  assert.equal(legacyConfigKey('v3.theme'), 'shall.v3.theme');
  assert.equal(legacyConfigKey('vanthor.v3.theme'), 'shall.v3.theme');
  assert.throws(() => canonicalConfigKey(''), TypeError);
  assert.throws(() => canonicalConfigKey('vanthor.'), TypeError);
  assert.throws(() => canonicalConfigKey('bad\nkey'), TypeError);

  // legacy-only value: read falls back, never writes/copies
  const legacyOnly = memoryStorage({ 'shall.v3.theme': 'dark' });
  const read = readConfigCompat(legacyOnly, 'v3.theme');
  assert.equal(read.found, true);
  assert.equal(read.source, 'legacy');
  assert.equal(read.keyUsed, 'shall.v3.theme');
  assert.equal(read.value, 'dark');
  assert.equal(read.canonicalKey, 'vanthor.v3.theme');
  assert.deepEqual(read.legacyKeys, ['shall.v3.theme']);
  assert.deepEqual(legacyOnly.calls.set, []);
  assert.deepEqual(legacyOnly.calls.remove, []);
  assert.equal(legacyOnly.map.has('vanthor.v3.theme'), false, 'read must not copy the legacy value to the canonical key');
  assert.equal(legacyOnly.map.get('shall.v3.theme'), 'dark');

  // canonical wins over legacy
  const both = memoryStorage({ 'vanthor.v3.theme': 'light', 'shall.v3.theme': 'dark' });
  const canonicalRead = readConfigCompat(both, 'v3.theme');
  assert.equal(canonicalRead.source, 'canonical');
  assert.equal(canonicalRead.value, 'light');

  // empty string is a real canonical value and never falls back
  const empty = memoryStorage({ 'vanthor.v3.locale': '', 'shall.v3.locale': 'ar' });
  const emptyRead = readConfigCompat(empty, 'v3.locale');
  assert.equal(emptyRead.found, true);
  assert.equal(emptyRead.source, 'canonical');
  assert.equal(emptyRead.value, '');

  const missing = memoryStorage({});
  const missingRead = readConfigCompat(missing, 'v3.modelId');
  assert.equal(missingRead.found, false);
  assert.equal(missingRead.value, undefined);
  assert.equal(missingRead.source, 'none');

  // explicit legacy alias (classic shell theme key) is read after shall.<stem>
  const aliasStore = memoryStorage({ 'shall-theme': 'dark' });
  const aliasRead = readConfigCompat(aliasStore, 'theme', { legacyAliases: ['shall-theme'] });
  assert.equal(aliasRead.source, 'legacy');
  assert.equal(aliasRead.keyUsed, 'shall-theme');
  assert.deepEqual(aliasRead.legacyKeys, ['shall.theme', 'shall-theme']);

  // writes go to the canonical key only; legacy is preserved for rollback
  const target = memoryStorage({ 'shall.v3.theme': 'dark' });
  const written = writeConfigCompat(target, 'v3.theme', 'navy');
  assert.deepEqual(written, { wrote: true, key: 'vanthor.v3.theme', legacyWritten: false, legacyRemoved: false });
  assert.deepEqual(target.calls.set, ['vanthor.v3.theme']);
  assert.deepEqual(target.calls.remove, []);
  assert.equal(target.map.get('shall.v3.theme'), 'dark');
  assert.equal(readConfigCompat(target, 'v3.theme').value, 'navy');
});

test('config descriptors never include secret-like values', () => {
  const marker = 'SYNTHETIC-compute-token-2c0ffee';
  const store = memoryStorage({ 'shall.v3.computeTokens': JSON.stringify({ node: marker }) });
  assert.equal(isSecretConfigKey('v3.computeTokens'), true);
  assert.equal(isSecretConfigKey('v3.theme'), false);
  assert.equal(isSecretConfigKey('v3.accountHint'), true);
  const described = describeConfigCompat(store, 'v3.computeTokens');
  assert.equal(described.found, true);
  assert.equal(described.source, 'legacy');
  assert.equal(described.secretLike, true);
  const text = JSON.stringify(described);
  assert.equal(text.includes(marker), false);
  assert.equal(Object.hasOwn(described, 'value'), false);
  assert.deepEqual(store.calls.set, []);
  // A caller that really needs the token gets the value from readConfigCompat;
  // the descriptor path is what diagnostics/logging should use.
  assert.ok(readConfigCompat(store, 'v3.computeTokens').value.includes(marker));
});

// ---------------------------------------------------------------------------
// Safe path classification / traversal refusal
// ---------------------------------------------------------------------------

test('path classification: safe data allowed, secret paths excluded, traversal/unsafe paths refused', () => {
  for (const safe of ['attachments/photo.bin', 'shall-control-center.db', 'brand.json', '.DS_Store', 'game-projects/x/world.json', 'empty-dir']) {
    const result = classifyCompatPath(safe);
    assert.equal(result.class, 'safe', safe);
    assert.equal(result.migratable, true);
    assert.equal(result.exclusion, null);
  }
  for (const secret of ['.env', '.env.local', 'credentials.json', 'secrets/api.json', '.ssh/id_rsa', 'private.pem', 'device-secrets.txt', 'backup.key', 'tokens.json']) {
    const result = classifyCompatPath(secret);
    assert.equal(result.class, 'secret', secret);
    assert.equal(result.migratable, false);
    assert.ok(typeof result.exclusion === 'string' && result.exclusion.length > 0, secret);
  }
  for (const unsafe of ['', '../evil', 'a/../../b', '/etc/passwd', 'a\\b', 'C:/Windows/System32', 'a//b', './x', 'x:stream', 'a/\u0000b', null, 42, 'x'.repeat(5000)]) {
    const result = classifyCompatPath(unsafe);
    assert.equal(result.class, 'unsafe', String(unsafe));
    assert.equal(result.migratable, false);
    assert.match(result.exclusion, /^path-/);
  }
  assert.equal(normaliseCompatRelativePath('a/../b').ok, false);
  assert.equal(normaliseCompatRelativePath('a/b').path, 'a/b');
});

test('plan refuses traversal, root, overlap and equal source/target paths', (t) => {
  const fixture = legacyFixture(t, 'traversal');
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  assert.equal(legacyPlan(fixture).status, 'ready');

  const equal = planVanthorDataMigration({ sourceDir: fixture.legacyDir, targetDir: fixture.legacyDir });
  assert.equal(equal.status, 'blocked');
  assert.equal(equal.code, VANTHOR_COMPAT_CODES.SOURCE_EQUALS_TARGET);

  const inside = planVanthorDataMigration({ sourceDir: fixture.legacyDir, targetDir: join(fixture.legacyDir, 'nested-target') });
  assert.equal(inside.status, 'blocked');
  assert.equal(inside.code, VANTHOR_COMPAT_CODES.PATH_OVERLAP);

  const parent = planVanthorDataMigration({ sourceDir: fixture.legacyDir, targetDir: fixture.root });
  assert.equal(parent.status, 'blocked');
  assert.equal(parent.code, VANTHOR_COMPAT_CODES.PATH_OVERLAP);

  const root = planVanthorDataMigration({ sourceDir: '/', targetDir });
  assert.equal(root.status, 'blocked');
  assert.equal(root.code, VANTHOR_COMPAT_CODES.ROOT_PATH_REFUSED);

  const missing = planVanthorDataMigration({ sourceDir: join(fixture.root, 'nope'), targetDir });
  assert.equal(missing.status, 'blocked');
  assert.equal(missing.code, VANTHOR_COMPAT_CODES.SOURCE_MISSING);

  // A plan whose manifest is tampered (recomputed planId, path escapes target)
  // must be refused at execution — nothing is written outside the target.
  const good = legacyPlan(fixture);
  const tampered = structuredClone(good);
  tampered.entries[0] = { ...tampered.entries[0], path: '../escape.txt', type: 'file', size: 1, sha256: sha256('x') };
  tampered.planId = computeMigrationPlanId({ sourceDir: tampered.sourceDir, targetDir: tampered.targetDir, entries: tampered.entries });
  const refused = executeVanthorDataMigration(tampered);
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 'invalid-plan');
  assert.equal(refused.code, VANTHOR_COMPAT_CODES.PLAN_INTEGRITY);
  assert.equal(existsSync(join(fixture.root, 'canonical', 'vanthor', 'escape.txt')), false);
  assert.equal(existsSync(targetDir), false);

  // A POSIX filename that contains a backslash is traversal-unsafe on Windows: block the plan.
  const root2 = tempRoot(t, 'backslash');
  const src2 = join(root2, 'legacy', 'data');
  mkdirSync(src2, { recursive: true });
  writeFileSync(join(src2, 'good.json'), '{}');
  writeFileSync(join(src2, 'bad\\name.txt'), 'x');
  const plan2 = planVanthorDataMigration({ sourceDir: src2, targetDir: join(root2, 'canonical', 'vanthor', 'data') });
  assert.equal(plan2.status, 'blocked');
  assert.equal(plan2.code, VANTHOR_COMPAT_CODES.TRAVERSAL_REFUSED);
  assert.ok(plan2.blocked.some((item) => item.path === 'bad\\name.txt'));
});

// ---------------------------------------------------------------------------
// Fresh install + full migration happy path
// ---------------------------------------------------------------------------

test('fresh install: no legacy source, no filesystem writes', (t) => {
  const root = tempRoot(t, 'fresh');
  const home = join(root, 'home');
  const plan = planVanthorDataMigration({ platform: 'darwin', home, env: {} });
  assert.equal(plan.status, 'no-legacy-source');
  assert.equal(plan.code, null);
  assert.equal(existsSync(home), false, 'plan is read-only and creates nothing');
  const exec = executeVanthorDataMigration(plan);
  assert.equal(exec.ok, true);
  assert.equal(exec.status, 'no-legacy-source');
  assert.equal(exec.migrated, false);
  assert.equal(existsSync(home), false);

  // Only the dev channel exists: never auto-merged into the stable canonical dir.
  mkdirAt(join(home, 'Library', 'Application Support', 'shall-control-center-dev', 'data'), '', 0o700);
  const plan2 = planVanthorDataMigration({ platform: 'darwin', home, env: {} });
  assert.equal(plan2.status, 'no-legacy-source');
  const exec2 = executeVanthorDataMigration(plan2);
  assert.equal(exec2.ok, true);
  assert.equal(existsSync(join(home, 'Library', 'Application Support', 'vanthor')), false);
});

test('default auto-plan: platform legacy stable data -> canonical vanthor/data; env override is left alone', (t) => {
  const root = tempRoot(t, 'auto-plan');
  const home = join(root, 'home');
  const legacyStable = join(home, 'Library', 'Application Support', 'shall-control-center', 'data');
  mkdirAt(legacyStable, '', 0o700);
  writeFileAt(legacyStable, 'brand.json', '{"appName":"Shall Control Center"}\n', 0o600);
  const canonical = join(home, 'Library', 'Application Support', 'vanthor', 'data');

  const plan = planVanthorDataMigration({ platform: 'darwin', home, env: {}, clock: () => new Date('2026-12-25T01:02:03.000Z') });
  assert.equal(plan.status, 'ready');
  assert.equal(plan.sourceDir, legacyStable);
  assert.equal(plan.targetDir, canonical);
  assert.equal(plan.sourceKind, 'legacy-default');
  assert.equal(plan.generatedAt, '2026-12-25T01:02:03.000Z');
  assert.equal(plan.targetState, 'absent');
  assert.deepEqual(plan.entries.map((entry) => entry.path), ['brand.json']);
  const exec = executeVanthorDataMigration(plan, { clock: () => new Date('2026-12-25T01:02:04.000Z') });
  assert.equal(exec.ok, true);
  assert.equal(exec.status, 'migrated');
  assert.equal(readFileSync(join(canonical, 'brand.json'), 'utf8'), '{"appName":"Shall Control Center"}\n');
  assert.ok(existsSync(join(legacyStable, 'brand.json')), 'legacy data is preserved');

  // A legacy SHALL_DATA_DIR override is honoured by resolve, and auto-plan does
  // not invent a move for an operator-chosen data dir.
  const overridePlan = planVanthorDataMigration({ platform: 'darwin', home, env: { SHALL_DATA_DIR: legacyStable } });
  assert.equal(overridePlan.status, 'explicit-data-dir-in-use');
  assert.equal(overridePlan.dataDir, resolve(legacyStable));
  assert.equal(overridePlan.dataDirSource, 'SHALL_DATA_DIR');
  const overrideExec = executeVanthorDataMigration(overridePlan);
  assert.equal(overrideExec.ok, true);
  assert.equal(overrideExec.status, 'explicit-data-dir-in-use');
  assert.equal(overrideExec.migrated, false);

  const canonicalOverride = join(root, 'custom-vanthor-data');
  const canonicalPlan = planVanthorDataMigration({ platform: 'darwin', home, env: { VANTHOR_DATA_DIR: canonicalOverride } });
  assert.equal(canonicalPlan.status, 'explicit-data-dir-in-use');
  assert.equal(canonicalPlan.dataDir, resolve(canonicalOverride));
  assert.equal(canonicalPlan.dataDirSource, 'VANTHOR_DATA_DIR');
});

test('full migration: legacy data preserved, secrets excluded, verified hash/mode copy, atomic commit', (t) => {
  const fixture = legacyFixture(t, 'migrate');
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  const plan = legacyPlan(fixture);

  assert.equal(plan.status, 'ready');
  assert.equal(plan.code, null);
  assert.ok(plan.planId.startsWith('mig_'));
  assert.equal(plan.planId, computeMigrationPlanId({ sourceDir: plan.sourceDir, targetDir: plan.targetDir, entries: plan.entries }));
  assert.equal(plan.counts.files, fixture.counts.files);
  assert.equal(plan.counts.directories, fixture.counts.directories);
  assert.deepEqual(plan.blocked, []);
  assert.deepEqual(plan.excluded.map((entry) => entry.path), [
    '.env', '.ssh', 'attachments/.env.local', 'credentials.json', 'private.pem', 'secrets',
  ]);
  for (const entry of plan.entries) assert.equal(classifyCompatPath(entry.path).class, 'safe', entry.path);

  const marker = fixture.secretMarker;
  const sourceBefore = snapshot(fixture.legacyDir);
  assert.equal(JSON.stringify(plan).includes(marker), false, 'plan must not contain secret file contents');
  assert.equal(JSON.stringify(plan).includes('SQLite format 3'), false, 'plan contains metadata only');

  const work = vanthorCompatWorkPaths(targetDir);
  const exec = executeVanthorDataMigration(plan, { clock: () => new Date('2026-12-25T00:10:00.000Z') });
  assert.equal(exec.ok, true);
  assert.equal(exec.status, 'migrated');
  assert.equal(exec.migrated, true);
  assert.equal(exec.verified, true);
  assert.equal(exec.planId, plan.planId);
  assert.equal(exec.counts.files, fixture.counts.files);
  assert.equal(exec.counts.directories, fixture.counts.directories);
  assert.equal(exec.counts.copied, fixture.counts.files);
  assert.equal(exec.counts.verifiedExisting, 0);
  assert.equal(exec.counts.excluded, plan.excluded.length);
  assert.equal(exec.journalPath, work.journalPath);
  assert.equal(exec.schema, MIGRATION_EXECUTION_SCHEMA);
  const resultText = JSON.stringify(exec);
  assert.equal(resultText.includes(marker), false, 'result must not contain secret file contents');
  assert.equal(resultText.includes('SQLite format 3'), false);

  // source is untouched, including its secret files
  const sourceAfter = snapshot(fixture.legacyDir);
  assert.deepEqual(sourceAfter, sourceBefore, 'legacy source is byte/mode/mtime identical after migration');
  assert.ok(existsSync(join(fixture.legacyDir, '.env')));

  // target is the exact safe manifest; no secret path made it across
  const targetSnapshot = snapshot(targetDir, false);
  const excluded = plan.excluded.map((entry) => entry.path);
  const expected = Object.fromEntries(Object.entries(snapshot(fixture.legacyDir, false)).filter(([path]) => !excluded.some((ex) => path === ex || path.startsWith(`${ex}/`))));
  assert.deepEqual(targetSnapshot, expected);
  for (const secret of ['.env', 'credentials.json', 'secrets', 'private.pem', '.ssh', 'attachments/.env.local']) {
    assert.equal(existsSync(join(targetDir, ...secret.split('/'))), false, `${secret} must not be migrated`);
  }
  assert.equal(verifyTreeManifest(targetDir, plan.entries, { checkMode: true }).ok, true);
  assert.deepEqual(verifyTreeManifest(targetDir, plan.entries, { checkMode: true }).issues, []);

  // permissions preserved on files and directories; new work dirs are private
  assert.equal(statSync(join(targetDir, 'brand.json')).mode & 0o777, 0o600);
  assert.equal(statSync(join(targetDir, 'attachments', 'photo.bin')).mode & 0o777, 0o640);
  assert.equal(statSync(join(targetDir, 'attachments')).mode & 0o777, 0o750);
  assert.equal(statSync(join(targetDir, 'attachments', 'nested')).mode & 0o777, 0o755);
  assert.equal(statSync(work.workDir).mode & 0o777, 0o700, 'new canonical app root is private');
  assert.equal(statSync(work.journalPath).mode & 0o777, 0o600, 'journal is private');
  assert.equal(statSync(targetDir).mode & 0o777, 0o700, 'top-level staging dir mode survives rename');

  // journal is non-secret and complete; staging is gone; lock is released
  const journal = JSON.parse(readFileSync(work.journalPath, 'utf8'));
  assert.equal(journal.schema, MIGRATION_JOURNAL_SCHEMA);
  assert.equal(journal.version, VANTHOR_DATA_COMPAT_VERSION);
  assert.equal(journal.phase, 'complete');
  assert.equal(journal.planId, plan.planId);
  assert.equal(JSON.stringify(journal).includes(marker), false, 'journal carries hashes/paths only');
  assert.equal(existsSync(work.stagingPath), false);
  assert.equal(existsSync(work.lockPath), false);
});

test('idempotent re-run: already-migrated is a verified no-op; lost journal is rebuilt without copying', (t) => {
  const fixture = legacyFixture(t, 'idempotent');
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  const plan = legacyPlan(fixture);
  const first = executeVanthorDataMigration(plan);
  assert.equal(first.status, 'migrated');
  const targetBefore = snapshot(targetDir);
  const journalPath = first.journalPath;

  const second = executeVanthorDataMigration(plan);
  assert.equal(second.ok, true);
  assert.equal(second.status, 'already-migrated');
  assert.equal(second.migrated, false);
  assert.equal(second.verified, true);
  assert.equal(second.counts.copied, 0);
  assert.equal(second.counts.verifiedExisting, fixture.counts.files);
  assert.deepEqual(snapshot(targetDir), targetBefore, 'second run must not rewrite target files');
  assert.ok(existsSync(journalPath));

  // Plan re-computation is deterministic and reports the existing target state.
  const replanned = legacyPlan(fixture);
  assert.equal(replanned.planId, plan.planId);
  assert.equal(replanned.status, 'ready');
  assert.equal(replanned.targetState, 'directory');

  // Journal lost: manifest verification alone proves the migration is complete;
  // the journal is recreated as a convenience record without recopying.
  rmSync(journalPath);
  const afterJournalLoss = executeVanthorDataMigration(plan);
  assert.equal(afterJournalLoss.ok, true);
  assert.equal(afterJournalLoss.status, 'already-migrated');
  assert.equal(afterJournalLoss.counts.copied, 0);
  assert.equal(JSON.parse(readFileSync(journalPath, 'utf8')).phase, 'complete');
  assert.deepEqual(snapshot(targetDir), targetBefore);
});

// ---------------------------------------------------------------------------
// Refusals: existing target, symlinks, unreadable secret entries
// ---------------------------------------------------------------------------

test('existing canonical data is never overwritten or deleted; empty target dir is allowed', (t) => {
  const fixture = legacyFixture(t, 'existing-target');
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  mkdirAt(fixture.root, 'canonical/vanthor/data', 0o700);
  writeFileAt(targetDir, 'keep.txt', 'owner-existing-data\n', 0o600);
  writeFileAt(targetDir, 'brand.json', '{"owner":"pre-existing"}\n', 0o600);
  const targetBefore = snapshot(targetDir);
  const sourceBefore = snapshot(fixture.legacyDir);
  const plan = legacyPlan(fixture);
  assert.equal(plan.status, 'ready');
  assert.equal(plan.targetState, 'directory');

  const exec = executeVanthorDataMigration(plan);
  assert.equal(exec.ok, false);
  assert.equal(exec.status, 'blocked');
  assert.equal(exec.code, VANTHOR_COMPAT_CODES.TARGET_NOT_EMPTY);
  assert.equal(exec.migrated, false);
  assert.deepEqual(snapshot(targetDir), targetBefore, 'existing canonical data untouched');
  assert.deepEqual(snapshot(fixture.legacyDir), sourceBefore, 'legacy source untouched');
  assert.equal(existsSync(vanthorCompatWorkPaths(targetDir).stagingPath), false);
  assert.equal(existsSync(vanthorCompatWorkPaths(targetDir).lockPath), false);

  // Empty pre-existing target dir: allowed (empty rmdir + atomic rename only).
  const root2 = tempRoot(t, 'empty-target');
  const src2 = join(root2, 'legacy', 'data');
  mkdirAt(src2, '', 0o700);
  writeFileAt(src2, 'brand.json', '{"appName":"Shall Control Center"}\n', 0o600);
  const target2 = join(root2, 'canonical', 'vanthor', 'data');
  mkdirAt(target2, '', 0o700);
  const plan2 = planVanthorDataMigration({ sourceDir: src2, targetDir: target2 });
  assert.equal(plan2.status, 'ready');
  assert.equal(plan2.targetState, 'empty-dir');
  const exec2 = executeVanthorDataMigration(plan2);
  assert.equal(exec2.ok, true);
  assert.equal(exec2.status, 'migrated');
  assert.equal(readFileSync(join(target2, 'brand.json'), 'utf8'), '{"appName":"Shall Control Center"}\n');
});

test('target already matching the manifest with different extra files is treated as already-migrated (no writes)', (t) => {
  const fixture = legacyFixture(t, 'target-match-extra');
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  const plan = legacyPlan(fixture);
  const first = executeVanthorDataMigration(plan);
  assert.equal(first.status, 'migrated');
  // Simulate the app writing a new file after migration.
  writeFileAt(targetDir, 'post-migration-state.json', '{"new":true}\n', 0o600);
  const before = snapshot(targetDir);
  const again = executeVanthorDataMigration(plan);
  assert.equal(again.ok, true);
  assert.equal(again.status, 'already-migrated');
  assert.deepEqual(snapshot(targetDir), before);
});

test('symlink anywhere in the migration set blocks the plan; symlink source/target roots refused', (t) => {
  const fixture = legacyFixture(t, 'symlink');
  const outsideTarget = join(fixture.root, 'outside.txt');
  writeFileSync(outsideTarget, 'outside data\n');
  symlinkSync(outsideTarget, join(fixture.legacyDir, 'attachments', 'link.txt'));
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  const plan = legacyPlan(fixture);
  assert.equal(plan.status, 'blocked');
  assert.equal(plan.code, VANTHOR_COMPAT_CODES.SYMLINK_REFUSED);
  assert.ok(plan.blocked.some((item) => item.path === 'attachments/link.txt' && item.code === VANTHOR_COMPAT_CODES.SYMLINK_REFUSED));
  const exec = executeVanthorDataMigration(plan);
  assert.equal(exec.ok, false);
  assert.equal(exec.status, 'blocked');
  assert.equal(exec.code, VANTHOR_COMPAT_CODES.SYMLINK_REFUSED);
  assert.equal(existsSync(join(fixture.root, 'canonical')), false, 'blocked plan writes nothing');
  assert.equal(readFileSync(outsideTarget, 'utf8'), 'outside data\n');

  // symlinked source root
  const root2 = tempRoot(t, 'symlink-source');
  const realSource = join(root2, 'real-source');
  mkdirAt(realSource, '', 0o700);
  writeFileAt(realSource, 'brand.json', '{}', 0o600);
  const linkSource = join(root2, 'legacy', 'data');
  mkdirSync(dirname(linkSource), { recursive: true });
  symlinkSync(realSource, linkSource);
  const plan2 = planVanthorDataMigration({ sourceDir: linkSource, targetDir: join(root2, 'canonical', 'vanthor', 'data') });
  assert.equal(plan2.status, 'blocked');
  assert.equal(plan2.code, VANTHOR_COMPAT_CODES.SYMLINK_REFUSED);

  // symlinked target dir
  const root3 = tempRoot(t, 'symlink-target');
  const src3 = join(root3, 'legacy', 'data');
  mkdirAt(src3, '', 0o700);
  writeFileAt(src3, 'brand.json', '{}', 0o600);
  const target3 = join(root3, 'canonical', 'vanthor', 'data');
  mkdirAt(root3, 'canonical/vanthor', 0o700);
  mkdirAt(root3, 'real-target', 0o700);
  symlinkSync(join(root3, 'real-target'), target3);
  const plan3 = planVanthorDataMigration({ sourceDir: src3, targetDir: target3 });
  assert.equal(plan3.status, 'blocked');
  assert.equal(plan3.code, VANTHOR_COMPAT_CODES.TARGET_UNSAFE);
  assert.deepEqual(readdirSync(join(root3, 'real-target')), []);
});

test('secret-named entries are excluded before any read (unreadable secret fixture does not block)', (t) => {
  const root = tempRoot(t, 'secret-unreadable');
  const legacyDir = join(root, 'legacy', 'data');
  mkdirAt(legacyDir, '', 0o700);
  writeFileAt(legacyDir, 'brand.json', '{"appName":"Shall Control Center"}\n', 0o600);
  const envPath = writeFileAt(legacyDir, '.env', 'SYNTHETIC_UNREADABLE_SECRET=1\n', 0o600);
  const credsPath = writeFileAt(legacyDir, 'credentials.json', '{"token":"SYNTHETIC"}\n', 0o600);
  chmodSync(envPath, 0o000);
  chmodSync(credsPath, 0o000);
  t.after(() => { try { chmodSync(envPath, 0o600); chmodSync(credsPath, 0o600); } catch { /* temp cleanup */ } });

  const targetDir = join(root, 'canonical', 'vanthor', 'data');
  const plan = planVanthorDataMigration({ sourceDir: legacyDir, targetDir });
  assert.equal(plan.status, 'ready', 'excluded secret files must never be opened');
  assert.deepEqual(plan.entries.map((entry) => entry.path), ['brand.json']);
  assert.deepEqual(plan.excluded.map((entry) => entry.path), ['.env', 'credentials.json']);
  const exec = executeVanthorDataMigration(plan);
  assert.equal(exec.ok, true);
  assert.equal(exec.status, 'migrated');
  assert.equal(existsSync(join(targetDir, '.env')), false);
  assert.equal(existsSync(join(targetDir, 'credentials.json')), false);
  assert.equal(existsSync(envPath), true, 'unreadable secret file remains in legacy dir');
});

// ---------------------------------------------------------------------------
// Partial failure, resume, crash-safety
// ---------------------------------------------------------------------------

test('partial copy failure is resumable with no data loss and no secret leakage in the error result', (t) => {
  const fixture = legacyFixture(t, 'resume');
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  const plan = legacyPlan(fixture);
  const work = vanthorCompatWorkPaths(targetDir);
  const sourceBefore = snapshot(fixture.legacyDir);
  let calls = 0;

  const first = executeVanthorDataMigration(plan, {
    hooks: {
      beforeCopy() {
        calls += 1;
        if (calls === 3) throw Object.assign(new Error(`injected failure ${fixture.secretMarker}`), { code: 'EIO' });
      },
    },
  });
  assert.equal(first.ok, false);
  assert.equal(first.status, 'failed');
  assert.equal(first.code, VANTHOR_COMPAT_CODES.COPY_FAILED);
  assert.equal(first.phase, 'staging');
  assert.equal(first.resumable, true);
  assert.equal(JSON.stringify(first).includes(fixture.secretMarker), false, 'error result must not leak hook message/secret');
  assert.equal(first.detailCode, 'EIO');
  assert.equal(existsSync(targetDir), false, 'no partial target is ever visible');
  assert.equal(existsSync(work.lockPath), false, 'lock released after failure');
  assert.ok(existsSync(work.stagingPath), 'staging kept for resume');
  assert.deepEqual(snapshot(fixture.legacyDir), sourceBefore, 'legacy source untouched after failure');

  const journalDuringFailure = JSON.parse(readFileSync(work.journalPath, 'utf8'));
  assert.equal(journalDuringFailure.phase, 'staging');
  assert.equal(journalDuringFailure.attempts, 1);
  assert.equal(Object.keys(journalDuringFailure.progress).length, 2, 'two files were fully copied+verified before the injected failure');
  assert.equal(JSON.stringify(journalDuringFailure).includes(fixture.secretMarker), false);

  // Resume: already-verified staged files are not re-copied; the rest are.
  const second = executeVanthorDataMigration(plan);
  assert.equal(second.ok, true);
  assert.equal(second.status, 'migrated');
  assert.equal(second.verified, true);
  assert.equal(second.phase, 'complete');
  assert.equal(second.counts.copied + second.counts.verifiedExisting, fixture.counts.files);
  assert.equal(second.counts.verifiedExisting, 2);
  assert.equal(second.counts.copied, fixture.counts.files - 2);
  assert.equal(existsSync(work.stagingPath), false);
  assert.equal(existsSync(work.lockPath), false);
  assert.equal(JSON.parse(readFileSync(work.journalPath, 'utf8')).attempts, 2);
  assert.equal(verifyTreeManifest(targetDir, plan.entries, { checkMode: true }).ok, true);
  assert.deepEqual(snapshot(fixture.legacyDir), sourceBefore);
});

test('tampered staging is detected and recopied from the verified legacy source on resume', (t) => {
  const fixture = legacyFixture(t, 'tamper-staging');
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  const plan = legacyPlan(fixture);
  const work = vanthorCompatWorkPaths(targetDir);
  let calls = 0;
  const first = executeVanthorDataMigration(plan, {
    hooks: { beforeCopy() { calls += 1; if (calls === 4) throw new Error('injected'); } },
  });
  assert.equal(first.status, 'failed');
  const stagedNames = Object.keys(JSON.parse(readFileSync(work.journalPath, 'utf8')).progress);
  assert.equal(stagedNames.length, 3);
  const tamperedPath = join(work.stagingPath, ...stagedNames[0].split('/'));
  writeFileSync(tamperedPath, 'tampered staging content');
  const second = executeVanthorDataMigration(plan);
  assert.equal(second.ok, true);
  assert.equal(second.status, 'migrated');
  assert.equal(second.counts.verifiedExisting, 2, 'tampered staged file was not trusted');
  assert.equal(verifyTreeManifest(targetDir, plan.entries, { checkMode: true }).ok, true);
  assert.notEqual(readFileSync(join(targetDir, ...stagedNames[0].split('/')), 'utf8'), 'tampered staging content');
});

test('failure before commit and failure after atomic rename are both resumable without losing data', (t) => {
  // beforeCommit: staging fully verified, target still absent; rerun resumes to commit.
  const fixture = legacyFixture(t, 'before-commit');
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  const plan = legacyPlan(fixture);
  const work = vanthorCompatWorkPaths(targetDir);
  const first = executeVanthorDataMigration(plan, { hooks: { beforeCommit() { throw new Error('injected before commit'); } } });
  assert.equal(first.ok, false);
  assert.equal(first.status, 'failed');
  assert.equal(first.phase, 'verify');
  assert.equal(first.resumable, true);
  assert.equal(existsSync(targetDir), false);
  assert.ok(existsSync(work.stagingPath));
  assert.equal(JSON.parse(readFileSync(work.journalPath, 'utf8')).phase, 'staged');
  assert.equal(existsSync(work.lockPath), false);
  const second = executeVanthorDataMigration(plan);
  assert.equal(second.ok, true);
  assert.equal(second.status, 'migrated');
  assert.equal(second.counts.copied, 0);
  assert.equal(second.counts.verifiedExisting, fixture.counts.files);
  assert.equal(verifyTreeManifest(targetDir, plan.entries, { checkMode: true }).ok, true);

  // afterCommit: rename happened but journal completion was not recorded.
  const fixture2 = legacyFixture(t, 'after-commit');
  const targetDir2 = join(fixture2.root, 'canonical', 'vanthor', 'data');
  const plan2 = legacyPlan(fixture2);
  const work2 = vanthorCompatWorkPaths(targetDir2);
  const crash = executeVanthorDataMigration(plan2, { hooks: { afterCommit() { throw new Error('injected after commit'); } } });
  assert.equal(crash.ok, false);
  assert.equal(crash.status, 'failed');
  assert.equal(crash.code, VANTHOR_COMPAT_CODES.COMMIT_FAILED);
  assert.equal(crash.phase, 'commit');
  assert.equal(existsSync(work2.stagingPath), false, 'staging was atomically renamed to target');
  assert.equal(JSON.parse(readFileSync(work2.journalPath, 'utf8')).phase, 'committing');
  assert.equal(verifyTreeManifest(targetDir2, plan2.entries, { checkMode: true }).ok, true);
  const recovered = executeVanthorDataMigration(plan2);
  assert.equal(recovered.ok, true);
  assert.equal(recovered.status, 'already-migrated');
  assert.equal(recovered.verified, true);
  assert.equal(JSON.parse(readFileSync(work2.journalPath, 'utf8')).phase, 'complete');
  assert.equal(verifyTreeManifest(targetDir2, plan2.entries, { checkMode: true }).ok, true);
});

test('staging replaced by a symlink is refused; journal/staging are never followed', (t) => {
  const fixture = legacyFixture(t, 'staging-symlink');
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  const plan = legacyPlan(fixture);
  const work = vanthorCompatWorkPaths(targetDir);
  let calls = 0;
  const failed = executeVanthorDataMigration(plan, { hooks: { beforeCopy() { calls += 1; if (calls === 2) throw new Error('injected'); } } });
  assert.equal(failed.status, 'failed');
  const outside = join(fixture.root, 'outside-dir');
  mkdirAt(outside, '', 0o700);
  writeFileSync(join(outside, 'keep.txt'), 'outside\n');
  rmSync(work.stagingPath, { recursive: true, force: true });
  symlinkSync(outside, work.stagingPath);
  const resumed = executeVanthorDataMigration(plan);
  assert.equal(resumed.ok, false);
  assert.equal(resumed.status, 'blocked');
  assert.equal(resumed.code, VANTHOR_COMPAT_CODES.STAGING_UNSAFE);
  assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), 'outside\n');
  assert.equal(existsSync(targetDir), false);
});

test('exclusive lock: live holder blocks; dead-pid stale lock is reclaimed', (t) => {
  const fixture = legacyFixture(t, 'lock');
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  const plan = legacyPlan(fixture);
  const work = vanthorCompatWorkPaths(targetDir);
  mkdirAt(work.workDir, '', 0o700);
  writeFileSync(work.lockPath, JSON.stringify({ pid: process.pid, planId: plan.planId, at: new Date().toISOString() }));
  const locked = executeVanthorDataMigration(plan);
  assert.equal(locked.ok, false);
  assert.equal(locked.status, 'locked');
  assert.equal(locked.code, VANTHOR_COMPAT_CODES.LOCKED);
  assert.equal(existsSync(targetDir), false);
  assert.equal(existsSync(work.lockPath), true, 'live lock is not removed');
  rmSync(work.lockPath);

  // A dead pid's lock is stale and reclaimed.
  const dead = spawnSync(process.execPath, ['-e', '0']);
  assert.ok(Number.isInteger(dead.pid) && dead.pid > 0);
  writeFileSync(work.lockPath, JSON.stringify({ pid: dead.pid, planId: plan.planId, at: new Date().toISOString() }));
  const stale = executeVanthorDataMigration(plan);
  assert.equal(stale.ok, true);
  assert.equal(stale.status, 'migrated');
  assert.equal(existsSync(work.lockPath), false);
  assert.equal(verifyTreeManifest(targetDir, plan.entries, { checkMode: true }).ok, true);
});

test('stale-lock reclaim is serialized: concurrent reclaimers yield one winner and never unlink a fresh lock', async (t) => {
  const fixture = legacyFixture(t, 'lock-race');
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  const plan = legacyPlan(fixture);
  const work = vanthorCompatWorkPaths(targetDir);
  mkdirAt(work.workDir, '', 0o700);
  const dead = spawnSync(process.execPath, ['-e', '0']);
  assert.ok(Number.isInteger(dead.pid) && dead.pid > 0);
  writeFileSync(
    work.lockPath,
    JSON.stringify({ pid: dead.pid, planId: plan.planId, at: new Date().toISOString() }),
    { mode: 0o600 },
  );

  const planPath = join(fixture.root, 'race-plan.json');
  writeFileSync(planPath, JSON.stringify(plan));
  const barrierDir = join(fixture.root, 'race-barrier');
  const eventDir = join(fixture.root, 'race-events');
  const resultDir = join(fixture.root, 'race-results');
  mkdirSync(barrierDir);
  mkdirSync(eventDir);
  mkdirSync(resultDir);
  const REAPERS = 3;
  const compatUrl = new URL('../src/vanthorDataCompat.js', import.meta.url).href;
  const driverPath = join(fixture.root, 'race-driver.mjs');
  writeFileSync(driverPath, [
    "import { appendFileSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    "const [planPath, barrierDir, id, total, eventDir, resultDir] = process.argv.slice(2);",
    `const { executeVanthorDataMigration, vanthorCompatWorkPaths } = await import(${JSON.stringify(compatUrl)});`,
    "const plan = JSON.parse(readFileSync(planPath, 'utf8'));",
    "const work = vanthorCompatWorkPaths(plan.targetDir);",
    "const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);",
    "const events = join(eventDir, `events-${id}.jsonl`);",
    "const record = (entry) => appendFileSync(events, JSON.stringify({ id: Number(id), ...entry }) + '\\n');",
    "let barrierReleased = false;",
    "const barrier = () => {",
    "  if (barrierReleased) return;",
    "  writeFileSync(join(barrierDir, `arrived-${id}`), '1');",
    "  const deadline = Date.now() + 40000;",
    "  while (Date.now() < deadline) {",
    "    if (readdirSync(barrierDir).filter((name) => name.startsWith('arrived-')).length >= Number(total)) { barrierReleased = true; return; }",
    "    sleep(2);",
    "  }",
    "  throw new Error('race barrier timeout');",
    "};",
    "let entered = false;",
    "let result;",
    "try {",
    "  result = executeVanthorDataMigration(plan, {",
    "    hooks: {",
    "      beforeLockReclaim() { record({ event: 'observed-stale' }); barrier(); record({ event: 'released' }); },",
    "      beforeCopy() {",
    "        if (entered) return;",
    "        entered = true;",
    "        const lockStat = statSync(work.lockPath);",
    "        record({ event: 'enter', lockMode: lockStat.mode & 0o777, lockIno: lockStat.ino });",
    "        sleep(120);",
    "      },",
    "    },",
    "  });",
    "} catch (error) {",
    "  result = { thrown: String(error && error.message ? error.message : error) };",
    "}",
    "writeFileSync(join(resultDir, `result-${id}.json`), JSON.stringify({ id: Number(id), result }));",
  ].join('\n'));

  const completed = await Promise.all(Array.from({ length: REAPERS }, (_, i) => runNodeAsync([
    driverPath, planPath, barrierDir, String(i), String(REAPERS), eventDir, resultDir,
  ])));
  for (const [i, child] of completed.entries()) assert.equal(child.code, 0, `reclaimer ${i}: ${child.stderr}`);

  const results = Array.from({ length: REAPERS }, (_, i) => JSON.parse(readFileSync(join(resultDir, `result-${i}.json`), 'utf8')).result);
  const winners = results.filter((result) => result && (result.status === 'migrated' || result.status === 'already-migrated'));
  assert.equal(winners.length, 1, 'exactly one concurrent reclaimer may own the migration');
  const blocked = results.filter((result) => result && result.status === 'locked');
  assert.equal(blocked.length, REAPERS - 1, 'every losing reclaimer fails closed');
  for (const result of blocked) assert.equal(result.code, VANTHOR_COMPAT_CODES.LOCKED);

  const enters = [];
  for (let i = 0; i < REAPERS; i += 1) {
    const file = join(eventDir, `events-${i}.jsonl`);
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
      const event = JSON.parse(line);
      if (event.event === 'enter') enters.push(event);
    }
  }
  assert.equal(enters.length, 1, 'only one reclaimer entered the locked migration body');
  assert.equal(enters[0].lockMode, 0o600, 'the freshly reclaimed lock is private (0600)');
  assert.equal(existsSync(work.lockPath), false, 'winner released its lock');
  assert.deepEqual(readdirSync(work.workDir).filter((name) => name.endsWith('.reclaim')), [], 'no reclaim guard left behind');
  assert.equal(verifyTreeManifest(targetDir, plan.entries, { checkMode: true }).ok, true);
});

test('stale-lock reclaim re-observes under the guard: a fresh live lock is untouched and an existing guard blocks reclaim', (t) => {
  const fixture = legacyFixture(t, 'lock-guard');
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  const plan = legacyPlan(fixture);
  const work = vanthorCompatWorkPaths(targetDir);
  mkdirAt(work.workDir, '', 0o700);
  const dead = spawnSync(process.execPath, ['-e', '0']);
  assert.ok(Number.isInteger(dead.pid) && dead.pid > 0);
  const staleDocument = JSON.stringify({ pid: dead.pid, planId: plan.planId, at: new Date().toISOString() });
  const freshDocument = JSON.stringify({ pid: process.pid, planId: plan.planId, at: new Date().toISOString() });

  // Another process replaces the stale lock after we observed it: the reclaimer
  // must re-observe under the guard and leave the fresh live lock untouched.
  writeFileSync(work.lockPath, staleDocument, { mode: 0o600 });
  const replaced = executeVanthorDataMigration(plan, {
    hooks: {
      beforeLockReclaim() {
        rmSync(work.lockPath);
        writeFileSync(work.lockPath, freshDocument, { mode: 0o600 });
      },
    },
  });
  assert.equal(replaced.ok, false);
  assert.equal(replaced.status, 'locked');
  assert.equal(replaced.code, VANTHOR_COMPAT_CODES.LOCKED);
  assert.equal(readFileSync(work.lockPath, 'utf8'), freshDocument, 'a fresh live lock must not be removed or rewritten');
  assert.equal(existsSync(targetDir), false, 'no migration may start');
  assert.equal(existsSync(`${work.lockPath}.reclaim`), false, 'the reclaim guard was released');

  // An existing reclaim guard blocks every other reclaimer; the guard is never
  // deleted by a loser and the stale lock stays exactly as it was.
  rmSync(work.lockPath);
  writeFileSync(work.lockPath, staleDocument, { mode: 0o600 });
  writeFileSync(`${work.lockPath}.reclaim`, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { mode: 0o600 });
  const blockedByGuard = executeVanthorDataMigration(plan);
  assert.equal(blockedByGuard.ok, false);
  assert.equal(blockedByGuard.status, 'locked');
  assert.equal(blockedByGuard.code, VANTHOR_COMPAT_CODES.LOCKED);
  assert.equal(readFileSync(work.lockPath, 'utf8'), staleDocument, 'stale lock untouched while another reclaimer holds the guard');
  assert.equal(existsSync(`${work.lockPath}.reclaim`), true, 'a losing reclaimer never deletes a foreign guard');
  rmSync(`${work.lockPath}.reclaim`);

  // Once the guard is gone the same stale lock can be reclaimed.
  const reclaimed = executeVanthorDataMigration(plan);
  assert.equal(reclaimed.ok, true);
  assert.equal(reclaimed.status, 'migrated');
  assert.equal(existsSync(work.lockPath), false);
  assert.equal(verifyTreeManifest(targetDir, plan.entries, { checkMode: true }).ok, true);
});

test('journal mismatch/tamper is refused without touching data', (t) => {
  const fixture = legacyFixture(t, 'journal');
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  const plan = legacyPlan(fixture);
  const work = vanthorCompatWorkPaths(targetDir);
  const first = executeVanthorDataMigration(plan);
  assert.equal(first.status, 'migrated');
  const journalBefore = readFileSync(work.journalPath, 'utf8');

  // A journal from another plan id is refused, never overwritten.
  const mutated = JSON.parse(journalBefore);
  mutated.planId = 'mig_different_plan';
  writeFileSync(work.journalPath, JSON.stringify(mutated));
  const mismatch = executeVanthorDataMigration(plan);
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.status, 'blocked');
  assert.equal(mismatch.code, VANTHOR_COMPAT_CODES.JOURNAL_MISMATCH);
  assert.equal(JSON.parse(readFileSync(work.journalPath, 'utf8')).planId, 'mig_different_plan');

  // Corrupt JSON is refused, not deleted.
  writeFileSync(work.journalPath, '{ not json');
  const corrupt = executeVanthorDataMigration(plan);
  assert.equal(corrupt.ok, false);
  assert.equal(corrupt.code, VANTHOR_COMPAT_CODES.JOURNAL_CORRUPT);
  assert.equal(readFileSync(work.journalPath, 'utf8'), '{ not json');

  // Restoring the original complete journal restores the idempotent no-op.
  writeFileSync(work.journalPath, journalBefore);
  const again = executeVanthorDataMigration(plan);
  assert.equal(again.ok, true);
  assert.equal(again.status, 'already-migrated');
});

test('source changed after plan: copy verification refuses, then a fresh plan quarantines stale staging and succeeds', (t) => {
  const fixture = legacyFixture(t, 'source-changed');
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  const plan = legacyPlan(fixture);
  const work = vanthorCompatWorkPaths(targetDir);
  const brandPath = join(fixture.legacyDir, 'brand.json');
  writeFileSync(brandPath, '{"appName":"Shall Control Center","changed":"after-plan"}\n');
  const first = executeVanthorDataMigration(plan);
  assert.equal(first.ok, false);
  assert.equal(first.status, 'failed');
  assert.equal(first.code, VANTHOR_COMPAT_CODES.COPY_VERIFY_FAILED);
  assert.equal(first.resumable, true);
  assert.equal(existsSync(targetDir), false, 'stale copy must not become visible');
  const oldJournal = JSON.parse(readFileSync(work.journalPath, 'utf8'));
  assert.equal(oldJournal.planId, plan.planId);

  // The legacy data changed after the plan (e.g. the stopped app wrote).
  // Re-plan: new manifest/hashes/planId; execution quarantines the abandoned
  // staging+journal (rename, never delete) instead of staying stuck.
  const replanned = legacyPlan(fixture);
  assert.notEqual(replanned.planId, plan.planId);
  const second = executeVanthorDataMigration(replanned);
  assert.equal(second.ok, true);
  assert.equal(second.status, 'migrated');
  assert.equal(second.verified, true);
  assert.equal(readFileSync(join(targetDir, 'brand.json'), 'utf8'), '{"appName":"Shall Control Center","changed":"after-plan"}\n');
  assert.equal(verifyTreeManifest(targetDir, replanned.entries, { checkMode: true }).ok, true);
  const leftovers = readdirSync(work.workDir).filter((name) => name.includes('.stale-'));
  assert.ok(leftovers.some((name) => name.includes('.staging.stale-')), 'old staging is quarantined, not deleted');
  assert.ok(leftovers.some((name) => name.includes('.journal.json.stale-')), 'old journal is quarantined, not deleted');
  assert.equal(JSON.parse(readFileSync(work.journalPath, 'utf8')).phase, 'complete');
});

test('target divergence after completion is refused (TARGET_VERIFY_FAILED), never overwritten', (t) => {
  const fixture = legacyFixture(t, 'diverged-target');
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  const plan = legacyPlan(fixture);
  assert.equal(executeVanthorDataMigration(plan).status, 'migrated');
  const sourceBefore = snapshot(fixture.legacyDir);
  const brandPath = join(targetDir, 'brand.json');
  writeFileSync(brandPath, '{"appName":"changed after completion"}\n');
  const diverged = snapshot(targetDir);
  const again = executeVanthorDataMigration(plan);
  assert.equal(again.ok, false);
  assert.equal(again.status, 'failed');
  assert.equal(again.code, VANTHOR_COMPAT_CODES.TARGET_VERIFY_FAILED);
  assert.equal(again.migrated, false);
  assert.deepEqual(snapshot(targetDir), diverged, 'diverged canonical target is not overwritten or repaired silently');
  assert.deepEqual(snapshot(fixture.legacyDir), sourceBefore, 'legacy source is untouched');
  assert.equal(readFileSync(join(targetDir, 'brand.json'), 'utf8'), '{"appName":"changed after completion"}\n');
});

test('unowned staging dir without a journal is refused, not deleted', (t) => {
  const fixture = legacyFixture(t, 'staging-conflict');
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  const plan = legacyPlan(fixture);
  const work = vanthorCompatWorkPaths(targetDir);
  mkdirAt(work.workDir, '', 0o700);
  mkdirAt(work.stagingPath, '', 0o700);
  writeFileSync(join(work.stagingPath, 'foreign.txt'), 'owned by someone else\n');
  const result = executeVanthorDataMigration(plan);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'blocked');
  assert.equal(result.code, VANTHOR_COMPAT_CODES.STAGING_CONFLICT);
  assert.equal(existsSync(targetDir), false);
  assert.equal(readFileSync(join(work.stagingPath, 'foreign.txt'), 'utf8'), 'owned by someone else\n');
  assert.equal(existsSync(work.journalPath), false);
  assert.equal(existsSync(work.lockPath), false);
});

test('existing work dir permissions are not widened; new staging/journal stay private', (t) => {
  const fixture = legacyFixture(t, 'modes');
  const targetDir = join(fixture.root, 'canonical', 'vanthor', 'data');
  const plan = legacyPlan(fixture);
  const work = vanthorCompatWorkPaths(targetDir);
  mkdirAt(work.workDir, '', 0o755);
  const exec = executeVanthorDataMigration(plan);
  assert.equal(exec.ok, true);
  assert.equal(statSync(work.workDir).mode & 0o777, 0o755, 'existing directory mode is not changed');
  assert.equal(statSync(work.journalPath).mode & 0o777, 0o600);
  assert.equal(statSync(targetDir).mode & 0o777, 0o700);
  assert.equal(statSync(join(targetDir, 'brand.json')).mode & 0o777, 0o600);
});
