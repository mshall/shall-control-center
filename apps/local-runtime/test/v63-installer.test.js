import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import net from 'node:net';

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const INSTALLER = resolve(ROOT, 'scripts/install-macos-app.sh');
const TEMPLATE = resolve(ROOT, 'packaging/macos/Vanthor.app');
const APP_FILE_NAME = 'Vanthor.app';
const LEGACY_APP_FILE_NAME = 'Shall Control Center.app';
const STABLE_PROFILE = ['shall', 'control', 'center'].join('-');
const LAUNCHER = resolve(TEMPLATE, 'Contents/MacOS/Shall');
const LAUNCHER_REL = 'Contents/MacOS/Shall';
const CONFIG_REL = 'Contents/Resources/runtime-config';
const LAUNCHER_LOG_REL = 'Library/Application Support/Shall Control Center/Logs/launcher.log';
const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
const NODE_DIR = dirname(process.execPath);
const MAC_ONLY = process.platform === 'darwin' ? false : 'macOS-only installer';

function makeSandbox(t) {
  const base = mkdtempSync(join(tmpdir(), 'shall-v63-installer-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const work = join(base, "Spaces 'and' ünïcode 日本");
  const home = join(work, 'home');
  mkdirSync(home, { recursive: true });
  return { base, work, home };
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function expectedConfig(root, node, port) {
  return [
    `SHALL_ROOT=${shellQuote(root)}`,
    `SHALL_NODE_BIN=${shellQuote(node)}`,
    `SHALL_PORT=${shellQuote(String(port))}`,
    '',
  ].join('\n');
}

function writeFakeRepo(base, transformInstaller) {
  const repo = join(base, "Répo with spaces and 'quote' 日本");
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  mkdirSync(join(repo, 'scripts/local'), { recursive: true });
  mkdirSync(join(repo, 'packaging/macos'), { recursive: true });
  if (transformInstaller) {
    const original = readFileSync(INSTALLER, 'utf8');
    const transformed = transformInstaller(original);
    assert.notEqual(transformed, original, 'fault injection must modify the installer copy');
    writeFileSync(join(repo, 'scripts/install-macos-app.sh'), transformed, { mode: 0o755 });
  } else {
    cpSync(INSTALLER, join(repo, 'scripts/install-macos-app.sh'));
  }
  cpSync(TEMPLATE, join(repo, 'packaging/macos', APP_FILE_NAME), { recursive: true });
  cpSync(join(ROOT, 'scripts/local/deploy-macos-dev-helpers.mjs'), join(repo, 'scripts/local/deploy-macos-dev-helpers.mjs'));
  writeFileSync(join(repo, 'scripts/shall.mjs'), [
    "import { appendFileSync, writeSync } from 'node:fs';",
    'const args = process.argv.slice(2);',
    "appendFileSync(process.env.FAKE_SHALL_LOG, JSON.stringify({ argv: args, cwd: process.cwd() }) + '\\n');",
    'if (process.env.FAKE_SHALL_ALREADY) {',
    "  writeSync(1, JSON.stringify({ ok: false, code: 3, state: 'running', alreadyRunning: true, reused: true, requestedPort: Number(process.env.FAKE_SHALL_PORT) + 1, actualPort: Number(process.env.FAKE_SHALL_PORT) }) + '\\n');",
    '  process.exit(3);',
    '}',
    'if (process.env.FAKE_SHALL_FAIL) {',
    "  process.stderr.write('fake runtime stderr: startup refused\\n');",
    "  process.stdout.write(JSON.stringify({ ok: false, command: 'start', code: 7, error: 'fake startup failure' }) + '\\n');",
    '  process.exit(7);',
    '}',
    'const port = Number(process.env.FAKE_SHALL_PORT);',
    "process.stdout.write(JSON.stringify({ ok: true, command: 'start', port }) + '\\n');",
    '',
  ].join('\n'));
  return repo;
}

function writeLegacyOwnedBundle(targetRoot, markerFile, markerText) {
  mkdirSync(targetRoot, { recursive: true });
  const legacyApp = join(targetRoot, LEGACY_APP_FILE_NAME);
  cpSync(TEMPLATE, legacyApp, { recursive: true });
  writeFileSync(join(legacyApp, 'Contents/Resources', markerFile), markerText);
  return legacyApp;
}

function installerEnv(home, extra = {}) {
  return {
    HOME: home,
    PATH: `${NODE_DIR}:${SYSTEM_PATH}`,
    LANG: 'en_US.UTF-8',
    ...extra,
  };
}

function runInstaller(repo, home, { targetRoot, extraEnv = {} } = {}) {
  const args = [join(repo, 'scripts/install-macos-app.sh')];
  if (targetRoot) args.push('--target', targetRoot);
  return spawnSync('/bin/bash', args, {
    cwd: home,
    env: installerEnv(home, extraEnv),
    encoding: 'utf8',
    timeout: 30_000,
  });
}

function appPath(home, targetRoot) {
  return join(targetRoot || join(home, 'Applications'), APP_FILE_NAME);
}

function installOk(repo, home, options = {}) {
  const result = runInstaller(repo, home, options);
  assert.equal(result.status, 0, `installer failed:\n${result.stdout}\n${result.stderr}`);
  const app = appPath(home, options.targetRoot);
  assert.ok(existsSync(app), `installed app missing: ${app}`);
  return app;
}

function makeOpener(base) {
  const file = join(base, 'fake opener.sh');
  const log = join(base, 'opened-url.txt');
  writeFileSync(file, '#!/bin/bash\nprintf "%s\\n" "$1" > "$FAKE_OPEN_LOG"\n');
  chmodSync(file, 0o755);
  return { file, log };
}

function deadPid() {
  for (let pid = 2_000_000; pid > 1000; pid -= 1) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error?.code === 'ESRCH') return pid;
    }
  }
  throw new Error('could not find an unused PID');
}

