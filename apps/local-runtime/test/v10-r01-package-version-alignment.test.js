// V7.1 P0-10 / R01 — package metadata version alignment (SW-389).
//
// Regression for the w386 finding: the packaging helpers wrote 3.1.0 metadata
// around a runtime whose package.json / CLI VERSION / health all report
// 0.1.0. The packaged version now derives from the runtime source, every
// runtime version source must agree, and an explicit mismatching --version is
// rejected before any artifact is produced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertRuntimeVersionMatches, channelPlan, runtimeSourceVersion,
} from '../../../scripts/v64-package-helpers.mjs';
import {
  verifyPackageContents, windowsChannelPlan,
} from '../../../scripts/build-windows-portable.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const HELPER = join(REPO, 'scripts/v64-package-helpers.mjs');
const WINDOWS_BUILDER = join(REPO, 'scripts/build-windows-portable.mjs');
const MAC_SCRIPT = join(REPO, 'scripts/package-macos-dmg.sh');

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    timeout: options.timeout ?? 60_000,
    cwd: options.cwd ?? REPO,
    env: options.env ?? process.env,
  });
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

test('runtime source version is the package.json version and matches scripts VERSION and the runtime health literal', () => {
  const packageVersion = readJson(join(REPO, 'package.json')).version;
  const cliSource = readFileSync(join(REPO, 'scripts/shall.mjs'), 'utf8');
  const cliMatch = /export\s+const\s+VERSION\s*=\s*['"]([^'"]+)['"]/.exec(cliSource);
  const appSource = readFileSync(join(REPO, 'apps/local-runtime/src/app.js'), 'utf8');
  const healthBlock = appSource.slice(appSource.indexOf('const runtimeHealthIdentity'));
  const healthMatch = /version:\s*['"]([^'"]+)['"]/.exec(healthBlock);

  assert.ok(cliMatch, 'scripts/shall.mjs must export VERSION');
  assert.ok(healthMatch, 'runtimeHealthIdentity must carry a version literal');
  assert.equal(runtimeSourceVersion(), packageVersion);
  assert.equal(cliMatch[1], packageVersion);
  assert.equal(healthMatch[1], packageVersion);
  assert.match(packageVersion, /^[0-9]+\.[0-9]+\.[0-9]+/);
  assert.equal(assertRuntimeVersionMatches(packageVersion), packageVersion);
});

test('channelPlan defaults to the runtime version and rejects a mismatching explicit --version in both channels', () => {
  const runtimeVersion = runtimeSourceVersion();
  for (const channel of ['stable', 'development']) {
    const plan = channelPlan(channel);
    assert.equal(plan.version, runtimeVersion, `${channel} must default to the runtime source version`);
    const definition = channelPlan(channel, { version: runtimeVersion });
    assert.equal(definition.version, runtimeVersion);
  }

  const stale = runtimeVersion === '3.1.0' ? '9.9.9' : '3.1.0';
  for (const channel of ['stable', 'development']) {
    assert.throws(
      () => channelPlan(channel, { version: stale }),
      (error) => {
        assert.match(error.message, /does not match the runtime source version/);
        assert.ok(error.message.includes(stale), 'the rejected explicit version must be named');
        assert.ok(error.message.includes(runtimeVersion), 'the runtime source version must be named');
        assert.match(error.message, /refusing to write mismatched package metadata/);
        return true;
      },
    );
  }
  assert.throws(() => channelPlan('stable', { version: 'nope' }), /--version must look like a dotted version/);
  assert.throws(() => assertRuntimeVersionMatches(stale), /does not match the runtime source version/);
});

test('helper CLI plan resolves the runtime version by default and exits non-zero on a mismatching --version', () => {
  const runtimeVersion = runtimeSourceVersion();
  const stale = runtimeVersion === '3.1.0' ? '9.9.9' : '3.1.0';

  const defaultPlan = run(process.execPath, [HELPER, 'plan', '--channel', 'stable']);
  assert.equal(defaultPlan.status, 0, defaultPlan.stderr);
  assert.equal(JSON.parse(defaultPlan.stdout).version, runtimeVersion);

  const matching = run(process.execPath, [HELPER, 'plan', '--channel', 'development', '--version', runtimeVersion]);
  assert.equal(matching.status, 0, matching.stderr);
  assert.equal(JSON.parse(matching.stdout).version, runtimeVersion);

  const rejected = run(process.execPath, [HELPER, 'plan', '--channel', 'stable', '--version', stale]);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /does not match the runtime source version/);
  assert.ok(rejected.stderr.includes(stale));
  assert.ok(rejected.stderr.includes(runtimeVersion));
  assert.equal(rejected.stdout, '');

  const empty = run(process.execPath, [HELPER, 'plan', '--channel', 'stable', '--version=']);
  assert.notEqual(empty.status, 0);
  assert.match(empty.stderr, /--version must look like a dotted version/);
});

