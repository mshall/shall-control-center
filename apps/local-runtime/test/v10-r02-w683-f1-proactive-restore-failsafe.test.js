// V10 R02 / W683-F1 follow-up — proactive scanner restored-boot failsafe.
//
// Targeted, keychain-free, synthetic temp fixtures only. The real createApp
// boot path is used so the scheduler boot predicate is exercised, not copied.
//
// Closed invariant: the proactive scanner may auto-arm at boot only from an
// explicit, present proactive_scan_settings row with enabled=1. An absent row
// (a restored target may have none because migration 0044 never seeds it) is
// disabled; the 300000ms default interval is NOT an enable signal. The owner
// can still explicitly enable via POST /api/v1/intelligence/scan/schedule,
// which persists enabled=1 and starts the existing scheduler.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import {
  createFullDatabaseBackup,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
} from '../src/isolatedRestoreService.js';
import { createApp } from '../src/app.js';

const PASSPHRASE = 'synthetic-only-w691-proactive-restore-passphrase';
const T0 = '2026-12-24T10:00:00.000Z';
const BACKUP_ISO = '2026-12-24T11:00:00.000Z';
const RESTORE_ISO = '2026-12-24T12:00:00.000Z';
const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 0, device: 0, publication: 0 }),
  revoked: Object.freeze([]),
  published: Object.freeze([]),
});

function makeProfile(t, { enabled = null, intervalMs = 60000 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w691-f1-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, 'profile');
  mkdirSync(dataDir, { mode: 0o700 });
  writeFileSync(join(dataDir, 'brand.json'), '{"name":"Synthetic W691 Brand"}', { mode: 0o600 });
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

function restoreProfile(t, { enabled = null } = {}) {
  const source = makeProfile(t, { enabled });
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

function boot({ dbPath, dataDir, proactiveScanIntervalMs = 300000 }) {
  return createApp({
    dbPath, dataDir,
    autoStartScheduler: true,
    proactiveScanIntervalMs,
    scheduleTickMs: 0,
    v7WatchdogTickMs: 0,
    v7QualificationTick: false,
  });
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

test('W683-F1 restored target with NO proactive_scan_settings row boots fail-closed and an explicit owner enable works', {
  timeout: 300_000,
}, async (t) => {
  const fixture = restoreProfile(t, { enabled: null });
  const report = readReport(fixture.targetDir);
  const transform = report.hardening.transformations.find((entry) => entry.table === 'proactive_scan_settings');
  assert.equal(transform.present, true);
  assert.equal(transform.changedCount, 0);
  assert.deepEqual(transform.changedRows, []);
  assert.match(report.hardening.schemaNotes.proactiveScanSettings, /absent/i);
  assert.match(report.hardening.schemaNotes.proactiveScanSettings, /disabled/i);
  assert.match(transform.rule, /ABSENT/);
  assert.doesNotMatch(report.hardening.schemaNotes.proactiveScanSettings, /NOT hardened/i);

  const beforeDb = new DatabaseSync(fixture.dbPath, { readOnly: true });
  try {
    assert.equal(beforeDb.prepare('SELECT COUNT(*) AS c FROM proactive_scan_settings').get().c, 0,
      'restore still inserts no row and keeps the row-count invariant');
  } finally {
    beforeDb.close();
  }

  let runtime = null;
  try {
    runtime = boot({ dbPath: fixture.dbPath, dataDir: fixture.targetDir, proactiveScanIntervalMs: 300000 });
    assert.ok(runtime.proactiveScheduler, 'scheduler object exists so the owner can opt in later');
    assert.equal(runtime.proactiveScheduler.status().enabled, false,
      'restored absent row must not auto-arm the proactive scanner');
    assert.equal(runtime.proactiveScheduler.status().intervalMs, 300000);
    assert.equal(runtime.proactiveScheduler.timer, null, 'no proactive scanner timer is armed at boot');

    const statusRes = await runtime.app.request('/api/v1/intelligence/scan/status');
    assert.equal(statusRes.status, 200);
    const status = await json(statusRes);
    assert.equal(status.enabled, false);
    assert.equal(status.intervalMs, 300000);

    // The existing owner path is the explicit opt-in: POST persists enabled=1
    // and starts the already-constructed scheduler.
    const res = await runtime.app.request('/api/v1/intelligence/scan/schedule', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true, intervalMs: 60000 }),
    });
    assert.equal(res.status, 200);
    const body = await json(res);
    assert.equal(body.enabled, true);
    assert.equal(body.intervalMs, 60000);
    assert.equal(runtime.proactiveScheduler.status().enabled, true, 'explicit owner enable starts the scheduler');
    const row = runtime.db.prepare("SELECT * FROM proactive_scan_settings WHERE id = 'default'").get();
    assert.equal(row.enabled, 1);
    assert.equal(row.interval_ms, 60000);
  } finally {
    await close(runtime);
  }
});

