import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isLocalRuntimeCommand, isPidAlive, parseProfileConfig, readProcessCommand,
  resolvePort, validateMetadata,
} from '../../../scripts/shall.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../../..');
const CLI = join(REPO, 'scripts', 'shall.mjs');
const ENTRY = join(REPO, 'apps', 'local-runtime', 'src', 'server.js');

function testEnv(base) {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    SHALL_DATA_DIR: join(base, 'data'),
    SHALL_RUN_DIR: join(base, 'run'),
    SHALL_LOG_DIR: join(base, 'logs'),
    SHALL_HOST: '127.0.0.1',
    SHALL_COCKPIT_AUTOSTART: '0',
  };
}

function runCli(args, env, timeoutMs = 60_000) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: REPO,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, timeoutMs);
    timer.unref();
    child.once('error', (error) => { clearTimeout(timer); rejectPromise(error); });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolvePromise({ code, signal, stdout, stderr });
    });
  });
}

function parseJson(result, label) {
  try {
    return JSON.parse(result.stdout.trim());
  } catch {
    throw new Error(`${label}: stdout was not JSON.\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
  }
}

function getFreePort() {
  return new Promise((resolvePromise, rejectPromise) => {
    const srv = createServer();
    srv.unref();
    srv.once('error', rejectPromise);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolvePromise(port));
    });
  });
}

async function getDistinctPort(excluded) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const port = await getFreePort();
    if (port !== 3985 && !excluded.includes(port)) return port;
  }
  throw new Error('could not find a distinct free port');
}

function canBind(port, host = '127.0.0.1') {
  return new Promise((resolvePromise) => {
    const srv = createServer();
    srv.unref();
    srv.once('error', () => resolvePromise(false));
    srv.listen({ port, host, exclusive: true }, () => srv.close(() => resolvePromise(true)));
  });
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function writeProfile(dir, name, body) {
  const path = join(dir, name);
  writeFileSync(path, body, { mode: 0o644 });
  return path;
}

function readJsonIfExists(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

function runtimePidsForEntry() {
  try {
    const out = execFileSync('ps', ['-ax', '-o', 'pid=,command='], {
      encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const pids = new Set();
    for (const line of out.split('\n')) {
      const match = line.trim().match(/^(\d+)\s+(.*)$/);
      if (match && match[2].includes(ENTRY)) pids.add(Number(match[1]));
    }
    return pids;
  } catch {
    return null;
  }
}

async function cleanupTestRuntime(tempDir, pidFile, startedPids = new Set()) {
  const candidates = new Set([...startedPids].filter((pid) => Number.isInteger(pid)));
  const meta = readJsonIfExists(pidFile);
  if (meta && Number.isInteger(meta.pid)) candidates.add(meta.pid);
  for (const pid of candidates) {
    if (pid <= 1 || pid === process.pid || !isPidAlive(pid)) continue;
    if (!startedPids.has(pid) && !isLocalRuntimeCommand(readProcessCommand(pid), REPO)) continue;
    try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ }
  }
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && [...candidates].some((pid) => isPidAlive(pid) && startedPids.has(pid))) {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  rmSync(tempDir, { recursive: true, force: true });
}

test('profile parser: KEY=VALUE, shell quoting, legacy %q forms, no evaluation', () => {
  assert.deepEqual(
    parseProfileConfig('# comment\n\nSHALL_ROOT="/tmp/a b/repo"   # trailing\nSHALL_NODE_BIN=/usr/local/bin/node\nSHALL_PORT=3995\n'),
    { SHALL_ROOT: '/tmp/a b/repo', SHALL_NODE_BIN: '/usr/local/bin/node', SHALL_PORT: '3995' },
  );

  // Shell single-quoted word with an embedded apostrophe escaped as '\''.
  assert.deepEqual(
    parseProfileConfig(String.raw`SHALL_ROOT='/Users/o'\''brien/Shall Repo'` + "\nSHALL_PORT='3995'\n"),
    { SHALL_ROOT: "/Users/o'brien/Shall Repo", SHALL_PORT: '3995' },
  );

  // Double quotes: \" and \\ are escapes; $VAR stays literal (no expansion).
  assert.deepEqual(
    parseProfileConfig('SHALL_ROOT="/tmp/a \\"b\\" \\\\ c"\nSHALL_PORT="3995"\n'),
    { SHALL_ROOT: '/tmp/a "b" \\ c', SHALL_PORT: '3995' },
  );
  assert.deepEqual(
    parseProfileConfig('SHALL_ROOT="$NOT_A_VAR/${HOME}/repo"\n'),
    { SHALL_ROOT: '$NOT_A_VAR/${HOME}/repo' },
  );

  // Legacy bash printf %q output: backslash words and $'...' ANSI-C words.
  assert.deepEqual(
    parseProfileConfig(String.raw`SHALL_ROOT=/tmp/with\ space/it\'s` + '\nSHALL_PORT=3995\n'),
    { SHALL_ROOT: "/tmp/with space/it's", SHALL_PORT: '3995' },
  );
  assert.deepEqual(
    parseProfileConfig("SHALL_ROOT=$'/tmp/caf\\303\\251'\nSHALL_PORT=1\n"),
    { SHALL_ROOT: '/tmp/café', SHALL_PORT: '1' },
  );
  assert.deepEqual(
    parseProfileConfig("SHALL_ROOT=$'/tmp/line\\nfeed'\n"),
    { SHALL_ROOT: '/tmp/line\nfeed' },
  );

  // Comments need whitespace before '#'; '#' inside a word is literal.
  assert.deepEqual(parseProfileConfig('SHALL_PORT=3995 # note\n'), { SHALL_PORT: '3995' });
  assert.deepEqual(parseProfileConfig('SHALL_PORT=3995#note\n'), { SHALL_PORT: '3995#note' });
  assert.deepEqual(parseProfileConfig('SHALL_PORT=3995\n# full-line comment\n'), { SHALL_PORT: '3995' });

  // BOM + CRLF input.
  assert.deepEqual(
    parseProfileConfig('\uFEFFSHALL_PORT=3995\r\nSHALL_ROOT=/x\r\n'),
    { SHALL_PORT: '3995', SHALL_ROOT: '/x' },
  );

  // Values are data only: command substitution, backticks and arithmetic are
  // never executed or evaluated.
  const marker = join(tmpdir(), `shall-v63-never-created-${process.pid}-${Date.now()}`);
  const injected = `$(touch ${marker})`;
  assert.deepEqual(parseProfileConfig(`SHALL_PORT="${injected}"\n`), { SHALL_PORT: injected });
  assert.deepEqual(parseProfileConfig('SHALL_PORT="`touch marker2`"\n'), { SHALL_PORT: '`touch marker2`' });
  assert.deepEqual(parseProfileConfig('SHALL_PORT=$((1+1))\n'), { SHALL_PORT: '$((1+1))' });
  assert.equal(existsSync(marker), false, 'parsing must never execute command substitution');

  const reason = (code) => (error) => error?.name === 'CliError' && error.exitCode === 2 && error.reasonCode === code;
  assert.throws(() => parseProfileConfig('SHALL_HOST=0.0.0.0\n'), reason('profile-unknown-key'));
  assert.throws(() => parseProfileConfig('SHALL_PORT=1\nSHALL_PORT=2\n'), reason('profile-duplicate-key'));
  assert.throws(() => parseProfileConfig('SHALL_PORT\n'), reason('profile-syntax'));
  assert.throws(() => parseProfileConfig("SHALL_PORT='3995\n"), reason('profile-syntax'));
  assert.throws(() => parseProfileConfig('SHALL_PORT="3995\n'), reason('profile-syntax'));
  assert.throws(() => parseProfileConfig('SHALL_PORT=3995 extra\n'), reason('profile-syntax'));
  assert.throws(() => parseProfileConfig("SHALL_PORT=$'3995\n"), reason('profile-syntax'));
  assert.throws(() => parseProfileConfig('# only comments\n\n'), reason('profile-empty'));

  // Port precedence: explicit CLI > profile SHALL_PORT > env PORT > 3985.
  assert.equal(resolvePort(undefined, {}, undefined), 3985);
  assert.equal(resolvePort(undefined, { PORT: '4001' }, undefined), 4001);
  assert.equal(resolvePort(undefined, { PORT: '4001' }, 3995), 3995);
  assert.equal(resolvePort(3910, { PORT: '4001' }, 3995), 3910);
  assert.equal(resolvePort('0', { PORT: '4001' }, 3995), 0);
  assert.equal(resolvePort(undefined, {}, 0), 0);

  // PID identity still requires the checkout's server entry. A configured Node
  // executable path is accepted only when metadata records that exact path.
  const customNode = '/opt/custom-node/bin/node22';
  const cmd = `${customNode} ${ENTRY} --port 3995`;
  assert.equal(isLocalRuntimeCommand(cmd, REPO), false);
  assert.equal(isLocalRuntimeCommand(cmd, REPO, customNode), true);
  assert.equal(isLocalRuntimeCommand(`node ${ENTRY} --port 3995`, REPO, customNode), true);
  assert.equal(isLocalRuntimeCommand(`${customNode} ${ENTRY} --port 3995`, REPO, '/opt/other/node'), false);
  assert.equal(isLocalRuntimeCommand(`${customNode} ${join(REPO, 'other', 'server.js')}`, REPO, customNode), false);

  const baseMetadata = {
    schema: 1, pid: 123, port: 3995, requestedPort: 3995, host: '127.0.0.1',
    url: 'http://127.0.0.1:3995/', repoRoot: REPO, entry: ENTRY, state: 'running',
    startedAt: new Date().toISOString(), cockpitAutostart: false,
  };
  assert.equal(validateMetadata({ ...baseMetadata, nodePath: '/opt/node/bin/node' }), null);
  assert.equal(validateMetadata({ ...baseMetadata, nodePath: 'relative/node' }), 'nodePath must be an absolute path');
  assert.equal(validateMetadata({ ...baseMetadata, nodePath: 7 }), 'nodePath must be an absolute path');
});

