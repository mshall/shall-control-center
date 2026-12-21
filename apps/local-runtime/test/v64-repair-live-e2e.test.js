// V6.4 O03 — live Diagnostics & safe repairs UI E2E.
//
// REAL headless Chromium against an isolated in-process runtime with a temp
// dataDir / backupDir / runDir / logDir / cacheDir / tempDir, a temp file
// SQLite owner database and temp fixtures only. No fetch mocks, no route
// interception, no owner data and no owner runtime are touched.
//
// Default test runs SKIP this (opt-in live GUI):
//
//   SHALL_V64_REPAIR_E2E=1 \
//   node --test --test-reporter=spec apps/local-runtime/test/v64-repair-live-e2e.test.js
//
// Env overrides:
//   SHALL_PLAYWRIGHT_CORE_PATH                  (optional playwright-core module dir)
//   SHALL_V64_REPAIR_E2E_SCREENSHOT_DIR         (default reports/screenshots)
//   SHALL_V64_REPAIR_E2E_EVIDENCE               (default reports/evidence/v64-repair-live-e2e-2026-12-22.json)
//   SHALL_V64_REPAIR_E2E_SCREENSHOT_PREFIX      (default v64-repair-live-e2e)
//
// What it proves (real routes, real filesystem, real browser DOM):
//   - Settings → Review safe repairs… opens Diagnostics & safe repairs; opening
//     sends only the bounded audit GET — no preview and no apply;
//   - Preview → POST /api/v1/repairs/preview shows the bounded issue list, five
//     allow-listed mutation actions (stale PID + stale lock removal, oversized
//     log rotation, expired cache + temp pruning), one manual-guidance action
//     from an injected allow-listed port-conflict diagnostic, the full 64-hex
//     fingerprint, and redacted root/relative-path targets only — never the
//     temp profile's absolute paths or the owner credential marker;
//   - preview, and a 409 conflict, change no fixture file; the audit DB does
//     not exist until the first (refused) apply;
//   - review opens with the checkbox unchecked and Apply disabled; ticking it
//     enables Apply; the browser sends exactly { planFingerprint, confirm:true,
//     confirmedBy:'owner' };
//   - after the preview, a real external rewrite of the temp PID metadata to
//     another dead PID changes its idempotency key and makes Apply return a
//     real 409 repair/plan-stale: the UI shows HTTP 409 + code + conflict copy
//     and never claims success; every fixture is still there; a fresh preview
//     gets a new fingerprint; the refusal is audited;
//   - reviewing + applying the fresh plan returns 200 applied/verified:
//     stale pid + lock gone, source log gone, .log.1 archive holds the exact
//     original bytes, old cache/temp gone, fresh entries untouched, four
//     verified backups contain the original bytes with the reported sha256;
//     the owner DB file + WAL, owner notes/credentials and the pre-existing
//     owner backup are byte-identical; the dedicated audit DB has the applied
//     and refused records;
//   - the UI shows "Applied and verified", every Pass check, the backup
//     attestation with relative paths/hashes, the applied audit record, and a
//     refreshed preview that has no mutations left (the injected port-conflict
//     manual diagnostic keeps it "manual only"); Refresh audit and Refresh
//     preview perform their real GET/POST reads;
//   - 0 page errors, 0 request failures, exactly one expected HTTP 409; the
//     unrelated pre-existing Settings updates-status 503 (SHALL_UPDATE_ROOT is
//     unset in the isolated profile) is recorded and excluded.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import {
  closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync, writeSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const RUN_LIVE = process.env.SHALL_V64_REPAIR_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V64_REPAIR_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V64_REPAIR_E2E_EVIDENCE || '';
const SCREENSHOT_PREFIX = process.env.SHALL_V64_REPAIR_E2E_SCREENSHOT_PREFIX || 'v64-repair-live-e2e';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [
    PLAYWRIGHT_CORE_PATH,
    'playwright-core',
    '/tmp/w47-pw/node_modules/playwright-core',
  ].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}

const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live repair GUI: set SHALL_V64_REPAIR_E2E=1 (and SHALL_PLAYWRIGHT_CORE_PATH if playwright-core is not resolvable)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

const DAY = 24 * 60 * 60 * 1000;
const DEAD_PID = 424242;
const DEAD_LOCK_PID = 424243;
const OVER_5M = 5 * 1024 * 1024 + 2048;
const OWNER_SECRET_MARKER = 'owner-secret-marker-V64-REPAIR-E2E-DO-NOT-LEAK';
const S = (name) => `${SCREENSHOT_PREFIX}-${name}.png`;

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const fileDigestOrNull = (path) => (existsSync(path) ? sha256(readFileSync(path)) : null);

function writeOversizedLog(path, bytes = OVER_5M) {
  const fd = openSync(path, 'wx', 0o600);
  try { ftruncateSync(fd, bytes); writeSync(fd, 'log-body', 0); } finally { closeSync(fd); }
}

function pidMetadata(pid) {
  return {
    schema: 1, pid, state: 'running', host: '127.0.0.1',
    repoRoot: '/opt/shall-fixture', entry: '/opt/shall-fixture/apps/local-runtime/src/server.js',
    requestedPort: 3985, port: 3985, url: 'http://127.0.0.1:3985/', cockpitAutostart: false,
    startedAt: '2026-12-21T00:00:00.000Z',
  };
}

function walkFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) stack.push(full); else out.push(full);
    }
  }
  return out.sort();
}

