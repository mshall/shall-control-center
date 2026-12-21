import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, chmodSync, existsSync, readFileSync, symlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { invokeAdapter } from '../src/adapter-contract.js';
import {
  createGitAdapter, createSqliteAdapter, createDockerAdapter, createKubernetesAdapter,
  createBlenderAdapter, createOllamaAdapter, createPlaywrightAdapter, createLocalAdapters,
  assertApprovedPath, assertLoopbackOllamaUrl, localToolEnv, BLENDER_MARKER, BLENDER_INSPECT_EXPR, findExecutable,
} from '../src/local-adapters.js';

function tmp(t, prefix = 'shall-v65-local-') {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeStub(dir, name, body) {
  const file = path.join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

function gitInit(dir) {
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test']);
  writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  execFileSync('git', ['-C', dir, 'add', 'a.txt']);
  execFileSync('git', ['-C', dir, 'commit', '-q', '-m', 'init']);
}

// ---------------------------------------------------------------------------
// Git — real read-only operations in a temp repo
// ---------------------------------------------------------------------------

test('git: real status/diff in an approved temp repo (modified, untracked, staged, truncation, policy)', async (t) => {
  const dir = tmp(t);
  const other = tmp(t);
  gitInit(dir);
  writeFileSync(path.join(dir, 'a.txt'), 'two\n');
  writeFileSync(path.join(dir, 'new.txt'), 'untracked\n');

  const adapter = createGitAdapter();
  const health = await adapter.healthCheck({});
  assert.equal(health.ok, true);
  assert.match(health.data.version, /git version/);

  const status = await invokeAdapter(adapter, 'status', {}, { approvedRoots: [dir] });
  assert.equal(status.ok, true, JSON.stringify(status));
  assert.equal(status.data.branch, 'main');
  assert.equal(status.data.clean, false);
  assert.equal(status.data.repository, path.basename(realpathSync(dir)));
  const changed = status.data.changes.find((c) => c.path === 'a.txt');
  assert.equal(changed.worktreeStatus, 'M');
  assert.equal(changed.staged, false);
  assert.ok(status.data.changes.some((c) => c.path === 'new.txt' && c.untracked === true));
  assert.equal(status.meta.readOnly, true);

  const diff = await invokeAdapter(adapter, 'diff', {}, { approvedRoots: [dir] });
  assert.equal(diff.ok, true);
  assert.match(diff.data.diff, /-one/);
  assert.match(diff.data.diff, /\+two/);
  assert.equal(diff.data.staged, false);
  assert.equal(diff.data.file, null);

  execFileSync('git', ['-C', dir, 'add', 'a.txt']);
  const staged = await invokeAdapter(adapter, 'diff', { staged: true, file: 'a.txt' }, { approvedRoots: [dir] });
  assert.equal(staged.ok, true);
  assert.equal(staged.data.staged, true);
  assert.match(staged.data.diff, /\+two/);

  // Path traversal and absolute paths in the file filter are refused.
  assert.equal((await invokeAdapter(adapter, 'diff', { file: '../outside.txt' }, { approvedRoots: [dir] })).error.code, 'invalid_request');
  assert.equal((await invokeAdapter(adapter, 'diff', { file: '/etc/passwd' }, { approvedRoots: [dir] })).error.code, 'invalid_request');

  // Bounded diff: truncate a large modification at maxBytes.
  writeFileSync(path.join(dir, 'a.txt'), Array.from({ length: 4000 }, (_, i) => `line ${i} with some content`).join('\n'));
  const big = await invokeAdapter(adapter, 'diff', { maxBytes: 1024 }, { approvedRoots: [dir] });
  assert.equal(big.ok, true);
  assert.equal(big.data.truncated, true);
  assert.ok(Buffer.byteLength(big.data.diff, 'utf8') <= 1024);
  assert.ok(big.data.bytes > 1024);

  // Policy: repository outside the approved root, or no approval at all.
  assert.equal((await invokeAdapter(adapter, 'status', { repoPath: dir }, { approvedRoots: [other] })).error.code, 'policy_denied');
  assert.equal((await invokeAdapter(adapter, 'status', { repoPath: dir }, {})).error.code, 'policy_denied');
  // Symlink inside the approved root that points outside must not be followed.
  const escaped = path.join(other, 'link');
  symlinkSync(dir, escaped, 'dir');
  assert.equal((await invokeAdapter(adapter, 'status', { repoPath: escaped }, { approvedRoots: [other] })).error.code, 'policy_denied');

  // A plain directory is not a repository.
  const plain = tmp(t);
  const notRepo = await invokeAdapter(adapter, 'status', { repoPath: plain }, { approvedRoots: [plain] });
  assert.equal(notRepo.ok, false);
  assert.equal(notRepo.error.code, 'invalid_request');
  assert.match(notRepo.error.message, /not a Git worktree/);

  // Missing binary → honest missing_tool with a remedy, for both health and action.
  const missing = createGitAdapter({ bin: '/nonexistent/shall-git-xyz' });
  const mh = await missing.healthCheck({});
  assert.equal(mh.ok, false);
  assert.equal(mh.error.code, 'missing_tool');
  assert.match(mh.error.remedy, /git/i);
  const ma = await invokeAdapter(missing, 'status', {}, { approvedRoots: [dir] });
  assert.equal(ma.error.code, 'missing_tool');
});

// ---------------------------------------------------------------------------
// SQLite — real read-only schema inspection
// ---------------------------------------------------------------------------

test('sqlite: read-only schema of a temp DB via node:sqlite; policy, invalid file, truncation', async (t) => {
  const dir = tmp(t);
  const dbPath = path.join(dir, 'sample.sqlite');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE tasks (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), title TEXT NOT NULL);
    CREATE INDEX idx_tasks_user ON tasks(user_id);
    CREATE VIEW active_users AS SELECT id, email FROM users WHERE id > 0;
  `);
  db.prepare('INSERT INTO users (id, email) VALUES (?, ?)').run(1, 'owner@example.com');
  db.prepare('INSERT INTO tasks (id, user_id, title) VALUES (?, ?, ?)').run(10, 1, 'probe');
  db.close();

  const adapter = createSqliteAdapter();
  assert.equal((await adapter.healthCheck({})).ok, true);

  const res = await invokeAdapter(adapter, 'schema.read', { databasePath: dbPath }, { approvedRoots: [dir] });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.data.readOnly, true);
  assert.equal(res.data.pragmas.query_only, 1);
  const byName = Object.fromEntries(res.data.objects.map((o) => [o.name, o]));
  assert.equal(byName.users.type, 'table');
  assert.equal(byName.tasks.type, 'table');
  assert.equal(byName.active_users.type, 'view');
  assert.equal(byName.idx_tasks_user.type, 'index');
  assert.deepEqual(byName.users.columns.map((c) => c.name), ['id', 'email', 'created_at']);
  assert.equal(byName.users.columns[0].primaryKey, true);
  assert.equal(byName.users.columns[1].notNull, true);
  assert.equal(res.data.counts.tables, 2);
  assert.equal(res.data.counts.views, 1);
  assert.ok(res.data.objects.some((o) => o.sql && o.sql.includes('CREATE TABLE users')));

  // The database was not modified and no row data is returned.
  const check = new DatabaseSync(dbPath, { readOnly: true });
  assert.equal(check.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  check.close();
  assert.equal(JSON.stringify(res.data).includes('owner@example.com'), false, 'schema only: no rows');

  // Single approved root shorthand + truncation bound.
  const direct = await invokeAdapter(adapter, 'schema.read', {}, { approvedRoots: [dbPath] });
  assert.equal(direct.ok, true);
  const truncated = await invokeAdapter(adapter, 'schema.read', { databasePath: dbPath, maxObjects: 1 }, { approvedRoots: [dir] });
  assert.equal(truncated.data.truncated, true);
  assert.equal(truncated.data.objects.length, 1);

  // Outside the approved root.
  const other = tmp(t);
  assert.equal((await invokeAdapter(adapter, 'schema.read', { databasePath: dbPath }, { approvedRoots: [other] })).error.code, 'policy_denied');
  // Missing file / non-SQLite file / directory.
  assert.equal((await invokeAdapter(adapter, 'schema.read', { databasePath: path.join(dir, 'nope.sqlite') }, { approvedRoots: [dir] })).error.code, 'not_found');
  const textPath = path.join(dir, 'not-a-db.txt');
  writeFileSync(textPath, 'this is not sqlite at all '.repeat(200));
  const notDb = await invokeAdapter(adapter, 'schema.read', { databasePath: textPath }, { approvedRoots: [dir] });
  assert.equal(notDb.ok, false);
  assert.equal(notDb.error.code, 'invalid_request');
  assert.match(notDb.error.message, /not a readable SQLite database/i);
  const dirRes = await invokeAdapter(adapter, 'schema.read', { databasePath: dir }, { approvedRoots: [dir] });
  assert.equal(dirRes.error.code, 'invalid_request');
});

// ---------------------------------------------------------------------------
// Docker — real engine read when available, honest configuration error otherwise
// ---------------------------------------------------------------------------

test('docker: engine/container read is real when the engine runs; missing binary is missing_tool', async (t) => {
  const adapter = createDockerAdapter();
  const health = await adapter.healthCheck({});
  if (health.ok) {
    assert.equal(typeof health.data.serverVersion, 'string');
    const info = await invokeAdapter(adapter, 'engine.info', {}, {});
    assert.equal(info.ok, true, JSON.stringify(info));
    assert.equal(info.data.serverVersion, health.data.serverVersion);
    assert.ok(Number.isFinite(info.data.cpus));
    assert.ok(info.data.osType === 'linux' || info.data.osType === 'windows');
    assert.equal(JSON.stringify(info.data).includes('proxy'), false, 'selected fields only');
    const list = await invokeAdapter(adapter, 'containers.list', { limit: 2 }, {});
    assert.equal(list.ok, true, JSON.stringify(list));
    assert.ok(Array.isArray(list.data.containers));
    assert.ok(list.data.containers.length <= 2);
    for (const c of list.data.containers) {
      assert.equal(Object.hasOwn(c, 'labels'), false, 'labels are not returned');
      assert.equal(Object.hasOwn(c, 'env'), false, 'env is not returned');
    }
  } else {
    assert.ok(['configuration_required', 'missing_tool', 'blocked'].includes(health.error.code), health.error.code);
    assert.ok(health.error.remedy && health.error.remedy.length > 5);
    const info = await invokeAdapter(adapter, 'engine.info', {}, {});
    assert.equal(info.ok, false);
  }

  const missing = createDockerAdapter({ bin: '/nonexistent/shall-docker-xyz' });
  const mh = await missing.healthCheck({});
  assert.equal(mh.error.code, 'missing_tool');
  const ma = await invokeAdapter(missing, 'containers.list', {}, {});
  assert.equal(ma.error.code, 'missing_tool');
  assert.match(ma.error.remedy, /Docker/i);
});

// ---------------------------------------------------------------------------
// Kubernetes — real kubectl discovery + stub-driven parsing (no cluster touched)
// ---------------------------------------------------------------------------

test('kubernetes: contexts/deployments parsing with a kubectl stub; explicit context, validation, policy', async (t) => {
  const dir = tmp(t);
  const argsLog = path.join(dir, 'kubectl-args.log');
  const fixture = path.join(dir, 'deployments.json');
  writeFileSync(fixture, JSON.stringify({
    items: [{
      metadata: { name: 'api', namespace: 'prod', generation: 3, creationTimestamp: '2026-12-01T00:00:00Z' },
      spec: { replicas: 2, template: { spec: { containers: [{ image: 'ghcr.io/acme/api:1.2.3' }] } } },
      status: { readyReplicas: 1, availableReplicas: 1, updatedReplicas: 2, observedGeneration: 3 },
    }],
  }));
  const kubectl = writeStub(dir, 'kubectl', `printf '%s\\n' "$*" >> "${argsLog}"
case "$*" in
  *"--client -o json"*) echo '{"clientVersion":{"gitVersion":"v1.99.0-stub"}}' ;;
  *"config current-context"*) echo "demo-context" ;;
  *"config get-contexts -o name"*) printf "demo-context\\nother-context\\n" ;;
  *"get deployments"*) cat "${fixture}" ;;
  *) echo "unexpected args: $*" >&2; exit 2 ;;
