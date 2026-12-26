// V10 R02 / R02-W683-F1-PROACTIVE-AUDIT — independent audit of w691's
// fail-closed proactive-scanner boot predicate.
//
// Audited commit: f8b8248710e18b3537cb6e81a5a53ba475f853c3 (w691)
// Audited base:   0513f919f1e58dea0c9bc4e582ad439618583466 (w683 refresh)
//
// Independent, targeted, keychain-free. Synthetic temp SQLite fixtures only; no
// Keychain/SecureStore/credential module, real account/device, network,
// deployment, browser or full suite is used. This file does not extend the
// worker's test: it builds its own restore fixture, boots the real createApp,
// and owns its env/API assertions.
//
// What this audit checks:
//   - a restored target with NO proactive_scan_settings row boots disabled
//     even when SHALL_PROACTIVE_SCAN_MS supplies a positive interval;
//   - a restored PRESENT enabled=1 row is still hardened to enabled=0 with the
//     interval preserved, no row is inserted, the 39-table policy and the
//     restoreDrill table list are unchanged, and the target boots disabled;
//   - an un-restored saved enabled=1 row still auto-arms at boot and its saved
//     interval wins over the env default; enabled=0 stays off;
//   - a fresh rowless profile is disabled and the env interval never enables
//     it; with no scheduler object the owner POST is refused;
//   - the owner POST enable persists enabled=1 + interval and starts the
//     timer; POST disable clears the timer and persists enabled=0; the DB row
//     survives a reboot; invalid intervals are refused without state change;
//   - the schedule route keeps the local trust fence (host/origin/cross-site),
//     rejects self-asserted identity headers, honours the static API token, and
//     is still behind the configured-auth session gate (401 unsigned);
//   - app.js stays at its 14962-line pin and the worker docs still state
//     W581-F4 is NOT closed (the ledger's W581-F4 row stays OPEN).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import { RESTORE_DRILL_HARDENING_TABLES } from '../../../packages/shall-product/src/restoreDrill.js';
import {
  ISOLATED_RESTORE_HARDENING_TABLES,
  createFullDatabaseBackup,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
} from '../src/isolatedRestoreService.js';
import { createApp } from '../src/app.js';

const PASSPHRASE = 'synthetic-only-w692-w683-f1-independent-audit-passphrase';
const T0 = '2026-12-24T10:00:00.000Z';
const BACKUP_ISO = '2026-12-24T11:00:00.000Z';
const RESTORE_ISO = '2026-12-24T12:00:00.000Z';
const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 0, device: 0, publication: 0 }),
  revoked: Object.freeze([]),
  published: Object.freeze([]),
});
const API_TOKEN = 'synthetic-w692-audit-only-static-token-not-a-credential';
const ENV_KEYS = Object.freeze([
  'SHALL_PROACTIVE_SCAN_MS', 'SHALL_API_TOKEN',
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
]);

function saveEnv(t) {
  const saved = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function makeProfile(t, { enabled = null, intervalMs = 60000 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w692-f1-audit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, 'profile');
  mkdirSync(dataDir, { mode: 0o700 });
  writeFileSync(join(dataDir, 'brand.json'), '{"name":"Synthetic W692 Audit Brand"}', { mode: 0o600 });
  const dbPath = join(dataDir, 'shall-control-center.db');
  const db = openStore(dbPath);
  migrate(db);
  if (enabled !== null) {
    db.prepare("INSERT INTO proactive_scan_settings (id,enabled,interval_ms,updated_at) VALUES ('default',?,?,?)")
      .run(enabled, intervalMs, T0);
  }
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  return { root, dataDir, dbPath };
}

function restoreProfile(t, { enabled = null, intervalMs = 60000 } = {}) {
  const source = makeProfile(t, { enabled, intervalMs });
  const outDir = join(source.root, 'archives');
  mkdirSync(outDir, { mode: 0o700 });
  const archive = createFullDatabaseBackup({
    dbPath: source.dbPath, dataDir: source.dataDir, outDir,
    passphrase: PASSPHRASE, security: SECURITY, now: new Date(BACKUP_ISO),
  });
  assert.equal(verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE }).ok, true);
  const targetDir = join(source.root, 'restored-profile');
  const restored = restoreFullDatabaseBackup({
    archivePath: archive.archivePath, passphrase: PASSPHRASE, targetDir,
    liveDataDir: source.dataDir, confirm: true, currentSecurity: SECURITY, now: new Date(RESTORE_ISO),
  });
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);
  return { ...source, targetDir, dbPath: join(targetDir, 'shall-control-center.db'), restored };
}