function freePort() {
  return new Promise((resolvePort, rejectPort) => {
    const server = net.createServer();
    server.once('error', rejectPort);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

function stableRunJson(home) {
  return join(home, 'Library', 'Application Support', STABLE_PROFILE, 'run', 'local-runtime.json');
}

function stableRunMetadata(root, { pid, port = null, state = 'running' } = {}) {
  const entry = join(root, 'apps', 'local-runtime', 'src', 'server.js');
  return {
    schema: 1,
    pid,
    port: state === 'running' ? port : null,
    requestedPort: port ?? 0,
    host: '127.0.0.1',
    url: state === 'running' ? `http://127.0.0.1:${port}/` : null,
    repoRoot: root,
    entry,
    state,
    startedAt: new Date().toISOString(),
    cockpitAutostart: false,
    nodePath: process.execPath,
  };
}

function writeStableRunJson(home, metadata) {
  const runJson = stableRunJson(home);
  mkdirSync(dirname(runJson), { recursive: true });
  writeFileSync(runJson, `${JSON.stringify(metadata, null, 2)}\n`, { mode: 0o600 });
  return runJson;
}

async function startHealthServer(t) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  t.after(() => new Promise((resolveClose) => server.close(resolveClose)));
  return { server, port: server.address().port, requests };
}

function launcherEnv(home, { opener, shallLog, port, extra = {} }) {
  return {
    HOME: home,
    PATH: SYSTEM_PATH,
    LANG: 'en_US.UTF-8',
    SHALL_LAUNCHER_DIALOG: '0',
    SHALL_OPEN_BIN: opener.file,
    FAKE_OPEN_LOG: opener.log,
    FAKE_SHALL_LOG: shallLog,
    FAKE_SHALL_PORT: String(port),
    ...extra,
  };
}

function runLauncher(app, cwd, env) {
  return spawnSync('/bin/bash', [join(app, LAUNCHER_REL)], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 30_000,
  });
}

function runLauncherAsync(app, cwd, env) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn('/bin/bash', [join(app, LAUNCHER_REL)], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', (error) => {
      clearTimeout(timer);
      rejectRun(error);
    });
    child.once('close', (status, signal) => {
      clearTimeout(timer);
      resolveRun({ status, signal, stdout, stderr });
    });
  });
}