async function waitFor(check, { timeout = 15000, interval = 25, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try { const value = await check(); if (value) return value; } catch (error) { lastError = error; }
    await new Promise((resolveSleep) => setTimeout(resolveSleep, interval));
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ` (last error: ${lastError.message})` : ''}`);
}

test('V6.4 repair live E2E — real headless Chromium preview → 409 conflict → confirmed apply → verified filesystem', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : join(REPO_ROOT, 'reports', 'screenshots');
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : join(REPO_ROOT, 'reports', 'evidence', 'v64-repair-live-e2e-2026-12-22.json');

  // --- Isolate SHALL_* env (owner credentials/config never leak into the test).
  const savedShallEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'v64-repair-e2e@shall.test';
  process.env.SHALL_OWNER_NAME = 'V64 Repair E2E Owner';

  const { createApp } = await import('../src/app.js');
  const { serve } = await import('@hono/node-server');

  const tempBase = realpathSync(mkdtempSync(join(tmpdir(), 'shall-v64-repair-e2e-')));
  const roots = {
    dataDir: join(tempBase, 'data'), backupDir: join(tempBase, 'backups'),
    runDir: join(tempBase, 'run'), logDir: join(tempBase, 'logs'),
    cacheDir: join(tempBase, 'cache'), tempDir: join(tempBase, 'tmp'),
  };
  for (const dir of Object.values(roots)) mkdirSync(dir, { recursive: true, mode: 0o700 });

  const pidPath = join(roots.runDir, 'local-runtime.json');
  const lockPath = join(roots.runDir, 'local-runtime.lock');
  const logPath = join(roots.logDir, 'local-runtime.log');
  const logArchivePath = join(roots.logDir, 'local-runtime.log.1');
  const oldCachePath = join(roots.cacheDir, 'old-cache.bin');
  const freshCachePath = join(roots.cacheDir, 'fresh-cache.bin');
  const oldTempPath = join(roots.tempDir, 'old-scratch.tmp');
  const freshTempPath = join(roots.tempDir, 'fresh-scratch.tmp');
  const notesPath = join(roots.dataDir, 'owner-notes.txt');
  const credentialsPath = join(roots.dataDir, 'owner-credentials.json');
  const ownerBackupPath = join(roots.backupDir, 'owner-backup.bak');
  const auditDbPath = join(roots.dataDir, 'repair-audit.sqlite');
  const dbPath = join(roots.dataDir, 'shall-control-center.db');

  // Temp-profile fixtures only. The previous contents are retained as Buffers
  // so the backup bytes and post-conditions can be compared exactly.
  const nowMs = Date.now();
  writeFileSync(pidPath, `${JSON.stringify(pidMetadata(DEAD_PID), null, 2)}\n`);
  writeFileSync(lockPath, JSON.stringify({ pid: DEAD_LOCK_PID, createdAt: new Date(nowMs - 10_000).toISOString() }));
  writeOversizedLog(logPath);
  writeFileSync(oldCachePath, 'old cache bytes — original fixture');
  writeFileSync(freshCachePath, 'fresh cache bytes — must survive');
  writeFileSync(oldTempPath, 'old temp bytes — original fixture');
  writeFileSync(freshTempPath, 'fresh temp bytes — must survive');
  utimesSync(oldCachePath, new Date(nowMs - 30 * DAY), new Date(nowMs - 30 * DAY));
  utimesSync(oldTempPath, new Date(nowMs - 2 * DAY), new Date(nowMs - 2 * DAY));
  writeFileSync(notesPath, 'owner notes — must not change');
  writeFileSync(credentialsPath, JSON.stringify({ token: OWNER_SECRET_MARKER }));
  writeFileSync(ownerBackupPath, 'pre-existing owner backup — must not change');

  const originals = {
    pid: readFileSync(pidPath), lock: readFileSync(lockPath),
    oldCache: readFileSync(oldCachePath), freshCache: readFileSync(freshCachePath),
    oldTemp: readFileSync(oldTempPath), freshTemp: readFileSync(freshTempPath),
    notes: readFileSync(notesPath), credentials: readFileSync(credentialsPath),
    ownerBackup: readFileSync(ownerBackupPath),
    logSize: statSync(logPath).size,
    logDigest: sha256(readFileSync(logPath)),
  };

  let runtime = null;
  let server = null;
  let browser = null;
  let tempBaseLabel = '<temp-profile>';
  let base = '';
  let ws = '';
  let pageState = null;
  const ui = { screenshots: [] };

  const evidence = {
    kind: 'v64-repair-live-e2e',
    startedAt,
    finishedAt: null,
    ok: false,
    branch: 'swarm/v64-repair-ui',
    baseCommit: 'fd86878',
    timeline: { tree: 'tree-4f4d64d567ae884a', task: 'v64-repair-ui' },
    browser: null,
    runtime: {
      dataDirIsTemp: true, dbFileIsInsideTempDataDir: true, dynamicPort: true,
      autoStartScheduler: false, port: null,
    },
    fixture: {
      pidMetadata: true, staleLock: true, oversizedLogBytes: originals.logSize,
      oldCache: true, freshCache: true, oldTemp: true, freshTemp: true,
      ownerNotes: true, ownerCredentials: true, ownerBackup: true,
      diagnosticsSeam: 'createApp({ repairDiagnostics }) — one synthetic allow-listed port-conflict check so manual guidance renders; filesystem observations, routes, executor, backups, audit and browser are real',
      pidLivenessSeam: 'createApp({ repairIsPidAlive: () => false }) — deterministic dead PIDs; no process is signalled',
    },
    checks: {},
    defectsFound: [],
    console: null,
    screenshots: [],
    limits: [
      'Headless Chromium only at 1440×900; no physical display, mobile emulation, screen reader or native WKWebView pass.',
      'The runtime is a real in-process createApp + @hono/node-server on a dynamic loopback port with temp roots; auth is the unconfigured single-owner local mode (403/409/normalization are also exercised by the v64-repair-ui VM tests).',
      'Diagnostics come from the createApp repairDiagnostics seam: a single synthetic allow-listed port-conflict check supplies manual guidance. Direct filesystem observations, preview/apply/audit routes, the executor, backups, the dedicated audit DB and the browser are real.',
      'After the successful apply the refreshed preview is "manual only" (no mutations remain; the injected port-conflict manual guidance is still present), not a no-op — the portal with zero diagnostics would be a no-op.',
      'Opening the existing Settings view also issues the pre-existing GET /api/v1/updates/status, which returns 503 because SHALL_UPDATE_ROOT is not configured in this isolated temp profile. That unrelated request is recorded and excluded from the repair assertions.',
      'PID liveness comes from the createApp repairIsPidAlive seam returning false; no real process is stopped, started, signalled or claimed.',
      'The owner DB is compared by SHA-256 of the SQLite file and its WAL after a WAL checkpoint taken before preview and without any further checkpoint. The -shm file is omitted from comparison (SQLite shared-memory bookkeeping).',
      'The 409 conflict is a deliberate real HTTP 409 after rewriting the temp PID metadata fixture to another dead PID (a changed idempotency key/fingerprint); Chromium logs one expected "Failed to load resource … 409" console entry (page errors stay 0). Appending bytes to an already-oversized rotate-log file does not alter its planner fingerprint (rotate-log key is the log name only) — the executor re-observes and archives the current bytes; this is recorded as an observation, not exercised as a stale-plan trigger.',
    ],
  };

  const shot = async (page, name) => {
    mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({ path: join(screenshotDir, name) });
    ui.screenshots.push(name);
    return name;
  };

  const track = (page) => {
    const state = { consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [], repairRequests: [], repairResponses: [] };
    page.on('console', (msg) => { if (msg.type() === 'error') state.consoleErrors.push(msg.text()); });
    page.on('pageerror', (err) => state.pageErrors.push(err.message));
    page.on('requestfailed', (req) => state.requestFailures.push(`${req.method()} ${req.url()} ${req.failure()?.errorText || ''}`));
    page.on('request', (req) => {
      const url = req.url();
      let u; try { u = new URL(url); } catch { return; }
      if (!u.pathname.startsWith('/api/v1/repairs/')) return;
      let body = null; try { body = req.postDataJSON(); } catch { body = req.postData(); }
      state.repairRequests.push({ method: req.method(), path: `${u.pathname}${u.search}`, body });
    });
    page.on('response', (res) => {
      const url = res.url();
      let u; try { u = new URL(url); } catch { return; }
      if (res.status() >= 400) state.serverErrors.push(`${res.status()} ${res.request().method()} ${u.pathname}`);
      if (u.pathname.startsWith('/api/v1/repairs/')) state.repairResponses.push({ method: res.request().method(), path: `${u.pathname}${u.search}`, status: res.status() });
    });
    return state;
  };

  const fixtureState = () => ({
    pid: fileDigestOrNull(pidPath), lock: fileDigestOrNull(lockPath),
    log: fileDigestOrNull(logPath), logSize: existsSync(logPath) ? statSync(logPath).size : null,
    archive: fileDigestOrNull(logArchivePath),
    oldCache: fileDigestOrNull(oldCachePath), freshCache: fileDigestOrNull(freshCachePath),
    oldTemp: fileDigestOrNull(oldTempPath), freshTemp: fileDigestOrNull(freshTempPath),
    notes: fileDigestOrNull(notesPath), credentials: fileDigestOrNull(credentialsPath),
    ownerBackup: fileDigestOrNull(ownerBackupPath), auditDb: existsSync(auditDbPath),
  });
  const dbState = () => ({
    dbSha256: existsSync(dbPath) ? sha256(readFileSync(dbPath)) : null,
    dbBytes: existsSync(dbPath) ? statSync(dbPath).size : 0,
    walSha256: existsSync(`${dbPath}-wal`) ? sha256(readFileSync(`${dbPath}-wal`)) : null,
    walBytes: existsSync(`${dbPath}-wal`) ? statSync(`${dbPath}-wal`).size : 0,
  });

  const nodeApi = async (method, path) => {
    const res = await fetch(base + path, { method, headers: method === 'GET' ? undefined : { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
    let json = null; try { json = await res.json(); } catch { /* non-JSON */ }
    return { status: res.status, body: json };
  };
  const isRepair = (res, pathname, method) => {
    try {
      const u = new URL(res.url());
      return u.pathname === pathname && res.request().method() === method;
    } catch { return false; }
  };
  const modalText = async (page) => (await page.locator('#v3-modal-box').textContent()) || '';
  const scrollModalTop = async (page) => { await page.locator('#v3-modal-box').evaluate((el) => { el.scrollTop = 0; }); };
  const scrollTo = async (page, selector) => { await page.locator(selector).first().evaluate((el) => { el.scrollIntoView({ block: 'start' }); }); await page.waitForTimeout(120); };

  try {
    runtime = createApp({
      dbPath, dataDir: roots.dataDir, backupDir: roots.backupDir,
      autoStartScheduler: false, proactiveScanIntervalMs: 0,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
      repairRoots: roots,
      repairDiagnostics: async () => ({
        overall: { status: 'needs_attention' },
        counts: { pass: 0, warn: 1, fail: 0, untested: 0, total: 1 },
        checks: [{
          id: 'port', title: 'Port availability', status: 'warn',
          summary: 'Synthetic temp-profile port conflict for manual guidance.',
          details: { codes: ['port-conflict'], port: 3985, availability: 'in_use', conflict: true },
        }],
      }),
      repairIsPidAlive: () => false,
    });
    ws = runtime.bootstrap.workspaceId;
    server = serve({ fetch: runtime.app.fetch, port: 0, hostname: '127.0.0.1' });
    await once(server, 'listening');
    const port = server.address().port;
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    browser = await chromium.launch({ headless: true });
    evidence.browser = { engine: 'chromium', headless: true, version: browser.version() };
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const page = await context.newPage();
    pageState = track(page);

    // Open Settings directly: the repair entry lives beside the existing
    // read-only Runtime diagnostics card (both are real surfaces in the DOM).
    await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=settings`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-runtime-repairs', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('#v3-runtime-diagnostics', { state: 'visible', timeout: 30000 });
    const settingsHead = await page.locator('#v3-view h2').first().textContent();
    assert.equal((settingsHead || '').trim(), 'Settings', 'the Settings view is loaded');
    evidence.checks.settingsEntry = {
      repairButton: await page.locator('#v3-runtime-repairs').innerText(),
      existingDiagnosticsButton: await page.locator('#v3-runtime-diagnostics').innerText(),
    };

    // Let boot reads settle, then checkpoint the WAL and take the byte baseline.
    await page.waitForTimeout(500);
    runtime.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    const baselineFixture = fixtureState();
    const baselineDb = dbState();
    const baselineMigrations = runtime.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c;
    assert.equal(baselineFixture.auditDb, false, 'the audit DB must not exist before any apply attempt');
    evidence.checks.baseline = { fixture: baselineFixture, db: baselineDb, migrations: baselineMigrations };

    // ------------------------------------------------------------------
    // 1. Open the panel: read-only audit GET only. No preview, no apply.
    // ------------------------------------------------------------------
    const auditGetPromise = page.waitForResponse((res) => isRepair(res, '/api/v1/repairs/audit', 'GET'));
    await page.click('#v3-runtime-repairs');
    const auditGet = await auditGetPromise;
    assert.equal(auditGet.status(), 200);
    await page.waitForSelector('#v3-repair-surface', { state: 'visible' });
    await page.waitForFunction(() => (document.querySelector('#v3-modal-box')?.textContent || '').includes('No repair audit records yet'));
    assert.equal((await page.locator('#v3-modal-title').textContent() || '').trim(), 'Diagnostics & safe repairs');
    const afterOpenRequests = pageState.repairRequests.slice();
    assert.equal(afterOpenRequests.filter((r) => r.path.startsWith('/api/v1/repairs/preview')).length, 0, 'opening sends no preview');
    assert.equal(afterOpenRequests.filter((r) => r.path.startsWith('/api/v1/repairs/apply')).length, 0, 'opening sends no apply');
    assert.equal(afterOpenRequests.filter((r) => r.path.startsWith('/api/v1/repairs/audit')).length, 1, 'opening reads the audit once');
    assert.deepEqual(fixtureState(), baselineFixture, 'opening changed no fixture');
    assert.deepEqual(dbState(), baselineDb, 'opening did not touch the owner DB');

    // ------------------------------------------------------------------
    // 2. Preview — read-only, bounded, redacted.
    // ------------------------------------------------------------------
    const previewResponsePromise = page.waitForResponse((res) => isRepair(res, '/api/v1/repairs/preview', 'POST'));
    await page.click('#v3-repair-preview');
    const previewRes = await previewResponsePromise;
    assert.equal(previewRes.status(), 200);
    const preview = await previewRes.json();
    await page.waitForSelector('[data-repair-fingerprint="1"]', { state: 'attached' });
    await page.waitForFunction(() => document.querySelector('[data-repair-status]')?.getAttribute('data-repair-status') === 'preview');
    assert.equal(preview.ok, true);
    assert.equal(preview.plan.status, 'preview');
    assert.equal(preview.plan.canApply, false);
    assert.equal(preview.plan.counts.needsConfirmation, 5, 'five allow-listed mutations are proposed');
    assert.equal(preview.plan.counts.manual, 1, 'one manual-guidance action is proposed');
    const kinds = preview.plan.actions.map((a) => a.kind).sort();
    assert.deepEqual(kinds, ['manual-guidance', 'prune-cache', 'prune-temp', 'remove-stale-lock', 'remove-stale-pid', 'rotate-log']);
    assert.equal(preview.plan.issues.some((i) => i.code === 'port-conflict' && i.outcome === 'manual'), true, 'the injected allow-listed diagnostic maps to manual guidance');
    assert.equal(preview.plan.issues.some((i) => i.code === 'log-oversized'), true);
    assert.equal(preview.plan.issues.some((i) => i.code === 'stale-pid'), true);
    assert.equal(preview.plan.issues.some((i) => i.code === 'stale-lock'), true);
    const f1 = preview.fingerprint;
    assert.match(f1, /^[0-9a-f]{64}$/);
    assert.equal(preview.plan.fingerprint, f1);
    // No absolute path / raw credential / raw log content is in the response.
    const previewJson = JSON.stringify(preview);
    assert.equal(previewJson.includes(tempBase), false, 'the preview never contains the temp profile path');
    assert.equal(previewJson.includes(OWNER_SECRET_MARKER), false, 'the preview never contains the owner credential marker');
    assert.equal(previewJson.includes('log-body'), false, 'the preview never contains raw log content');
    for (const action of preview.plan.actions) {
      if (!action.target) continue;
      assert.ok(['dataDir', 'backupDir', 'runDir', 'logDir', 'cacheDir', 'tempDir'].includes(action.target.root));
      assert.equal(typeof action.target.relativePath, 'string');
      assert.equal(action.target.relativePath.startsWith('/'), false);
      assert.equal(action.target.relativePath.includes('..'), false);
    }

    const previewText = await modalText(page);
    assert.ok(previewText.includes('Preview only — nothing applied'));
    assert.ok(previewText.includes(f1), 'the full fingerprint is in the DOM');
    assert.equal((await page.locator('[data-repair-fingerprint="1"]').textContent()).trim(), f1);
    for (const kind of kinds) assert.ok(previewText.includes(kind), `action kind ${kind} rendered`);
    assert.ok(previewText.includes('runDir') && previewText.includes('local-runtime.json'), 'PID target relative path rendered');
    assert.ok(previewText.includes('runDir') && previewText.includes('local-runtime.lock'), 'lock target relative path rendered');
    assert.ok(previewText.includes('logDir') && previewText.includes('local-runtime.log'), 'log target relative path rendered');
    assert.ok(previewText.includes('cacheDir') && previewText.includes('old-cache.bin'), 'cache target relative path rendered');
    assert.ok(previewText.includes('tempDir') && previewText.includes('old-scratch.tmp'), 'temp target relative path rendered');
    assert.ok(previewText.includes('Manual guidance — never automatic (1)'));
    const manualAction = preview.plan.actions.find((a) => a.kind === 'manual-guidance');
    assert.ok(manualAction && manualAction.mutation === false && manualAction.target === null);
    assert.ok(previewText.includes(manualAction.title), 'the planner manual-guidance title is rendered');
    assert.equal(manualAction.title, 'Resolve the loopback port conflict without killing other processes');
    assert.ok(previewText.includes('Bounded plan:'));
    assert.ok(previewText.includes('6 of 16 actions used'));
    assert.ok(previewText.includes('Runtime diagnostics available'));
    assert.equal(previewText.includes(tempBase), false, 'the rendered UI never shows the absolute temp path');
    assert.equal(previewText.includes(OWNER_SECRET_MARKER), false, 'the rendered UI never shows the credential marker');
    assert.equal(await page.locator('#v3-repair-apply').count(), 0, 'no apply button exists before review');
    assert.equal(await page.locator('#v3-repair-review').count(), 1, 'the explicit review entry is offered');
    evidence.checks.preview = {
      status: preview.plan.status, fingerprint: f1, needsConfirmation: 5, manual: 1, kinds,
      redacted: true, absolutePathInResponse: false, absolutePathInUi: false, credentialMarkerLeaked: false,
    };

    // Preview is read-only: same bytes, no audit DB, same owner DB bytes.
    assert.deepEqual(fixtureState(), baselineFixture, 'preview changed no fixture');
    assert.equal(existsSync(auditDbPath), false, 'preview created no audit DB');
    assert.deepEqual(dbState(), baselineDb, 'preview did not touch the owner DB');
    await scrollModalTop(page);
    await shot(page, S('preview'));
    await scrollTo(page, '[data-repair-actions="1"]');
    await shot(page, S('preview-actions'));
    await scrollModalTop(page);

    // ------------------------------------------------------------------
    // 3. Review, ack, external change → real 409 conflict, no mutation.
    // ------------------------------------------------------------------
    await page.click('#v3-repair-review');
    await page.waitForSelector('[data-repair-review="1"]', { state: 'visible' });
    assert.equal(await page.isChecked('#v3-repair-ack'), false, 'the confirmation checkbox starts unchecked');
    assert.equal(await page.isDisabled('#v3-repair-apply'), true, 'Apply is disabled before the checkbox');
    await page.check('#v3-repair-ack');
    await page.waitForFunction(() => document.querySelector('#v3-repair-apply')?.disabled === false);
    await scrollTo(page, '[data-repair-review="1"]');
    await shot(page, S('review'));
    evidence.checks.review = { checkboxInitiallyUnchecked: true, applyInitiallyDisabled: true, applyEnabledAfterCheck: true };

    // External change after preview: rewrite the stale PID metadata fixture to
    // another dead PID. Its idempotency key (pid:...) feeds the fingerprint, so
    // the plan is still a valid preview but no longer the plan F1 bound to.
    const nextPid = 424244;
    writeFileSync(pidPath, `${JSON.stringify(pidMetadata(nextPid), null, 2)}\n`);
    const mutatedPidBytes = readFileSync(pidPath);
    const mutatedPidDigest = sha256(mutatedPidBytes);
    assert.notEqual(mutatedPidDigest, sha256(originals.pid));

    const staleApplyPromise = page.waitForResponse((res) => isRepair(res, '/api/v1/repairs/apply', 'POST'));
    const staleRefreshPromise = page.waitForResponse((res) => isRepair(res, '/api/v1/repairs/preview', 'POST'));
    await page.click('#v3-repair-apply');
    const staleApplyRes = await staleApplyPromise;
    assert.equal(staleApplyRes.status(), 409, 'a changed plan is refused with a real 409');
    const staleBody = await staleApplyRes.json();
    assert.equal(staleBody.ok, false);
    assert.equal(staleBody.code, 'repair/plan-stale');
    assert.equal(staleBody.plan && staleBody.plan.fingerprint === f1, false, 'the refusal carries a fresh plan, not the old one');
    const staleRefreshRes = await staleRefreshPromise;
    assert.equal(staleRefreshRes.status(), 200, 'the UI auto-requests a fresh read-only preview');
    const staleRefreshBody = await staleRefreshRes.json();
    const f2 = staleRefreshBody.fingerprint;
    assert.match(f2, /^[0-9a-f]{64}$/);
    assert.notEqual(f2, f1, 'the external change produced a fresh fingerprint');
    await page.waitForSelector('[data-repair-error="1"]', { state: 'attached' });
    await page.waitForFunction((oldFp) => (document.querySelector('[data-repair-fingerprint="1"]')?.textContent || '').trim() !== oldFp, f1);
    await page.waitForSelector('[data-repair-audit-status="refused"]', { state: 'attached' });
    const staleText = await modalText(page);
    assert.ok(staleText.includes('HTTP 409'));
    assert.ok(staleText.includes('repair/plan-stale'));
    assert.ok(staleText.includes('Conflict — the runtime refused this request.'));
    assert.equal(staleText.includes('Applied and verified'), false, 'a 409 is never presented as a successful apply');
    assert.equal(await page.locator('[data-repair-apply-report]').count(), 0, 'no apply report is shown for a pure refusal');
    assert.ok(staleText.includes(f2), 'the fresh fingerprint is rendered after the conflict');
    assert.equal(await page.locator('#v3-repair-review').count(), 1, 'the fresh preview is reviewable again');
    evidence.checks.stale409 = {
      httpStatus: 409, code: staleBody.code, oldFingerprint: f1, freshFingerprint: f2,
      autoRefreshedPreview: true, displayedAsError: true, claimedApplied: false,
      change: 'temp PID metadata rewritten to another dead PID (changed idempotency key/fingerprint)',
    };

    // No fixture was mutated by the refused apply; only the refusal audit row exists.
    const afterStale = fixtureState();
    assert.deepEqual(afterStale, { ...baselineFixture, pid: mutatedPidDigest, auditDb: true }, 'the 409 changed no fixture; the dedicated audit DB now exists');
    assert.equal(afterStale.logSize, originals.logSize, 'the log still exists unchanged');
    assert.equal(afterStale.pid, mutatedPidDigest, 'the externally rewritten PID metadata is intact');
    assert.equal(afterStale.lock, sha256(originals.lock));
    assert.equal(afterStale.oldCache, sha256(originals.oldCache));
    assert.equal(afterStale.oldTemp, sha256(originals.oldTemp));
    assert.equal(existsSync(logArchivePath), false, 'no archive exists after the refused apply');
    assert.deepEqual(dbState(), baselineDb, 'the refused apply did not touch the owner DB');
    const auditAfterStale = await nodeApi('GET', '/api/v1/repairs/audit?limit=10');
    assert.equal(auditAfterStale.status, 200);
    assert.equal(auditAfterStale.body.total, 1, 'exactly one refusal audit record exists');
    assert.equal(auditAfterStale.body.records[0].status, 'refused');
    assert.equal(auditAfterStale.body.records[0].code, 'repair/plan-stale');
    evidence.checks.stale409.audit = { total: 1, status: 'refused', code: 'repair/plan-stale' };
    evidence.checks.stale409.fixtureUntouched = true;

    await scrollTo(page, '[data-repair-error="1"]');
    await shot(page, S('stale-409'));
    await scrollModalTop(page);

    // ------------------------------------------------------------------
    // 4. Fresh preview → review → ack → apply. Success is verified.
    // ------------------------------------------------------------------
    await page.click('#v3-repair-review');
    await page.waitForSelector('[data-repair-review="1"]', { state: 'visible' });
    assert.equal(await page.isChecked('#v3-repair-ack'), false, 'the fresh review requires a fresh acknowledgement');
    await page.check('#v3-repair-ack');
    await page.waitForFunction(() => document.querySelector('#v3-repair-apply')?.disabled === false);
    const applyPromise = page.waitForResponse((res) => isRepair(res, '/api/v1/repairs/apply', 'POST'));
    await page.click('#v3-repair-apply');
    const applyRes = await applyPromise;
    assert.equal(applyRes.status(), 200, 'the fresh preview applies with 200');
    const appliedBody = await applyRes.json();
    assert.equal(appliedBody.ok, true);
    assert.equal(appliedBody.outcome, 'applied');
    assert.equal(appliedBody.verified, true);
    assert.equal(appliedBody.planFingerprint, f2);
    assert.equal(appliedBody.confirmedBy, 'owner');
    assert.equal(appliedBody.plan && appliedBody.plan.status, 'ready');
    assert.equal(appliedBody.actions.length, 5);
    for (const action of appliedBody.actions) {
      assert.equal(action.state, 'applied', JSON.stringify(action));
      assert.ok(Array.isArray(action.verification) && action.verification.length > 0);
      assert.ok(action.verification.every((item) => item.passed === true), JSON.stringify(action.verification));
    }
    assert.ok(appliedBody.backupAttestation && appliedBody.backupAttestation.verified === true);
    assert.equal(appliedBody.backupAttestation.planFingerprint, f2);
    assert.equal(appliedBody.backupAttestation.copies.length, 4, 'four destructive actions have verified backups');
    assert.equal(appliedBody.audit.status, 'applied');
    assert.equal(appliedBody.audit.code, null);
    assert.equal(appliedBody.audit.counts.applied, 5);

    await page.waitForSelector('[data-repair-apply-report="1"][data-repair-apply-outcome="applied"]', { state: 'attached' });
    await page.waitForSelector('[data-repair-status="manual"]', { state: 'attached' });
    await page.waitForSelector('[data-repair-audit-status="applied"]', { state: 'attached' });
    const appliedText = await modalText(page);
    assert.ok(appliedText.includes('Applied and verified'));
    assert.ok(appliedText.includes('Every executed action passed its recorded verification checks.'));
    assert.ok(appliedText.includes('Manual guidance only'), 'the refreshed preview has no mutations left (manual guidance remains)');
    assert.ok(appliedText.includes('Manual guidance only — no automatic action is available or will run.'));
    assert.ok(appliedText.includes('Backup attestation'));
    for (const check of ['file-absent', 'file-exists', 'log-archive-exists', 'cache-entry-absent']) {
      assert.ok(appliedText.includes(check), `verification check ${check} rendered`);
    }
    const verificationBadges = await page.locator('[data-repair-apply-report] .repair-checks .badge').allTextContents();
    assert.ok(verificationBadges.length >= 5, 'verification pass badges are rendered');
    assert.ok(verificationBadges.every((label) => label.trim() === 'Pass'), 'every rendered verification badge is Pass');
    await page.waitForSelector('[data-repair-apply-audit="1"]', { state: 'attached' });
    for (const copy of appliedBody.backupAttestation.copies) {
      assert.ok(appliedText.includes(copy.backup.relativePath), `backup relative path ${copy.backup.relativePath} rendered`);
      assert.ok(appliedText.includes(copy.sha256), `backup sha256 ${copy.sha256} rendered`);
      assert.ok(appliedText.includes(String(copy.bytes)), `backup bytes ${copy.bytes} rendered`);
    }
    assert.ok(appliedText.includes(`Audit record #${appliedBody.audit.id}`));
    assert.equal(appliedText.includes(tempBase), false, 'the applied view never shows the absolute temp path');
    assert.equal(appliedText.includes(OWNER_SECRET_MARKER), false, 'the applied view never shows the credential marker');
    evidence.checks.apply = {
      httpStatus: 200, outcome: appliedBody.outcome, verified: appliedBody.verified,
      fingerprint: appliedBody.planFingerprint, actions: appliedBody.actions.length,
      allActionsApplied: true, allVerificationPassed: true,
      backupCopies: appliedBody.backupAttestation.copies.length,
      auditStatus: appliedBody.audit.status, auditId: appliedBody.audit.id,
      refreshedPreviewStatus: 'manual', noMutationsRemain: true, absolutePathInUi: false, credentialMarkerLeaked: false,
    };

    // Screenshots: apply report / verification + backup attestation, then the audit list.
    await scrollTo(page, '[data-repair-apply-report="1"]');
    await shot(page, S('applied'));
    await scrollTo(page, '[data-repair-audit="1"]');
    await shot(page, S('applied-audit'));

    // ------------------------------------------------------------------
    // 5. Filesystem postconditions + byte-identical owner DB.
    // ------------------------------------------------------------------
    const finalFixture = fixtureState();
    assert.equal(finalFixture.pid, null, 'stale PID metadata removed');
    assert.equal(finalFixture.lock, null, 'stale lock removed');
    assert.equal(finalFixture.log, null, 'source log rotated away');
    assert.equal(finalFixture.archive, originals.logDigest, 'archive holds the exact original log bytes');
    assert.equal(statSync(logArchivePath).size, originals.logSize);
    assert.equal(finalFixture.oldCache, null, 'expired cache pruned');
    assert.equal(finalFixture.oldTemp, null, 'expired temp pruned');
    assert.equal(finalFixture.freshCache, sha256(originals.freshCache), 'fresh cache untouched');
    assert.equal(finalFixture.freshTemp, sha256(originals.freshTemp), 'fresh temp untouched');
    assert.equal(finalFixture.notes, sha256(originals.notes), 'owner notes unchanged');
    assert.equal(finalFixture.credentials, sha256(originals.credentials), 'owner credentials file unchanged');
    assert.equal(finalFixture.ownerBackup, sha256(originals.ownerBackup), 'pre-existing owner backup unchanged');
    assert.equal(finalFixture.auditDb, true, 'dedicated audit DB exists');

    // Four verified backup copies live only under backupDir/repairs/<key12>/.
    const backupFiles = walkFiles(join(roots.backupDir, 'repairs'));
    assert.equal(backupFiles.length, 4, 'one backup copy per destructive action');
    const expectedBackups = new Map([
      ['local-runtime.json.bak', mutatedPidBytes],
      ['local-runtime.lock.bak', originals.lock],
      ['old-cache.bin.bak', originals.oldCache],
      ['old-scratch.tmp.bak', originals.oldTemp],
    ]);
    const backupEvidence = [];
    for (const path of backupFiles) {
      const rel = relative(roots.backupDir, path).split('\\').join('/');
      assert.match(rel, /^repairs\/[0-9a-f]{12}\/[^/]+\.bak$/, `backup lives under the deterministic relative path: ${rel}`);
      const expected = expectedBackups.get(basename(path));
      assert.ok(expected, `unexpected backup file ${basename(path)}`);
      assert.equal(sha256(readFileSync(path)), sha256(expected), `backup ${basename(path)} preserves the original bytes`);
      backupEvidence.push({ relativePath: rel, bytes: expected.length, sha256: sha256(expected) });
    }
    for (const copy of appliedBody.backupAttestation.copies) {
      assert.equal(relative(roots.backupDir, join(roots.backupDir, copy.backup.relativePath)).split('\\').join('/'), copy.backup.relativePath);
      assert.equal(sha256(readFileSync(join(roots.backupDir, copy.backup.relativePath))), copy.sha256, 'attestation sha256 matches the on-disk backup');
      assert.equal(statSync(join(roots.backupDir, copy.backup.relativePath)).size, copy.bytes);
      assert.equal(copy.verified, true);
    }

    // Owner DB file AND WAL are byte-identical to the pre-preview baseline.
    const finalDb = dbState();
    assert.deepEqual(finalDb, baselineDb, 'the owner DB file/WAL are byte-identical after the full flow');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, baselineMigrations, 'schema migrations unchanged');
    evidence.checks.filesystem = {
      stalePidRemoved: true, staleLockRemoved: true,
      logRotated: true, archiveBytes: originals.logSize, archiveSizeMatchesOriginal: true,
      archiveDigestMatchesOriginalLog: true,
      expiredCachePruned: true, expiredTempPruned: true, freshCacheKept: true, freshTempKept: true,
      ownerNotesUnchanged: true, ownerCredentialsUnchanged: true, ownerBackupUnchanged: true,
      backupCopies: backupEvidence, auditDbSeparate: true,
    };
    evidence.checks.ownerDb = {
      byteIdentical: true, baseline: baselineDb, after: finalDb,
      migrations: baselineMigrations,
      note: 'SHA-256 of the SQLite file + WAL; WAL checkpointed before preview only; -shm excluded',
    };

    // Audit API after the successful apply: newest first, applied + refused.
    const auditAfter = await nodeApi('GET', '/api/v1/repairs/audit?limit=10');
    assert.equal(auditAfter.status, 200);
    assert.equal(auditAfter.body.total, 2, 'one refusal + one applied audit record');
    assert.equal(auditAfter.body.records[0].status, 'applied');
    assert.equal(auditAfter.body.records[0].code, null);
    assert.equal(auditAfter.body.records[0].verified, true);
    assert.equal(auditAfter.body.records[0].actions.length, 5);
    assert.equal(auditAfter.body.records[1].status, 'refused');
    assert.equal(auditAfter.body.records[1].code, 'repair/plan-stale');
    evidence.checks.audit = {
      total: auditAfter.body.total,
      newest: { status: 'applied', code: null, verified: true, actions: 5 },
      previous: { status: 'refused', code: 'repair/plan-stale' },
    };

    // ------------------------------------------------------------------
    // 6. Refresh audit + refresh preview use the real routes.
    // ------------------------------------------------------------------
    const auditRefreshPromise = page.waitForResponse((res) => isRepair(res, '/api/v1/repairs/audit', 'GET'));
    await page.click('#v3-repair-audit-refresh');
    assert.equal((await auditRefreshPromise).status(), 200);
    await page.waitForSelector('[data-repair-audit-status="applied"]', { state: 'attached' });

    const manualRefreshPromise = page.waitForResponse((res) => isRepair(res, '/api/v1/repairs/preview', 'POST'));
    await page.click('#v3-repair-preview');
    assert.equal((await manualRefreshPromise).status(), 200);
    await page.waitForFunction(() => document.querySelector('[data-repair-apply-report]') === null);
    await page.waitForFunction(() => document.querySelector('[data-repair-status]')?.getAttribute('data-repair-status') === 'manual');
    const refreshedText = await modalText(page);
    assert.ok(refreshedText.includes('Manual guidance only'));
    assert.equal(refreshedText.includes('Applied and verified'), false, 'a manual preview refresh starts a new read-only cycle');
    assert.ok(refreshedText.includes('Manual guidance — never automatic (1)'), 'only manual guidance remains after the repairs');
    assert.ok(refreshedText.includes('Repair actions (0)'), 'no mutation action remains after the repairs');
    await scrollModalTop(page);
    await shot(page, S('refreshed-manual'));
    evidence.checks.refresh = { auditGet: 200, previewPost: 200, previewStatus: 'manual', applyReportClearedOnManualRefresh: true };

    // ------------------------------------------------------------------
    // 7. Browser health + request log.
    // ------------------------------------------------------------------
    assert.deepEqual(pageState.pageErrors, [], '0 page errors');
    assert.deepEqual(pageState.requestFailures, [], '0 request failures');
    const preExistingSettingsNoise = ['503 GET /api/v1/updates/status'];
    const unexpectedServerErrors = pageState.serverErrors.filter((line) => line !== '409 POST /api/v1/repairs/apply' && !preExistingSettingsNoise.includes(line));
    assert.deepEqual(unexpectedServerErrors, [], 'only the deliberate 409 (and the pre-existing Settings updates 503) reached HTTP >= 400');
    const expectedConsoleEntries = pageState.consoleErrors.filter((line) => /409/.test(line));
    const preExistingConsoleEntries = pageState.consoleErrors.filter((line) => /503/.test(line));
    const unexpectedConsole = pageState.consoleErrors.filter((line) => !/409|503/.test(line));
    assert.deepEqual(unexpectedConsole, [], 'only the deliberate 409 and the pre-existing updates 503 may log a browser console error');
    assert.deepEqual(pageState.serverErrors.filter((line) => line.includes('/repairs/')), ['409 POST /api/v1/repairs/apply'], 'the only repair error is the deliberate 409');

    const previewRequests = pageState.repairRequests.filter((r) => r.path === '/api/v1/repairs/preview');
    const applyRequests = pageState.repairRequests.filter((r) => r.path === '/api/v1/repairs/apply');
    assert.equal(applyRequests.length, 2, 'exactly two real apply POSTs: the refused stale one and the confirmed success');
    assert.deepEqual(applyRequests[0].body, { planFingerprint: f1, confirm: true, confirmedBy: 'owner' });
    assert.deepEqual(applyRequests[1].body, { planFingerprint: f2, confirm: true, confirmedBy: 'owner' });
    for (const request of applyRequests) {
      assert.deepEqual(Object.keys(request.body).sort(), ['confirm', 'confirmedBy', 'planFingerprint'], 'the apply body is exactly the contract');
      assert.equal(request.body.confirm, true);
      assert.match(request.body.planFingerprint, /^[0-9a-f]{64}$/);
    }
    const previewBodies = previewRequests.map((r) => r.body);
    assert.ok(previewBodies.every((body) => body && typeof body === 'object' && Object.keys(body).length === 0), 'every preview POST body is {}');

    evidence.checks.browserHealth = {
      pageErrors: 0, requestFailures: 0,
      serverErrors: pageState.serverErrors,
      consoleErrors: pageState.consoleErrors,
      expectedConsoleEntries,
      preExistingUnrelated: [...preExistingSettingsNoise, ...preExistingConsoleEntries],
      unexpectedConsoleErrors: [],
      previewPosts: previewRequests.length,
      applyPosts: applyRequests.length,
    };
    evidence.checks.requests = {
      preview: previewRequests.map((r) => ({ method: r.method, path: r.path, body: r.body })),
      apply: applyRequests.map((r) => ({ method: r.method, path: r.path, body: r.body })),
      responses: pageState.repairResponses,
    };

    ui.screenshots = [...new Set(ui.screenshots)];
    evidence.screenshots = [...ui.screenshots];
    evidence.console = {
      pageErrors: [...pageState.pageErrors],
      consoleErrors: [...pageState.consoleErrors],
      expectedConsoleEntries: [...expectedConsoleEntries],
      preExistingUnrelatedEntries: [...preExistingConsoleEntries],
      serverErrors: [...pageState.serverErrors],
      requestFailures: [...pageState.requestFailures],
    };
    evidence.defectsFound = [];
    evidence.observations = [
      'Planner fingerprint scope (pre-existing w88/w89, not a UI defect): appending bytes to an already-oversized rotate-log file does not change the fingerprint (the rotate-log idempotencyKey hashes the log name only). Apply re-observes and archives the current bytes; the stale-plan 409 step therefore rewrites the temp PID metadata to another dead PID (pid is part of the idempotency key).',
      'The Settings view also issues the pre-existing GET /api/v1/updates/status, which returns 503 when SHALL_UPDATE_ROOT is unset in the isolated temp profile. It is unrelated to safe repairs, recorded, and excluded from repair assertions.',
    ];
    evidence.ok = true;
    t.diagnostic(`V64 repair live E2E ok — Chromium ${browser.version()}; preview ${f1.slice(0, 12)}… → 409 stale → fresh apply ${f2.slice(0, 12)}… applied+verified; 4 backups verified; owner DB byte-identical; screenshots ${ui.screenshots.length}`);
  } catch (error) {
    evidence.ok = false;
    const text = String(error && (error.stack || error.message) || error).replaceAll(tempBase, tempBaseLabel);
    evidence.error = text.slice(0, 6000);
    throw error;
  } finally {
    evidence.finishedAt = new Date().toISOString();
    if (pageState) {
      evidence.console = {
        pageErrors: [...pageState.pageErrors],
        consoleErrors: [...pageState.consoleErrors],
        serverErrors: [...pageState.serverErrors],
        requestFailures: [...pageState.requestFailures],
      };
      evidence.checks.browserHealth = evidence.checks.browserHealth || {
        pageErrors: pageState.pageErrors.length, requestFailures: pageState.requestFailures.length,
        serverErrors: [...pageState.serverErrors], consoleErrors: [...pageState.consoleErrors],
      };
    }
    evidence.screenshots = [...new Set(ui.screenshots)];
    try {
      mkdirSync(dirname(evidencePath), { recursive: true });
      writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
    } catch { /* evidence write must not mask the test failure */ }
    try { await browser?.close?.(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => server.close(res)); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