function readReport(targetDir) {
  return JSON.parse(readFileSync(join(targetDir, 'restore-audit', 'recovery-report.json'), 'utf8'));
}

// Boot the real createApp. When proactiveScanIntervalMs is omitted the app's
// own default parameter reads process.env.SHALL_PROACTIVE_SCAN_MS, which lets
// the audit prove the env interval is not an enable signal.
function boot({ dbPath, dataDir, proactiveScanIntervalMs }) {
  const options = {
    dbPath, dataDir,
    autoStartScheduler: true,
    scheduleTickMs: 0,
    v7WatchdogTickMs: 0,
    v7QualificationTick: false,
  };
  if (proactiveScanIntervalMs !== undefined) options.proactiveScanIntervalMs = proactiveScanIntervalMs;
  return createApp(options);
}

async function close(runtime) {
  try { runtime?.proactiveScheduler?.stop?.(); } catch { /* already stopped */ }
  try { await runtime?.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started / already stopped */ }
  try { runtime?.closeOfflineOutboxes?.(); } catch { /* best effort */ }
  try { runtime?.db?.close(); } catch { /* already closed */ }
}

async function json(res) {
  return JSON.parse(await res.text());
}

function rows(db) {
  return db.prepare('SELECT * FROM proactive_scan_settings ORDER BY id').all().map((row) => ({ ...row }));
}

function scanRuns(runtime) {
  return runtime.db.prepare('SELECT COUNT(*) AS c FROM proactive_scan_runs').get().c;
}

