// V6.4 O03 — HTTP wiring + safe executor for the pure repair planner.
//
// Every profile fixture lives under a fresh mkdtemp() directory: roots and
// diagnostics are injected into createApp, so no test reads or writes the live
// owner profile. Synthetic pid liveness is injected; real files are only read,
// copied, renamed or unlinked inside those temp roots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, ftruncateSync, lstatSync, mkdirSync, mkdtempSync, openSync, closeSync, readFileSync, readdirSync,
  realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createApp } from '../src/app.js';
import { REPAIR_API_LIMITS } from '../src/repairExecutor.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW_MS = Date.now();
const NOW_ISO = new Date(NOW_MS).toISOString();
const DEAD_PID = 4242;
const DEAD_LOCK_PID = 4243;

function sha256(bufferOrString) {
  return createHash('sha256').update(bufferOrString).digest('hex');
}

function fileDigest(path) {
  return sha256(readFileSync(path));
}

function makeProfile(t, { createRoots = true } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'shall-repair-api-')));
  const roots = {
    dataDir: join(base, 'data'),
    backupDir: join(base, 'backups'),
    runDir: join(base, 'run'),
    logDir: join(base, 'logs'),
    cacheDir: join(base, 'cache'),
    tempDir: join(base, 'tmp'),
  };
  if (createRoots) for (const dir of Object.values(roots)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return { base, roots };
}

function pidMetadata(pid, overrides = {}) {
  return {
    schema: 1, pid, state: 'running', host: '127.0.0.1',
    repoRoot: '/opt/shall-fixture', entry: '/opt/shall-fixture/apps/local-runtime/src/server.js',
    requestedPort: 3985, port: 3985, url: 'http://127.0.0.1:3985/', cockpitAutostart: false,
    startedAt: '2026-12-21T00:00:00.000Z', ...overrides,
  };
}

function writeOversizedLog(path, bytes = 5 * 1024 * 1024 + 2048) {
  // A sparse file keeps the fixture fast; the planner/executor only stat and
  // rename it (log rotation never reads log contents for oversized logs).
  const fd = openSync(path, 'wx', 0o600);
  try {
    ftruncateSync(fd, bytes);
    writeSync(fd, 'log-body', 0);
  } finally { closeSync(fd); }
}

function writeHappyFixtures(profile, { withLog = true, withPid = true, withLock = true } = {}) {
  const { roots } = profile;
  if (withPid) writeFileSync(join(roots.runDir, 'local-runtime.json'), `${JSON.stringify(pidMetadata(DEAD_PID), null, 2)}\n`);
  if (withLock) writeFileSync(join(roots.runDir, 'local-runtime.lock'), JSON.stringify({ pid: DEAD_LOCK_PID, createdAt: NOW_ISO }));
  if (withLog) writeOversizedLog(join(roots.logDir, 'local-runtime.log'));
  const old = new Date(NOW_MS - 30 * DAY);
  writeFileSync(join(roots.cacheDir, 'old-cache.bin'), 'old cache bytes');
  utimesSync(join(roots.cacheDir, 'old-cache.bin'), old, old);
  writeFileSync(join(roots.cacheDir, 'fresh-cache.bin'), 'fresh cache bytes');
  writeFileSync(join(roots.tempDir, 'old-scratch.tmp'), 'old temp bytes');
  const oldTemp = new Date(NOW_MS - 2 * DAY);
  utimesSync(join(roots.tempDir, 'old-scratch.tmp'), oldTemp, oldTemp);
  writeFileSync(join(roots.tempDir, 'fresh-scratch.tmp'), 'fresh temp bytes');
  // Owner data / owner backups / credentials must never be copied, rotated,
  // deleted or otherwise changed by a repair.
  writeFileSync(join(roots.dataDir, 'owner-notes.txt'), 'owner data — must not change');
  writeFileSync(join(roots.dataDir, 'owner-credentials.json'), '{"token":"owner-secret-marker-W89-DO-NOT-LEAK"}');
  writeFileSync(join(roots.backupDir, 'owner-backup.bak'), 'pre-existing owner backup');
}

function makeRuntime(profile, { diagnostics = { checks: [] }, alive = new Set(), extra = {} } = {}) {
  return createApp({
    dbPath: ':memory:', autoStartScheduler: false,
    pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    repairRoots: profile.roots,
    repairNow: () => new Date(NOW_MS),
    repairDiagnostics: async () => diagnostics,
    repairIsPidAlive: (pid) => alive.has(pid),
    ...extra,
  });
}

async function call(runtime, method, path, { body, cookie, headers } = {}) {
  const h = { ...(headers ?? {}) };
  if (cookie) h.cookie = cookie;
  let payload;
  if (body !== undefined) {
    h['content-type'] = 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await runtime.app.request(`http://localhost${path}`, { method, headers: h, body: payload });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, text, headers: res.headers };
}

async function preview(runtime, body = {}) {
  return call(runtime, 'POST', '/api/v1/repairs/preview', { body });
}

function actionKinds(plan) {
  return plan.actions.map((action) => action.kind).sort();
}

function assertNoAbsoluteRoots(value, base) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  assert.equal(text.includes(base), false, 'response must not include an absolute profile path');
  assert.equal(text.includes('/private/tmp/'), false, 'response must not include a temp absolute path');
}

// ---------------------------------------------------------------------------
// 1. Preview: collects real observations, maps diagnostics, changes nothing.
// ---------------------------------------------------------------------------