esac`);

  const adapter = createKubernetesAdapter({ bin: kubectl });
  const health = await adapter.healthCheck({});
  assert.equal(health.ok, true, JSON.stringify(health));
  assert.equal(health.data.clientVersion, 'v1.99.0-stub');
  assert.equal(health.data.currentContext, 'demo-context');

  const contexts = await invokeAdapter(adapter, 'contexts.list', {}, {});
  assert.equal(contexts.ok, true);
  assert.deepEqual(contexts.data.contexts, ['demo-context', 'other-context']);

  const res = await invokeAdapter(adapter, 'deployments.list', { context: 'demo-context', namespace: 'prod' }, { approvedContexts: ['demo-context'] });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.data.context, 'demo-context');
  assert.equal(res.data.namespace, 'prod');
  assert.equal(res.data.deployments[0].name, 'api');
  assert.equal(res.data.deployments[0].desiredReplicas, 2);
  assert.equal(res.data.deployments[0].readyReplicas, 1);
  assert.equal(res.data.deployments[0].observedGeneration, 3);
  assert.deepEqual(res.data.deployments[0].images, ['ghcr.io/acme/api:1.2.3']);
  const log = readFileSync(argsLog, 'utf8');
  assert.match(log, /--context demo-context --namespace prod get deployments -o json --request-timeout=8s/);

  // Explicit context required; namespace is a DNS label; context approval gate.
  assert.equal((await invokeAdapter(adapter, 'deployments.list', {}, {})).error.code, 'invalid_request');
  assert.equal((await invokeAdapter(adapter, 'deployments.list', { context: 'demo-context', namespace: 'Bad_NS' }, {})).error.code, 'invalid_request');
  assert.equal((await invokeAdapter(adapter, 'deployments.list', { context: 'demo-context' }, { approvedContexts: ['other-context'] })).error.code, 'policy_denied');

  // No context configured → configuration_required with a remedy.
  const noCtx = writeStub(dir, 'kubectl-noctx', `case "$*" in
  *"--client -o json"*) echo '{"clientVersion":{"gitVersion":"v1.99.0-stub"}}' ;;
  *"config current-context"*) echo "error: current-context is not set" >&2; exit 1 ;;
  *) exit 2 ;;