test('W683-F1 fresh/rowless profile is fail-closed even with the 300000ms interval default, while a persisted enabled=1 row still arms at boot', {
  timeout: 300_000,
}, async (t) => {
  // A fresh migrated profile has no row (migration 0044 never seeds one). The
  // default interval must not be treated as consent anymore.
  const fresh = makeProfile(t, { enabled: null });
  let runtime = null;
  try {
    runtime = boot({ dbPath: fresh.dbPath, dataDir: fresh.dataDir, proactiveScanIntervalMs: 300000 });
    assert.equal(runtime.proactiveScheduler.status().enabled, false,
      'fresh profile with no explicit row starts disabled under the fail-closed default');
    assert.equal(runtime.proactiveScheduler.status().intervalMs, 300000,
      'the env interval still defines the scheduler interval for a later explicit enable');
    assert.equal(runtime.proactiveScheduler.timer, null);
  } finally {
    await close(runtime);
  }

  // An explicit persisted owner opt-in still wins at boot (even when the env
  // default is 0: saved settings are read before the env fallback).
  const explicit = makeProfile(t, { enabled: 1, intervalMs: 45000 });
  runtime = null;
  try {
    runtime = boot({ dbPath: explicit.dbPath, dataDir: explicit.dataDir, proactiveScanIntervalMs: 0 });
    assert.ok(runtime.proactiveScheduler, 'present enabled=1 row creates the scheduler from its interval');
    assert.equal(runtime.proactiveScheduler.status().enabled, true,
      'explicit present enabled=1 row still auto-arms the scheduler');
    assert.equal(runtime.proactiveScheduler.status().intervalMs, 45000);
    assert.notEqual(runtime.proactiveScheduler.timer, null);
  } finally {
    await close(runtime);
  }
});

test('W683-F1 restored present enabled=1 row is hardened to enabled=0 and boots disabled; absent-row hardening stays UPDATE-only', {
  timeout: 300_000,
}, async (t) => {
  const fixture = restoreProfile(t, { enabled: 1 });
  const report = readReport(fixture.targetDir);
  const transform = report.hardening.transformations.find((entry) => entry.table === 'proactive_scan_settings');
  assert.equal(transform.present, true);
  assert.equal(transform.changedCount, 1);
  assert.deepEqual(transform.changedRows, ['default']);
  assert.equal(report.hardening.totals.tablesInPolicy, 26, 'hardening policy is unchanged');

  const targetDb = new DatabaseSync(fixture.dbPath, { readOnly: true });
  try {
    const rows = targetDb.prepare('SELECT * FROM proactive_scan_settings').all();
    assert.equal(rows.length, 1, 'no row is inserted or removed by the restore hardening');
    assert.equal(rows[0].enabled, 0);
    assert.equal(rows[0].interval_ms, 60000);
  } finally {
    targetDb.close();
  }

  let runtime = null;
  try {
    runtime = boot({ dbPath: fixture.dbPath, dataDir: fixture.targetDir, proactiveScanIntervalMs: 300000 });
    assert.equal(runtime.proactiveScheduler.status().enabled, false,
      'restored present-row setting is disabled and does not auto-arm');
    assert.equal(runtime.proactiveScheduler.timer, null);
  } finally {
    await close(runtime);
  }
});