test('macOS package script has no hardcoded old default version and only passes an explicit --version override', () => {
  const script = readFileSync(MAC_SCRIPT, 'utf8');
  assert.match(script, /^VERSION=""$/m, 'the shell script must not hardcode 3.1.0 as its default');
  assert.match(script, /VERSION_SET=0/);
  assert.doesNotMatch(script, /VERSION="3\.1\.0"/);
  assert.match(script, /If provided, --version must match|Must match the runtime/);
  assert.match(script, /PLAN_ARGS=\(plan --channel "\$CHANNEL" --build "\$BUILD"\)/);
  assert.match(script, /if \[ "\$VERSION_SET" = "1" \]; then PLAN_ARGS\+=\(--version "\$VERSION"\); fi/);
  assert.match(script, /if \[ "\$VERSION_SET" = "1" \]; then ASSEMBLE_ARGS\+=\(--version "\$VERSION"\); fi/);
  assert.match(script, /if \[ "\$VERSION_SET" = "1" \]; then FINAL_ARGS\+=\(--version "\$VERSION"\); fi/);
  const syntax = run('/bin/bash', ['-n', MAC_SCRIPT]);
  if (syntax.error?.code !== 'ENOENT') assert.equal(syntax.status, 0, syntax.stderr);
});

test('runtime source version fails closed when package.json, CLI VERSION and health disagree (temp fixture)', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-runtime-version-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'apps/local-runtime/src'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name: 'fixture', version: '4.2.1' }, null, 2)}\n`);
  writeFileSync(join(dir, 'scripts/shall.mjs'), "#!/usr/bin/env node\nexport const VERSION = '4.2.1';\n");
  writeFileSync(join(dir, 'apps/local-runtime/src/app.js'), [
    '  const runtimeHealthIdentity = () => ({',
    "    status: 'ok',",
    '    app: brand.appName,',
    "    version: '4.2.1',",
    '    dataProfile: { id: basename(runtimeDataDir), dataDir: runtimeDataDir },',
    '  });',
    '',
  ].join('\n'));
  assert.equal(runtimeSourceVersion(dir), '4.2.1');

  writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name: 'fixture', version: '5.0.0' })}\n`);
  assert.throws(
    () => runtimeSourceVersion(dir),
    (error) => {
      assert.match(error.message, /runtime source versions disagree/);
      assert.match(error.message, /package\.json=5\.0\.0/);
      assert.match(error.message, /scripts\/shall\.mjs VERSION=4\.2\.1/);
      assert.match(error.message, /runtime health=4\.2\.1/);
      return true;
    },
  );

  writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name: 'fixture', version: '4.2.2' })}\n`);
  writeFileSync(join(dir, 'scripts/shall.mjs'), "export const VERSION = '4.2.2';\n");
  assert.throws(() => runtimeSourceVersion(dir), /runtime health=4\.2\.1/);
  writeFileSync(join(dir, 'apps/local-runtime/src/app.js'), "const runtimeHealthIdentity = () => ({ status: 'ok', app: brand.appName, version: '4.2.2' });\n");
  assert.equal(runtimeSourceVersion(dir), '4.2.2');

  writeFileSync(join(dir, 'package.json'), '{ not json');
  assert.throws(() => runtimeSourceVersion(dir), /package\.json is not valid JSON/);
});

test('Windows channel plan and CLI default to the runtime version and reject a mismatching explicit --version', () => {
  const runtimeVersion = runtimeSourceVersion();
  const stale = runtimeVersion === '3.1.0' ? '9.9.9' : '3.1.0';
  const stable = windowsChannelPlan('stable');
  const development = windowsChannelPlan('development');
  assert.equal(stable.version, runtimeVersion);
  assert.equal(development.version, runtimeVersion);
  assert.ok(stable.zipFileName.includes(`-${runtimeVersion}-windows-x64-portable.zip`));
  assert.throws(() => windowsChannelPlan('stable', { version: stale }), /does not match the runtime source version/);
  assert.throws(() => windowsChannelPlan('stable', { version: 'test' }), /--version must look like a dotted version/);

  const plan = run(process.execPath, [WINDOWS_BUILDER, '--print-plan']);
  assert.equal(plan.status, 0, plan.stderr);
  assert.deepEqual(plan.stdout ? JSON.parse(plan.stdout).map((entry) => entry.version) : [], [runtimeVersion]);

  const rejected = run(process.execPath, [WINDOWS_BUILDER, '--print-plan', '--version', stale]);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /does not match the runtime source version/);
  assert.ok(rejected.stderr.includes(stale));
  assert.ok(rejected.stderr.includes(runtimeVersion));
});

test('Windows verification reports an app/package.json version that disagrees with the manifest', () => {
  const manifest = {
    schema: 1,
    channel: 'stable',
    appName: 'Shall Control Center',
    version: '9.9.9',
    port: 3997,
    artifact: { rootDirectory: 'root' },
    executable: { launcher: 'Shall Control Center.cmd', stopLauncher: 'Stop Shall Control Center.cmd', icon: 'Shall Control Center.ico' },
    files: [],
  };
  const files = new Map([
    ['app/package.json', Buffer.from(JSON.stringify({ name: 'shall-control-center', version: '0.1.0' }))],
  ]);
  const problems = verifyPackageContents({ files, manifest });
  assert.ok(
    problems.some((problem) => problem.includes('app/package.json version 0.1.0 does not match manifest version 9.9.9')),
    problems.join('\n'),
  );
});