esac`);
  const noCtxHealth = await createKubernetesAdapter({ bin: noCtx }).healthCheck({});
  assert.equal(noCtxHealth.ok, false);
  assert.equal(noCtxHealth.error.code, 'configuration_required');
  assert.match(noCtxHealth.error.remedy, /use-context/);

  const missing = createKubernetesAdapter({ bin: '/nonexistent/shall-kubectl-xyz' });
  assert.equal((await missing.healthCheck({})).error.code, 'missing_tool');
  assert.equal((await invokeAdapter(missing, 'contexts.list', {}, {})).error.code, 'missing_tool');
});

// ---------------------------------------------------------------------------
// Blender — stub executable for argument/safety assertions + missing tool
// ---------------------------------------------------------------------------

test('blender: missing binary is missing_tool; stub proves safe args and marker parsing; path/extension policy', async (t) => {
  const dir = tmp(t);
  const outside = tmp(t);
  const blend = path.join(dir, 'scene.blend');
  writeFileSync(blend, 'BLENDER stub file');
  const otherBlend = path.join(outside, 'other.blend');
  writeFileSync(otherBlend, 'BLENDER other');
  const notBlend = path.join(dir, 'plain.txt');
  writeFileSync(notBlend, 'text');

  const missing = createBlenderAdapter({ bin: '/nonexistent/shall-blender-xyz' });
  const mh = await missing.healthCheck({});
  assert.equal(mh.error.code, 'missing_tool');
  assert.match(mh.error.remedy, /Blender/);
  assert.equal((await invokeAdapter(missing, 'scene.inspect', { filePath: blend }, { approvedRoots: [dir] })).error.code, 'missing_tool');

  const argsLog = path.join(dir, 'blender-args.log');
  const stub = writeStub(dir, 'blender', `printf '%s\\n' "$@" >> "${argsLog}"
