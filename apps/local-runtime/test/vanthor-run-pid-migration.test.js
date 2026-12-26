// W888 — stale run PID record retirement for the W879 app-bundle rename.
// Local-only, deterministic: temp directories, loopback TCP only, fake PIDs;
// never touches ~/Applications, the live profile or the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const HELPER = join(ROOT, 'scripts/local/deploy-macos-dev-helpers.mjs');
const POSIX_ONLY = process.platform === 'win32' ? 'POSIX absolute-path PID metadata' : false;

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

function metadataFor(root, { pid, port = null, host = '127.0.0.1', state = 'running', entry, url } = {}) {
  const expectedEntry = join(root, 'apps', 'local-runtime', 'src', 'server.js');
  const bound = state === 'running';
  return {
    schema: 1,
    pid,
    port: bound ? port : null,
    requestedPort: port ?? 0,
    host,
    url: bound ? (url ?? `http://${host}:${port}/`) : null,
    repoRoot: root,
    entry: entry ?? expectedEntry,
    state,
    startedAt: new Date().toISOString(),
    cockpitAutostart: false,
    nodePath: process.execPath,
  };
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

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function makeFixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'vanthor-run-pid-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const stateRoot = join(base, 'state');
  const runDir = join(stateRoot, 'run');
  const runJson = join(runDir, 'local-runtime.json');
  const quarantineDir = join(stateRoot, 'deploy-backups', 'test');
  const oldRoot = join(base, 'Applications', 'Legacy Dev.app', 'Contents/Resources/runtime');
  const newRoot = join(base, 'Applications', 'Vanthor Dev.app', 'Contents/Resources/runtime');
  mkdirSync(runDir, { recursive: true });
  return { base, stateRoot, runJson, quarantineDir, oldRoot, newRoot };
}

function writeRunJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

function retire(args) {
  return spawnSync(process.execPath, [HELPER, 'retire-stale-run-pid', ...args], {
    encoding: 'utf8',
    timeout: 15_000,
  });
}

function baseArgs(fixture, { owned = [fixture.oldRoot], keep = fixture.newRoot, preflight = false, label = 'before-migration', quarantineDir = fixture.quarantineDir } = {}) {
  const args = ['--run-json', fixture.runJson, '--keep-root', keep, '--label', label];
  for (const root of owned) args.push('--owned-root', root);
  if (preflight) args.push('--preflight');
  else args.push('--quarantine-dir', quarantineDir);
  return args;
}

test('run PID retirement: absent record is a no-op and creates no quarantine directory', { skip: POSIX_ONLY }, (t) => {
  const fixture = makeFixture(t);
  const result = retire(baseArgs(fixture));
  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.equal(out.action, 'absent');
  assert.equal(out.retiredTo, null);
  assert.equal(existsSync(fixture.runJson), false);
  assert.equal(existsSync(fixture.quarantineDir), false);
});

test('run PID retirement: dead owned-root record with a closed port is moved intact into quarantine', { skip: POSIX_ONLY }, async (t) => {
  const fixture = makeFixture(t);
  const port = await freePort();
  const record = metadataFor(fixture.oldRoot, { pid: deadPid(), port });
  writeRunJson(fixture.runJson, record);
  const before = readFileSync(fixture.runJson, 'utf8');

  const result = retire(baseArgs(fixture, { owned: [fixture.newRoot, fixture.oldRoot] }));
  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.equal(out.action, 'retired');
  assert.equal(out.recordedRoot, fixture.oldRoot);
  assert.equal(out.recordedPid, record.pid);
  assert.equal(out.recordedEndpoint, `http://127.0.0.1:${port}/`);
  assert.equal(out.retiredTo, join(fixture.quarantineDir, `local-runtime.json.retired-before-migration-pid${record.pid}.json`));
  assert.equal(existsSync(fixture.runJson), false, 'stale record no longer blocks the new runtime root');
  assert.equal(readFileSync(out.retiredTo, 'utf8'), before, 'quarantined evidence is byte-identical');
  assert.match(out.reason, /not running/);
  assert.match(out.reason, /recorded port \d+ closed/);
});

test('run PID retirement: an existing quarantine file is never overwritten', { skip: POSIX_ONLY }, async (t) => {
  const fixture = makeFixture(t);
  const port = await freePort();
  const record = metadataFor(fixture.oldRoot, { pid: deadPid(), port });
  writeRunJson(fixture.runJson, record);
  mkdirSync(fixture.quarantineDir, { recursive: true });
  const first = join(fixture.quarantineDir, `local-runtime.json.retired-before-migration-pid${record.pid}.json`);
  writeFileSync(first, 'previous evidence\n');
  const result = retire(baseArgs(fixture));
  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.equal(out.retiredTo, join(fixture.quarantineDir, `local-runtime.json.retired-before-migration-pid${record.pid}-1.json`));
  assert.equal(readFileSync(first, 'utf8'), 'previous evidence\n');
});

test('run PID retirement: a record naming the root that will start is left for the CLI stale-PID replacement', { skip: POSIX_ONLY }, (t) => {
  const fixture = makeFixture(t);
  const record = metadataFor(fixture.newRoot, { pid: deadPid(), state: 'starting' });
  writeRunJson(fixture.runJson, record);
  const before = readFileSync(fixture.runJson, 'utf8');
  const result = retire(baseArgs(fixture));
  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.equal(out.action, 'compatible');
  assert.equal(out.pidAlive, false);
  assert.equal(existsSync(fixture.runJson), true, 'same-root stale PID replacement stays with scripts/shall.mjs');
  assert.equal(readFileSync(fixture.runJson, 'utf8'), before);
  assert.equal(existsSync(fixture.quarantineDir), false);
});