function readShallCalls(shallLog) {
  if (!existsSync(shallLog)) return [];
  return readFileSync(shallLog, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

test('V6.3 launcher and installer encode the bundle-root fix and safe install contract', () => {
  const launcher = readFileSync(LAUNCHER, 'utf8');
  const installer = readFileSync(INSTALLER, 'utf8');

  assert.match(launcher, /SCRIPT_DIR="\$\(cd -P "\$\(dirname "\$SCRIPT_PATH"\)" && pwd\)"/);
  assert.match(launcher, /APP_ROOT="\$\(cd -P "\$SCRIPT_DIR\/\.\.\/\.\." && pwd\)"/);
  assert.doesNotMatch(launcher, /\.\.\/\.\.\/\.\./, 'bundle root must be two parents, never three');
  assert.match(launcher, /CONFIG="\$RESOURCES_DIR\/runtime-config"/);
  assert.match(launcher, /com\.shall\.controlcenter\.personal/);
  assert.match(launcher, /SHALL_ROOT\) CONFIG_ROOT=/);
  assert.match(launcher, /SHALL_NODE_BIN\) CONFIG_NODE=/);
  assert.match(launcher, /SHALL_PORT\) CONFIG_PORT=/);
  assert.match(launcher, /10#\$CONFIG_PORT/);
  assert.match(launcher, /--profile-config "\$CONFIG" --timeout 30000 --json/);
  assert.match(launcher, /http:\/\/127\.0\.0\.1:\$PORT_VALUE\/api\/v1\/health/);
  assert.match(launcher, /\/usr\/bin\/curl/);
  assert.match(launcher, /Library\/Application Support\/Shall Control Center\/Logs/);
  assert.doesNotMatch(launcher, /\|\|\s*true/);
  assert.doesNotMatch(launcher, /\/tmp\/shall-macos-app-launch\.log/);
  assert.doesNotMatch(launcher, /\bsource\s+"?\$CONFIG/, 'bundle config must be parsed as data, not sourced');
  assert.doesNotMatch(launcher, /\beval\s/);

  assert.match(installer, /--target/);
  assert.match(installer, /mktemp -d "\$TARGET_ROOT\/\.shall-macos-install\.XXXXXX"/);
  assert.match(installer, /cleanup\(\)/);
  assert.match(installer, /trap cleanup EXIT/);
  assert.match(installer, /\/usr\/bin\/plutil -lint "\$STAGE_APP\/Contents\/Info\.plist"/);
  assert.match(installer, /\/bin\/bash -n "\$STAGE_APP\/Contents\/MacOS\/Shall"/);
  assert.match(installer, /is_our_bundle "\$STAGE_APP"/);
  assert.match(installer, /refusing to replace an unrelated target/);
  assert.match(installer, /mv "\$APP" "\$BACKUP_CANONICAL"/);
  assert.match(installer, /mv "\$LEGACY_APP" "\$BACKUP_LEGACY"/);
  assert.match(installer, /chmod 644 "\$CONFIG_FILE"/);
  assert.match(installer, /SHALL_PORT must be an integer from 1 to 65535/);
  assert.match(installer, /SHALL_NODE_BIN|NODE_BIN/);
  assert.doesNotMatch(installer, /\|\|\s*true/);
  assert.doesNotMatch(installer, /rm -rf "\$APP"/);
});

test('installer stages, validates and installs a readable configured bundle under spaces/Unicode paths with minimal PATH', { skip: MAC_ONLY }, (t) => {
  const { base, work, home } = makeSandbox(t);
  const repo = writeFakeRepo(work);
  const targetRoot = join(work, 'Applications ünïcode 日本');
  const result = runInstaller(repo, home, { targetRoot, extraEnv: { SHALL_PORT: '4123' } });
  assert.equal(result.status, 0, `installer failed:\n${result.stdout}\n${result.stderr}`);
  const app = appPath(home, targetRoot);
  assert.ok(existsSync(app));
  assert.ok(existsSync(join(app, 'Contents/Resources/Shall.icns')));
  assert.ok((statSync(join(app, LAUNCHER_REL)).mode & 0o111) !== 0, 'launcher must be executable');
  assert.equal(statSync(join(app, CONFIG_REL)).mode & 0o777, 0o644, 'runtime-config must stay readable (0644)');
  assert.equal(
    readFileSync(join(app, CONFIG_REL), 'utf8'),
    expectedConfig(realpathSync(repo), process.execPath, 4123),
  );
  assert.equal(
    spawnSync('/usr/bin/plutil', ['-lint', join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).status,
    0,
  );
  assert.equal(spawnSync('/bin/bash', ['-n', join(app, LAUNCHER_REL)], { encoding: 'utf8' }).status, 0);
  assert.equal(
    readdirSync(targetRoot).filter((name) => name.startsWith('.shall-macos-install.')).length,
    0,
    'staging directory must be cleaned up',
  );
  assert.match(result.stdout, /Installed: /);
  assert.match(result.stdout, /Config: /);
  assert.equal(existsSync(join(base, 'unused')), false);

  const badPort = runInstaller(repo, home, {
    targetRoot: join(work, 'Applications invalid port'),
    extraEnv: { SHALL_PORT: 'not-a-port' },
  });
  assert.notEqual(badPort.status, 0);
  assert.match(badPort.stderr, /SHALL_PORT must be an integer from 1 to 65535/);
  assert.equal(existsSync(appPath(home, join(work, 'Applications invalid port'))), false);
});

test('launcher starts the canonical profile-config command, checks loopback health and opens the effective port from JSON', { skip: MAC_ONLY }, async (t) => {
  const { base, work, home } = makeSandbox(t);
  const repo = writeFakeRepo(work);
  // Install through the default ~/Applications path with a temporary HOME.
  const app = installOk(repo, home);
  const opener = makeOpener(base);
  const shallLog = join(base, 'shall-calls.jsonl');
  const health = await startHealthServer(t);
  const env = launcherEnv(home, { opener, shallLog, port: health.port, extra: { FAKE_SHALL_FAIL: '' } });

  const result = await runLauncherAsync(app, work, env);
  assert.equal(result.status, 0, `launcher failed:\n${result.stdout}\n${result.stderr}`);
  const calls = readShallCalls(shallLog);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].argv, [
    'start',
    '--profile-config',
    join(realpathSync(app), CONFIG_REL),
    '--timeout',
    '30000',
    '--json',
  ]);
  assert.equal(calls[0].cwd, realpathSync(repo));
  assert.equal(readFileSync(opener.log, 'utf8').trim(), `http://127.0.0.1:${health.port}/v3`);
  assert.ok(health.requests.includes('/api/v1/health'), 'launcher must perform the bounded health check');
  const logText = readFileSync(join(home, LAUNCHER_LOG_REL), 'utf8');
  assert.match(logText, new RegExp(`Opened http://127\\.0\\.0\\.1:${health.port}/v3`));
  assert.match(logText, /Runtime start succeeded/);
});