if [ "$1" = "--version" ]; then echo "Blender 4.5.0 (stub)"; exit 0; fi
echo '${BLENDER_MARKER}{"scene":"Scene","frameStart":1,"frameEnd":250,"engine":"BLENDER_EEVEE_NEXT","objects":[{"name":"Cube","type":"MESH","parent":null}],"collections":[{"name":"Collection","objects":1}]}'`);
  const adapter = createBlenderAdapter({ bin: stub });
  const health = await adapter.healthCheck({});
  assert.equal(health.ok, true);
  assert.match(health.data.version, /Blender 4\.5/);

  const res = await invokeAdapter(adapter, 'scene.inspect', { filePath: blend }, { approvedRoots: [dir] });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.data.scene, 'Scene');
  assert.equal(res.data.frameEnd, 250);
  assert.equal(res.data.objectCount, 1);
  assert.deepEqual(res.data.safeMode, { factoryStartup: true, autoExecDisabled: true, fixedScriptOnly: true });
  const log = readFileSync(argsLog, 'utf8');
  assert.match(log, /--background/);
  assert.match(log, /--factory-startup/);
  assert.match(log, /--disable-autoexec/);
  assert.match(log, /--python-expr/);
  assert.match(log, /scene\.blend/);
  assert.match(BLENDER_INSPECT_EXPR, /print\("SHALL_BLENDER_JSON:"/);
  assert.equal(BLENDER_INSPECT_EXPR.includes('exec('), false);

  assert.equal((await invokeAdapter(adapter, 'scene.inspect', { filePath: notBlend }, { approvedRoots: [dir] })).error.code, 'invalid_request');
  assert.equal((await invokeAdapter(adapter, 'scene.inspect', { filePath: otherBlend }, { approvedRoots: [dir] })).error.code, 'policy_denied');
  assert.equal((await invokeAdapter(adapter, 'scene.inspect', { filePath: blend }, {})).error.code, 'policy_denied');
});

// ---------------------------------------------------------------------------
// Ollama — loopback only, stub HTTP for deterministic parsing, live if present
// ---------------------------------------------------------------------------

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('ollama: loopback-only URL policy, stub HTTP parsing, executable discovery and configuration-required path', async (t) => {
  const dir = tmp(t);
  const stub = writeStub(dir, 'ollama', 'echo "Warning: could not connect to a running Ollama instance" >&2\necho "ollama version is 0.99.0-stub"');
  assert.equal(assertLoopbackOllamaUrl('http://127.0.0.1:11434'), 'http://127.0.0.1:11434');
  assert.equal(assertLoopbackOllamaUrl('http://localhost:11434/'), 'http://localhost:11434');
  assert.throws(() => assertLoopbackOllamaUrl('http://192.168.1.20:11434'), /loopback/i);
  assert.throws(() => assertLoopbackOllamaUrl('ftp://127.0.0.1:11434'), /http/i);

  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).endsWith('/api/version')) return jsonResponse({ version: '0.99.0' });
    if (String(url).endsWith('/api/tags')) {
      return jsonResponse({ models: [
        { name: 'zeta:7b', model: 'zeta:7b', size: 10, modified_at: '2026-12-01T00:00:00Z', digest: 'abc', details: { family: 'llama', parameter_size: '7B', quantization_level: 'Q4_K_M' } },
        { name: 'alpha:1b', model: 'alpha:1b', size: 5, modified_at: '2026-12-02T00:00:00Z', digest: 'def', details: { family: 'qwen' } },
      ] });
    }
    return jsonResponse({}, 404);
  };

  const adapter = createOllamaAdapter({ bin: stub });
  const health = await adapter.healthCheck({ fetchImpl });
  assert.equal(health.ok, true, JSON.stringify(health));
  assert.equal(health.data.cliVersion, '0.99.0');
  assert.equal(health.data.serverVersion, '0.99.0');

  const models = await invokeAdapter(adapter, 'models.list', {}, { fetchImpl });
  assert.equal(models.ok, true, JSON.stringify(models));
  assert.equal(models.data.count, 2);
  assert.deepEqual(models.data.models.map((m) => m.name), ['alpha:1b', 'zeta:7b']);
  assert.equal(models.data.models[1].family, 'llama');
  assert.equal(models.data.models[1].parameterSize, '7B');
  assert.ok(calls.includes('http://127.0.0.1:11434/api/tags'));

  const discover = await invokeAdapter(adapter, 'runtime.discover', {}, { fetchImpl });
  assert.equal(discover.ok, true);
  assert.equal(discover.data.available, true);
  assert.equal(discover.data.executable, stub);
  assert.equal(discover.data.cliVersion, '0.99.0');
  assert.equal(discover.data.server.reachable, true);

  // Unreachable server → configuration_required with actionable remedy.
  const downFetch = async () => { throw new TypeError('fetch failed'); };
  const downAdapter = createOllamaAdapter({ bin: '/nonexistent/shall-ollama-xyz' });
  const down = await invokeAdapter(downAdapter, 'models.list', {}, { fetchImpl: downFetch });
  assert.equal(down.ok, false);
  assert.equal(down.error.code, 'configuration_required');
  assert.match(down.error.remedy, /ollama serve|start/i);
  assert.equal(down.error.details.serverReachable, false);

  // Non-loopback host is refused before any fetch.
  let touched = 0;
  const noFetch = async () => { touched++; return jsonResponse({}); };
  const remote = await invokeAdapter(adapter, 'models.list', { baseUrl: 'http://192.168.1.20:11434' }, { fetchImpl: noFetch });
  assert.equal(remote.ok, false);
  assert.equal(remote.error.code, 'policy_denied');
  assert.equal(touched, 0);

  // Invalid HTTP payload shape is reported honestly.
  const badShape = await invokeAdapter(adapter, 'models.list', {}, { fetchImpl: async () => jsonResponse({ unexpected: true }) });
  assert.equal(badShape.error.code, 'invalid_response');

  // live machine check (does not fail when the runtime is offline): if the local
  // Ollama server answers, its real models.list must parse; otherwise the error
  // must be configuration_required with a remedy.
  if (findExecutable('ollama')) {
    const live = await createOllamaAdapter().healthCheck({});
    if (live.ok) {
      const liveModels = await invokeAdapter(createOllamaAdapter(), 'models.list', {}, {});
      assert.equal(liveModels.ok, true, JSON.stringify(liveModels));
      assert.ok(Array.isArray(liveModels.data.models));
      t.diagnostic(`live ollama: ${live.data.serverVersion}, ${liveModels.data.count} installed models`);
    } else {
      assert.equal(live.error.code, 'configuration_required');
      assert.ok(live.error.remedy);
    }
  }
});

test('localToolEnv strips secret-like environment variables before spawning local tools', () => {
  process.env.SHALL_V65_FAKE_API_KEY = 'top-secret-value-123';
  process.env.SHALL_V65_FAKE_PLAIN = 'visible-value';
  try {
    const env = localToolEnv({ EXTRA: 'x' });
    assert.equal(env.SHALL_V65_FAKE_API_KEY, undefined);
    assert.equal(env.SHALL_V65_FAKE_PLAIN, 'visible-value');
    assert.equal(env.EXTRA, 'x');
    assert.equal(env.GIT_TERMINAL_PROMPT, '0');
    assert.equal(env.GIT_OPTIONAL_LOCKS, '0');
  } finally {
    delete process.env.SHALL_V65_FAKE_API_KEY;
    delete process.env.SHALL_V65_FAKE_PLAIN;
  }
});

// ---------------------------------------------------------------------------
// Playwright — policy when module missing; optional live probe with configured module
// ---------------------------------------------------------------------------

test('playwright: URL approval, scheme and screenshot policy enforced first; injected missing loader is missing_tool', async (t) => {
  const dir = tmp(t);
  const defaultHealth = await createPlaywrightAdapter().healthCheck({});
  if (!defaultHealth.ok) {
    assert.equal(defaultHealth.error.code, 'missing_tool');
    assert.match(defaultHealth.error.remedy, /playwright-core/);
  }

  const adapter = createPlaywrightAdapter();
  const denied = await invokeAdapter(adapter, 'run', { url: 'https://example.com/' }, {});
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, 'policy_denied');

  const fileDenied = await invokeAdapter(adapter, 'run', { url: `file://${path.join(dir, 'x.html')}` }, { approvedRoots: [] });
  assert.equal(fileDenied.error.code, 'policy_denied');

  const scheme = await invokeAdapter(adapter, 'run', { url: 'javascript:alert(1)' }, { approvedOrigins: ['https://example.com'] });
  assert.equal(scheme.error.code, 'invalid_request');

  const credsInUrl = await invokeAdapter(adapter, 'run', { url: 'https://user:pass@example.com/' }, { approvedOrigins: ['https://example.com'] });
  assert.equal(credsInUrl.error.code, 'invalid_request');

  const needsDir = await invokeAdapter(adapter, 'run', { url: 'https://example.com/', screenshot: true }, { approvedOrigins: ['https://example.com'] });
  assert.equal(needsDir.error.code, 'invalid_request');

  // Use the adapter's dependency-injection hook so the missing-module path stays deterministic
  // whether or not the repo-installed browser cache is present on this machine.
  const noModule = createPlaywrightAdapter({ loadModule: async () => null });
  const allowedButNoModule = await invokeAdapter(noModule, 'run', { url: 'https://example.com/' }, { approvedOrigins: ['https://example.com'] });
  assert.equal(allowedButNoModule.ok, false);
  assert.equal(allowedButNoModule.error.code, 'missing_tool');
  assert.match(allowedButNoModule.error.message, /configured loader/);

  // A configured module path that does not exist is reported, not silently ignored.
  const badModule = await invokeAdapter(adapter, 'run', { url: 'https://example.com/' }, { approvedOrigins: ['https://example.com'], playwrightModulePath: path.join(dir, 'no-playwright-here') });
  assert.equal(badModule.error.code, 'missing_tool');
});