function scheduleRequest(runtime, { body = {}, headers = {}, url = '/api/v1/intelligence/scan/schedule' } = {}) {
  return runtime.app.request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

test('AUDIT R02-W683-F1: restored absent row boots disabled despite env interval; owner POST enables then disables and persists across reboot', {
  timeout: 300_000,
}, async (t) => {
  saveEnv(t);
  process.env.SHALL_PROACTIVE_SCAN_MS = '45000';

  const fixture = restoreProfile(t, { enabled: null });
  const report = readReport(fixture.targetDir);
  const transform = report.hardening.transformations.find((entry) => entry.table === 'proactive_scan_settings');
  assert.equal(transform.present, true, 'the hardening transform covers the table');
  assert.equal(transform.changedCount, 0, 'UPDATE-only hardening changes no absent row');
  assert.deepEqual(transform.changedRows, []);
  assert.match(transform.rule, /NO ROW IS INSERTED/i);
  assert.match(transform.rule, /explicit present enabled=1 row/i);
  assert.match(report.hardening.schemaNotes.proactiveScanSettings, /absent/i);
  assert.match(report.hardening.schemaNotes.proactiveScanSettings, /disabled/i);
  assert.doesNotMatch(report.hardening.schemaNotes.proactiveScanSettings, /NOT hardened|RESIDUAL/);
  assert.equal(report.hardening.totals.tablesInPolicy, 39, 'the 39-table policy is unchanged');
  const pre = new DatabaseSync(fixture.dbPath, { readOnly: true });
  try {
    assert.equal(pre.prepare('SELECT COUNT(*) AS c FROM proactive_scan_settings').get().c, 0,
      'restore still inserts no proactive settings row');
  } finally { pre.close(); }

  let runtime = boot({ dbPath: fixture.dbPath, dataDir: fixture.targetDir });
  try {
    assert.ok(runtime.proactiveScheduler, 'the scheduler object still exists for an explicit owner opt-in');
    assert.equal(runtime.proactiveScheduler.status().enabled, false,
      'absent restored row must boot disabled despite SHALL_PROACTIVE_SCAN_MS=45000');
    assert.equal(runtime.proactiveScheduler.status().intervalMs, 45000,
      'the env interval still defines the scheduler interval, but is not consent');
    assert.equal(runtime.proactiveScheduler.timer, null, 'no proactive interval timer was armed at boot');
    assert.equal(rows(runtime.db).length, 0, 'booting did not insert a settings row');
    assert.equal(scanRuns(runtime), 0);

    const statusRes = await runtime.app.request('/api/v1/intelligence/scan/status');
    assert.equal(statusRes.status, 200);
    const status = await json(statusRes);
    assert.equal(status.enabled, false);
    assert.equal(status.intervalMs, 45000);
    assert.equal(status.running, false);

    const enableRes = await scheduleRequest(runtime, { body: { enabled: true, intervalMs: 60000 } });
    assert.equal(enableRes.status, 200);
    const enabled = await json(enableRes);
    assert.equal(enabled.enabled, true);
    assert.equal(enabled.intervalMs, 60000);
    assert.notEqual(runtime.proactiveScheduler.timer, null, 'explicit owner enable starts the timer');
    const enabledRows = rows(runtime.db);
    assert.equal(enabledRows.length, 1);
    assert.equal(enabledRows[0].enabled, 1);
    assert.equal(enabledRows[0].interval_ms, 60000);
    assert.equal((await json(await runtime.app.request('/api/v1/intelligence/scan/status'))).enabled, true);

    const disableRes = await scheduleRequest(runtime, { body: { enabled: false } });
    assert.equal(disableRes.status, 200);
    const disabled = await json(disableRes);
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.intervalMs, 60000, 'omitted interval keeps the configured interval');
    assert.equal(runtime.proactiveScheduler.timer, null, 'explicit owner disable clears the timer');
    const disabledRows = rows(runtime.db);
    assert.equal(disabledRows.length, 1);
    assert.equal(disabledRows[0].enabled, 0);
    assert.equal(disabledRows[0].interval_ms, 60000);
    assert.equal((await json(await runtime.app.request('/api/v1/intelligence/scan/status'))).enabled, false);
  } finally {
    await close(runtime);
  }

  // Reboot on the same target with the persisted enabled=0 row and the env
  // interval 45000: the saved row (interval 60000, disabled) wins and nothing arms.
  runtime = boot({ dbPath: fixture.dbPath, dataDir: fixture.targetDir });
  try {
    assert.equal(runtime.proactiveScheduler.status().enabled, false);
    assert.equal(runtime.proactiveScheduler.status().intervalMs, 60000);
    assert.equal(runtime.proactiveScheduler.timer, null);
    const status = await json(await runtime.app.request('/api/v1/intelligence/scan/status'));
    assert.equal(status.enabled, false);
    assert.equal(status.intervalMs, 60000);
  } finally {
    await close(runtime);
  }
});