test('launcher treats canonical CLI exit 3 alreadyRunning as reuse, reads actualPort and still checks health', { skip: MAC_ONLY }, async (t) => {
  const { base, work, home } = makeSandbox(t);
  const repo = writeFakeRepo(work);
  const app = installOk(repo, home);
  const opener = makeOpener(base);
  const shallLog = join(base, 'shall-calls.jsonl');
  const health = await startHealthServer(t);
  const env = launcherEnv(home, { opener, shallLog, port: health.port, extra: { FAKE_SHALL_ALREADY: '1' } });
  const result = await runLauncherAsync(app, work, env);
  assert.equal(result.status, 0, `launcher failed reuse:\n${result.stdout}\n${result.stderr}\nLOG:\n${readFileSync(join(home, LAUNCHER_LOG_REL), 'utf8')}`);
  assert.equal(readShallCalls(shallLog).length, 1);
  assert.equal(readFileSync(opener.log, 'utf8').trim(), `http://127.0.0.1:${health.port}/v3`);
  assert.ok(health.requests.includes('/api/v1/health'));
  assert.match(readFileSync(join(home, LAUNCHER_LOG_REL), 'utf8'), /Runtime start succeeded/);
});

test('launcher ignores a stray legacy ~/Applications/Contents runtime-config and never executes it', { skip: MAC_ONLY }, async (t) => {
  const { base, work, home } = makeSandbox(t);
  const repo = writeFakeRepo(work);
  const app = installOk(repo, home);
  const legacyDir = join(home, 'Applications/Contents/Resources');
  mkdirSync(legacyDir, { recursive: true });
  const sentinel = join(home, 'legacy-config-was-sourced');
  writeFileSync(join(legacyDir, 'runtime-config'), [
    '#!/bin/bash',
    `touch ${shellQuote(sentinel)}`,
    "SHALL_ROOT='/definitely/not/the/root'",
    "SHALL_NODE_BIN='/usr/bin/false'",
    "SHALL_PORT='1'",
    '',
  ].join('\n'));
  const opener = makeOpener(base);
  const shallLog = join(base, 'shall-calls.jsonl');
  const health = await startHealthServer(t);
  const result = await runLauncherAsync(app, base, launcherEnv(home, { opener, shallLog, port: health.port }));
  assert.equal(result.status, 0, `launcher failed:\n${result.stdout}\n${result.stderr}`);
  assert.equal(existsSync(sentinel), false, 'the stray Applications/Contents config must never be read or executed');
  assert.equal(readShallCalls(shallLog).length, 1);
  assert.equal(readFileSync(opener.log, 'utf8').trim(), `http://127.0.0.1:${health.port}/v3`);
});

test('reinstall preserves the previous bundle as a backup and refuses unrelated or foreign identity targets', { skip: MAC_ONLY }, (t) => {
  const { base, work, home } = makeSandbox(t);
  const repo = writeFakeRepo(work);
  const targetRoot = join(work, 'Applications backup 日本');
  const app = installOk(repo, home, { targetRoot, extraEnv: { SHALL_PORT: '3995' } });
  writeFileSync(join(app, 'Contents/Resources/old-marker.txt'), 'old bundle marker');
  const second = runInstaller(repo, home, { targetRoot, extraEnv: { SHALL_PORT: '4222' } });
  assert.equal(second.status, 0, `reinstall failed:\n${second.stdout}\n${second.stderr}`);
  assert.equal(existsSync(join(app, 'Contents/Resources/old-marker.txt')), false, 'new bundle must replace old contents');
  assert.match(readFileSync(join(app, CONFIG_REL), 'utf8'), /SHALL_PORT='4222'/);
  const backups = readdirSync(targetRoot).filter((name) => name.startsWith(`.${APP_FILE_NAME}.backup-`));
  assert.equal(backups.length, 1);
  const backup = join(targetRoot, backups[0]);
  assert.equal(readFileSync(join(backup, 'Contents/Resources/old-marker.txt'), 'utf8'), 'old bundle marker');
  assert.match(readFileSync(join(backup, CONFIG_REL), 'utf8'), /SHALL_PORT='3995'/);
  assert.match(second.stdout, /Backup: /);
  assert.equal(
    readdirSync(targetRoot).filter((name) => name.startsWith('.shall-macos-install.')).length,
    0,
  );

  const foreignRoot = join(work, 'Applications foreign');
  const foreignApp = join(foreignRoot, APP_FILE_NAME);
  mkdirSync(join(foreignApp, 'Contents/Resources'), { recursive: true });
  writeFileSync(join(foreignApp, 'Contents/Resources/keep.txt'), 'do not delete me');
  cpSync(join(TEMPLATE, 'Contents/Info.plist'), join(foreignApp, 'Contents/Info.plist'));
  const plist = readFileSync(join(foreignApp, 'Contents/Info.plist'), 'utf8');
  writeFileSync(
    join(foreignApp, 'Contents/Info.plist'),
    plist.replace('com.shall.controlcenter.personal', 'com.example.unrelated'),
  );
  const refused = runInstaller(repo, home, { targetRoot: foreignRoot });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /refusing to replace an unrelated target/);
  assert.equal(readFileSync(join(foreignApp, 'Contents/Resources/keep.txt'), 'utf8'), 'do not delete me');
  assert.match(readFileSync(join(foreignApp, 'Contents/Info.plist'), 'utf8'), /com\.example\.unrelated/);

  const plainRoot = join(work, 'Applications plain');
  const plainApp = join(plainRoot, APP_FILE_NAME);
  mkdirSync(plainApp, { recursive: true });
  writeFileSync(join(plainApp, 'keep.txt'), 'plain directory');
  const refusedPlain = runInstaller(repo, home, { targetRoot: plainRoot });
  assert.notEqual(refusedPlain.status, 0);
  assert.match(refusedPlain.stderr, /refusing to replace an unrelated target/);
  assert.equal(readFileSync(join(plainApp, 'keep.txt'), 'utf8'), 'plain directory');
  assert.equal(base.length > 0, true);
});

