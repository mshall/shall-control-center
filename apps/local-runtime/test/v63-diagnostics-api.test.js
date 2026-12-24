// V6.3 Diagnose Vanthor — HTTP collector/evaluator route + /v3 Settings/Diagnostics UI.
//
// The in-process tests exercise the real collector against a temp data profile.
// The last test starts one real CLI-managed runtime (isolated data/run/log dirs)
// and verifies the fully observed path: 6 checks pass, 4 stay honestly Untested.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { spawnSync } from 'node:child_process';
import { createApp } from '../src/app.js';
import { validateRuntimeDiagnosticsReport, CHECK_IDS } from '../../../packages/shall-product/src/runtimeDiagnostics.js';
import { isPidAlive } from '../../../scripts/shall.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(HERE, '../../../scripts/shall.mjs');
const REPO_ROOT = resolve(HERE, '../../..');
const CLIENT = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');

async function withEnv(overrides, fn) {
  const previous = new Map();
  for (const key of Object.keys(overrides)) {
    previous.set(key, Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined);
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try { return await fn(); } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function isolatedRuntimeEnv(dir) {
  return {
    SHALL_DATA_DIR: dir,
    SHALL_RUN_DIR: undefined,
    SHALL_LOG_DIR: undefined,
    SHALL_STATE_DIR: undefined,
    SHALL_HOST: '127.0.0.1',
    SHALL_API_TOKEN: undefined,
    SHALL_ENABLE_HEALTH_REPAIRS: undefined,
  };
}

function reportById(report) {
  return Object.fromEntries(report.checks.map((check) => [check.id, check]));
}

async function getJson(response) {
  const text = await response.text();
  return { text, body: JSON.parse(text) };
}

test('V6.3 runtime diagnostics HTTP: validated report from real in-process facts, honest Untested, no snapshot/path leak', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v63-diag-http-'));
  let runtime = null;
  try {
    await withEnv(isolatedRuntimeEnv(dir), async () => {
      runtime = createApp({ dataDir: dir, dbPath: join(dir, 'shall-control-center.db'), autoStartScheduler: false });
      const runDirBefore = existsSync(join(dir, 'run'));
      const res = await runtime.app.request('/api/v1/runtime/diagnostics');
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') ?? '', /application\/json/);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const { text, body: report } = await getJson(res);

      const validation = validateRuntimeDiagnosticsReport(report);
      assert.equal(validation.valid, true, JSON.stringify(validation.errors));
      assert.equal(report.schemaVersion, 1);
      assert.equal(report.kind, 'shall.runtime-diagnostics');
      assert.ok(Number.isFinite(Date.parse(report.capturedAt)));
      assert.deepEqual(report.checks.map((check) => check.id), [...CHECK_IDS]);
      assert.equal(report.counts.total, 10);
      assert.equal(report.counts.pass + report.counts.warn + report.counts.fail + report.counts.untested, 10);

      const byId = reportById(report);
      // In-process app.request under the test runner: no CLI PID metadata and
      // process.argv is not the runtime entry. That is a failed, not a guessed pass.
      assert.equal(byId.runtime_ownership.status, 'fail');
      assert.ok(byId.runtime_ownership.details.codes.includes('runtime-not-running'));
      assert.equal(byId.runtime_version.status, 'pass');
      assert.equal(byId.node_dependencies.status, 'pass');
      assert.equal(byId.database.status, 'pass');
      assert.equal(byId.database.details.ready, true);
      assert.equal(byId.database.details.integrityOk, true);
      assert.ok(byId.database.details.migrations >= 1);
      // No request port → no port/endpoint observation. Bundle, startup,
      // recovery and other-runtime inventories are never fabricated.
      for (const id of ['port', 'bundle', 'endpoint_identity', 'startup_login', 'crash_recovery', 'single_runtime_scheduler']) {
        assert.equal(byId[id].status, 'untested', id);
      }
      assert.equal(report.overall.status, 'needs_attention');
      assert.ok(report.checks.filter((check) => check.status !== 'pass')
        .every((check) => check.remediation && check.remediation.automatic === false && check.remediation.steps.length > 0));
      assert.ok(report.checks.filter((check) => check.status === 'pass').every((check) => check.remediation === null));

      // Only the validated report is returned: no snapshot, argv, data path or
      // file content. The report must also stay under the 64 KiB contract.
      assert.equal(Object.prototype.hasOwnProperty.call(report, 'expected'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(report, 'observed'), false);
      assert.equal(text.includes(dir), false, 'data directory path must not leak');
      assert.equal(text.includes('argv'), false);
      assert.ok(Buffer.byteLength(text, 'utf8') < 64 * 1024);

      // A second GET stays read-only and consistent, and creates no run/ files.
      const second = await runtime.app.request('/api/v1/runtime/diagnostics');
      assert.equal(second.status, 200);
      const secondReport = JSON.parse(await second.text());
      assert.equal(validateRuntimeDiagnosticsReport(secondReport).valid, true);
      assert.deepEqual(secondReport.checks.map((check) => check.status), report.checks.map((check) => check.status));
      assert.equal(existsSync(join(dir, 'run')), runDirBefore, 'collector must not create run/ metadata');
    });
  } finally {
    if (runtime) { try { runtime.db.close(); } catch { /* already closed */ } }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('V6.3 runtime diagnostics HTTP: token fence applies, non-GET is absent, no lock/secret writes or leaks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v63-diag-auth-'));
  let runtime = null;
  try {
    await withEnv({ ...isolatedRuntimeEnv(dir), SHALL_API_TOKEN: 'diag-secret-marker-41' }, async () => {
      runtime = createApp({ dataDir: dir, dbPath: join(dir, 'shall-control-center.db'), autoStartScheduler: false });
      try {
        const anonymous = await runtime.app.request('/api/v1/runtime/diagnostics');
        assert.equal(anonymous.status, 401);
        assert.equal((await anonymous.text()).includes('diag-secret-marker-41'), false);

        const bearer = await runtime.app.request('/api/v1/runtime/diagnostics', {
          headers: { authorization: 'Bearer diag-secret-marker-41' },
        });
        assert.equal(bearer.status, 200);
        const { text, body: report } = await getJson(bearer);
        assert.equal(validateRuntimeDiagnosticsReport(report).valid, true);
        assert.equal(text.includes('diag-secret-marker-41'), false);
        assert.equal(text.includes('"automatic":true'), false);

        const headerToken = await runtime.app.request('/api/v1/runtime/diagnostics', {
          headers: { 'x-shall-token': 'diag-secret-marker-41' },
        });
        assert.equal(headerToken.status, 200);
        assert.equal(validateRuntimeDiagnosticsReport(JSON.parse(await headerToken.text())).valid, true);

        // Read-only GET only: there is no POST/repair/restart action on this path.
        const post = await runtime.app.request('/api/v1/runtime/diagnostics', {
          method: 'POST',
          headers: { authorization: 'Bearer diag-secret-marker-41', 'content-type': 'application/json' },
          body: '{}',
        });
        assert.equal(post.status, 404);
        assert.equal(existsSync(join(dir, 'run')), false, 'no PID/lock metadata is created by diagnostics');
        assert.equal(existsSync(join(dir, 'local-runtime.lock')), false);
      } finally { runtime.db.close(); }
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function between(text, start, end) {
  const a = text.indexOf(start);
  assert.ok(a >= 0, `missing start marker: ${start}`);
  const b = text.indexOf(end, a + start.length);
  assert.ok(b > a, `missing end marker after ${start}: ${end}`);
  return text.slice(a, b);
}

test('V6.3 runtime diagnostics UI: Settings entry + read-only modal shows checks, remediation, Untested and refresh', () => {
  assert.ok(CLIENT.includes('<h3>Runtime diagnostics</h3>'));
  assert.ok(CLIENT.includes('Bundle, startup-login and crash-recovery facts stay <strong>Untested</strong> until a real observation exists.'));
  assert.ok(CLIENT.includes('id="v3-runtime-diagnostics"'));
  assert.ok(CLIENT.includes('Open runtime diagnostics'));
  assert.ok(CLIENT.includes("if (t.id === 'v3-runtime-diagnostics') { openRuntimeDiagnostics(); return; }"));
  assert.ok(CLIENT.includes("items.push({ label: 'Runtime diagnostics', kind: 'action', run: () => openRuntimeDiagnostics() });"));
  assert.ok(CLIENT.includes("function openRuntimeDiagnostics()"));
  assert.ok(CLIENT.includes("async function refreshRuntimeDiagnostics()"));
  assert.ok(CLIENT.includes("await api('/api/v1/runtime/diagnostics')"));
  assert.ok(CLIENT.includes('id="runtime-diagnostics-refresh"'));
  assert.ok(CLIENT.includes('id="runtime-diagnostics-close"'));
  assert.ok(CLIENT.includes("$('#runtime-diagnostics-refresh').onclick = () => refreshRuntimeDiagnostics();"));
  assert.ok(CLIENT.includes("const RUNTIME_DIAGNOSTIC_LABELS = { pass: 'Pass', warn: 'Warning', fail: 'Fail', untested: 'Untested' };"));
  assert.ok(CLIENT.includes('Read-only. Nothing is started, stopped, repaired or restarted from this panel.'));
  assert.ok(CLIENT.includes('Untested means the evidence was not observed by this runtime. It is not a pass.'));
  assert.ok(CLIENT.includes('Manual action only — diagnostics never applies it automatically.'));

  const render = between(CLIENT, 'function renderRuntimeDiagnostics(report)', 'function openRuntimeDiagnostics()');
  for (const needle of [
    'report?.checks', 'report?.overall', 'report?.limits', 'check.status', 'check.summary', 'check.title',
    'check.remediation.summary', 'check.remediation.steps', 'JSON.stringify(check.details, null, 2)',
    "esc(check.title || check.id || '')", "esc(check.summary || '')", 'esc(step)', 'esc(limit)',
    'RUNTIME_DIAGNOSTIC_LABELS[status]', '${esc(overallLabel)}',
  ]) assert.ok(render.includes(needle), `renderer missing: ${needle}`);
  // Dynamic report fields are escaped rather than interpolated raw.
  assert.equal(render.includes('${check.title}'), false);
  assert.equal(render.includes('${check.summary}'), false);
  assert.equal(render.includes('${check.details'), false);
  assert.equal(render.includes('${step}'), false);
  assert.equal(render.includes('${limit}'), false);

  const refresh = between(CLIENT, 'async function refreshRuntimeDiagnostics()', '\nconst VARIANT_TYPES =');
  assert.ok(refresh.includes("api('/api/v1/runtime/diagnostics')"));
  assert.equal(refresh.includes('post('), false, 'refresh must stay a GET');
  assert.equal(refresh.includes("method: 'POST'"), false);
  assert.equal(refresh.includes('location.reload'), false);
  assert.equal(refresh.includes('/restart'), false);
  assert.equal(refresh.includes('/repairs/'), false);
  // Out-of-order responses from a previous open/refresh must not overwrite the latest.
  assert.ok(refresh.includes('requestId !== runtimeDiagnosticsRequest'));
});

test('V6.3 runtime diagnostics UI renderer: escapes report text and shows status, remediation, details and limits', () => {
  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const block = between(
    CLIENT,
    '// V6.3 Diagnose Vanthor — the pure ten-check runtime evaluator report.',
    '\nconst VARIANT_TYPES =',
  );
  const factory = new Function('esc', 'fmtTime', `${block}\nreturn { renderRuntimeDiagnostics };`);
  const { renderRuntimeDiagnostics } = factory(escapeHtml, () => 'Dec 21, 00:00');
  const sample = {
    overall: { status: 'untested', label: 'Untested', summary: 'No <script>alert(1)</script> & not a false Ready.' },
    counts: { pass: 1, warn: 1, fail: 1, untested: 7, total: 10 },
    capturedAt: '2026-12-21T00:00:00.000Z',
    checks: [
      {
        id: 'bundle', title: 'Bundle <img src=x onerror=alert(1)>', status: 'untested',
        summary: '<script>alert(1)</script>', details: { codes: ['bundle-expectation-missing'], exists: false },
        remediation: { automatic: false, summary: 'Collect <b>facts</b>', steps: ['<b>step</b>'] },
      },
      { id: 'runtime_version', title: 'Runtime version', status: 'pass', summary: 'Version ok.', details: { match: true }, remediation: null },
    ],
    limits: ['No <i>repair</i> is automatic.'],
  };
  const html = renderRuntimeDiagnostics(sample);
  assert.ok(html.includes('Untested'));
  assert.ok(html.includes('Pass 1'));
  assert.ok(html.includes('Warning 1'));
  assert.ok(html.includes('Fail 1'));
  assert.ok(html.includes('Untested 7'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.ok(html.includes('Bundle &lt;img src=x onerror=alert(1)&gt;'));
  assert.equal(html.includes('<img src=x'), false);
  assert.ok(html.includes('Collect &lt;b&gt;facts&lt;/b&gt;'));
  assert.ok(html.includes('&lt;b&gt;step&lt;/b&gt;'));
  assert.ok(html.includes('Manual action only'));
  assert.ok(html.includes('Observed facts'));
  assert.ok(html.includes('Report limits'));
  assert.ok(html.includes('No &lt;i&gt;repair&lt;/i&gt; is automatic.'));
  assert.equal(html.includes('<i>repair</i>'), false);
  assert.ok(html.includes('Untested means the evidence was not observed by this runtime. It is not a pass.'));
});

function limitedEnv(temp) {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    ...(process.env.LANG ? { LANG: process.env.LANG } : {}),
    SHALL_DATA_DIR: join(temp, 'data'),
    SHALL_RUN_DIR: join(temp, 'run'),
    SHALL_LOG_DIR: join(temp, 'logs'),
    SHALL_HOST: '127.0.0.1',
    SHALL_COCKPIT_AUTOSTART: '0',
  };
}

function runCli(args, env, timeoutMs = 45_000) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO_ROOT, env, encoding: 'utf8', timeout: timeoutMs,
  });
}

function getFreePort() {
  return new Promise((resolvePromise, rejectPromise) => {
    const server = createServer();
    server.once('error', rejectPromise);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolvePromise(port));
    });
  });
}

test('V6.3 runtime diagnostics live: CLI-managed runtime reports 6 pass + 4 honest Untested on loopback', { timeout: 90_000 }, async () => {
  const temp = mkdtempSync(join(tmpdir(), 'shall-v63-diag-live-'));
  const env = limitedEnv(temp);
  let started = null;
  try {
    let port = null;
    let start = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      port = await getFreePort();
      start = runCli(['start', '--port', String(port), '--json'], env);
      if (start.status === 0) break;
      let reasonCode = null;
      try { reasonCode = JSON.parse(String(start.stdout || '').trim()).reasonCode; } catch {}
      if (attempt === 2 || (reasonCode !== 'exited-during-start' && reasonCode !== 'health-timeout')) break;
    }
    assert.equal(start.status, 0, `${start.stdout}\n${start.stderr}`);
    started = JSON.parse(start.stdout.trim());
    assert.equal(started.ok, true);
    assert.equal(started.state, 'running');
    assert.ok(Number.isInteger(started.pid) && started.pid > 1);
    assert.ok(Number.isInteger(started.port) && started.port >= port);

    const res = await fetch(`http://127.0.0.1:${started.port}/api/v1/runtime/diagnostics`, {
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(res.status, 200);
    const text = await res.text();
    const report = JSON.parse(text);
    const validation = validateRuntimeDiagnosticsReport(report);
    assert.equal(validation.valid, true, JSON.stringify(validation.errors));
    const byId = reportById(report);

    // Every check with a real, observable fact passes on a managed runtime.
    for (const id of ['runtime_ownership', 'runtime_version', 'node_dependencies', 'port', 'endpoint_identity', 'database']) {
      assert.equal(byId[id].status, 'pass', `${id}: ${JSON.stringify(byId[id].details)}`);
    }
    // No bundle inspection, startup/login observation, crash history or
    // multi-runtime inventory exists here: those stay Untested, never a pass.
    for (const id of ['bundle', 'startup_login', 'crash_recovery', 'single_runtime_scheduler']) {
      assert.equal(byId[id].status, 'untested', id);
      assert.ok(['bundle-expectation-missing', 'startup-unobserved', 'recovery-unobserved', 'instances-unobserved']
        .some((code) => (byId[id].details.codes ?? []).includes(code)), id);
    }
    assert.equal(report.overall.status, 'untested');
    assert.equal(report.overall.label, 'Untested');
    assert.deepEqual(report.counts, { pass: 6, warn: 0, fail: 0, untested: 4, total: 10 });

    // Identity was actually observed: CLI metadata + command ownership + PID
    // listener ownership + /api/v1/health dataProfile, not just HTTP 200.
    assert.equal(byId.runtime_ownership.details.metadataState, 'running');
    assert.equal(byId.runtime_ownership.details.commandOwned, true);
    assert.equal(byId.runtime_ownership.details.entryMatches, true);
    assert.equal(byId.runtime_ownership.details.repoRootMatches, true);
    assert.equal(byId.runtime_ownership.details.profileMatches, true);
    assert.equal(byId.runtime_ownership.details.lockExists, false);
    assert.equal(byId.port.details.availability, 'in_use');
    assert.equal(byId.port.details.ownedByRuntime, true);
    assert.equal(byId.endpoint_identity.details.reachable, true);
    assert.equal(byId.endpoint_identity.details.httpStatus, 200);
    assert.equal(byId.endpoint_identity.details.dataProfile, 'match');
    assert.equal(byId.endpoint_identity.details.url, `http://127.0.0.1:${started.port}/api/v1/health`);
    assert.equal(byId.database.details.integrityOk, true);
    assert.equal(byId.database.details.ready, true);
    assert.ok(byId.database.details.migrations >= 1);

    // Report only: no data-dir path, argv, snapshot or log content.
    assert.equal(text.includes(temp), false);
    assert.equal(text.includes('argv'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(report, 'observed'), false);
    assert.ok(Buffer.byteLength(text, 'utf8') < 64 * 1024);

    // Refresh (GET again) stays green on the same checks and writes nothing.
    const second = await fetch(`http://127.0.0.1:${started.port}/api/v1/runtime/diagnostics`, {
      signal: AbortSignal.timeout(10_000),
    });
    const secondReport = JSON.parse(await second.text());
    assert.equal(second.status, 200);
    assert.equal(validateRuntimeDiagnosticsReport(secondReport).valid, true);
    assert.equal(secondReport.overall.status, 'untested');
    assert.deepEqual(secondReport.counts, report.counts);
  } finally {
    if (started) {
      try { runCli(['stop', '--json'], env, 20_000); } catch { /* best-effort cleanup */ }
      try {
        if (isPidAlive(started.pid)) process.kill(started.pid, 'SIGTERM');
      } catch { /* already gone */ }
    }
    rmSync(temp, { recursive: true, force: true });
  }
});