test('AUDIT R02-W683-F1: restored present enabled=1 row is hardened UPDATE-only and boots disabled; policy and restoreDrill tables unchanged', {
  timeout: 300_000,
}, async (t) => {
  saveEnv(t);
  process.env.SHALL_PROACTIVE_SCAN_MS = '45000';

  const fixture = restoreProfile(t, { enabled: 1, intervalMs: 60000 });
  const report = readReport(fixture.targetDir);
  const transform = report.hardening.transformations.find((entry) => entry.table === 'proactive_scan_settings');
  assert.equal(transform.present, true);
  assert.equal(transform.changedCount, 1);
  assert.deepEqual(transform.changedRows, ['default']);
  assert.match(transform.rule, /NO ROW IS INSERTED/i);
  assert.doesNotMatch(transform.rule, /DOCUMENTED RESIDUAL/);
  assert.doesNotMatch(report.hardening.schemaNotes.proactiveScanSettings, /NOT hardened|RESIDUAL/);
  assert.equal(report.hardening.totals.tablesInPolicy, 39, '39-table policy unchanged');
  assert.equal(ISOLATED_RESTORE_HARDENING_TABLES.length, 39);
  assert.equal(RESTORE_DRILL_HARDENING_TABLES.length, 39, 'restoreDrill hardening registry length unchanged');
  assert.deepEqual([...ISOLATED_RESTORE_HARDENING_TABLES].sort(), [...RESTORE_DRILL_HARDENING_TABLES].sort(),
    'restoreDrill and the hardening engine still classify the same tables');
  assert.ok(ISOLATED_RESTORE_HARDENING_TABLES.includes('proactive_scan_settings'));
  assert.ok(RESTORE_DRILL_HARDENING_TABLES.includes('proactive_scan_settings'));

  const pre = new DatabaseSync(fixture.dbPath, { readOnly: true });
  try {
    const restoredRows = pre.prepare('SELECT * FROM proactive_scan_settings').all().map((row) => ({ ...row }));
    assert.equal(restoredRows.length, 1, 'no row inserted or removed by hardening');
    assert.equal(restoredRows[0].id, 'default');
    assert.equal(restoredRows[0].enabled, 0, 'present restored enabled=1 is disabled');
    assert.equal(restoredRows[0].interval_ms, 60000, 'interval_ms is preserved');
    assert.equal(restoredRows[0].updated_at, RESTORE_ISO, 'updated_at is stamped at restore time');
  } finally { pre.close(); }

  let runtime = boot({ dbPath: fixture.dbPath, dataDir: fixture.targetDir });
  try {
    assert.equal(runtime.proactiveScheduler.status().enabled, false,
      'hardened restored row must boot disabled (saved interval 60000 also wins over env 45000)');
    assert.equal(runtime.proactiveScheduler.status().intervalMs, 60000);
    assert.equal(runtime.proactiveScheduler.timer, null);
    assert.equal(rows(runtime.db).length, 1);
    assert.equal(rows(runtime.db)[0].enabled, 0);
    assert.equal(scanRuns(runtime), 0);
    const statusRes = await runtime.app.request('/api/v1/intelligence/scan/status');
    assert.equal(statusRes.status, 200);
    const status = await json(statusRes);
    assert.equal(status.enabled, false);
    assert.equal(status.intervalMs, 60000);

    const res = await scheduleRequest(runtime, { body: { enabled: true } });
    assert.equal(res.status, 200);
    const body = await json(res);
    assert.equal(body.enabled, true);
    assert.equal(body.intervalMs, 60000, 'omitted interval keeps the saved interval');
    assert.notEqual(runtime.proactiveScheduler.timer, null);
    const enabledRows = rows(runtime.db);
    assert.equal(enabledRows.length, 1);
    assert.equal(enabledRows[0].enabled, 1);
    assert.equal(enabledRows[0].interval_ms, 60000);
  } finally {
    await close(runtime);
  }
});