test('launcher fails loudly and logs runtime errors without opening a URL', { skip: MAC_ONLY }, async (t) => {
  const { base, work, home } = makeSandbox(t);
  const repo = writeFakeRepo(work);
  const app = installOk(repo, home);
  const opener = makeOpener(base);
  const shallLog = join(base, 'shall-calls.jsonl');
  const result = runLauncher(app, base, launcherEnv(home, {
    opener,
    shallLog,
    port: 9,
    extra: { FAKE_SHALL_FAIL: '1' },
  }));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /could not be started \(exit 7\)/);
  assert.equal(existsSync(opener.log), false, 'must not open a browser after a runtime start failure');
  const logText = readFileSync(join(home, LAUNCHER_LOG_REL), 'utf8');
  assert.match(logText, /ERROR: The local runtime could not be started \(exit 7\)/);
  assert.match(logText, /fake runtime stderr: startup refused/);
  assert.match(logText, /fake startup failure/);
});

test('launcher validates configuration and rejects shell-injection values without evaluation', { skip: MAC_ONLY }, (t) => {
  const { base, work, home } = makeSandbox(t);
  const repo = writeFakeRepo(work);
  const app = installOk(repo, home);
  const opener = makeOpener(base);
  const shallLog = join(base, 'shall-calls.jsonl');
  const configPath = join(app, CONFIG_REL);
  const original = readFileSync(configPath, 'utf8');
  const sentinel = join(home, 'config-injection-marker');

  writeFileSync(configPath, original.replace(/SHALL_PORT='[^']*'/, "SHALL_PORT='0'"));
  let result = runLauncher(app, base, launcherEnv(home, { opener, shallLog, port: 9 }));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Invalid SHALL_PORT/);
  assert.deepEqual(readShallCalls(shallLog), [], 'invalid configuration must fail before starting the runtime');

  writeFileSync(configPath, [
    `SHALL_ROOT="$(touch ${shellQuote(sentinel)})"`,
    `SHALL_NODE_BIN=${shellQuote(process.execPath)}`,
    "SHALL_PORT='3995'",
    '',
  ].join('\n'));
  result = runLauncher(app, base, launcherEnv(home, { opener, shallLog, port: 9 }));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Invalid runtime-config value for SHALL_ROOT/);
  assert.equal(existsSync(sentinel), false, 'config values must never be evaluated as shell code');
  assert.deepEqual(readShallCalls(shallLog), []);
  assert.match(readFileSync(join(home, LAUNCHER_LOG_REL), 'utf8'), /Invalid runtime-config value/);
  assert.equal(existsSync(opener.log), false);
});

test('launcher stays compatible with legacy shell %q single-quoted and ANSI-C config quoting', { skip: MAC_ONLY }, async (t) => {
  const { base, work, home } = makeSandbox(t);
  const repo = writeFakeRepo(work);
  const app = installOk(repo, home);
  const opener = makeOpener(base);
  const shallLog = join(base, 'shall-calls.jsonl');
  const health = await startHealthServer(t);
  const configPath = join(app, CONFIG_REL);
  const realRepo = realpathSync(repo);
  // The C-locale %q output uses ANSI-C $'...' octal escapes plus backslash
  // quoting, covering both forms the previous installer could emit.
  const generated = spawnSync('/bin/bash', [
    '-c',
    'printf "SHALL_ROOT=%q\\nSHALL_NODE_BIN=%q\\nSHALL_PORT=%q\\n" "$1" "$2" "$3"',
    'bash',
    realRepo,
    process.execPath,
    '3995',
  ], {
    encoding: 'utf8',
    env: { PATH: SYSTEM_PATH, HOME: home, LC_ALL: 'C' },
  });
  assert.equal(generated.status, 0, generated.stderr);
  writeFileSync(configPath, generated.stdout);
  const result = await runLauncherAsync(app, base, launcherEnv(home, { opener, shallLog, port: health.port }));
  assert.equal(result.status, 0, `legacy %q config failed:\n${result.stdout}\n${result.stderr}`);
  const calls = readShallCalls(shallLog);
  assert.equal(calls.length, 1);
  for (const call of calls) {
    assert.equal(call.argv[0], 'start');
    assert.equal(call.argv[1], '--profile-config');
    assert.equal(call.cwd, realRepo);
  }
  assert.equal(readFileSync(opener.log, 'utf8').trim(), `http://127.0.0.1:${health.port}/v3`);
});