test('playwright live probe (optional): uses env-configured playwright-core + Chromium binary if present', async (t) => {
  const modulePath = process.env.SHALL_V65_PLAYWRIGHT_CORE_PATH;
  const executablePath = process.env.SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH;
  if (!modulePath || !executablePath || !existsSync(modulePath) || !existsSync(executablePath)) {
    t.skip('set SHALL_V65_PLAYWRIGHT_CORE_PATH and SHALL_V65_PLAYWRIGHT_EXECUTABLE_PATH to run the live browser probe');
    return;
  }
  const dir = tmp(t, 'shall-v65-pw-');
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><title>Shall Playwright Probe</title><body><h1>probe ok</h1><script>console.error("probe console error")</script></body>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const adapter = createPlaywrightAdapter();
  const ctx = { playwrightModulePath: modulePath, playwrightExecutablePath: executablePath, approvedOrigins: [origin], approvedRoots: [dir], screenshotDir: dir };
  const health = await adapter.healthCheck(ctx);
  assert.equal(health.ok, true, JSON.stringify(health));
  const res = await invokeAdapter(adapter, 'run', { url: `${origin}/`, timeoutMs: 20000, screenshot: true }, ctx);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.data.status, 200);
  assert.equal(res.data.title, 'Shall Playwright Probe');
  assert.match(res.data.textExcerpt, /probe ok/);
  assert.ok(res.data.consoleErrors.includes('probe console error'));
  assert.ok(res.data.screenshotPath && existsSync(res.data.screenshotPath));
  assert.equal(res.meta.headless, true);
  const denied = await invokeAdapter(adapter, 'run', { url: 'https://example.org/' }, ctx);
  assert.equal(denied.error.code, 'policy_denied');
});

test('all seven local adapters are exposed and validate', () => {
  const adapters = createLocalAdapters();
  assert.deepEqual(adapters.map((a) => a.id), ['git', 'playwright', 'sqlite', 'docker', 'kubernetes', 'blender', 'ollama']);
  for (const a of adapters) {
    assert.equal(a.apiVersion, '1');
    assert.ok(a.actions.every((x) => x.access === 'read'));
  }
});
