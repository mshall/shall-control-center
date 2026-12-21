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

const ROOT = resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const INSTALLER = resolve(ROOT, 'scripts/install-macos-app.sh');
const TEMPLATE = resolve(ROOT, 'packaging/macos/Shall Control Center.app');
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

function writeFakeRepo(base) {
  const repo = join(base, "Répo with spaces and 'quote' 日本");
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  mkdirSync(join(repo, 'packaging/macos'), { recursive: true });
  cpSync(INSTALLER, join(repo, 'scripts/install-macos-app.sh'));
  cpSync(TEMPLATE, join(repo, 'packaging/macos/Shall Control Center.app'), { recursive: true });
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
  return join(targetRoot || join(home, 'Applications'), 'Shall Control Center.app');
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
  assert.match(installer, /mv "\$APP" "\$BACKUP"/);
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
  const backups = readdirSync(targetRoot).filter((name) => name.startsWith('.Shall Control Center.app.backup-'));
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
  const foreignApp = join(foreignRoot, 'Shall Control Center.app');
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
  const plainApp = join(plainRoot, 'Shall Control Center.app');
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