test('launcher health check is bounded and does not open a browser for an unhealthy runtime', { skip: MAC_ONLY }, async (t) => {
  const { base, work, home } = makeSandbox(t);
  const repo = writeFakeRepo(work);
  const app = installOk(repo, home);
  const opener = makeOpener(base);
  const shallLog = join(base, 'shall-calls.jsonl');
  const closed = http.createServer();
  await new Promise((resolveListen, rejectListen) => {
    closed.once('error', rejectListen);
    closed.listen(0, '127.0.0.1', resolveListen);
  });
  const deadPort = closed.address().port;
  await new Promise((resolveClose) => closed.close(resolveClose));
  const started = Date.now();
  const result = runLauncher(app, base, launcherEnv(home, { opener, shallLog, port: deadPort }));
  const elapsed = Date.now() - started;
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /did not pass its health check/);
  assert.equal(existsSync(opener.log), false);
  assert.ok(elapsed < 15_000, `health check exceeded its bound (${elapsed}ms)`);
  assert.match(readFileSync(join(home, LAUNCHER_LOG_REL), 'utf8'), /did not pass its health check/);
});

test('installer integrates native AppKit host when source is present, retaining legacy wrapper only for fixture repos', async () => {
  const installer = readFileSync(INSTALLER, 'utf8');
  assert.match(installer, /build-macos-native-host\.sh/);
  assert.match(installer, /native\/ShallHost\.swift/);
  assert.match(installer, /EXECUTABLE_NAME="ShallHost"/);
  assert.match(installer, /codesign --verify --deep --strict/);
  const build = readFileSync(resolve(ROOT, 'scripts/build-macos-native-host.sh'), 'utf8');
  assert.match(build, /ShallHost\.swift/);
  assert.match(build, /CFBundleIdentifier<\/key><string>com\.shall\.controlcenter\.personal/);
});

test('installer migrates a legacy Shall Control Center.app install to Vanthor.app with a hidden backup and untouched data/log dirs', { skip: MAC_ONLY }, (t) => {
  const { work, home } = makeSandbox(t);
  const repo = writeFakeRepo(work);
  const targetRoot = join(work, 'Applications migrate legacy');
  const legacyApp = writeLegacyOwnedBundle(targetRoot, 'legacy-marker.txt', 'old legacy bundle');
  // Stable data and log directories are compatibility identifiers: the
  // migration must not move, rename or rewrite them.
  const dataDir = join(home, 'Library', 'Application Support', 'shall-control-center', 'data');
  const logDir = join(home, 'Library', 'Logs', 'Shall Control Center');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(logDir, { recursive: true });
  writeFileSync(join(dataDir, 'shall-control-center.db'), 'fixture user database');
  writeFileSync(join(logDir, 'native-host.log'), 'fixture stable host log\n');

  const migrated = runInstaller(repo, home, { targetRoot, extraEnv: { SHALL_PORT: '4333' } });
  assert.equal(migrated.status, 0, `legacy migration failed:\n${migrated.stdout}\n${migrated.stderr}`);
  const app = appPath(home, targetRoot);
  assert.ok(existsSync(app), 'canonical Vanthor.app must be installed');
  assert.equal(existsSync(legacyApp), false, 'legacy active filename is retired after moving to its hidden backup');
  const entries = readdirSync(targetRoot);
  const legacyBackups = entries.filter((name) => name.startsWith(`.${LEGACY_APP_FILE_NAME}.backup-`));
  assert.equal(legacyBackups.length, 1, 'legacy bundle preserved under a hidden old-name backup');
  assert.equal(readFileSync(join(targetRoot, legacyBackups[0], 'Contents/Resources/legacy-marker.txt'), 'utf8'), 'old legacy bundle');
  assert.equal(existsSync(join(app, 'Contents/Resources/legacy-marker.txt')), false, 'new bundle must not contain the old marker');
  assert.match(readFileSync(join(app, CONFIG_REL), 'utf8'), /SHALL_PORT='4333'/);
  assert.match(migrated.stdout, /Legacy backup: /);
  assert.match(migrated.stdout, /Migrated legacy bundle: /);
  assert.match(migrated.stdout, /data directories untouched/);
  assert.equal(readFileSync(join(dataDir, 'shall-control-center.db'), 'utf8'), 'fixture user database', 'user database is untouched');
  assert.equal(readFileSync(join(logDir, 'native-host.log'), 'utf8'), 'fixture stable host log\n', 'stable log directory is untouched');
  assert.equal(readdirSync(targetRoot).filter((name) => name.startsWith('.shall-macos-install.')).length, 0);

  // Both filenames present (for example a partially migrated machine): both
  // owned bundles are preserved as hidden backups and only Vanthor.app is active.
  writeFileSync(join(app, 'Contents/Resources/canonical-old-marker.txt'), 'previous canonical bundle');
  const secondLegacy = writeLegacyOwnedBundle(targetRoot, 'legacy-marker.txt', 'stale legacy bundle');
  const replaced = runInstaller(repo, home, { targetRoot, extraEnv: { SHALL_PORT: '4334' } });
  assert.equal(replaced.status, 0, `canonical+legacy reinstall failed:\n${replaced.stdout}\n${replaced.stderr}`);
  const after = readdirSync(targetRoot);
  const canonicalBackups = after.filter((name) => name.startsWith(`.${APP_FILE_NAME}.backup-`));
  const legacyBackupsAfter = after.filter((name) => name.startsWith(`.${LEGACY_APP_FILE_NAME}.backup-`));
  assert.equal(canonicalBackups.length, 1, 'previous canonical Vanthor.app preserved as hidden backup');
  assert.equal(legacyBackupsAfter.length, legacyBackups.length + 1, 'legacy bundle preserved as a second hidden backup alongside the canonical backup');
  const newestLegacyBackup = legacyBackupsAfter.find((name) => !legacyBackups.includes(name));
  assert.ok(newestLegacyBackup, 'a fresh hidden legacy backup was created');
  assert.equal(
    readFileSync(join(targetRoot, newestLegacyBackup, 'Contents/Resources/legacy-marker.txt'), 'utf8'),
    'stale legacy bundle',
  );
  assert.equal(
    readFileSync(join(targetRoot, canonicalBackups[0], 'Contents/Resources/canonical-old-marker.txt'), 'utf8'),
    'previous canonical bundle',
  );
  assert.equal(existsSync(secondLegacy), false);
  assert.equal(existsSync(app), true);
  assert.match(readFileSync(join(app, CONFIG_REL), 'utf8'), /SHALL_PORT='4334'/);
  assert.equal(readFileSync(join(dataDir, 'shall-control-center.db'), 'utf8'), 'fixture user database');
});