test('AUDIT R02-W683-F1: un-restored saved enabled=1 still arms; enabled=0 off; rowless fresh stays off under env interval and option 0 refuses POST', {
  timeout: 300_000,
}, async (t) => {
  saveEnv(t);

  // Rowless fresh profile + positive env interval: disabled, no row inserted.
  process.env.SHALL_PROACTIVE_SCAN_MS = '45000';
  const fresh = makeProfile(t, { enabled: null });
  let runtime = boot({ dbPath: fresh.dbPath, dataDir: fresh.dataDir });
  try {
    assert.ok(runtime.proactiveScheduler);
    assert.equal(runtime.proactiveScheduler.status().enabled, false);
    assert.equal(runtime.proactiveScheduler.status().intervalMs, 45000);
    assert.equal(runtime.proactiveScheduler.timer, null);
    assert.equal(rows(runtime.db).length, 0);
    const status = await json(await runtime.app.request('/api/v1/intelligence/scan/status'));
    assert.equal(status.enabled, false);
    assert.equal(status.intervalMs, 45000);
  } finally {
    await close(runtime);
  }

  // Un-restored explicit persisted enabled=1 row: every interval source is
  // positive, but the saved interval (45000) must win over the env (300000).
  process.env.SHALL_PROACTIVE_SCAN_MS = '300000';
  const savedOn = makeProfile(t, { enabled: 1, intervalMs: 45000 });
  runtime = boot({ dbPath: savedOn.dbPath, dataDir: savedOn.dataDir });
  try {
    assert.ok(runtime.proactiveScheduler);
    assert.equal(runtime.proactiveScheduler.status().enabled, true,
      'an explicit present enabled=1 row is still the owner opt-in and arms at boot');
    assert.equal(runtime.proactiveScheduler.status().intervalMs, 45000);
    assert.notEqual(runtime.proactiveScheduler.timer, null);
    const status = await json(await runtime.app.request('/api/v1/intelligence/scan/status'));
    assert.equal(status.enabled, true);
    assert.equal(status.intervalMs, 45000);
  } finally {
    await close(runtime);
  }

  // The saved enabled=1 row also wins over an explicit proactiveScanIntervalMs=0
  // option (the option is the env fallback, not consent or an override).
  runtime = boot({ dbPath: savedOn.dbPath, dataDir: savedOn.dataDir, proactiveScanIntervalMs: 0 });
  try {
    assert.ok(runtime.proactiveScheduler);
    assert.equal(runtime.proactiveScheduler.status().enabled, true);
    assert.equal(runtime.proactiveScheduler.status().intervalMs, 45000);
    assert.notEqual(runtime.proactiveScheduler.timer, null);
  } finally {
    await close(runtime);
  }

  // Un-restored saved enabled=0: stays off; saved interval still wins over env.
  const savedOff = makeProfile(t, { enabled: 0, intervalMs: 45000 });
  runtime = boot({ dbPath: savedOff.dbPath, dataDir: savedOff.dataDir });
  try {
    assert.equal(runtime.proactiveScheduler.status().enabled, false);
    assert.equal(runtime.proactiveScheduler.status().intervalMs, 45000);
    assert.equal(runtime.proactiveScheduler.timer, null);
  } finally {
    await close(runtime);
  }

  // Rowless + option 0 constructs no scheduler object (existing behaviour): the
  // route refuses with 400 and inserts no row. Interval/option still never
  // enables the scanner on its own.
  process.env.SHALL_PROACTIVE_SCAN_MS = '45000';
  runtime = boot({ dbPath: fresh.dbPath, dataDir: fresh.dataDir, proactiveScanIntervalMs: 0 });
  try {
    assert.equal(runtime.proactiveScheduler, null);
    const statusRes = await runtime.app.request('/api/v1/intelligence/scan/status');
    assert.equal(statusRes.status, 200);
    assert.deepEqual(await json(statusRes), { enabled: false, running: false, intervalMs: 0, last: null, recent: [] });
    const res = await scheduleRequest(runtime, { body: { enabled: true, intervalMs: 60000 } });
    assert.equal(res.status, 400);
    assert.match((await json(res)).error, /proactive scheduler is disabled/i);
    assert.equal(rows(runtime.db).length, 0, 'a refused opt-in persists nothing');
  } finally {
    await close(runtime);
  }
});