test('run PID retirement: live record for the keep root is untouched (running old app reuse path)', { skip: POSIX_ONLY }, (t) => {
  const fixture = makeFixture(t);
  const record = metadataFor(fixture.newRoot, { pid: process.pid, state: 'starting' });
  writeRunJson(fixture.runJson, record);
  const result = retire(baseArgs(fixture));
  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.equal(out.action, 'compatible');
  assert.equal(out.pidAlive, true);
  assert.equal(existsSync(fixture.runJson), true);
});

test('run PID retirement: invalid JSON, invalid metadata and foreign roots fail closed without touching the file', { skip: POSIX_ONLY }, (t) => {
  const fixture = makeFixture(t);

  writeFileSync(fixture.runJson, '{not json');
  let result = retire(baseArgs(fixture));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /not valid JSON/);
  assert.equal(readFileSync(fixture.runJson, 'utf8'), '{not json');

  const entryMismatch = metadataFor(fixture.oldRoot, { pid: deadPid() });
  entryMismatch.entry = join(fixture.newRoot, 'apps/local-runtime/src/server.js');
  writeRunJson(fixture.runJson, entryMismatch);
  const mismatchRaw = readFileSync(fixture.runJson, 'utf8');
  result = retire(baseArgs(fixture));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /invalid \(entry does not match repoRoot\)/);
  assert.equal(readFileSync(fixture.runJson, 'utf8'), mismatchRaw);

  const badSchema = { ...metadataFor(fixture.oldRoot, { pid: deadPid() }), schema: 2 };
  writeRunJson(fixture.runJson, badSchema);
  result = retire(baseArgs(fixture));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /invalid \(unsupported metadata schema\)/);
  assert.equal(existsSync(fixture.runJson), true);

  const foreignRoot = join(fixture.base, 'Applications', 'Other.app', 'Contents/Resources/runtime');
  writeRunJson(fixture.runJson, metadataFor(foreignRoot, { pid: deadPid(), state: 'starting' }));
  const foreignRaw = readFileSync(fixture.runJson, 'utf8');
  result = retire(baseArgs(fixture));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /belongs to a different runtime root/);
  assert.equal(readFileSync(fixture.runJson, 'utf8'), foreignRaw);
  assert.equal(existsSync(fixture.quarantineDir), false);
});

test('run PID retirement: a live PID or an answering recorded port fails closed (no signal, no delete)', { skip: POSIX_ONLY }, async (t) => {
  const fixture = makeFixture(t);
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } });
  try {
    writeRunJson(fixture.runJson, metadataFor(fixture.oldRoot, { pid: child.pid, state: 'starting' }));
    const liveRaw = readFileSync(fixture.runJson, 'utf8');
    const live = retire(baseArgs(fixture));
    assert.notEqual(live.status, 0);
    assert.match(live.stderr, new RegExp(`still belongs to live PID ${child.pid}`));
    assert.equal(readFileSync(fixture.runJson, 'utf8'), liveRaw);
    assert.equal(pidAlive(child.pid), true, 'helper never signals a live process');
    assert.equal(existsSync(fixture.quarantineDir), false);
  } finally {
    try { child.kill('SIGKILL'); } catch { /* gone */ }
  }

  const server = net.createServer(() => {});
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  t.after(() => new Promise((resolveClose) => server.close(resolveClose)));
  const occupiedPort = server.address().port;
  writeRunJson(fixture.runJson, metadataFor(fixture.oldRoot, { pid: deadPid(), port: occupiedPort }));
  const occupiedRaw = readFileSync(fixture.runJson, 'utf8');
  const occupied = retire(baseArgs(fixture));
  assert.notEqual(occupied.status, 0);
  assert.match(occupied.stderr, new RegExp(`recorded endpoint http://127\\.0\\.0\\.1:${occupiedPort}/ is not confirmed closed`));
  assert.equal(readFileSync(fixture.runJson, 'utf8'), occupiedRaw);
  assert.equal(existsSync(fixture.quarantineDir), false);
});

test('run PID retirement: preflight validates metadata and ownership but leaves liveness/port checks for after the stop', { skip: POSIX_ONLY }, async (t) => {
  const fixture = makeFixture(t);
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } });
  const server = net.createServer(() => {});
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  t.after(() => new Promise((resolveClose) => server.close(resolveClose)));
  const port = server.address().port;
  const record = metadataFor(fixture.oldRoot, { pid: child.pid, port });
  writeRunJson(fixture.runJson, record);
  const before = readFileSync(fixture.runJson, 'utf8');
  const result = retire(baseArgs(fixture, { preflight: true }));
  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.equal(out.action, 'would-retire');
  assert.equal(out.recordedRoot, fixture.oldRoot);
  assert.equal(out.recordedPid, child.pid);
  assert.equal(readFileSync(fixture.runJson, 'utf8'), before, 'preflight writes nothing');
  assert.equal(existsSync(fixture.quarantineDir), false);
});

test('run PID retirement: starting metadata with a dead PID and no bound endpoint is retired', { skip: POSIX_ONLY }, (t) => {
  const fixture = makeFixture(t);
  const record = metadataFor(fixture.oldRoot, { pid: deadPid(), state: 'starting' });
  writeRunJson(fixture.runJson, record);
  const result = retire(baseArgs(fixture));
  assert.equal(result.status, 0, result.stderr);
  const out = JSON.parse(result.stdout);
  assert.equal(out.action, 'retired');
  assert.equal(out.recordedEndpoint, null);
  assert.match(out.reason, /starting metadata has no bound port/);
  assert.equal(existsSync(fixture.runJson), false);
});