test('installer refuses an unrelated bundle at the legacy filename and leaves it untouched', { skip: MAC_ONLY }, (t) => {
  const { work, home } = makeSandbox(t);
  const repo = writeFakeRepo(work);
  const targetRoot = join(work, 'Applications legacy foreign');
  const foreignApp = join(targetRoot, LEGACY_APP_FILE_NAME);
  mkdirSync(join(foreignApp, 'Contents/Resources'), { recursive: true });
  writeFileSync(join(foreignApp, 'Contents/Resources/keep.txt'), 'unrelated legacy-named app');
  cpSync(join(TEMPLATE, 'Contents/Info.plist'), join(foreignApp, 'Contents/Info.plist'));
  const plist = readFileSync(join(foreignApp, 'Contents/Info.plist'), 'utf8');
  writeFileSync(join(foreignApp, 'Contents/Info.plist'), plist.replace('com.shall.controlcenter.personal', 'com.example.unrelated'));
  const refused = runInstaller(repo, home, { targetRoot });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /refusing to replace an unrelated legacy target/);
  assert.equal(readFileSync(join(foreignApp, 'Contents/Resources/keep.txt'), 'utf8'), 'unrelated legacy-named app');
  assert.equal(existsSync(join(targetRoot, APP_FILE_NAME)), false, 'nothing canonical was installed over an unrelated legacy app');
});

test('installer rollback restores the previous legacy bundle at its original path when the replacement step fails', { skip: MAC_ONLY }, (t) => {
  const { work, home } = makeSandbox(t);
  const needle = 'if ! mv "$STAGE_APP" "$APP"; then';
  const repo = writeFakeRepo(work, (source) => {
    assert.equal(source.split(needle).length - 1, 1, 'expected exactly one staged-bundle move site to fault-inject');
    return source.replace(needle, 'if ! false; then');
  });
  const targetRoot = join(work, 'Applications rollback legacy');
  const legacyApp = writeLegacyOwnedBundle(targetRoot, 'legacy-marker.txt', 'legacy bundle to restore');
  const result = runInstaller(repo, home, { targetRoot });
  assert.notEqual(result.status, 0, 'fault-injected replacement must fail');
  assert.match(result.stderr, /could not move the staged bundle into place/);
  assert.equal(existsSync(join(targetRoot, APP_FILE_NAME)), false, 'no new bundle is left at the canonical path');
  assert.ok(existsSync(legacyApp), 'legacy bundle restored at its original path');
  assert.equal(readFileSync(join(legacyApp, 'Contents/Resources/legacy-marker.txt'), 'utf8'), 'legacy bundle to restore');
  assert.equal(
    readdirSync(targetRoot).filter((name) => name.startsWith(`.${LEGACY_APP_FILE_NAME}.backup-`)).length,
    0,
    'the hidden backup is consumed by the automatic rollback',
  );
  assert.equal(readdirSync(targetRoot).filter((name) => name.startsWith('.shall-macos-install.')).length, 0);
});

test('installer retires a stale legacy bundled-runtime PID record into migration-backups before migrating to the checkout-root app', { skip: MAC_ONLY }, async (t) => {
  const { work, home } = makeSandbox(t);
  const repo = writeFakeRepo(work);
  const targetRoot = join(work, 'Applications stale pid legacy');
  const legacyApp = writeLegacyOwnedBundle(targetRoot, 'legacy-marker.txt', 'old legacy bundle');
  const oldRoot = join(realpathSync(legacyApp), 'Contents/Resources/runtime');
  const port = await freePort();
  const record = stableRunMetadata(oldRoot, { pid: deadPid(), port });
  const runJson = writeStableRunJson(home, record);
  const before = readFileSync(runJson, 'utf8');

  const migrated = runInstaller(repo, home, { targetRoot, extraEnv: { SHALL_PORT: '4444' } });
  assert.equal(migrated.status, 0, `legacy migration with stale PID failed:\n${migrated.stdout}\n${migrated.stderr}`);
  const app = appPath(home, targetRoot);
  assert.ok(existsSync(app));
  assert.equal(existsSync(legacyApp), false);
  assert.ok(readFileSync(join(app, CONFIG_REL), 'utf8').includes(`SHALL_ROOT=${shellQuote(realpathSync(repo))}`));
  assert.equal(existsSync(runJson), false, 'stale legacy-root record no longer blocks the new checkout-root runtime');
  const quarantineDir = join(home, 'Library', 'Application Support', STABLE_PROFILE, 'migration-backups');
  const retiredFiles = readdirSync(quarantineDir).filter((name) => name.startsWith('local-runtime.json.retired-stable-install-'));
  assert.equal(retiredFiles.length, 1);
  assert.equal(readFileSync(join(quarantineDir, retiredFiles[0]), 'utf8'), before, 'quarantined record is untouched evidence');
  assert.ok(migrated.stdout.includes(`Retired stale runtime PID record: ${runJson} -> ${join(quarantineDir, retiredFiles[0])} (recorded root ${oldRoot}; pid ${record.pid} not running; recorded port closed)`), migrated.stdout);
  assert.match(migrated.stdout, /Migrated legacy bundle: /);
});