test('AUDIT R02-W683-F1: schedule route keeps local trust fence, rejects self-asserted identity, honours API token, and refuses invalid interval without state change', {
  timeout: 300_000,
}, async (t) => {
  saveEnv(t);
  const fresh = makeProfile(t, { enabled: null });
  const runtime = boot({ dbPath: fresh.dbPath, dataDir: fresh.dataDir, proactiveScanIntervalMs: 300000 });
  const assertStillDisabled = () => {
    assert.equal(runtime.proactiveScheduler.status().enabled, false);
    assert.equal(runtime.proactiveScheduler.timer, null);
    assert.equal(rows(runtime.db).length, 0);
    assert.equal(scanRuns(runtime), 0);
  };
  try {
    // Non-loopback Host is refused before the handler runs.
    const hostRes = await scheduleRequest(runtime, {
      body: { enabled: true, intervalMs: 60000 },
      headers: { host: 'evil.example' },
    });
    assert.equal(hostRes.status, 403);
    assert.match((await json(hostRes)).error, /host not allowed/i);
    assertStillDisabled();

    // Unsafe browser Origin is refused.
    const originRes = await scheduleRequest(runtime, {
      body: { enabled: true, intervalMs: 60000 },
      headers: { origin: 'http://evil.example' },
    });
    assert.equal(originRes.status, 403);
    assert.match((await json(originRes)).error, /origin not allowed/i);
    assertStillDisabled();

    // Cross-site fetch metadata is refused for a mutating request.
    const crossSiteRes = await scheduleRequest(runtime, {
      body: { enabled: true, intervalMs: 60000 },
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(crossSiteRes.status, 403);
    assert.match((await json(crossSiteRes)).error, /cross-site request refused/i);
    assertStillDisabled();

    // Caller-supplied identity headers are rejected before any handler.
    const identityRes = await scheduleRequest(runtime, {
      body: { enabled: true, intervalMs: 60000 },
      headers: { 'x-shall-owner': 'owner', 'x-shall-role': 'owner' },
    });
    assert.equal(identityRes.status, 400);
    const identityBody = await json(identityRes);
    assert.equal(identityBody.code, 'principal/self-asserted-identity');
    assert.match(identityBody.error, /identity header is rejected/i);
    assertStillDisabled();

    // Invalid intervals are refused by the route without changing state.
    for (const intervalMs of [49, 50.5, 86400001, 'not-a-number']) {
      const invalidRes = await scheduleRequest(runtime, { body: { enabled: true, intervalMs } });
      assert.equal(invalidRes.status, 400, `intervalMs=${String(intervalMs)} is refused`);
      assert.match((await json(invalidRes)).error, /scan intervalMs must be an integer between 50 and 86400000/);
      assertStillDisabled();
    }

    // Optional static API-token fence: no/wrong bearer -> 401, correct -> 200.
    process.env.SHALL_API_TOKEN = API_TOKEN;
    const noToken = await scheduleRequest(runtime, { body: { enabled: true, intervalMs: 60000 } });
    assert.equal(noToken.status, 401);
    assertStillDisabled();
    const wrongToken = await scheduleRequest(runtime, {
      body: { enabled: true, intervalMs: 60000 },
      headers: { authorization: 'Bearer wrong-synthetic-token' },
    });
    assert.equal(wrongToken.status, 401);
    assertStillDisabled();
    const statusNoToken = await runtime.app.request('/api/v1/intelligence/scan/status');
    assert.equal(statusNoToken.status, 401);

    const goodToken = await scheduleRequest(runtime, {
      body: { enabled: true, intervalMs: 60000 },
      headers: { authorization: `Bearer ${API_TOKEN}` },
    });
    assert.equal(goodToken.status, 200);
    assert.equal((await json(goodToken)).enabled, true);
    assert.notEqual(runtime.proactiveScheduler.timer, null);
    assert.equal(rows(runtime.db)[0].enabled, 1);

    const disable = await scheduleRequest(runtime, {
      body: { enabled: false, intervalMs: 60000 },
      headers: { authorization: `Bearer ${API_TOKEN}` },
    });
    assert.equal(disable.status, 200);
    assert.equal(runtime.proactiveScheduler.timer, null);
    assert.equal(rows(runtime.db)[0].enabled, 0);
  } finally {
    await close(runtime);
  }
});

test('AUDIT R02-W683-F1: with auth configured the schedule mutation stays behind the session gate (unsigned 401, no state change)', {
  timeout: 300_000,
}, async (t) => {
  saveEnv(t);
  // Synthetic, non-network OAuth client settings: these only flip the app's
  // existing authConfigured gate on. No sign-in route is called and nothing is
  // sent over the network. No credential/real value is used.
  process.env.SHALL_GOOGLE_CLIENT_ID = 'synthetic-w692-audit.apps.googleusercontent.com';
  process.env.SHALL_GOOGLE_CLIENT_SECRET = 'synthetic-w692-audit-not-a-real-secret';
  process.env.SHALL_GOOGLE_REDIRECT_URI = 'http://127.0.0.1:9/auth/callback';

  const fresh = makeProfile(t, { enabled: null });
  const runtime = boot({ dbPath: fresh.dbPath, dataDir: fresh.dataDir, proactiveScanIntervalMs: 300000 });
  try {
    // Prove the auth gate really is on before relying on the 401s.
    const authStatusRes = await runtime.app.request('/api/v1/auth/status');
    assert.equal(authStatusRes.status, 200);
    const authStatus = await json(authStatusRes);
    assert.equal(authStatus.configured, true);

    const statusRes = await runtime.app.request('/api/v1/intelligence/scan/status');
    assert.equal(statusRes.status, 401, 'unauthenticated proactive status read is refused');
    const statusBody = await json(statusRes);
    assert.equal(statusBody.code, 'auth/not-signed-in');

    const res = await scheduleRequest(runtime, { body: { enabled: true, intervalMs: 60000 } });
    assert.equal(res.status, 401, 'unsigned owner schedule mutation is refused');
    const body = await json(res);
    assert.equal(body.code, 'auth/not-signed-in');
    assert.equal(runtime.proactiveScheduler.status().enabled, false);
    assert.equal(runtime.proactiveScheduler.timer, null);
    assert.equal(rows(runtime.db).length, 0);
    assert.equal(scanRuns(runtime), 0);

    // Self-asserted identity is still 400 before the session gate (no bypass).
    const identityRes = await scheduleRequest(runtime, {
      body: { enabled: true, intervalMs: 60000 },
      headers: { 'x-shall-owner': 'owner' },
    });
    assert.equal(identityRes.status, 400);
    assert.equal((await json(identityRes)).code, 'principal/self-asserted-identity');
    assert.equal(runtime.proactiveScheduler.timer, null);
    assert.equal(rows(runtime.db).length, 0);

    // The route is not on the auth public-path allow-list and its handler block
    // is unchanged from base: an authenticated non-owner hits the auth gate's
    // default owner-only deny rather than reaching this handler. Pin that code
    // shape so a later allow-list/route change is visible to reviewers.
    const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
    // APPJS-EXTRACTION-5: the auth-gate body lives in requestAuthGate.js.
    const gateSource = readFileSync(new URL('../src/requestAuthGate.js', import.meta.url), 'utf8');
    assert.doesNotMatch(appSource, /authPublic(?:Api)?Paths[\s\S]{0,4000}intelligence\/scan\/schedule/,
      'the schedule route is not added to the public auth path allow-list');
    assert.match(gateSource, /if \(authIsInstanceOwner\(ctx\)\) return null;\s*\n\s*return authGateDeny\(c, 403, 'authz\/route-not-wired', 'this route is restricted to the instance owner until per-principal authorization is wired'\);/,
      'auth gate still ends with the owner-only default deny');
  } finally {
    await close(runtime);
  }
});

test('AUDIT R02-W683-F1: docs match audited facts, app.js pin holds, restoreDrill unchanged, and W581-F4 remains OPEN', () => {
  const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.equal(appSource.split('\n').length - 1, 14962, 'app.js line count pin is unchanged');
  assert.match(appSource, /const proactiveScheduleInitiallyEnabled = Boolean\(savedProactiveSchedule\?\.enabled\);/);
  assert.doesNotMatch(appSource, /proactiveScheduleInitiallyEnabled = savedProactiveSchedule\s*\n?\s*\?/,
    'the old saved-row ? enabled : interval>0 fallback is gone');
  assert.doesNotMatch(appSource, /proactiveScheduleInitiallyEnabled = [^\n]*Number\(effectiveProactiveInterval\) > 0/,
    'the boot predicate has no interval>0 enable fallback left');

  const restoreSource = readFileSync(new URL('../src/isolatedRestoreService.js', import.meta.url), 'utf8');
  assert.match(restoreSource, /sql: 'UPDATE proactive_scan_settings SET enabled = 0, updated_at = \? WHERE enabled <> 0'/,
    'the proactive hardening SQL is still the UPDATE-only rule');
  assert.doesNotMatch(restoreSource, /ABSENT ROW IS A DOCUMENTED RESIDUAL/,
    'the old "documented residual" absence wording is gone from the restore source');
  const proactiveRuleCount = restoreSource.match(/UPDATE proactive_scan_settings SET enabled = 0, updated_at = \? WHERE enabled <> 0/g)?.length ?? 0;
  assert.equal(proactiveRuleCount, 1, 'the proactive UPDATE rule occurs once');
  assert.match(restoreSource, /invariant: 'SELECT COUNT\(\*\) AS c FROM proactive_scan_settings WHERE enabled <> 0'/,
    'the proactive invariant is unchanged');
  assert.doesNotMatch(restoreSource, /INSERT INTO proactive_scan_settings/i,
    'the hardening engine never inserts a proactive settings row');

  const restoreDrillSource = readFileSync(new URL('../../../packages/shall-product/src/restoreDrill.js', import.meta.url), 'utf8');
  // restoreDrill only owns the table registry; the boot predicate is runtime.
  assert.doesNotMatch(restoreDrillSource, /proactiveScheduleInitiallyEnabled|savedProactiveSchedule\?\.enabled/,
    'restoreDrill was not changed to implement the boot predicate');

  const docsRoot = new URL('../../../docs/implementation/', import.meta.url);
  const w683Doc = readFileSync(new URL('workstreams/v10-r02-w683-f1-proactive-restore-failsafe.md', docsRoot), 'utf8');
  assert.match(w683Doc, /W581-F4 is NOT closed/);
  assert.match(w683Doc, /Boolean\(savedProactiveSchedule\?\.enabled\)/);
  assert.match(w683Doc, /Deliberate behaviour change/);
  assert.match(w683Doc, /fresh\/existing profiles with no `proactive_scan_settings` row/);
  assert.match(w683Doc, /14962/);

  const remainingDoc = readFileSync(new URL('workstreams/v10-r02-w581-f4-remaining.md', docsRoot), 'utf8');
  assert.match(remainingDoc, /W581-F4 is still NOT closed/);
  assert.match(remainingDoc, /NO ROW IS INSERTED|No row is inserted|no row is inserted/i);

  const priorAuditDoc = readFileSync(new URL('workstreams/v10-r02-w581-f4-remain-independent-audit.md', docsRoot), 'utf8');
  assert.match(priorAuditDoc, /W581-F4 is still NOT closed/);

  const ledger = readFileSync(new URL('HIGH_FINDINGS_REMEDIATION_LEDGER.md', docsRoot), 'utf8');
  assert.match(ledger, /^\| `W581-F4` \| Low \| \*\*OPEN\*\* \|/m,
    'the high-findings ledger keeps W581-F4 OPEN (not closed by this follow-up)');
});