test('V6.4 repair API: preview collects profile observations, maps diagnostics and proposes only planner-ready candidates', async () => {
  const profile = makeProfile(test);
  writeHappyFixtures(profile);
  const { roots } = profile;
  const before = {
    log: fileDigest(join(roots.logDir, 'local-runtime.log')),
    pid: fileDigest(join(roots.runDir, 'local-runtime.json')),
    lock: fileDigest(join(roots.runDir, 'local-runtime.lock')),
  };
  const diagnostics = {
    checks: [
      { id: 'runtime_ownership', status: 'fail', details: { codes: ['stale-pid', 'stale-lock'] } },
      { id: 'port', status: 'fail', details: { codes: ['port-conflict'], port: 4555, availability: 'in_use', conflict: true } },
      { id: 'database', status: 'pass', details: { codes: [], migrations: 65, ready: true, integrityOk: true } },
      { id: 'bundle', status: 'untested', details: { codes: ['bundle-unobserved'] } },
    ],
  };
  const runtime = makeRuntime(profile, { diagnostics });
  try {
    const res = await preview(runtime, {});
    assert.equal(res.status, 200, res.text);
    const { plan } = res.data;
    assert.equal(plan.status, 'preview');
    assert.equal(plan.canApply, false);
    assert.match(plan.fingerprint, /^[0-9a-f]{64}$/);
    assert.equal(res.data.fingerprint, plan.fingerprint);

    // Mapped diagnostics (including known stale pid/lock) + filesystem-derived
    // maintenance issues. Unknown "untested" diagnostic codes are ignored, not
    // treated as faults.
    const issueCodes = plan.issues.map((issue) => issue.code);
    for (const code of ['stale-pid', 'stale-lock', 'log-oversized', 'cache-expired', 'temp-expired', 'port-conflict']) {
      assert.ok(issueCodes.includes(code), `missing issue ${code}: ${JSON.stringify(issueCodes)}`);
    }
    assert.ok(actionKinds(plan).includes('manual-guidance'), 'port-conflict must stay manual guidance');
    for (const kind of ['remove-stale-pid', 'remove-stale-lock', 'rotate-log', 'prune-cache', 'prune-temp']) {
      assert.ok(actionKinds(plan).includes(kind), `missing action ${kind}`);
    }
    assert.equal(plan.counts.needsConfirmation, 5);
    assert.equal(plan.counts.manual, 1);

    // Only allow-listed targets; no dataDir/backupDir mutation target; fresh
    // cache/temp entries are not candidates.
    const targets = plan.actions.filter((action) => action.target).map((action) => `${action.target.root}:${action.target.relativePath}`).sort();
    assert.deepEqual(targets, [
      'cacheDir:old-cache.bin', 'logDir:local-runtime.log', 'runDir:local-runtime.json',
      'runDir:local-runtime.lock', 'tempDir:old-scratch.tmp',
    ]);
    const rotate = plan.actions.find((action) => action.kind === 'rotate-log');
    assert.equal(rotate.requires.backup, false);
    const prune = plan.actions.find((action) => action.kind === 'prune-cache');
    assert.equal(prune.requires.backup, true);
    assert.match(prune.backup.relativePath, /^repairs\/[0-9a-f]{12}\/old-cache\.bin\.bak$/);

    assert.equal(res.data.diagnostics.available, true);
    assert.deepEqual(res.data.diagnostics.mappedIssues, ['port-conflict', 'stale-lock', 'stale-pid']);
    assert.deepEqual(res.data.profile.database, { migrations: 65, ready: true, integrityOk: true });
    assert.deepEqual(res.data.profile.port, { port: 4555, availability: 'in_use', conflict: true });
    assert.equal(res.data.profile.port.host, undefined, 'port host stays private');

    // Redaction: no absolute paths and no owner-file secret content in the API.
    assertNoAbsoluteRoots(res.text, profile.base);
    assert.equal(res.text.includes('owner-secret-marker-W89-DO-NOT-LEAK'), false);

    // Preview is read-only: fixture files unchanged and no audit database made.
    assert.equal(fileDigest(join(roots.logDir, 'local-runtime.log')), before.log);
    assert.equal(fileDigest(join(roots.runDir, 'local-runtime.json')), before.pid);
    assert.equal(fileDigest(join(roots.runDir, 'local-runtime.lock')), before.lock);
    assert.equal(existsSync(join(roots.dataDir, 'repair-audit.sqlite')), false);
    assert.equal(existsSync(join(roots.dataDir, 'old-cache.bin')), false);
    assert.equal(existsSync(join(roots.cacheDir, 'old-cache.bin')), true);
    assert.equal(existsSync(join(roots.tempDir, 'old-scratch.tmp')), true);
    const audit = await call(runtime, 'GET', '/api/v1/repairs/audit');
    assert.equal(audit.status, 200);
    assert.deepEqual(audit.data.records, []);
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 2. preview → apply: backups verified; files mutated; owner DB/data untouched.
// ---------------------------------------------------------------------------

test('V6.4 repair API: preview → apply removes stale pid/lock, rotates the log, prunes old cache/temp with verified backups; owner DB/data untouched', async () => {
  const profile = makeProfile(test);
  writeHappyFixtures(profile);
  const { roots } = profile;
  const dbPath = join(roots.dataDir, 'shall-control-center.db');
  const runtime = createApp({
    dbPath, dataDir: roots.dataDir, backupDir: roots.backupDir,
    autoStartScheduler: false, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    repairRoots: roots, repairNow: () => new Date(NOW_MS),
    repairDiagnostics: async () => ({ checks: [] }),
    repairIsPidAlive: () => false,
  });
  try {
    const cacheBytes = readFileSync(join(roots.cacheDir, 'old-cache.bin'));
    const tempBytes = readFileSync(join(roots.tempDir, 'old-scratch.tmp'));
    const pidBytes = readFileSync(join(roots.runDir, 'local-runtime.json'));
    const lockBytes = readFileSync(join(roots.runDir, 'local-runtime.lock'));
    const logSize = statSync(join(roots.logDir, 'local-runtime.log')).size;
    const ownerFiles = {
      notes: fileDigest(join(roots.dataDir, 'owner-notes.txt')),
      credentials: fileDigest(join(roots.dataDir, 'owner-credentials.json')),
      backup: fileDigest(join(roots.backupDir, 'owner-backup.bak')),
    };
    const dbDigest = fileDigest(dbPath);
    const migrationCount = runtime.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c;

    const previewed = await preview(runtime);
    assert.equal(previewed.status, 200, previewed.text);
    assert.equal(previewed.data.plan.status, 'preview');
    assert.equal(previewed.data.plan.actions.filter((action) => action.state === 'needs-confirmation').length, 5);
    const fingerprint = previewed.data.fingerprint;
    assert.equal(fileDigest(dbPath), dbDigest, 'preview must not write the owner database');
    assert.equal(existsSync(join(roots.dataDir, 'repair-audit.sqlite')), false);

    const applied = await call(runtime, 'POST', '/api/v1/repairs/apply', {
      body: { planFingerprint: fingerprint, confirm: true, confirmedBy: 'W89 Test Owner' },
    });
    assert.equal(applied.status, 200, applied.text);
    assert.equal(applied.data.ok, true);
    assert.equal(applied.data.outcome, 'applied');
    assert.equal(applied.data.verified, true);
    assert.equal(applied.data.planFingerprint, fingerprint);
    assert.equal(applied.data.actions.length, 5);
    for (const action of applied.data.actions) {
      assert.equal(action.state, 'applied', JSON.stringify(action));
      assert.ok(action.verification.length > 0);
      assert.ok(action.verification.every((item) => item.passed === true), JSON.stringify(action.verification));
    }

    // File outcomes.
    assert.equal(existsSync(join(roots.runDir, 'local-runtime.json')), false);
    assert.equal(existsSync(join(roots.runDir, 'local-runtime.lock')), false);
    assert.equal(existsSync(join(roots.logDir, 'local-runtime.log')), false);
    const archive = join(roots.logDir, 'local-runtime.log.1');
    assert.equal(existsSync(archive), true);
    assert.equal(statSync(archive).size, logSize);
    assert.equal(existsSync(join(roots.cacheDir, 'old-cache.bin')), false);
    assert.equal(existsSync(join(roots.cacheDir, 'fresh-cache.bin')), true);
    assert.equal(existsSync(join(roots.tempDir, 'old-scratch.tmp')), false);
    assert.equal(existsSync(join(roots.tempDir, 'fresh-scratch.tmp')), true);

    // Every destructive action has a verified backup copy with the exact bytes.
    const attestation = applied.data.backupAttestation;
    assert.ok(attestation && attestation.verified === true);
    assert.equal(attestation.planFingerprint, fingerprint);
    assert.equal(attestation.copies.length, 4);
    const expectedBackupContent = {
      'remove-stale-pid': pidBytes,
      'remove-stale-lock': lockBytes,
      'prune-cache': cacheBytes,
      'prune-temp': tempBytes,
    };
    for (const copy of attestation.copies) {
      assert.equal(copy.verified, true);
      assert.equal(copy.backup.root, 'backupDir');
      assert.match(copy.backup.relativePath, /^repairs\/[0-9a-f]{12}\/.+\.bak$/);
      const backupPath = join(roots.backupDir, copy.backup.relativePath);
      assert.equal(existsSync(backupPath), true);
      const bytes = readFileSync(backupPath);
      assert.deepEqual(bytes, expectedBackupContent[copy.kind]);
      assert.equal(copy.sha256, sha256(bytes));
    }

    // Owner data, owner backups and the owner SQLite database are untouched:
    // audit/ledger live in a dedicated repair-audit.sqlite file.
    assert.equal(fileDigest(join(roots.dataDir, 'owner-notes.txt')), ownerFiles.notes);
    assert.equal(fileDigest(join(roots.dataDir, 'owner-credentials.json')), ownerFiles.credentials);
    assert.equal(fileDigest(join(roots.backupDir, 'owner-backup.bak')), ownerFiles.backup);
    assert.equal(fileDigest(dbPath), dbDigest, 'apply must not modify the owner database');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, migrationCount);
    assert.equal(existsSync(join(roots.dataDir, 'repair-audit.sqlite')), true);
    assert.ok(applied.data.audit.id > 0);
    assert.equal(applied.data.audit.status, 'applied');
    assert.equal(applied.data.audit.code, null);
    assert.equal(applied.data.audit.counts.applied, 5);
    assertNoAbsoluteRoots(applied.text, profile.base);

    // Audit query is newest-first, filterable and bounded.
    const audit = await call(runtime, 'GET', `/api/v1/repairs/audit?limit=5&planFingerprint=${fingerprint}`);
    assert.equal(audit.status, 200, audit.text);
    assert.equal(audit.data.count, 1);
    assert.equal(audit.data.total, 1);
    assert.equal(audit.data.records[0].id, applied.data.audit.id);
    assert.equal(audit.data.records[0].status, 'applied');
    assert.equal(audit.data.records[0].counts.applied, 5);
    assertNoAbsoluteRoots(audit.text, profile.base);

    // A second preview sees the repaired state naturally as a no-op.
    const after = await preview(runtime);
    assert.equal(after.status, 200, after.text);
    assert.equal(after.data.plan.status, 'no-op');
    assert.equal(after.data.plan.actions.length, 0);
    assert.notEqual(after.data.fingerprint, fingerprint);

    // Replaying the old fingerprint is refused as stale; nothing changes again.
    const replay = await call(runtime, 'POST', '/api/v1/repairs/apply', {
      body: { planFingerprint: fingerprint, confirm: true, confirmedBy: 'W89 Test Owner' },
    });
    assert.equal(replay.status, 409, replay.text);
    assert.equal(replay.data.code, 'repair/plan-stale');
    assert.equal(existsSync(archive), true);
    assert.equal(existsSync(join(roots.dataDir, 'repair-audit.sqlite')), true);
    const audit2 = await call(runtime, 'GET', '/api/v1/repairs/audit?limit=1');
    assert.equal(audit2.status, 200);
    assert.equal(audit2.data.count, 1);
    assert.equal(audit2.data.total, 2);
    assert.equal(audit2.data.records[0].status, 'refused');
    assert.equal(audit2.data.records[0].code, 'repair/plan-stale');
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 3. TOCTOU: preview → apply refuses when observations changed.
// ---------------------------------------------------------------------------

test('V6.4 repair API: apply refuses a stale plan when pid liveness or a log file changes after preview', async () => {
  // (a) PID becomes alive after preview: the whole plan is refused before any mutation.
  {
    const profile = makeProfile(test);
    writeHappyFixtures(profile);
    const alive = new Set();
    const runtime = makeRuntime(profile, { alive });
    try {
      const first = await preview(runtime);
      assert.equal(first.status, 200, first.text);
      assert.equal(first.data.plan.status, 'preview');
      const originalLog = fileDigest(join(profile.roots.logDir, 'local-runtime.log'));

      alive.add(DEAD_PID); // the recorded PID is now live at apply time
      const stale = await call(runtime, 'POST', '/api/v1/repairs/apply', {
        body: { planFingerprint: first.data.fingerprint, confirm: true, confirmedBy: 'owner' },
      });
      assert.equal(stale.status, 409, stale.text);
      assert.equal(stale.data.code, 'repair/plan-stale');
      assert.equal(stale.data.ok, false);
      // The live PID is no longer a repair target: stale-pid disappears from
      // the freshly observed plan (and the fingerprint changes).
      assert.equal(stale.data.plan.status, 'preview');
      assert.equal(stale.data.plan.actions.some((action) => action.kind === 'remove-stale-pid'), false);
      assert.notEqual(stale.data.plan.fingerprint, first.data.fingerprint);
      // No mutation and no backup copy was created.
      assert.equal(existsSync(join(profile.roots.runDir, 'local-runtime.json')), true);
      assert.equal(existsSync(join(profile.roots.runDir, 'local-runtime.lock')), true);
      assert.equal(existsSync(join(profile.roots.logDir, 'local-runtime.log')), true);
      assert.equal(existsSync(join(profile.roots.logDir, 'local-runtime.log.1')), false);
      assert.equal(existsSync(join(profile.roots.cacheDir, 'old-cache.bin')), true);
      assert.equal(fileDigest(join(profile.roots.logDir, 'local-runtime.log')), originalLog);
      assert.equal(existsSync(join(profile.roots.backupDir, 'repairs')), false);
      assert.equal(stale.data.audit.status, 'refused');
      assert.equal(stale.data.audit.code, 'repair/plan-stale');
    } finally { runtime.db.close(); }
  }
  // (b) The oversized log is swapped for a symlink to an outside file: refused
  // before any mutation, the symlink and its target are untouched.
  {
    const profile = makeProfile(test);
    writeHappyFixtures(profile);
    const outside = join(profile.base, 'outside-log-target.txt');
    writeFileSync(outside, 'outside file — must not be rotated or read');
    const outsideDigest = fileDigest(outside);
    const runtime = makeRuntime(profile);
    try {
      const first = await preview(runtime);
      assert.equal(first.status, 200, first.text);
      const logPath = join(profile.roots.logDir, 'local-runtime.log');
      rmSync(logPath);
      symlinkSync(outside, logPath);
      const stale = await call(runtime, 'POST', '/api/v1/repairs/apply', {
        body: { planFingerprint: first.data.fingerprint, confirm: true, confirmedBy: 'owner' },
      });
      assert.equal(stale.status, 409, stale.text);
      assert.equal(stale.data.code, 'repair/plan-stale');
      // A symlink is never an oversized-log candidate; the fresh plan no
      // longer has a rotate-log action and its fingerprint changed.
      assert.equal(stale.data.plan.status, 'preview');
      assert.equal(stale.data.plan.actions.some((action) => action.kind === 'rotate-log'), false);
      assert.notEqual(stale.data.plan.fingerprint, first.data.fingerprint);
      assert.equal(lstatSync(logPath).isSymbolicLink(), true);
      assert.equal(existsSync(join(profile.roots.logDir, 'local-runtime.log.1')), false);
      assert.equal(fileDigest(outside), outsideDigest);
      // No other action (pid/lock/cache/temp) was applied either.
      assert.equal(existsSync(join(profile.roots.runDir, 'local-runtime.json')), true);
      assert.equal(existsSync(join(profile.roots.cacheDir, 'old-cache.bin')), true);
      assert.equal(existsSync(join(profile.roots.backupDir, 'repairs')), false);
    } finally { runtime.db.close(); }
  }
});

// ---------------------------------------------------------------------------
// 4. Fail-closed refusals: unknown fault, unexpected file, symlink, owner data.
// ---------------------------------------------------------------------------

test('V6.4 repair API: unknown diagnostic faults, unexpected log files, symlinks and protected owner data are refused and untouched', async () => {
  // (a) Unknown diagnostic failure → planner receives an un-echoable unknown
  // fault and refuses; the raw code marker never appears in the response.
  {
    const profile = makeProfile(test);
    writeHappyFixtures(profile);
    const marker = 'unknown-fault-marker-W89-7f3b';
    const runtime = makeRuntime(profile, {
      diagnostics: { checks: [{ id: 'mystery', status: 'fail', details: { codes: [marker] } }] },
    });
    try {
      const res = await preview(runtime);
      assert.equal(res.status, 200, res.text);
      assert.equal(res.data.plan.status, 'refused');
      assert.ok(res.data.plan.counts.unknownIssues >= 1);
      assert.ok(res.data.plan.refusalReasons.includes('unknown-fault'));
      assert.equal(res.text.includes(marker), false);
      assert.equal(res.data.diagnostics.unmappedFailure, true);
      const applied = await call(runtime, 'POST', '/api/v1/repairs/apply', {
        body: { planFingerprint: res.data.fingerprint, confirm: true },
      });
      assert.equal(applied.status, 409, applied.text);
      assert.equal(applied.data.ok, false);
      assert.equal(existsSync(join(profile.roots.cacheDir, 'old-cache.bin')), true);
      assert.equal(existsSync(join(profile.roots.runDir, 'local-runtime.json')), true);
    } finally { runtime.db.close(); }
  }
  // (b) Unexpected non-log file in the log root → refused, nothing rotated.
  {
    const profile = makeProfile(test);
    writeHappyFixtures(profile);
    writeFileSync(join(profile.roots.logDir, 'unexpected.bin'), 'not a log');
    const runtime = makeRuntime(profile);
    try {
      const res = await preview(runtime);
      assert.equal(res.status, 200, res.text);
      assert.equal(res.data.plan.status, 'refused');
      assert.ok(res.data.plan.refusalReasons.includes('not-allowlisted-log'));
      assert.equal(existsSync(join(profile.roots.logDir, 'local-runtime.log')), true);
      assert.equal(existsSync(join(profile.roots.logDir, 'local-runtime.log.1')), false);
    } finally { runtime.db.close(); }
  }
  // (c) Protected owner database/credential file in the cache root → refused
  // and byte-identical after a rejected apply.
  {
    const profile = makeProfile(test);
    writeHappyFixtures(profile);
    const ownerDb = join(profile.roots.cacheDir, 'owner.db');
    writeFileSync(ownerDb, 'SQLite owner database bytes — protected');
    const old = new Date(NOW_MS - 30 * DAY);
    utimesSync(ownerDb, old, old);
    const ownerDigest = fileDigest(ownerDb);
    const runtime = makeRuntime(profile);
    try {
      const res = await preview(runtime);
      assert.equal(res.status, 200, res.text);
      assert.equal(res.data.plan.status, 'refused');
      assert.ok(res.data.plan.refusalReasons.includes('protected-target'));
      const applied = await call(runtime, 'POST', '/api/v1/repairs/apply', {
        body: { planFingerprint: res.data.fingerprint, confirm: true },
      });
      assert.equal(applied.status, 409, applied.text);
      assert.equal(existsSync(ownerDb), true);
      assert.equal(fileDigest(ownerDb), ownerDigest);
      assert.equal(existsSync(join(profile.roots.cacheDir, 'old-cache.bin')), true);
    } finally { runtime.db.close(); }
  }
  // (d) Symlink inside the cache root pointing outside the approved root →
  // refused as symlink-escape; the outside target is untouched.
  {
    const profile = makeProfile(test);
    writeHappyFixtures(profile);
    const outside = join(profile.base, 'outside-cache-target.bin');
    writeFileSync(outside, 'outside cache target');
    const outsideDigest = fileDigest(outside);
    const old = new Date(NOW_MS - 30 * DAY);
    utimesSync(outside, old, old);
    symlinkSync(outside, join(profile.roots.cacheDir, 'escape-link.bin'));
    const runtime = makeRuntime(profile);
    try {
      const res = await preview(runtime);
      assert.equal(res.status, 200, res.text);
      assert.equal(res.data.plan.status, 'refused');
      assert.ok(res.data.plan.refusalReasons.includes('symlink-escape'));
      assert.equal(existsSync(join(profile.roots.cacheDir, 'old-cache.bin')), true);
      assert.equal(lstatSync(join(profile.roots.cacheDir, 'escape-link.bin')).isSymbolicLink(), true);
      assert.equal(fileDigest(outside), outsideDigest);
    } finally { runtime.db.close(); }
  }
  // (e) A symlink inside the log root is refused when another log makes the
  // log inventory a repair target; the regular oversized log is not rotated.
  {
    const profile = makeProfile(test);
    writeHappyFixtures(profile, { withLog: false, withPid: false, withLock: false });
    writeOversizedLog(join(profile.roots.logDir, 'local-runtime.log'));
    const outside = join(profile.base, 'outside-log-link.log');
    writeFileSync(outside, 'outside log target');
    symlinkSync(outside, join(profile.roots.logDir, 'escape-link.log'));
    const runtime = makeRuntime(profile);
    try {
      const res = await preview(runtime);
      assert.equal(res.status, 200, res.text);
      assert.equal(res.data.plan.status, 'refused');
      assert.ok(res.data.plan.refusalReasons.includes('symlink-escape'));
      assert.equal(existsSync(join(profile.roots.logDir, 'local-runtime.log')), true);
      assert.equal(lstatSync(join(profile.roots.logDir, 'escape-link.log')).isSymbolicLink(), true);
    } finally { runtime.db.close(); }
  }
  // (f) A symlinked approved root is refused and never traversed for repair;
  // pid metadata placed in the symlink target is left untouched.
  {
    const profile = makeProfile(test);
    writeHappyFixtures(profile, { withLog: false, withPid: false, withLock: false });
    const outsideRun = join(profile.base, 'outside-run');
    mkdirSync(outsideRun, { recursive: true });
    writeFileSync(join(outsideRun, 'local-runtime.json'), `${JSON.stringify(pidMetadata(DEAD_PID), null, 2)}\n`);
    writeFileSync(join(outsideRun, 'local-runtime.lock'), JSON.stringify({ pid: DEAD_LOCK_PID }));
    rmSync(profile.roots.runDir, { recursive: true, force: true });
    symlinkSync(outsideRun, profile.roots.runDir);
    const runtime = makeRuntime(profile);
    try {
      const res = await preview(runtime);
      assert.equal(res.status, 200, res.text);
      assert.equal(res.data.plan.status, 'refused');
      assert.ok(res.data.plan.refusalReasons.includes('symlink-not-allowed'));
      assert.equal(lstatSync(profile.roots.runDir).isSymbolicLink(), true);
      assert.equal(existsSync(join(outsideRun, 'local-runtime.json')), true);
      assert.equal(existsSync(join(outsideRun, 'local-runtime.lock')), true);
      const applied = await call(runtime, 'POST', '/api/v1/repairs/apply', {
        body: { planFingerprint: res.data.fingerprint, confirm: true },
      });
      assert.equal(applied.status, 409, applied.text);
      assert.equal(existsSync(join(outsideRun, 'local-runtime.json')), true);
      assert.equal(existsSync(join(profile.roots.cacheDir, 'old-cache.bin')), true);
    } finally { runtime.db.close(); }
  }
});

// ---------------------------------------------------------------------------
// 5. Apply contract + validation + no-op handling.
// ---------------------------------------------------------------------------

test('V6.4 repair API: apply requires fingerprint + explicit confirmation; validation/no-op responses are safe and audited only when meaningful', async () => {
  const profile = makeProfile(test);
  writeHappyFixtures(profile);
  const runtime = makeRuntime(profile);
  try {
    const first = await preview(runtime);
    assert.equal(first.status, 200, first.text);
    const fingerprint = first.data.fingerprint;

    const missingFingerprint = await call(runtime, 'POST', '/api/v1/repairs/apply', { body: { confirm: true } });
    assert.equal(missingFingerprint.status, 400);
    assert.equal(missingFingerprint.data.code, 'repair/fingerprint-required');
    const missingConfirm = await call(runtime, 'POST', '/api/v1/repairs/apply', { body: { planFingerprint: fingerprint } });
    assert.equal(missingConfirm.status, 400);
    assert.equal(missingConfirm.data.code, 'repair/confirmation-required');
    const confirmFalse = await call(runtime, 'POST', '/api/v1/repairs/apply', { body: { planFingerprint: fingerprint, confirm: false } });
    assert.equal(confirmFalse.status, 400);
    assert.equal(confirmFalse.data.code, 'repair/confirmation-required');
    const badLabel = await call(runtime, 'POST', '/api/v1/repairs/apply', { body: { planFingerprint: fingerprint, confirm: true, confirmedBy: 'bad\nlabel' } });
    assert.equal(badLabel.status, 400);
    assert.equal(badLabel.data.code, 'repair/invalid-confirmation');
    const badBody = await call(runtime, 'POST', '/api/v1/repairs/apply', { body: '[]' });
    assert.equal(badBody.status, 400);
    assert.equal(badBody.data.code, 'repair/invalid-body');
    const oversized = await call(runtime, 'POST', '/api/v1/repairs/apply', {
      body: JSON.stringify({ planFingerprint: fingerprint, confirm: true, padding: 'x'.repeat(70 * 1024) }),
    });
    assert.equal(oversized.status, 413);
    assert.equal(oversized.data.code, 'repair/body-too-large');

    // None of the invalid requests mutated anything or created an audit trail.
    assert.equal(existsSync(join(profile.roots.runDir, 'local-runtime.json')), true);
    assert.equal(existsSync(join(profile.roots.dataDir, 'repair-audit.sqlite')), false);

    // Forged/unknown fingerprint is refused as stale (not treated as approval).
    const wrong = await call(runtime, 'POST', '/api/v1/repairs/apply', {
      body: { planFingerprint: 'a'.repeat(64), confirm: true },
    });
    assert.equal(wrong.status, 409, wrong.text);
    assert.equal(wrong.data.code, 'repair/plan-stale');
    assert.equal(existsSync(join(profile.roots.runDir, 'local-runtime.json')), true);

    // Apply the real plan, then a second apply on the resulting no-op plan is
    // refused ('nothing-to-apply'), not an error that mutates anything.
    const applied = await call(runtime, 'POST', '/api/v1/repairs/apply', {
      body: { planFingerprint: fingerprint, confirm: true, confirmedBy: 'owner' },
    });
    assert.equal(applied.status, 200, applied.text);
    const noop = await preview(runtime);
    assert.equal(noop.data.plan.status, 'no-op');
    const nothing = await call(runtime, 'POST', '/api/v1/repairs/apply', {
      body: { planFingerprint: noop.data.fingerprint, confirm: true },
    });
    assert.equal(nothing.status, 409, nothing.text);
    assert.equal(nothing.data.code, 'repair/nothing-to-apply');
    assert.equal(nothing.data.ok, false);

    // Audit query validation.
    assert.equal((await call(runtime, 'GET', '/api/v1/repairs/audit?limit=0')).status, 400);
    assert.equal((await call(runtime, 'GET', '/api/v1/repairs/audit?limit=201')).status, 400);
    assert.equal((await call(runtime, 'GET', '/api/v1/repairs/audit?planFingerprint=not-hex')).status, 400);
    const limited = await call(runtime, 'GET', '/api/v1/repairs/audit?limit=1');
    assert.equal(limited.status, 200);
    assert.equal(limited.data.count, 1);
    assert.equal(limited.data.limit, 1);
    assert.ok(limited.data.total >= 1);
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 6. w67 auth gate: signed-out 401, owner allowed, other account 403.
// ---------------------------------------------------------------------------

const AUTH_ENV_KEYS = [
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE',
  'SHALL_API_TOKEN', 'SHALL_ALLOWED_HOSTS', 'SHALL_TRUSTED_ORIGINS',
  'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_TEST_ONLY_IDP',
];

async function withAuthEnv(run) {
  const saved = {};
  for (const key of AUTH_ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  process.env.SHALL_GOOGLE_CLIENT_ID = '1234567890-w89repair.apps.googleusercontent.com';
  process.env.SHALL_GOOGLE_CLIENT_SECRET = 'w89-repair-test-only-client-secret';
  process.env.SHALL_GOOGLE_REDIRECT_URI = 'http://127.0.0.1:43189/api/v1/auth/google/callback';
  try { return await run(); } finally {
    for (const key of AUTH_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  }
}

test('V6.4 repair API: signed-out repair calls are 401; instance owner allowed; other accounts are 403 and mutate nothing', async () => {
  await withAuthEnv(async () => {
    const profile = makeProfile(test);
    writeHappyFixtures(profile);
    const runtime = makeRuntime(profile);
    try {
      // Gate is active because Google auth is configured.
      assert.equal((await call(runtime, 'GET', '/api/v1/auth/status')).status, 200);
      for (const [method, path] of [
        ['POST', '/api/v1/repairs/preview'], ['POST', '/api/v1/repairs/apply'], ['GET', '/api/v1/repairs/audit'],
      ]) {
        const res = await call(runtime, method, path, { body: method === 'POST' ? {} : undefined });
        assert.equal(res.status, 401, `${method} ${path}: ${res.text}`);
        assert.equal(res.data.code, 'auth/not-signed-in');
      }

      // Instance-owner session: createSessionForUser ensures the owner account.
      const ownerSession = runtime.accountMigration.createSessionForUser({ userId: runtime.bootstrap.owner.id });
      const ownerCookie = `shall_web_session=${ownerSession.token}`;
      const ownerPreview = await call(runtime, 'POST', '/api/v1/repairs/preview', { cookie: ownerCookie, body: {} });
      assert.equal(ownerPreview.status, 200, ownerPreview.text);
      assert.equal(ownerPreview.data.plan.status, 'preview');
      const ownerAudit = await call(runtime, 'GET', '/api/v1/repairs/audit', { cookie: ownerCookie });
      assert.equal(ownerAudit.status, 200);
      assert.deepEqual(ownerAudit.data.records, []);

      // A second authenticated account (in the owner's org, even org_owner)
      // is not the instance owner: repair routes are default-deny for it.
      const ownerUser = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
      const secondUserId = 'u_w89_second_owner';
      runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
        .run(secondUserId, ownerUser.tenant_id, 'w89-second@example.invalid', 'W89 Second Owner', 'org_owner', 'active');
      const orgId = runtime.db.prepare('SELECT id FROM organizations WHERE tenant_id = ? ORDER BY id ASC LIMIT 1').get(ownerUser.tenant_id)?.id;
      assert.ok(orgId, 'fixture organization must exist');
      runtime.db.prepare('INSERT OR IGNORE INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, secondUserId, 'org_owner');
      runtime.accountMigration.ensureAccountForUser(secondUserId);
      const secondSession = runtime.accountMigration.createSessionForUser({ userId: secondUserId });
      const secondCookie = `shall_web_session=${secondSession.token}`;

      const deniedPreview = await call(runtime, 'POST', '/api/v1/repairs/preview', { cookie: secondCookie, body: {} });
      assert.equal(deniedPreview.status, 403, deniedPreview.text);
      assert.equal(deniedPreview.data.code, 'authz/route-not-wired');
      const deniedAudit = await call(runtime, 'GET', '/api/v1/repairs/audit', { cookie: secondCookie });
      assert.equal(deniedAudit.status, 403);
      assert.equal(deniedAudit.data.code, 'authz/route-not-wired');
      const deniedApply = await call(runtime, 'POST', '/api/v1/repairs/apply', {
        cookie: secondCookie, body: { planFingerprint: ownerPreview.data.fingerprint, confirm: true },
      });
      assert.equal(deniedApply.status, 403, deniedApply.text);
      assert.equal(deniedApply.data.code, 'authz/route-not-wired');
      // Denied callers changed nothing and created no audit rows.
      assert.equal(existsSync(join(profile.roots.runDir, 'local-runtime.json')), true);
      assert.equal(existsSync(join(profile.roots.logDir, 'local-runtime.log')), true);
      assert.equal(existsSync(join(profile.roots.dataDir, 'repair-audit.sqlite')), false);

      // The owner can still apply the previewed plan.
      const ownerApply = await call(runtime, 'POST', '/api/v1/repairs/apply', {
        cookie: ownerCookie, body: { planFingerprint: ownerPreview.data.fingerprint, confirm: true, confirmedBy: 'owner' },
      });
      assert.equal(ownerApply.status, 200, ownerApply.text);
      assert.equal(ownerApply.data.outcome, 'applied');
      const ownerAuditAfter = await call(runtime, 'GET', '/api/v1/repairs/audit', { cookie: ownerCookie });
      assert.equal(ownerAuditAfter.status, 200);
      assert.equal(ownerAuditAfter.data.total, 1);
      assert.equal(ownerAuditAfter.data.records[0].status, 'applied');
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 7. Startup/agent log signals are read safely and never echoed.
// ---------------------------------------------------------------------------

test('V6.4 repair API: startup-log text only yields fixed manual-guidance codes and never leaks log content', async () => {
  const profile = makeProfile(test);
  const { roots } = profile;
  const marker = 'LOG-SECRET-MARKER-W89-a1b2c3';
  writeFileSync(join(roots.logDir, 'local-runtime.log'), `boot ok\nUncaught Exception: ${marker}\n`);
  writeFileSync(join(roots.logDir, 'agent.log'), `listening failed: EADDRINUSE ${marker}\n`);
  const logDigest = fileDigest(join(roots.logDir, 'local-runtime.log'));
  const runtime = makeRuntime(profile);
  try {
    const res = await preview(runtime);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.plan.status, 'manual');
    const issueCodes = res.data.plan.issues.map((issue) => issue.code).sort();
    assert.deepEqual(issueCodes, ['crash-loop', 'port-conflict']);
    assert.ok(res.data.plan.actions.every((action) => action.kind === 'manual-guidance'));
    assert.equal(res.data.plan.counts.needsConfirmation, 0);
    assert.equal(res.data.plan.counts.mutations, 0);
    assert.equal(res.text.includes(marker), false);
    assert.equal(res.text.includes('Uncaught Exception'), false);
    assert.equal(fileDigest(join(roots.logDir, 'local-runtime.log')), logDigest);
    // The log files were read, not modified or rotated.
    assert.equal(existsSync(join(roots.logDir, 'local-runtime.log.1')), false);
    assert.equal(existsSync(join(roots.logDir, 'agent.log')), true);
    // Manual-only plans are not applicable.
    const applied = await call(runtime, 'POST', '/api/v1/repairs/apply', {
      body: { planFingerprint: res.data.fingerprint, confirm: true },
    });
    assert.equal(applied.status, 409, applied.text);
    assert.equal(applied.data.code, 'repair/nothing-to-apply');
    assert.equal(fileDigest(join(roots.logDir, 'local-runtime.log')), logDigest);
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 8. Missing approved root can be created only as an additive, confirmed action.
// ---------------------------------------------------------------------------

test('V6.4 repair API: a missing approved root is planned as one non-recursive create-directory and verified on apply', async () => {
  const profile = makeProfile(test);
  writeHappyFixtures(profile, { withLog: false, withPid: false, withLock: false });
  // Remove the old cache/temp entries and the temp root itself so the only
  // proposed mutation is creating one missing approved root.
  rmSync(join(profile.roots.cacheDir, 'old-cache.bin'));
  rmSync(join(profile.roots.tempDir), { recursive: true, force: true });
  const runtime = makeRuntime(profile);
  try {
    const res = await preview(runtime);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.data.plan.status, 'preview');
    assert.deepEqual(actionKinds(res.data.plan), ['create-directory']);
    const action = res.data.plan.actions[0];
    assert.deepEqual(action.target, { root: 'tempDir', relativePath: '' });
    assert.equal(action.requires.backup, false);
    assert.equal(existsSync(profile.roots.tempDir), false);

    const applied = await call(runtime, 'POST', '/api/v1/repairs/apply', {
      body: { planFingerprint: res.data.fingerprint, confirm: true, confirmedBy: 'owner' },
    });
    assert.equal(applied.status, 200, applied.text);
    assert.equal(applied.data.outcome, 'applied');
    assert.equal(applied.data.actions.length, 1);
    assert.equal(applied.data.actions[0].state, 'applied');
    assert.equal(applied.data.actions[0].backup, null);
    assert.equal(applied.data.actions[0].verification.every((item) => item.passed === true), true);
    assert.equal(existsSync(profile.roots.tempDir), true);
    assert.equal(lstatSync(profile.roots.tempDir).isDirectory(), true);
    assert.deepEqual(readdirSync(profile.roots.tempDir), []);
    // Creating the directory does not touch any owner data.
    assert.equal(existsSync(join(profile.roots.dataDir, 'owner-notes.txt')), true);
    assert.equal(existsSync(join(profile.roots.backupDir, 'owner-backup.bak')), true);
  } finally { runtime.db.close(); }
});