test('installer leaves a run PID record that already names the checkout root for the CLI own stale-PID replacement', { skip: MAC_ONLY }, (t) => {
  const { work, home } = makeSandbox(t);
  const repo = writeFakeRepo(work);
  const targetRoot = join(work, 'Applications compatible pid legacy');
  writeLegacyOwnedBundle(targetRoot, 'legacy-marker.txt', 'old legacy bundle');
  const repoRoot = realpathSync(repo);
  const record = stableRunMetadata(repoRoot, { pid: deadPid(), state: 'starting' });
  const runJson = writeStableRunJson(home, record);
  const before = readFileSync(runJson, 'utf8');
  const migrated = runInstaller(repo, home, { targetRoot, extraEnv: { SHALL_PORT: '4445' } });
  assert.equal(migrated.status, 0, `legacy migration with compatible PID failed:\n${migrated.stdout}\n${migrated.stderr}`);
  assert.ok(existsSync(appPath(home, targetRoot)));
  assert.equal(existsSync(runJson), true, 'same-root stale PID replacement stays with scripts/shall.mjs');
  assert.equal(readFileSync(runJson, 'utf8'), before);
  assert.doesNotMatch(migrated.stdout, /Retired stale runtime PID record/);
  assert.equal(existsSync(join(home, 'Library', 'Application Support', STABLE_PROFILE, 'migration-backups')), false);
});

test('installer refuses legacy migration before moving bundles when the stale PID record has a live PID or still-answering port', { skip: MAC_ONLY }, async (t) => {
  const { work, home } = makeSandbox(t);
  const repo = writeFakeRepo(work);
  const targetRoot = join(work, 'Applications live pid legacy');
  const legacyApp = writeLegacyOwnedBundle(targetRoot, 'legacy-marker.txt', 'old legacy bundle to keep');
  const oldRoot = join(realpathSync(legacyApp), 'Contents/Resources/runtime');
  const app = appPath(home, targetRoot);

  const live = stableRunMetadata(oldRoot, { pid: process.pid, state: 'starting' });
  let runJson = writeStableRunJson(home, live);
  const liveRaw = readFileSync(runJson, 'utf8');
  let result = runInstaller(repo, home, { targetRoot, extraEnv: { SHALL_PORT: '4446' } });
  assert.notEqual(result.status, 0, 'a still-live recorded PID must refuse the migration');
  assert.match(result.stderr, new RegExp(`still belongs to live PID ${process.pid}`));
  assert.match(result.stderr, /refusing to migrate while the previous runtime PID record cannot be retired safely/);
  assert.equal(readFileSync(runJson, 'utf8'), liveRaw);
  assert.equal(existsSync(legacyApp), true);
  assert.equal(readFileSync(join(legacyApp, 'Contents/Resources/legacy-marker.txt'), 'utf8'), 'old legacy bundle to keep');
  assert.equal(existsSync(app), false);
  assert.equal(readdirSync(targetRoot).filter((name) => name.startsWith('.shall-macos-install.') || name.startsWith(`.${LEGACY_APP_FILE_NAME}.backup-`)).length, 0, 'nothing was staged or moved');
  assert.equal(existsSync(join(home, 'Library', 'Application Support', STABLE_PROFILE, 'migration-backups')), false);

  const server = net.createServer(() => {});
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  t.after(() => new Promise((resolveClose) => server.close(resolveClose)));
  const occupiedPort = server.address().port;
  runJson = writeStableRunJson(home, stableRunMetadata(oldRoot, { pid: deadPid(), port: occupiedPort }));
  const occupiedRaw = readFileSync(runJson, 'utf8');
  result = runInstaller(repo, home, { targetRoot, extraEnv: { SHALL_PORT: '4447' } });
  assert.notEqual(result.status, 0, 'a still-answering recorded port must refuse the migration');
  assert.match(result.stderr, new RegExp(`recorded endpoint http://127\\.0\\.0\\.1:${occupiedPort}/ is not confirmed closed`));
  assert.equal(readFileSync(runJson, 'utf8'), occupiedRaw, 'the unconfirmed PID record is never modified');
  assert.equal(existsSync(legacyApp), true);
  assert.equal(existsSync(app), false);
  assert.equal(readdirSync(targetRoot).filter((name) => name.startsWith('.shall-macos-install.') || name.startsWith(`.${LEGACY_APP_FILE_NAME}.backup-`)).length, 0);
});