test('profile validation: bounded reason codes, no process spawned, flag wins over env', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'shall-v63-invalid-'));
  const env = testEnv(temp);
  const paths = { pidFile: join(temp, 'run', 'local-runtime.json') };
  const freePort = await getFreePort();
  const goodBody = `SHALL_ROOT=${shellQuote(REPO)}\nSHALL_NODE_BIN=${shellQuote(process.execPath)}\nSHALL_PORT=${freePort}\n`;
  const goodProfile = writeProfile(temp, 'good.conf', goodBody);

  const expectReason = async (args, extraEnv, reasonCode) => {
    const result = await runCli(args, { ...env, ...extraEnv });
    assert.equal(result.code, 2, `expected exit 2\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
    const json = parseJson(result, reasonCode);
    assert.equal(json.ok, false);
    assert.equal(json.reasonCode, reasonCode, `stdout: ${result.stdout}`);
    assert.equal(typeof json.error, 'string');
    assert.equal(existsSync(paths.pidFile), false, 'validation failures must not create a PID file');
    return json;
  };

  try {
    const missingRoot = writeProfile(temp, 'missing-root.conf',
      `SHALL_ROOT=${shellQuote(join(temp, 'nope'))}\nSHALL_NODE_BIN=${shellQuote(process.execPath)}\nSHALL_PORT=${freePort}\n`);
    await expectReason(['start', '--profile-config', missingRoot, '--json'], {}, 'profile-root-invalid');

    const emptyRoot = join(temp, 'empty-root');
    mkdirSync(emptyRoot, { recursive: true });
    const noEntry = writeProfile(temp, 'no-entry.conf',
      `SHALL_ROOT=${shellQuote(emptyRoot)}\nSHALL_NODE_BIN=${shellQuote(process.execPath)}\nSHALL_PORT=${freePort}\n`);
    await expectReason(['start', '--profile-config', noEntry, '--json'], {}, 'profile-entry-missing');

    const fakeNode = join(temp, 'fake-node');
    writeFileSync(fakeNode, '#!/bin/sh\necho hello\n', { mode: 0o755 });
    const badNode = writeProfile(temp, 'bad-node.conf',
      `SHALL_ROOT=${shellQuote(REPO)}\nSHALL_NODE_BIN=${shellQuote(fakeNode)}\nSHALL_PORT=${freePort}\n`);
    await expectReason(['start', '--profile-config', badNode, '--json'], {}, 'profile-node-invalid');

    const nonexecNode = join(temp, 'nonexec-node');
    writeFileSync(nonexecNode, '#!/bin/sh\necho v22.99.0\n', { mode: 0o644 });
    const notExecutable = writeProfile(temp, 'not-executable.conf',
      `SHALL_ROOT=${shellQuote(REPO)}\nSHALL_NODE_BIN=${shellQuote(nonexecNode)}\nSHALL_PORT=${freePort}\n`);
    await expectReason(['start', '--profile-config', notExecutable, '--json'], {}, 'profile-node-not-executable');

    const badPort = writeProfile(temp, 'bad-port.conf',
      `SHALL_ROOT=${shellQuote(REPO)}\nSHALL_NODE_BIN=${shellQuote(process.execPath)}\nSHALL_PORT=70000\n`);
    await expectReason(['start', '--profile-config', badPort, '--json'], {}, 'profile-port-invalid');

    const unknownKey = writeProfile(temp, 'unknown-key.conf',
      `SHALL_ROOT=${shellQuote(REPO)}\nSHALL_HOST=0.0.0.0\n`);
    await expectReason(['start', '--profile-config', unknownKey, '--json'], {}, 'profile-unknown-key');

    await expectReason(['start', '--profile-config', join(temp, 'absent.conf'), '--json'], {}, 'profile-unreadable');

    // Environment profile/config validation errors also exit nonzero with JSON.
    const envBad = await runCli(['status', '--json'], { ...env, SHALL_PROFILE_CONFIG: unknownKey });
    assert.equal(envBad.code, 2);
    assert.equal(parseJson(envBad, 'env profile error').reasonCode, 'profile-unknown-key');

    // Existing host loopback validation still applies with a valid profile.
    const loopback = await runCli(['doctor', '--profile-config', goodProfile, '--json'], { ...env, SHALL_HOST: '0.0.0.0' });
    assert.equal(loopback.code, 2, `${loopback.stdout}\n${loopback.stderr}`);
    assert.match(parseJson(loopback, 'loopback doctor').error, /loopback/i);

    // Data directory validation fails closed before a lock or process exists.
    const dataFile = join(temp, 'data-is-a-file');
    writeFileSync(dataFile, 'not a directory\n');
    const badData = await runCli(['start', '--profile-config', goodProfile, '--json'], { ...env, SHALL_DATA_DIR: dataFile });
    assert.equal(badData.code, 2, `${badData.stdout}\n${badData.stderr}`);
    assert.equal(parseJson(badData, 'bad data dir').reasonCode, 'invalid-data-dir');
    assert.equal(existsSync(join(temp, 'run')), false, 'invalid data dir must fail before creating run metadata');

    // An explicit --profile-config wins over SHALL_PROFILE_CONFIG (even a broken env path).
    const flagWins = await runCli(['status', '--json', '--profile-config', goodProfile],
      { ...env, SHALL_PROFILE_CONFIG: join(temp, 'broken-env.conf') });
    assert.equal(flagWins.code, 1, `${flagWins.stdout}\n${flagWins.stderr}`);
    const flagWinsJson = parseJson(flagWins, 'flag wins status');
    assert.equal(flagWinsJson.state, 'not-managed');
    assert.equal(flagWinsJson.profile.source, 'flag');
    assert.equal(flagWinsJson.profile.path, realpathSync(goodProfile));
    assert.equal(flagWinsJson.profile.port, freePort);
    assert.equal(flagWinsJson.profile.root, REPO);

    // SHALL_PROFILE_CONFIG alone is honored and reported in diagnostics.
    const envWins = await runCli(['status', '--json'], { ...env, SHALL_PROFILE_CONFIG: goodProfile });
    assert.equal(envWins.code, 1, `${envWins.stdout}\n${envWins.stderr}`);
    const envWinsJson = parseJson(envWins, 'env profile status');
    assert.equal(envWinsJson.profile.source, 'env');
    assert.equal(envWinsJson.profile.path, realpathSync(goodProfile));

    const emptyFlag = await runCli(['status', '--profile-config=', '--json'], env);
    assert.equal(emptyFlag.code, 2);
    assert.match(emptyFlag.stderr + emptyFlag.stdout, /non-empty path/);

    // '~' is not expanded (fail closed with a clear reason instead of guessing).
    const tildeRoot = writeProfile(temp, 'tilde-root.conf', 'SHALL_ROOT=~/ShallControlCenter\nSHALL_PORT=3995\n');
    await expectReason(['doctor', '--profile-config', tildeRoot, '--json'], {}, 'profile-root-invalid');

    // Relative SHALL_ROOT / SHALL_NODE_BIN resolve against the profile directory.
    const relativeProfile = writeProfile(temp, 'relative.conf', [
      `SHALL_ROOT=${shellQuote(relative(temp, REPO) || '.')}`,
      `SHALL_NODE_BIN=${shellQuote(relative(temp, process.execPath))}`,
      'SHALL_PORT=0',
      '',
    ].join('\n'));
    const relativeDoctor = await runCli(['doctor', '--json', '--profile-config', relativeProfile], env);
    assert.equal(relativeDoctor.code, 0, `${relativeDoctor.stdout}\n${relativeDoctor.stderr}`);
    const relativeJson = parseJson(relativeDoctor, 'relative profile doctor');
    assert.equal(relativeJson.profile.root, REPO);
    assert.equal(relativeJson.profile.nodePath, realpathSync(process.execPath));
    assert.equal(relativeJson.port, 0);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('profile lifecycle: SHALL_PORT beats CLI default, explicit --port wins, duplicate start reports actual port', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'shall-v63-lifecycle-'));
  const env = testEnv(temp);
  const pidFile = join(temp, 'run', 'local-runtime.json');
  const startedPids = new Set();
  const profilePort = await getDistinctPort([]);
  const envPort = await getDistinctPort([profilePort]);
  const overridePort = await getDistinctPort([profilePort, envPort]);
  const profilePath = writeProfile(temp, 'runtime-profile.conf', [
    `SHALL_ROOT=${shellQuote(REPO)}`,
    `SHALL_NODE_BIN=${shellQuote(process.execPath)}`,
    `SHALL_PORT=${shellQuote(String(profilePort))}`,
    '',
  ].join('\n'));

  // A legacy bash printf %q profile must also work end to end for the env path.
  const legacyPath = join(temp, 'legacy-profile.conf');
  // Write the generated %q profile with mode 0644 (not secret).
  writeFileSync(legacyPath, execFileSync('/bin/bash', ['-c',
    'printf "SHALL_ROOT=%q\\nSHALL_NODE_BIN=%q\\nSHALL_PORT=%q\\n" "$1" "$2" "$3"',
    '_', REPO, process.execPath, String(profilePort)], { encoding: 'utf8' }), { mode: 0o644 });

  try {
    const doctor = await runCli(['doctor', '--json', '--profile-config', profilePath], env);
    const doctorJson = parseJson(doctor, 'doctor profile');
    assert.equal(doctorJson.port, profilePort, 'doctor must inspect the profile port');
    assert.equal(doctorJson.profile.path, realpathSync(profilePath));
    assert.equal(doctorJson.profile.port, profilePort);
    assert.equal(doctorJson.root, REPO);
    if (doctor.code !== 0) {
      // Under parallel test execution another test may briefly hold the
      // preferred port. That is the only failure this assertion tolerates.
      const portCheck = doctorJson.checks.find((check) => check.name === 'port');
      assert.equal(portCheck?.status, 'fail', `${doctor.stdout}\n${doctor.stderr}`);
      assert.match(portCheck.detail, /unavailable \(in use by another process\)/);
    }
    assert.equal(existsSync(join(temp, 'data')), false, 'doctor remains read-only');
    assert.equal(existsSync(join(temp, 'run')), false, 'doctor remains read-only');

    // No --port, but PORT in the environment: profile SHALL_PORT must win.
    const start = await runCli(['start', '--json', '--profile-config', profilePath, '--timeout', '30000'],
      { ...env, PORT: String(envPort) });
    assert.equal(start.code, 0, `${start.stdout}\n${start.stderr}`);
    const started = parseJson(start, 'profile start');
    startedPids.add(started.pid);
    assert.equal(started.ok, true);
    assert.equal(started.state, 'running');
    assert.equal(started.requestedPort, profilePort, 'profile SHALL_PORT must beat env PORT and default 3985');
    // The preferred profile port may be busy under a parallel test run; in
    // that case the server falls back to the next free port and reports it.
    assert.ok(started.port >= profilePort && started.port <= Math.min(65535, profilePort + 19),
      `bound ${started.port}, preferred ${profilePort}`);
    assert.equal(started.actualPort, started.port);
    assert.ok(Number.isInteger(started.pid) && started.pid > 1);
    assert.equal(started.host, '127.0.0.1');
    assert.equal(started.root, REPO);
    assert.equal(started.repoRoot, REPO);
    assert.equal(started.nodePath, realpathSync(process.execPath));
    assert.equal(started.url, `http://127.0.0.1:${started.port}/`);
    assert.equal(started.profile.source, 'flag');
    assert.equal(started.profile.path, realpathSync(profilePath));
    assert.equal(started.profile.port, profilePort);
    assert.equal(started.profile.root, REPO);
    assert.deepEqual(started.profile.keys, ['SHALL_ROOT', 'SHALL_NODE_BIN', 'SHALL_PORT']);

    const doctorRunning = await runCli(['doctor', '--json', '--profile-config', profilePath, '--port', String(started.port)], env);
    assert.equal(doctorRunning.code, 0, `${doctorRunning.stdout}\n${doctorRunning.stderr}`);
    const doctorRunningJson = parseJson(doctorRunning, 'doctor running profile');
    assert.equal(doctorRunningJson.port, started.port);
    assert.match(doctorRunningJson.checks.find((check) => check.name === 'port').detail, /verified managed runtime/);

    const metadata = JSON.parse(readFileSync(pidFile, 'utf8'));
    assert.equal(metadata.pid, started.pid);
    assert.equal(metadata.port, started.port);
    assert.equal(metadata.requestedPort, profilePort);
    assert.equal(metadata.nodePath, realpathSync(process.execPath));
    assert.equal(validateMetadata(metadata), null);

    const health = await fetch(`${started.url}api/v1/health`).then((response) => response.json());
    assert.equal(health.status, 'ok');

    const status = await runCli(['status', '--json', '--profile-config', profilePath], env);
    assert.equal(status.code, 0, status.stderr);
    const statusJson = parseJson(status, 'profile status');
    assert.equal(statusJson.state, 'running');
    assert.equal(statusJson.port, started.port);
    assert.equal(statusJson.root, REPO);
    assert.equal(statusJson.profile.port, profilePort);

    // A caller using the generic CLI default (no profile, no PORT, no --port)
    // must not create a second runtime on the same data profile. It gets exit 3
    // and the actual bound port, not its preferred 3985.
    const pidSetBefore = runtimePidsForEntry();
    const defaultCaller = await runCli(['start', '--json', '--timeout', '30000'], env);
    assert.equal(defaultCaller.code, 3, `${defaultCaller.stdout}\n${defaultCaller.stderr}`);
    const dup = parseJson(defaultCaller, 'default caller duplicate');
    assert.equal(dup.alreadyRunning, true);
    assert.equal(dup.reused, true);
    assert.equal(dup.state, 'running');
    assert.equal(dup.pid, started.pid);
    assert.equal(dup.port, started.port, 'duplicate reply must report the actual port');
    assert.equal(dup.actualPort, started.port);
    assert.equal(dup.requestedPort, 3985);
    assert.equal(dup.url, started.url);
    assert.equal(dup.root, REPO);
    assert.equal(dup.profile, null);
    if (pidSetBefore) {
      const pidSetAfter = runtimePidsForEntry();
      assert.deepEqual([...pidSetAfter].filter((pid) => !pidSetBefore.has(pid)), [],
        'duplicate start must not spawn another local-runtime process');
    }
    assert.equal(JSON.parse(readFileSync(pidFile, 'utf8')).pid, started.pid);

    // Even an explicit --port wins over the profile only for the preferred port;
    // it still refuses a duplicate and reports the actual port.
    const explicitDup = await runCli(['start', '--json', '--profile-config', profilePath, '--port', '3985', '--timeout', '30000'], env);
    assert.equal(explicitDup.code, 3, `${explicitDup.stdout}\n${explicitDup.stderr}`);
    const explicitDupJson = parseJson(explicitDup, 'explicit port duplicate');
    assert.equal(explicitDupJson.pid, started.pid);
    assert.equal(explicitDupJson.port, started.port);
    assert.equal(explicitDupJson.requestedPort, 3985);
    assert.equal(explicitDupJson.profile.source, 'flag');
    assert.equal(JSON.parse(readFileSync(pidFile, 'utf8')).pid, started.pid);

    const profileDup = await runCli(['start', '--json', '--profile-config', profilePath, '--timeout', '30000'], env);
    assert.equal(profileDup.code, 3, `${profileDup.stdout}\n${profileDup.stderr}`);
    const profileDupJson = parseJson(profileDup, 'profile duplicate');
    assert.equal(profileDupJson.pid, started.pid);
    assert.equal(profileDupJson.port, started.port);
    assert.equal(profileDupJson.requestedPort, profilePort);

    // Explicit --port overrides the profile for a restart too.
    const restart = await runCli(['restart', '--json', '--profile-config', profilePath, '--port', String(overridePort), '--timeout', '30000'], env);
    assert.equal(restart.code, 0, `${restart.stdout}\n${restart.stderr}`);
    const restarted = parseJson(restart, 'profile restart override');
    startedPids.add(restarted.pid);
    assert.equal(restarted.command, 'restart');
    assert.equal(restarted.state, 'running');
    assert.equal(restarted.restartedFrom, started.pid);
    assert.notEqual(restarted.pid, started.pid);
    assert.equal(restarted.requestedPort, overridePort);
    assert.ok(restarted.port >= overridePort && restarted.port <= Math.min(65535, overridePort + 19),
      `bound ${restarted.port}, preferred ${overridePort}`);
    assert.equal(restarted.root, REPO);
    assert.equal(restarted.profile.path, realpathSync(profilePath));
    assert.equal(isPidAlive(started.pid), false);
    assert.equal(isPidAlive(restarted.pid), true);

    // Restart without --port returns to profile SHALL_PORT (not the previous fallback/override).
    const restartBack = await runCli(['restart', '--json', '--profile-config', profilePath, '--timeout', '30000'], env);
    assert.equal(restartBack.code, 0, `${restartBack.stdout}\n${restartBack.stderr}`);
    const back = parseJson(restartBack, 'profile restart back');
    startedPids.add(back.pid);
    assert.equal(back.requestedPort, profilePort);
    assert.ok(back.port >= profilePort && back.port <= Math.min(65535, profilePort + 19),
      `bound ${back.port}, preferred ${profilePort}`);
    assert.equal(back.restartedFrom, restarted.pid);
    assert.equal(isPidAlive(restarted.pid), false);
    assert.equal(isPidAlive(back.pid), true);

    // Stop also works through the profile (metadata root/node identity check).
    const stop = await runCli(['stop', '--json', '--profile-config', profilePath], env);
    assert.equal(stop.code, 0, `${stop.stdout}\n${stop.stderr}`);
    const stopJson = parseJson(stop, 'profile stop');
    assert.equal(stopJson.state, 'stopped');
    assert.equal(stopJson.pid, back.pid);
    assert.equal(isPidAlive(back.pid), false);
    assert.equal(existsSync(pidFile), false);

    // SHALL_PROFILE_CONFIG alone works for the start/stop lifecycle, using a
    // legacy bash printf %q formatted profile file.
    const envStart = await runCli(['start', '--json', '--timeout', '30000'],
      { ...env, SHALL_PROFILE_CONFIG: legacyPath });
    assert.equal(envStart.code, 0, `${envStart.stdout}\n${envStart.stderr}`);
    const envStarted = parseJson(envStart, 'env profile start');
    startedPids.add(envStarted.pid);
    assert.equal(envStarted.requestedPort, profilePort);
    assert.ok(envStarted.port >= profilePort && envStarted.port <= Math.min(65535, profilePort + 19),
      `bound ${envStarted.port}, preferred ${profilePort}`);
    assert.equal(envStarted.profile.source, 'env');
    assert.equal(envStarted.profile.path, realpathSync(legacyPath));
    assert.equal(envStarted.root, REPO);

    const envStop = await runCli(['stop', '--json'], { ...env, SHALL_PROFILE_CONFIG: legacyPath });
    assert.equal(envStop.code, 0, `${envStop.stdout}\n${envStop.stderr}`);
    assert.equal(parseJson(envStop, 'env profile stop').state, 'stopped');
    assert.equal(isPidAlive(envStarted.pid), false);
  } finally {
    await cleanupTestRuntime(temp, pidFile, startedPids);
  }
});
