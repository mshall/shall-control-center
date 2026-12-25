// V6.4 §8 — REAL headless Chromium E2E for Updates & Versions apply/rollback.
//
// Opt-in (default run is a clean skip). From the repo root of this worktree:
//
//   SHALL_V64_UPDATES_E2E=1 \
//   node --test --test-reporter=spec apps/local-runtime/test/v64-updates-apply-e2e.test.js
//
// Optional env:
//   SHALL_PLAYWRIGHT_CORE_PATH              override the playwright-core module dir
//   SHALL_V64_UPDATES_E2E_SCREENSHOT_DIR    default reports/screenshots
//   SHALL_V64_UPDATES_E2E_EVIDENCE          default reports/evidence/v64-updates-apply-e2e-2026-12-22.json
//
// What it proves (real routes, real temp filesystem, no fetch mocks):
//   - boots the real local runtime in-process (temp data dir, :memory: DB,
//     dynamic port, scheduler NOT started) against a temp SHALL_UPDATE_ROOT
//     managed install (1.0.0) and a temp SHALL_UPDATE_SOURCE_DIR candidate
//     (1.1.0, valid sha256 manifest, compatible, data schema 1→1);
//   - opens /v3 → account gear → Settings → Updates & Versions in headless
//     Chromium and drives the real UI: Check now → Preview update → Install
//     update… → Install update now (explicit two-step consent) → success;
//   - verifies installed version 1.1.0 in the UI + GET /api/v1/updates/status,
//     the applied app files, and the owner data file byte-for-byte;
//   - drives Roll back… → Confirm rollback and verifies 1.0.0 is restored
//     (app inventory byte-identical to the initial install) with data intact;
//   - seeds a real prompt after a ready preview (POST /api/v1/prompts, then
//     prompt_runs.status = 'running' via the in-process runtime DB), clicks
//     Install update now: the server-derived activeTasks count (1) blocks the
//     UI with NO POST /api/v1/updates/apply, and a direct consented apply with
//     a client-supplied activeTasks:0 is refused by the engine with
//     active_tasks_running. After clearing the prompt the same UI flow
//     (Preview again → Install update… → Install update now) succeeds; and
//   - asserts every issued consent token never appears in the DOM/page HTML,
//     localStorage/sessionStorage, browser logs or captured server console
//     output; only the preview HTTP responses may carry it (it is issued to
//     the owner UI there) and the apply responses never echo it.
//
// No owner state is used: all SHALL_* env is cleared for the duration and
// restored in finally; temp dirs are removed after the run.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format as formatConsole } from 'node:util';
import * as updateCenter from '../src/updateCenter.js';
import { createUpdateSigningTestKit } from './updateSigningTestKit.js';

const RUN_LIVE = process.env.SHALL_V64_UPDATES_E2E === '1';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const SCREENSHOT_DIR = resolve(
  process.env.SHALL_V64_UPDATES_E2E_SCREENSHOT_DIR || join(REPO_ROOT, 'reports/screenshots'),
);
const EVIDENCE_PATH = resolve(
  process.env.SHALL_V64_UPDATES_E2E_EVIDENCE || join(REPO_ROOT, 'reports/evidence/v64-updates-apply-e2e-2026-12-22.json'),
);

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const candidates = [
    process.env.SHALL_PLAYWRIGHT_CORE_PATH,
    'playwright-core',
    // The existing Playwright install on this workstation (used by earlier UI probes).
    '/tmp/w47-pw/node_modules/playwright-core',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const mod = req(candidate);
      if (mod && mod.chromium) return mod;
    } catch { /* try the next candidate */ }
  }
  return null;
}

const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live updates E2E: set SHALL_V64_UPDATES_E2E=1 (playwright-core is resolved from the root dependency; optional SHALL_PLAYWRIGHT_CORE_PATH)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

// V7.1 P0-12 (SW-484): the owner update routes run behind the fail-closed
// signing gate. Use the same synthetic per-process Ed25519 test kit as the
// other update E2E files; no real key, no production trust and no default is
// introduced. The gate itself stays fully enforced (unsigned candidates 503).
const TEST_SIGNING = createUpdateSigningTestKit({
  keyId: 'w761-v64-updates-apply-key', signerId: 'w761-v64-updates-apply-publisher', teamId: 'TEAM-W761-V64-UPDATES-APPLY',
});
const TEST_TRUST = TEST_SIGNING.updateSigningTrust;

// ---------------------------------------------------------------------------
// Always-on pure regressions for the two updateCenter.js fixes approved by the
// lead after the live browser run reported them (see evidence defects /
// observations): numeric reducer timestamps and the stale activeTasks gate +
// duplicated busy sentence.
// ---------------------------------------------------------------------------
const REG_NOW = Date.parse('2026-12-21T12:00:00.000Z');
const REG_AT = '2026-12-21T12:00:00.000Z';
const REG_TOKEN = 'cd'.repeat(32);
const REG_CANDIDATE = '1.1.0-abcdef123456';
const REG_BACKUP = 'backup-0123456789ab';

function regressionFixtures() {
  const status = {
    ok: true, installId: 'install-reg', version: '1.0.0', channel: 'stable',
    dataSchemaVersion: 1, revision: 0, installedAt: REG_AT, autoInstall: false,
    backupId: null, previousVersion: null,
    stagedCandidates: { stable: [REG_CANDIDATE], beta: [], development: [] },
    backups: [], pendingConsent: false, audit: { count: 1, recent: [] }, activeTasks: 0,
  };
  const check = {
    ok: true, available: true, candidateId: REG_CANDIDATE, channel: 'stable', version: '1.1.0',
    fromVersion: '1.0.0', kind: 'upgrade', manifestDigest: 'd'.repeat(64), artifacts: 1, totalBytes: 12,
    staged: true, autoInstall: false,
  };
  const preview = {
    ok: true, candidateId: REG_CANDIDATE, channel: 'stable', fromVersion: '1.0.0', toVersion: '1.1.0', kind: 'upgrade',
    gates: [
      { id: 'candidate', ok: true, detail: { artifacts: 1, payloadBytes: 12 } },
      { id: 'compatibility', ok: true, detail: { kind: 'upgrade', fromVersion: '1.0.0', toVersion: '1.1.0' } },
      { id: 'activeTasks', ok: true, detail: { activeTasks: 0 } },
      { id: 'disk', ok: true, detail: { availableBytes: 900 * 1024 * 1024, requiredBytes: 100 * 1024 * 1024 } },
      { id: 'backup', ok: true, detail: { backupId: REG_BACKUP, bytes: 50 * 1024 * 1024, includes: ['app', 'data'] } },
    ],
    blockers: [],
    consent: { required: true, token: REG_TOKEN, expiresAt: new Date(REG_NOW + 15 * 60 * 1000).toISOString() },
    backup: { backupId: REG_BACKUP, bytes: 50 * 1024 * 1024, includes: ['app', 'data'] },
    autoInstall: false,
  };
  return { status, check, preview };
}

test('V6.4 regression: numeric reducer/controller `at` values become ISO so Last result shows real UTC time', async () => {
  let state = updateCenter.createUpdateCenterState();
  state = updateCenter.updateCenterReducer(state, {
    type: 'apply/loaded',
    result: { ok: true, candidateId: REG_CANDIDATE, fromVersion: '1.0.0', toVersion: '1.1.0', backupId: REG_BACKUP, dataPreserved: true, dataSchemaVersion: 1, revision: 1, autoInstall: false },
    at: REG_NOW,
  });
  assert.equal(state.lastResult.at, REG_AT, 'epoch-ms at is normalized to an ISO timestamp');
  const html = updateCenter.renderUpdateCenter(state, { now: REG_NOW + 1000 });
  assert.match(html, /data-update-last-result="apply" data-update-outcome="success"/);
  assert.match(html, /2026-12-21 12:00 UTC/);
  assert.equal(html.includes('unknown time'), false, 'the rendered Last result uses the real time');

  // Missing/invalid at keeps the explicit "unknown time" fallback.
  const noAt = updateCenter.updateCenterReducer(updateCenter.createUpdateCenterState(), {
    type: 'apply/loaded',
    result: { ok: true, candidateId: REG_CANDIDATE, fromVersion: '1.0.0', toVersion: '1.1.0', backupId: REG_BACKUP, dataPreserved: true, dataSchemaVersion: 1, revision: 1 },
  });
  assert.equal(noAt.lastResult.at, null);
  assert.match(updateCenter.renderUpdateCenter(noAt, { now: REG_NOW }), /unknown time/);

  // Controller path: its now() returns epoch ms and used to leave at=null.
  const f = regressionFixtures();
  const controller = updateCenter.createUpdateCenterController({
    getStatus: async () => ({ ...f.status }),
    getActiveTasks: async () => 0,
    checkNow: async () => ({ ...f.check }),
    previewUpdate: async () => ({ ...f.preview }),
    now: () => REG_NOW,
  });
  await controller.refresh();
  await controller.checkNow();
  assert.equal(controller.getState().lastResult.at, REG_AT);
  const checkHtml = controller.render();
  assert.match(checkHtml, /Last result — Check now/);
  assert.match(checkHtml, /2026-12-21 12:00 UTC/);
  assert.equal(checkHtml.includes('unknown time'), false);
  await controller.preview();
  assert.equal(controller.getState().lastResult.at, REG_AT);
  assert.equal(controller.render().includes('unknown time'), false);
});

test('V6.4 regression: a refreshed activeTasks count re-labels the shown gate and the busy sentence is not duplicated', () => {
  const f = regressionFixtures();
  let s = updateCenter.createUpdateCenterState();
  s = updateCenter.updateCenterReducer(s, { type: 'status/loaded', result: f.status, at: REG_AT });
  s = updateCenter.updateCenterReducer(s, { type: 'check/loaded', result: f.check, at: REG_AT });
  s = updateCenter.updateCenterReducer(s, { type: 'preview/loaded', result: f.preview, at: REG_AT });
  s = updateCenter.updateCenterReducer(s, { type: 'tasks/set', activeTasks: 0, at: REG_AT });
  s = updateCenter.updateCenterReducer(s, { type: 'confirm/set', value: 'install' });

  const idle = updateCenter.renderUpdateCenter(s, { now: REG_NOW + 1000 });
  assert.match(idle, /data-update-gate="activeTasks" data-update-gate-ok="true"/);
  assert.match(idle, /Ready to install — version 1\.1\.0/);
  assert.match(idle, /data-update-idle-state="idle"/);
  assert.equal((idle.match(/<button\b[^>]*data-update-action="apply"[^>]*>/) ?? [''])[0].includes(' disabled'), false);

  // Server-derived activeTasks refresh: 0 → 1 while the confirmation is open.
  s = updateCenter.updateCenterReducer(s, { type: 'tasks/set', activeTasks: 1, at: REG_AT });
  const busy = updateCenter.renderUpdateCenter(s, { now: REG_NOW + 1000 });
  assert.match(busy, /data-update-gate="activeTasks" data-update-gate-ok="false"/);
  assert.ok(busy.includes('1 active task(s) running — wait until zero.'), 'the gate summary uses the refreshed count');
  assert.equal(busy.includes('No active tasks (verified 0)'), false, 'the stale verified-0 gate copy is gone');
  assert.match(busy, /Install blocked — active tasks are running — version 1\.1\.0/);
  assert.equal(busy.includes('Ready to install'), false);
  assert.match(busy, /data-update-idle-state="busy"/);
  assert.match(busy, /data-update-install-blocked="active-task"/);
  assert.match(busy, /data-update-install-blocked-code="active_tasks_running"/);
  assert.equal((busy.match(/1 active task\(s\) are running/g) ?? []).length, 1, 'the busy sentence is rendered once');
  assert.match(busy, /The install control stays disabled until every active task has finished\./);
  assert.match((busy.match(/<button\b[^>]*data-update-action="apply"[^>]*>/) ?? [''])[0], /\bdisabled\b/);

  // Back to idle: the derived gate, heading and enabled install control recover.
  s = updateCenter.updateCenterReducer(s, { type: 'tasks/set', activeTasks: 0, at: REG_AT });
  const idleAgain = updateCenter.renderUpdateCenter(s, { now: REG_NOW + 1000 });
  assert.match(idleAgain, /data-update-gate="activeTasks" data-update-gate-ok="true"/);
  assert.match(idleAgain, /Ready to install — version 1\.1\.0/);
  assert.match(idleAgain, /data-update-idle-state="idle"/);
  assert.equal((idleAgain.match(/<button\b[^>]*data-update-action="apply"[^>]*>/) ?? [''])[0].includes(' disabled'), false);

  // Unknown current count: the gate/heading say so and never claim verified 0.
  const unknown = updateCenter.renderUpdateCenter(s, { now: REG_NOW + 1000, activeTasks: null });
  assert.match(unknown, /data-update-gate="activeTasks" data-update-gate-ok="false"/);
  assert.ok(unknown.includes('Active-task count unknown — a verified 0 is required.'));
  assert.match(unknown, /Install blocked — active-task count not verified — version 1\.1\.0/);
  assert.equal(unknown.includes('No active tasks (verified 0)'), false);
  assert.match(unknown, /data-update-idle-state="unknown"/);
  assert.match(unknown, /data-update-install-blocked-code="active_tasks_unknown"/);
});

test('V6.4 §8 updates apply + rollback E2E — real headless Chromium, temp runtime and managed install', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();

  // --- Isolate the SHALL_* environment (owner credentials/config never leak in).
  const savedShallEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'v64-updates-apply-e2e@shall.test';
  process.env.SHALL_OWNER_NAME = 'V64 Updates Apply E2E Owner';

  // Capture server-side console output for the consent-token log scan. Every
  // wrapper still forwards to the original console method.
  const serverConsole = [];
  const originalConsole = {};
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
    originalConsole[method] = console[method];
    console[method] = (...args) => {
      try { serverConsole.push({ method, text: formatConsole(...args) }); } catch { /* formatting is best effort */ }
      return originalConsole[method].apply(console, args);
    };
  }

  const { createApp } = await import('../src/app.js');
  const { initializeInstall } = await import('../../../scripts/shall-updates.mjs');
  const { serve } = await import('@hono/node-server');

  const tempBase = mkdtempSync(join(tmpdir(), 'shall-v64-updates-apply-e2e-'));
  const dataDir = join(tempBase, 'runtime-data');
  mkdirSync(dataDir, { recursive: true });
  const installRoot = join(tempBase, 'install');
  const sourceRoot = join(tempBase, 'candidate');

  // --- Real managed-install fixture: 1.0.0 app + owner data.
  const initialAppFiles = {
    'main.js': '// Shall local install 1.0.0\nexport const VERSION = "1.0.0";\n',
    'lib/installed-version.txt': '1.0.0\n',
  };
  const init = initializeInstall({
    root: installRoot, version: '1.0.0', channel: 'stable', dataSchemaVersion: 1, files: initialAppFiles,
  });
  assert.equal(init.ok, true, `initializeInstall: ${JSON.stringify(init)}`);

  const markerPath = join(installRoot, 'app', 'lib', 'installed-version.txt');
  const featurePath = join(installRoot, 'app', 'lib', 'feature.js');
  const mainPath = join(installRoot, 'app', 'main.js');
  const installJsonPath = join(installRoot, 'state', 'install.json');
  const pendingConsentPath = join(installRoot, 'state', 'pending-consent.json');
  const dataFile = join(installRoot, 'data', 'owner', 'notes.txt');
  mkdirSync(dirname(dataFile), { recursive: true });
  const ownerDataText = 'SHALL_OWNER_DATA_SENTINEL=kept-across-update-and-rollback\nsecond line — do not touch\n';
  writeFileSync(dataFile, ownerDataText, 'utf8');
  const dataSha = sha256(readFileSync(dataFile));
  const initialInstallJson = JSON.parse(readFileSync(installJsonPath, 'utf8'));
  const initialMain = readFileSync(mainPath, 'utf8');

  // --- Real local candidate: 1.1.0, valid sha256 manifest, data schema 1→1.
  const candidateMarker = Buffer.from('1.1.0\n');
  const candidateFeature = Buffer.from('export const UPDATE_FEATURE = "v64-updates-apply-e2e";\n');
  mkdirSync(join(sourceRoot, 'payload', 'lib'), { recursive: true });
  writeFileSync(join(sourceRoot, 'payload', 'lib', 'installed-version.txt'), candidateMarker);
  writeFileSync(join(sourceRoot, 'payload', 'lib', 'feature.js'), candidateFeature);
  const manifest = {
    schema: 'shall-update-manifest',
    schemaVersion: 1,
    channel: 'stable',
    version: '1.1.0',
    releasedAt: '2026-12-22T00:00:00.000Z',
    notes: 'V6.4 apply E2E candidate — valid sha256 manifest, data schema 1→1',
    compatibility: { minVersion: '1.0.0', maxVersion: null, allowDowngrade: false, dataSchema: { from: 1, to: 1 } },
    artifacts: [
      {
        path: 'payload/lib/installed-version.txt', target: 'lib/installed-version.txt',
        sha256: sha256(candidateMarker), bytes: candidateMarker.length,
      },
      {
        path: 'payload/lib/feature.js', target: 'lib/feature.js',
        sha256: sha256(candidateFeature), bytes: candidateFeature.length,
      },
    ],
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
  writeFileSync(join(sourceRoot, 'manifest.json'), manifestBytes);
  // Detached signature envelope (synthetic test key) required by the route gate.
  TEST_SIGNING.signCandidate(sourceRoot);
  process.env.SHALL_UPDATE_ROOT = installRoot;
  process.env.SHALL_UPDATE_SOURCE_DIR = sourceRoot;

  let runtime = null;
  let server = null;
  let browser = null;
  let base = '';
  let ws = '';
  let projectId = '';

  const evidence = {
    kind: 'v64-updates-apply-e2e',
    branch: 'swarm/v64-updates-apply-e2e',
    baseCommit: '722a7dd',
    startedAt,
    finishedAt: null,
    ok: false,
    browser: null,
    runtime: { port: null, db: ':memory:', schedulerStarted: false, dataDirIsTemp: true, installRootIsTemp: true, candidateSourceIsTemp: true },
    fixture: {
      installedVersion: '1.0.0', candidateVersion: '1.1.0', candidateId: null,
      manifestSha256: sha256(manifestBytes), channel: 'stable', dataSchemaVersion: 1,
      artifactCount: manifest.artifacts.length, artifactBytes: manifest.artifacts.reduce((n, a) => n + a.bytes, 0),
      ownerDataFile: 'data/owner/notes.txt', ownerDataBytes: Buffer.byteLength(ownerDataText), ownerDataSha256: dataSha,
    },
    checks: {},
    tokenHandling: { issuedTokens: 0, checkpoints: [], responsePathsThatCarriedAToken: [] },
    screenshots: [],
    // Defects found by this real-browser run and fixed in this branch after the
    // lead approved a scope extension for updateCenter.js only (v3-client.js /
    // v3-style.css, owned by w84, were not touched).
    defects: [
      {
        id: 'v64-updates-last-result-unknown-time',
        severity: 'low — cosmetic timestamp text only',
        status: 'FIXED in this branch after lead approval — apps/local-runtime/src/updateCenter.js only',
        summary: 'Settings → Updates & Versions “Last result … unknown time” for check / preview / apply / rollback results in the real UI (before the fix: “Preview ready — consent token issued unknown time”, “Update installed unknown time”, “Rollback complete unknown time”).',
        rootCause: 'apps/local-runtime/src/updateCenter.js: the controller dispatches check/preview/apply/rollback loaded events with `at: now()` (epoch milliseconds number), while updateCenterReducer did `const at = firstString(e.at)` which accepts strings only; lastResult.at became null and formatTimestamp(null) rendered “unknown time”.',
        fix: 'updateCenterReducer now normalizes e.at through toTimeMs() to an ISO string (falling back to firstString for non-time strings, null → “unknown time”). Check/preview/apply/rollback Last result captions now render e.g. “2026-12-21 12:00 UTC”.',
        files: ['apps/local-runtime/src/updateCenter.js'],
        regressionTests: [
          'V6.4 regression: numeric reducer/controller `at` values become ISO so Last result shows real UTC time',
          'live E2E assertions on the check/apply/rollback Last result text',
        ],
        impact: 'No functional impact observed: versions, gates, consent single-use, apply/rollback success and data preservation all behaved correctly; only the “Last result” timestamp caption was unreadable.',
      },
    ],
    observations: [
      {
        id: 'stale-preview-gates-after-active-task-refresh',
        severity: 'low — copy inconsistency, safety behaviour correct',
        status: 'FIXED in this branch after lead approval — apps/local-runtime/src/updateCenter.js only',
        summary: 'After the server activeTasks count changes from 0 to 1, the confirmation panel correctly shows “1 active task(s) are running” and disables Install update now, but the preview-gates list above used to still show “✓ Active tasks — No active tasks (verified 0)”, the heading used to remain “Ready to install — version 1.1.0”, and the busy sentence was rendered twice.',
        fix: 'selectUpdateCenter now re-derives the displayed activeTasks gate from the current server-derived count for a ready preview (ok=false + active_tasks_running/unknown + “N active task(s) running — wait until zero.”), the preview heading switches to “Install blocked — active tasks are running” (or “active-task count not verified”), and the confirmation alert uses distinct copy instead of repeating the busy sentence (the data-update-idle-state="busy" paragraph remains).',
        files: ['apps/local-runtime/src/updateCenter.js'],
        regressionTests: [
          'V6.4 regression: a refreshed activeTasks count re-labels the shown gate and the busy sentence is not duplicated',
          'live E2E assertions after the active-task block and after the fresh idle preview',
        ],
        impact: 'The actual apply action was already blocked and the server gate also refused; the change only makes the shown gate/heading/warning consistent — see screenshot 08 after the fix.',
      },
    ],
    limits: [
      'Headless Chromium only (1440×900 desktop viewport); no physical keyboard/mouse, screen reader, native WKWebView or real display scaling pass.',
      'The active-task gate scenario seeds a queued prompt through the real POST /api/v1/prompts route and then sets its prompt_runs.status to running through the in-process temp :memory: DB handle; no real scheduler/worker was started. The task is later set to completed to unblock.',
      'Preview/apply/rollback are all driven through the real HTTP routes and the real update engine; the direct API apply while active is an additional server-gate probe and deliberately consumes the preview token (a fresh preview is taken before the final apply).',
      'Rollback across a data-schema change, disk-gate refusal, tampered artifacts and crash recovery remain covered by v64-updates.test.js / v65-plugin-update-api.test.js — this E2E uses a compatible 1→1 update.',
      'No downloader/signer exists: the candidate is a temp local directory with a valid sha256 manifest, per the V6.4 local-update contract.',
      'Screenshots are captured with a temporary 1440×2400 viewport scrolled to the Updates & Versions card (the card lives in the inner #v3-view scroll container, so an element screenshot cannot stitch it); the interactive viewport is 1440×900.',
      'The browser test writes reports/screenshots/v64-updates-apply-e2e-*.png and reports/evidence/v64-updates-apply-e2e-2026-12-22.json only when it runs (opt-in); a default run only skips.',
    ],
  };

  try {
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false, updateSigningTrust: TEST_TRUST });
    ws = runtime.bootstrap.workspaceId;
    server = serve({ fetch: runtime.app.fetch, port: 0, hostname: '127.0.0.1' });
    await once(server, 'listening');
    const port = server.address().port;
    base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    const requestJson = async (path, { method = 'GET', body } = {}) => {
      const res = await fetch(base + path, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let json = null;
      try { json = await res.json(); } catch { /* non-JSON */ }
      return { status: res.status, body: json };
    };
    const getUpdatesStatus = async () => {
      const res = await requestJson('/api/v1/updates/status');
      assert.equal(res.status, 200, `GET /api/v1/updates/status returned ${res.status}`);
      assert.equal(res.body?.ok, true, `updates status ok (code=${res.body?.code ?? 'none'})`);
      return res.body;
    };

    const projectRes = await requestJson('/api/v1/projects', { method: 'POST', body: { workspaceId: ws, name: 'V64 Updates Apply E2E Project' } });
    assert.equal(projectRes.status, 201, `project create status ${projectRes.status}`);
    projectId = projectRes.body.project.id;

    browser = await chromium.launch({ headless: true });
    evidence.browser = { name: 'chromium', version: browser.version(), headless: true, viewport: { width: 1440, height: 900 }, screenshotViewport: { width: 1440, height: 2400 } };
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const page = await context.newPage();

    const consoleMessages = [];
    const pageErrors = [];
    const requestFailures = [];
    const serverErrors = [];
    const updatesRequests = [];
    const applyPostRequests = [];
    const updatesResponseTexts = [];
    const responseReadPromises = [];

    page.on('console', (msg) => { consoleMessages.push({ type: msg.type(), text: msg.text() }); });
    page.on('pageerror', (err) => { pageErrors.push(String(err?.message || err)); });
    page.on('requestfailed', (req) => { requestFailures.push(`${req.method()} ${new URL(req.url()).pathname} ${req.failure()?.errorText || ''}`); });
    page.on('request', (req) => {
      try {
        const u = new URL(req.url());
        if (req.method() === 'POST' && u.pathname === '/api/v1/updates/apply') applyPostRequests.push({ at: Date.now() });
      } catch { /* ignore non-URLs */ }
    });
    page.on('response', (res) => {
      try {
        const u = new URL(res.url());
        if (res.status() >= 400) serverErrors.push(`${res.status()} ${u.pathname}`);
        if (u.pathname.startsWith('/api/v1/updates/')) {
          updatesRequests.push({ method: res.request().method(), path: u.pathname, status: res.status() });
          const read = res.text()
            .then((text) => { updatesResponseTexts.push({ path: u.pathname, status: res.status(), text }); })
            .catch(() => { /* body unavailable — endpoint-only scan still holds */ });
          responseReadPromises.push(read);
        }
      } catch { /* ignore non-URLs */ }
    });

    // ---- consent-token leak accounting (never print a token value) ----
    const tokens = new Set();
    const assertNoTokenLeak = async (checkpoint) => {
      const tokenList = [...tokens];
      const probe = await page.evaluate((list) => {
        const dom = document.documentElement.outerHTML;
        const ls = JSON.stringify(Object.assign({}, localStorage));
        const ss = JSON.stringify(Object.assign({}, sessionStorage));
        return {
          dom: list.filter((token) => dom.includes(token)).length,
          localStorage: list.filter((token) => ls.includes(token)).length,
          sessionStorage: list.filter((token) => ss.includes(token)).length,
        };
      }, tokenList);
      await Promise.allSettled(responseReadPromises);
      const browserLogs = consoleMessages.map((m) => m.text).join('\n');
      const pageErrText = pageErrors.join('\n');
      const serverText = serverConsole.map((m) => m.text).join('\n');
      const carrying = [...new Set(updatesResponseTexts.filter((r) => tokenList.some((token) => r.text.includes(token))).map((r) => r.path))].sort();
      const counts = {
        checkpoint,
        tokensIssued: tokenList.length,
        dom: probe.dom,
        localStorage: probe.localStorage,
        sessionStorage: probe.sessionStorage,
        browserConsole: tokenList.filter((token) => browserLogs.includes(token)).length,
        pageErrors: tokenList.filter((token) => pageErrText.includes(token)).length,
        serverConsole: tokenList.filter((token) => serverText.includes(token)).length,
      };
      for (const key of ['dom', 'localStorage', 'sessionStorage', 'browserConsole', 'pageErrors', 'serverConsole']) {
        assert.equal(counts[key], 0, `${checkpoint}: consent token found in ${key}`);
      }
      assert.deepEqual(carrying, tokenList.length ? ['/api/v1/updates/preview'] : [],
        `${checkpoint}: only the preview response may deliver the consent token (found: ${JSON.stringify(carrying)})`);
      evidence.tokenHandling.checkpoints.push(counts);
      evidence.tokenHandling.responsePathsThatCarriedAToken = carrying;
      return counts;
    };

    // ---- screenshot helpers ----
    // The Updates card lives inside #v3-view (an inner scroll container), so
    // Playwright's element screenshot cannot stitch it (it leaves blank bands).
    // Capture a temporary 1440×2400 viewport scrolled to the card instead — one
    // real screenshot of the whole Settings → Updates & Versions state.
    const shot = async (name) => {
      mkdirSync(SCREENSHOT_DIR, { recursive: true });
      const file = join(SCREENSHOT_DIR, name);
      await page.setViewportSize({ width: 1440, height: 2400 });
      await page.evaluate(() => {
        const el = document.querySelector('#v3-updates-mount');
        if (el) {
          el.style.scrollMarginTop = '92px';
          el.scrollIntoView({ block: 'start', behavior: 'instant' });
        }
      });
      await page.waitForTimeout(200);
      await page.screenshot({ path: file, timeout: 30000 });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForTimeout(100);
      evidence.screenshots.push(name);
      return file;
    };

    // ---- UI readers ----
    const readUpdateUi = () => page.evaluate(() => {
      const root = document.querySelector('#v3-updates-mount');
      if (!root) return null;
      const text = (sel) => root.querySelector(sel)?.innerText?.trim() ?? null;
      const attr = (sel, name) => root.querySelector(sel)?.getAttribute(name) ?? null;
      const apply = root.querySelector('[data-update-action="apply"]');
      return {
        installedVersion: text('[data-update-installed-version]'),
        installedChannel: text('[data-update-installed-channel]'),
        dataSchema: text('[data-update-data-schema]'),
        revision: text('[data-update-revision]'),
        autoInstallDisabled: root.querySelectorAll('[data-update-auto-install="disabled"]').length,
        toggleControlCount: root.querySelectorAll('input[type=checkbox], input[type=radio], [role=switch]').length,
        previewAttr: attr('[data-update-preview]', 'data-update-preview'),
        previewCode: attr('[data-update-preview]', 'data-update-code'),
        confirm: attr('[data-update-confirm]', 'data-update-confirm'),
        idleState: attr('[data-update-idle-state]', 'data-update-idle-state'),
        installBlocked: attr('[data-update-install-blocked]', 'data-update-install-blocked'),
        installBlockedCode: attr('[data-update-install-blocked-code]', 'data-update-install-blocked-code'),
        applyDisabled: apply ? apply.disabled : null,
        rollbackAvailable: attr('[data-update-rollback]', 'data-update-rollback-available'),
        lastResultAction: attr('[data-update-last-result]', 'data-update-last-result'),
        outcome: attr('[data-update-outcome]', 'data-update-outcome'),
        consentResult: text('[data-update-consent-result]'),
      };
    });
    const waitInstalled = (version, timeout = 30000) => page.waitForFunction(
      (v) => document.querySelector('#v3-updates-mount [data-update-installed-version]')?.innerText.trim() === v,
      version, { timeout },
    );
    const waitMountText = (needle, timeout = 30000) => page.waitForFunction(
      (n) => (document.querySelector('#v3-updates-mount')?.innerText || '').includes(n), needle, { timeout },
    );
    const clickForUpdatesPost = async (pathname, clickFn) => {
      const responsePromise = page.waitForResponse(
        (res) => { try { return new URL(res.url()).pathname === pathname && res.request().method() === 'POST'; } catch { return false; } },
        { timeout: 60000 },
      );
      await clickFn();
      const response = await responsePromise;
      const text = await response.text();
      return { status: response.status(), text, body: JSON.parse(text) };
    };
    const headers = { 'content-type': 'application/json' };
    const rawPost = async (pathname, body) => {
      const res = await fetch(base + pathname, { method: 'POST', headers, body: JSON.stringify(body) });
      const text = await res.text();
      return { status: res.status, text, body: JSON.parse(text) };
    };

    // =====================================================================
    // A. Boot → Settings → Updates & Versions (real 1.0.0 install)
    // =====================================================================
    const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}`;
    await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await page.waitForFunction(() => (document.querySelector('#v3-account-button')?.innerText || '').includes('Local workspace'), null, { timeout: 30000 });
    await page.locator('#v3-account-gear').click();
    await page.waitForSelector('#v3-updates-mount [data-update-installed-version]', { timeout: 30000 });
    await waitInstalled('1.0.0');
    await page.waitForSelector('#v3-updates-mount [data-update-action="check"]:not([disabled])', { timeout: 30000 });

    const initialStatus = await getUpdatesStatus();
    assert.equal(initialStatus.version, '1.0.0');
    assert.equal(initialStatus.activeTasks, 0);
    assert.equal(initialStatus.backupId, null);
    assert.equal(initialStatus.autoInstall, false);
    assert.equal(initialStatus.pendingConsent, false);

    let ui = await readUpdateUi();
    assert.equal(ui.installedVersion, '1.0.0');
    assert.equal(ui.autoInstallDisabled, 1, 'automatic installation is shown disabled');
    assert.equal(ui.toggleControlCount, 0, 'there is no auto-install toggle');
    const initialMountText = await page.locator('#v3-updates-mount').innerText();
    assert.match(initialMountText, /Updates & Versions/);
    assert.match(initialMountText, /Installed version/i);
    assert.match(initialMountText, /Automatic installation/);
    assert.match(initialMountText, /Disabled — automatic installation is not supported/);

    await shot('v64-updates-apply-e2e-01-settings-installed-1.0.0.png');
    evidence.checks.initial = {
      uiInstalledVersion: ui.installedVersion, statusVersion: initialStatus.version,
      dataSchemaVersion: initialStatus.dataSchemaVersion, revision: initialStatus.revision,
      activeTasks: initialStatus.activeTasks, autoInstallDisabled: ui.autoInstallDisabled,
      autoInstallToggleCount: ui.toggleControlCount,
    };

    // =====================================================================
    // B. Check now → candidate 1.1.0 staged (valid sha256 manifest)
    // =====================================================================
    const checkResult = await clickForUpdatesPost('/api/v1/updates/check', () => page.locator('#v3-updates-mount [data-update-action="check"]').click());
    const checkBody = checkResult.body;
    assert.equal(checkResult.status, 200);
    assert.equal(checkBody.ok, true);
    assert.equal(checkBody.available, true, 'the temp candidate is available');
    assert.equal(checkBody.version, '1.1.0');
    assert.equal(checkBody.kind, 'upgrade');
    assert.equal(checkBody.staged, true);
    assert.equal(checkBody.autoInstall, false);
    assert.equal(checkBody.activeTasks, 0);
    assert.match(String(checkBody.candidateId), /^1\.1\.0-[0-9a-f]{12}$/);
    const candidateId = checkBody.candidateId;
    evidence.fixture.candidateId = candidateId;
    await waitMountText('Update available');
    ui = await readUpdateUi();
    assert.equal(ui.installedVersion, '1.0.0', 'Check now does not install anything');
    // Approved timestamp fix: the controller passes epoch ms; the reducer now
    // normalizes it to ISO so "Last result" renders a real UTC time.
    const checkLastResultText = await page.locator('#v3-updates-mount [data-update-last-result="check"]').innerText();
    assert.match(checkLastResultText, /Update available — 1\.1\.0 is staged/);
    assert.match(checkLastResultText, /\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
    assert.equal(checkLastResultText.includes('unknown time'), false, 'Last result shows a real UTC time after the timestamp fix');
    await shot('v64-updates-apply-e2e-02-check-available-1.1.0.png');
    evidence.checks.checkNow = {
      ok: checkBody.ok, available: checkBody.available, version: checkBody.version, kind: checkBody.kind,
      staged: checkBody.staged, autoInstall: checkBody.autoInstall, activeTasks: checkBody.activeTasks,
      candidateId, artifacts: checkBody.artifacts, totalBytes: checkBody.totalBytes,
      manifestDigest: checkBody.manifestDigest, installedVersionStill: ui.installedVersion,
      lastResultTimestampRendered: true,
    };

    // =====================================================================
    // C. Preview → ready + one-time consent token (kept out of the DOM)
    // =====================================================================
    const preview1 = await clickForUpdatesPost('/api/v1/updates/preview', () =>
      page.locator('#v3-updates-mount [data-update-action="preview"]:not([disabled])').first().click());
    const preview1Body = preview1.body;
    assert.equal(preview1.status, 200);
    assert.equal(preview1Body.ok, true, `preview ok (code=${preview1Body.code ?? 'none'})`);
    assert.equal(preview1Body.activeTasks, 0);
    assert.equal(preview1Body.candidateId, candidateId);
    assert.equal(preview1Body.toVersion, '1.1.0');
    assert.ok(Array.isArray(preview1Body.gates) && preview1Body.gates.length >= 4, 'preview returned gates');
    assert.ok(preview1Body.gates.every((g) => g.ok === true), 'all preview gates passed for the idle install');
    const activeGate1 = preview1Body.gates.find((g) => g.id === 'activeTasks');
    assert.equal(activeGate1?.ok, true);
    assert.equal(preview1Body.consent?.required, true);
    const token1 = preview1Body.consent?.token;
    assert.match(String(token1), /^[0-9a-f]{64}$/, 'preview returns a 64-hex one-time consent token to the owner UI');
    tokens.add(token1);
    assert.equal(existsSync(pendingConsentPath), true, 'preview persisted the pending consent (engine state)');
    await page.waitForSelector('#v3-updates-mount [data-update-preview="ready"]', { timeout: 30000 });
    await waitMountText('Ready to install');
    assert.equal(await page.locator('#v3-updates-mount [data-update-consent]').getAttribute('data-update-consent'), 'hidden');
    const previewText1 = await page.locator('#v3-updates-mount').innerText();
    assert.match(previewText1, /One-time consent token issued/);
    ui = await readUpdateUi();
    assert.equal(ui.previewAttr, 'ready');
    assert.equal(ui.installedVersion, '1.0.0', 'preview does not install anything');
    const gateIds1 = await page.locator('#v3-updates-mount [data-update-gate]').evaluateAll((els) => els.map((e) => e.getAttribute('data-update-gate')));
    assert.ok(gateIds1.includes('activeTasks'), 'the UI shows the activeTasks gate');
    await assertNoTokenLeak('after-preview');
    await shot('v64-updates-apply-e2e-03-preview-ready.png');
    evidence.checks.preview = {
      ok: preview1Body.ok, activeTasks: preview1Body.activeTasks, candidateId: preview1Body.candidateId,
      toVersion: preview1Body.toVersion, gates: preview1Body.gates.map((g) => ({ id: g.id, ok: g.ok })),
      uiPreview: ui.previewAttr, uiGateIds: gateIds1, pendingConsentPersisted: true,
      consentExpiresAt: preview1Body.consent?.expiresAt ?? null, consentTokenLength: String(token1).length,
      tokenInDomAfterPreview: false,
    };

    // =====================================================================
    // D. Explicit two-step install: Install update… → Install update now
    // =====================================================================
    await page.locator('#v3-updates-mount [data-update-action="ask-install"]').click();
    await page.waitForSelector('#v3-updates-mount [data-update-confirm="install"]', { timeout: 15000 });
    ui = await readUpdateUi();
    assert.equal(ui.confirm, 'install');
    assert.equal(ui.idleState, 'idle', 'active tasks are a server-derived verified 0');
    assert.equal(ui.installBlocked, 'none');
    assert.equal(ui.applyDisabled, false);
    const confirmText1 = await page.locator('#v3-updates-mount [data-update-confirm="install"]').innerText();
    assert.match(confirmText1, /Confirm update to 1\.1\.0/);
    assert.match(confirmText1, /Install update now/);
    assert.match(confirmText1, /Rollback warning/);
    const statusBeforeApply1 = await getUpdatesStatus();
    assert.equal(statusBeforeApply1.version, '1.0.0');
    assert.equal(statusBeforeApply1.activeTasks, 0);
    await assertNoTokenLeak('after-confirm');
    await shot('v64-updates-apply-e2e-04-confirm-install.png');
    evidence.checks.confirm = {
      step1Action: 'ask-install', step2Action: 'apply', confirmationOpen: true,
      idleState: ui.idleState, installBlocked: ui.installBlocked, applyEnabled: ui.applyDisabled === false,
      serverDerivedActiveTasks: statusBeforeApply1.activeTasks,
    };

    const revisionBeforeApply = statusBeforeApply1.revision;
    const apply1 = await clickForUpdatesPost('/api/v1/updates/apply', () => page.locator('#v3-updates-mount [data-update-action="apply"]').click());
    const apply1Body = apply1.body;
    assert.equal(apply1.status, 200);
    assert.equal(apply1Body.ok, true, `apply ok (code=${apply1Body.code ?? 'none'})`);
    assert.equal(apply1Body.fromVersion, '1.0.0');
    assert.equal(apply1Body.toVersion, '1.1.0');
    assert.equal(apply1Body.dataPreserved, true);
    assert.equal(apply1Body.autoInstall, false);
    assert.ok(Array.isArray(apply1Body.appliedFiles) && apply1Body.appliedFiles.includes('lib/installed-version.txt'));
    assert.equal(apply1.text.includes(token1), false, 'the apply response never echoes the consent token');
    const backupId = apply1Body.backupId;

    await waitInstalled('1.1.0');
    await page.waitForSelector('#v3-updates-mount [data-update-last-result="apply"][data-update-outcome="success"]', { timeout: 30000 });
    await page.waitForSelector('#v3-updates-mount [data-update-action="ask-rollback"]:not([disabled])', { timeout: 30000 });
    ui = await readUpdateUi();
    assert.equal(ui.installedVersion, '1.1.0', 'installed version changed in the UI');
    assert.equal(ui.lastResultAction, 'apply');
    assert.equal(ui.outcome, 'success');
    assert.equal(ui.rollbackAvailable, 'true');
    assert.match(String(ui.consentResult), /accepted/, 'the one-time consent token was accepted/consumed');
    const applyLastResultText = await page.locator('#v3-updates-mount [data-update-last-result="apply"]').innerText();
    assert.match(applyLastResultText, /Update installed/);
    assert.match(applyLastResultText, /\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
    assert.equal(applyLastResultText.includes('unknown time'), false, 'Last result shows a real UTC time after apply');

    const statusAfterApply1 = await getUpdatesStatus();
    assert.equal(statusAfterApply1.version, '1.1.0', 'installed version changed in GET /api/v1/updates/status');
    assert.equal(statusAfterApply1.activeTasks, 0);
    assert.equal(statusAfterApply1.backupId, backupId);
    assert.equal(statusAfterApply1.previousVersion, '1.0.0');
    assert.equal(statusAfterApply1.revision, revisionBeforeApply + 1);
    assert.equal(statusAfterApply1.pendingConsent, false);
    const installJsonAfterApply = JSON.parse(readFileSync(installJsonPath, 'utf8'));
    assert.equal(installJsonAfterApply.version, '1.1.0');
    assert.equal(readFileSync(markerPath, 'utf8'), '1.1.0\n', 'applied marker file is 1.1.0');
    assert.equal(sha256(readFileSync(featurePath)), sha256(candidateFeature), 'feature artifact matches the manifest sha256');
    assert.equal(readFileSync(mainPath, 'utf8'), initialMain, 'non-target app file is carried over unchanged');
    assert.equal(sha256(readFileSync(dataFile)), dataSha, 'owner data file is byte-identical after apply');
    assert.equal(readFileSync(dataFile, 'utf8'), ownerDataText);
    assert.equal(existsSync(pendingConsentPath), false, 'the consent was consumed by the successful apply');
    await assertNoTokenLeak('after-apply');
    await shot('v64-updates-apply-e2e-05-applied-1.1.0.png');
    evidence.checks.apply = {
      ok: apply1Body.ok, fromVersion: apply1Body.fromVersion, toVersion: apply1Body.toVersion,
      backupId, dataPreserved: apply1Body.dataPreserved, appliedFiles: apply1Body.appliedFiles,
      revisionBefore: revisionBeforeApply, revisionAfter: statusAfterApply1.revision,
      uiInstalledVersion: ui.installedVersion, statusVersion: statusAfterApply1.version,
      markerFile: readFileSync(markerPath, 'utf8').trim(), featureSha256: sha256(readFileSync(featurePath)),
      nonTargetFileUnchanged: true, ownerDataSha256Unchanged: true, pendingConsentAfterApply: false,
      applyResponseEchoedToken: false, consentResult: ui.consentResult,
      lastResultTimestampRendered: true,
    };

    // =====================================================================
    // E. Explicit Rollback confirm → success: app restored, data intact
    // =====================================================================
    await page.locator('#v3-updates-mount [data-update-action="ask-rollback"]').click();
    await page.waitForSelector('#v3-updates-mount [data-update-confirm="rollback"]', { timeout: 15000 });
    ui = await readUpdateUi();
    assert.equal(ui.confirm, 'rollback');
    const rollbackConfirmText = await page.locator('#v3-updates-mount [data-update-confirm="rollback"]').innerText();
    assert.match(rollbackConfirmText, /Confirm rollback to 1\.0\.0/);
    assert.match(rollbackConfirmText, /Confirm rollback/);
    assert.match(await page.locator('#v3-updates-mount').innerText(), /Rollback is never automatic/);
    await shot('v64-updates-apply-e2e-06-rollback-confirm.png');

    const rollback1 = await clickForUpdatesPost('/api/v1/updates/rollback', () => page.locator('#v3-updates-mount [data-update-action="rollback"]').click());
    const rollback1Body = rollback1.body;
    assert.equal(rollback1.status, 200);
    assert.equal(rollback1Body.ok, true, `rollback ok (code=${rollback1Body.code ?? 'none'})`);
    assert.equal(rollback1Body.fromVersion, '1.1.0');
    assert.equal(rollback1Body.toVersion, '1.0.0');
    assert.equal(rollback1Body.backupId, backupId);
    assert.equal(rollback1Body.dataPreserved, true);

    await waitInstalled('1.0.0');
    await page.waitForSelector('#v3-updates-mount [data-update-last-result="rollback"][data-update-outcome="success"]', { timeout: 30000 });
    ui = await readUpdateUi();
    assert.equal(ui.installedVersion, '1.0.0', 'rollback restored the UI installed version');
    assert.equal(ui.rollbackAvailable, 'false', 'no backup is recorded after rollback');
    const rollbackLastResultText = await page.locator('#v3-updates-mount [data-update-last-result="rollback"]').innerText();
    assert.match(rollbackLastResultText, /Rollback complete/);
    assert.match(rollbackLastResultText, /\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
    assert.equal(rollbackLastResultText.includes('unknown time'), false, 'Last result shows a real UTC time after rollback');
    const statusAfterRollback = await getUpdatesStatus();
    assert.equal(statusAfterRollback.version, '1.0.0');
    assert.equal(statusAfterRollback.backupId, null);
    assert.equal(statusAfterRollback.activeTasks, 0);
    assert.equal(statusAfterRollback.revision, rollback1Body.revision);
    const installJsonAfterRollback = JSON.parse(readFileSync(installJsonPath, 'utf8'));
    assert.deepEqual(installJsonAfterRollback.files, initialInstallJson.files, 'rollback restored the app inventory byte-identically');
    assert.equal(readFileSync(markerPath, 'utf8'), '1.0.0\n');
    assert.equal(existsSync(featurePath), false, 'the updated feature file is gone after rollback');
    assert.equal(readFileSync(mainPath, 'utf8'), initialMain);
    assert.equal(sha256(readFileSync(dataFile)), dataSha, 'owner data is intact after rollback');
    assert.equal(readFileSync(dataFile, 'utf8'), ownerDataText);
    await shot('v64-updates-apply-e2e-07-rolled-back-1.0.0.png');
    evidence.checks.rollback = {
      ok: rollback1Body.ok, fromVersion: rollback1Body.fromVersion, toVersion: rollback1Body.toVersion,
      backupId, dataPreserved: rollback1Body.dataPreserved, restoredFiles: rollback1Body.restoredFiles,
      revisionAfter: statusAfterRollback.revision, uiInstalledVersion: ui.installedVersion,
      statusVersion: statusAfterRollback.version, appInventoryEqualsInitial: true,
      ownerDataSha256Unchanged: true, confirmationStep: true, featureFileAfterRollback: false,
      lastResultTimestampRendered: true,
    };

    // =====================================================================
    // F. activeTasks > 0 blocks apply (server-derived count; seeded running prompt)
    // =====================================================================
    await page.waitForSelector('#v3-updates-mount [data-update-action="check"]:not([disabled])', { timeout: 30000 });
    const check2 = await clickForUpdatesPost('/api/v1/updates/check', () => page.locator('#v3-updates-mount [data-update-action="check"]').click());
    assert.equal(check2.body.ok, true);
    assert.equal(check2.body.available, true);
    assert.equal(check2.body.version, '1.1.0');
    await waitMountText('Update available');

    const preview2 = await clickForUpdatesPost('/api/v1/updates/preview', () =>
      page.locator('#v3-updates-mount [data-update-action="preview"]:not([disabled])').first().click());
    const preview2Body = preview2.body;
    assert.equal(preview2Body.ok, true, `preview 2 ok (code=${preview2Body.code ?? 'none'})`);
    assert.equal(preview2Body.activeTasks, 0);
    const token2 = preview2Body.consent?.token;
    assert.match(String(token2), /^[0-9a-f]{64}$/);
    tokens.add(token2);
    await page.waitForSelector('#v3-updates-mount [data-update-preview="ready"]', { timeout: 30000 });
    await waitMountText('Ready to install');
    await assertNoTokenLeak('after-preview-2');

    await page.locator('#v3-updates-mount [data-update-action="ask-install"]').click();
    await page.waitForSelector('#v3-updates-mount [data-update-confirm="install"]', { timeout: 15000 });
    ui = await readUpdateUi();
    assert.equal(ui.idleState, 'idle');
    assert.equal(ui.applyDisabled, false, 'idle confirmation is enabled before the task is seeded');

    // Seed a real prompt row (queued via the public API), then make it a running
    // prompt in the same in-process temp DB the server active-task probe reads.
    const promptRes = await requestJson('/api/v1/prompts', {
      method: 'POST',
      body: { projectId, promptText: 'V64 updates apply E2E: simulated active task must block apply' },
    });
    assert.equal(promptRes.status, 201, `prompt create status ${promptRes.status}`);
    const promptId = promptRes.body.id;
    assert.ok(promptId, 'prompt id returned');
    const seededQueued = runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(promptId);
    assert.equal(seededQueued?.status, 'queued');
    runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(promptId);
    assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(promptId)?.status, 'running');

    const statusWithActiveTask = await getUpdatesStatus();
    assert.equal(statusWithActiveTask.activeTasks, 1, 'the server-derived activeTasks count sees the running prompt');
    assert.equal(statusWithActiveTask.version, '1.0.0');

    const applyRequestsBeforeBlock = applyPostRequests.length;
    await page.locator('#v3-updates-mount [data-update-action="apply"]').click();
    await page.waitForSelector('#v3-updates-mount [data-update-install-blocked-code="active_tasks_running"]', { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('#v3-updates-mount [data-update-idle-state]')?.getAttribute('data-update-idle-state') === 'busy', null, { timeout: 15000 });
    await page.waitForTimeout(250);
    ui = await readUpdateUi();
    assert.equal(ui.idleState, 'busy');
    assert.equal(ui.installBlocked, 'active-task');
    assert.equal(ui.installBlockedCode, 'active_tasks_running');
    assert.equal(ui.applyDisabled, true, 'the install button is disabled once the fresh server count is 1');
    assert.equal(applyPostRequests.length, applyRequestsBeforeBlock, 'the UI blocked BEFORE any POST /api/v1/updates/apply');
    const blockedMountText = await page.locator('#v3-updates-mount').innerText();
    assert.match(blockedMountText, /1 active task\(s\) are running/);
    // Approved stale-gate/duplicate-sentence fixes (updateCenter.js only): the
    // activeTasks gate now follows the refreshed server-derived count, the
    // heading reflects the block, and the busy sentence is rendered once.
    assert.equal((blockedMountText.match(/1 active task\(s\) are running/g) ?? []).length, 1, 'the busy sentence is rendered once after the fix');
    const blockedGate = page.locator('#v3-updates-mount [data-update-gate="activeTasks"]');
    assert.equal(await blockedGate.getAttribute('data-update-gate-ok'), 'false', 'the shown activeTasks gate is derived from the refreshed server count');
    assert.match(await blockedGate.innerText(), /1 active task\(s\) running — wait until zero\./);
    assert.equal(blockedMountText.includes('No active tasks (verified 0)'), false, 'stale verified-0 gate copy is gone');
    assert.match(blockedMountText, /Install blocked — active tasks are running — version 1\.1\.0/);
    assert.equal(await page.locator('#v3-updates-mount [data-update-installed-version]').innerText().then((s) => s.trim()), '1.0.0');
    const statusAfterUiBlock = await getUpdatesStatus();
    assert.equal(statusAfterUiBlock.version, '1.0.0');
    assert.equal(statusAfterUiBlock.activeTasks, 1);
    assert.equal(JSON.parse(readFileSync(installJsonPath, 'utf8')).version, '1.0.0');
    await shot('v64-updates-apply-e2e-08-active-task-blocked.png');

    // Server-side enforcement, independent of the UI: a client-supplied
    // activeTasks:0 is ignored; the server-derived count 1 refuses the apply.
    const rawApplyWithActive = await rawPost('/api/v1/updates/apply', { consentToken: token2, activeTasks: 0 });
    assert.equal(rawApplyWithActive.status, 200);
    assert.equal(rawApplyWithActive.body.ok, false);
    assert.equal(rawApplyWithActive.body.code, 'active_tasks_running');
    assert.equal(rawApplyWithActive.body.autoInstall, false);
    assert.equal(rawApplyWithActive.text.includes(token2), false, 'the refusal response never echoes the consent token');
    const statusAfterServerBlock = await getUpdatesStatus();
    assert.equal(statusAfterServerBlock.version, '1.0.0', 'the server gate refused the apply: version unchanged');
    assert.equal(statusAfterServerBlock.activeTasks, 1);
    assert.equal(JSON.parse(readFileSync(installJsonPath, 'utf8')).version, '1.0.0');
    assert.equal(readFileSync(markerPath, 'utf8'), '1.0.0\n');
    assert.equal(existsSync(pendingConsentPath), false, 'the refused apply consumed its consent token (single-use)');
    assert.equal(sha256(readFileSync(dataFile)), dataSha);

    // Clear the active task (temp DB fixture), confirm the server probe reads 0.
    runtime.db.prepare("UPDATE prompt_runs SET status = 'completed', completed_at = ? WHERE id = ?").run(new Date().toISOString(), promptId);
    assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(promptId)?.status, 'completed');
    const statusAfterClear = await getUpdatesStatus();
    assert.equal(statusAfterClear.activeTasks, 0);
    assert.equal(statusAfterClear.version, '1.0.0');

    evidence.checks.activeTaskGate = {
      seededPromptId: promptId,
      promptCreatedVia: 'POST /api/v1/prompts (status queued)',
      promptStatusAfterSeed: 'running',
      serverActiveTasksAfterSeed: statusWithActiveTask.activeTasks,
      uiIdleStateBeforeClick: 'idle',
      uiIdleStateAfterClick: ui.idleState,
      uiInstallBlocked: ui.installBlocked,
      uiInstallBlockedCode: ui.installBlockedCode,
      uiApplyDisabledAfterBlock: ui.applyDisabled,
      uiGateActiveTasksOk: false,
      uiGateActiveTasksSummary: '1 active task(s) running — wait until zero.',
      uiHeading: 'Install blocked — active tasks are running — version 1.1.0',
      busySentenceOccurrences: 1,
      staleVerifiedZeroGateGone: true,
      applyPostsDuringUiBlock: applyPostRequests.length - applyRequestsBeforeBlock,
      versionAfterUiBlock: statusAfterUiBlock.version,
      serverGate: {
        requestBody: '{consentToken, activeTasks:0 (ignored)}',
        httpStatus: rawApplyWithActive.status,
        ok: rawApplyWithActive.body.ok,
        code: rawApplyWithActive.body.code,
        responseEchoedToken: false,
      },
      versionAfterServerBlock: statusAfterServerBlock.version,
      pendingConsentAfterServerBlock: false,
      promptStatusAfterClear: 'completed',
      serverActiveTasksAfterClear: statusAfterClear.activeTasks,
    };

    // =====================================================================
    // G. After clearing the task: Preview again → Install update… → success
    // =====================================================================
    await page.locator('#v3-updates-mount [data-update-action="cancel-confirm"]').click();
    await page.waitForFunction(() => !document.querySelector('#v3-updates-mount [data-update-confirm="install"]'), null, { timeout: 15000 });
    const preview3 = await clickForUpdatesPost('/api/v1/updates/preview', () =>
      page.locator('#v3-updates-mount [data-update-action="preview"]:not([disabled])').first().click());
    const preview3Body = preview3.body;
    assert.equal(preview3Body.ok, true, `preview 3 ok (code=${preview3Body.code ?? 'none'})`);
    assert.equal(preview3Body.activeTasks, 0);
    const token3 = preview3Body.consent?.token;
    assert.match(String(token3), /^[0-9a-f]{64}$/);
    assert.notEqual(token3, token1);
    assert.notEqual(token3, token2);
    tokens.add(token3);
    await page.waitForSelector('#v3-updates-mount [data-update-preview="ready"]', { timeout: 30000 });
    await waitMountText('Ready to install');
    // A fresh idle preview restores the passing gate and the Ready-to-install heading.
    assert.equal(await page.locator('#v3-updates-mount [data-update-gate="activeTasks"]').getAttribute('data-update-gate-ok'), 'true');
    await assertNoTokenLeak('after-preview-3');

    await page.locator('#v3-updates-mount [data-update-action="ask-install"]').click();
    await page.waitForSelector('#v3-updates-mount [data-update-confirm="install"]', { timeout: 15000 });
    ui = await readUpdateUi();
    assert.equal(ui.idleState, 'idle', 'the cleared task makes activeTasks a verified 0 again');
    assert.equal(ui.installBlocked, 'none');
    assert.equal(ui.applyDisabled, false);

    const revisionBeforeFinalApply = statusAfterClear.revision;
    const apply2 = await clickForUpdatesPost('/api/v1/updates/apply', () => page.locator('#v3-updates-mount [data-update-action="apply"]').click());
    const apply2Body = apply2.body;
    assert.equal(apply2.status, 200);
    assert.equal(apply2Body.ok, true, `final apply ok (code=${apply2Body.code ?? 'none'})`);
    assert.equal(apply2Body.fromVersion, '1.0.0');
    assert.equal(apply2Body.toVersion, '1.1.0');
    assert.equal(apply2Body.dataPreserved, true);
    assert.equal(apply2.text.includes(token3), false);
    await waitInstalled('1.1.0');
    await page.waitForSelector('#v3-updates-mount [data-update-last-result="apply"][data-update-outcome="success"]', { timeout: 30000 });
    ui = await readUpdateUi();
    assert.equal(ui.installedVersion, '1.1.0');
    assert.equal(ui.outcome, 'success');
    assert.equal(ui.consentResult?.includes('accepted'), true);

    const finalStatus = await getUpdatesStatus();
    assert.equal(finalStatus.version, '1.1.0');
    assert.equal(finalStatus.activeTasks, 0);
    assert.equal(finalStatus.backupId, apply2Body.backupId);
    assert.equal(finalStatus.revision, revisionBeforeFinalApply + 1);
    assert.equal(finalStatus.pendingConsent, false);
    assert.equal(readFileSync(markerPath, 'utf8'), '1.1.0\n');
    assert.equal(sha256(readFileSync(featurePath)), sha256(candidateFeature));
    assert.equal(sha256(readFileSync(dataFile)), dataSha, 'owner data is intact after the final applied update');
    assert.equal(readFileSync(dataFile, 'utf8'), ownerDataText);
    // getStatus only exposes the newest 5 audit entries; read the full bounded
    // state/audit.json for the complete history of this run.
    const auditFile = JSON.parse(readFileSync(join(installRoot, 'state', 'audit.json'), 'utf8'));
    const finalAudit = Array.isArray(auditFile.entries) ? auditFile.entries : [];
    const countAudit = (action, outcome, code = undefined) => finalAudit.filter((e) => e.action === action && e.outcome === outcome && (code === undefined || e.code === code)).length;
    assert.equal(countAudit('apply', 'success'), 2, 'two consented applies succeeded');
    assert.equal(countAudit('rollback', 'success'), 1, 'the explicit rollback succeeded');
    assert.equal(countAudit('apply', 'failed', 'active_tasks_running'), 1, 'the server active-task gate recorded one refused apply');
    assert.equal(countAudit('apply', 'blocked', 'active_tasks_running'), 0, 'the UI block never reached the engine apply route');
    assert.ok(!finalAudit.some((e) => e.action === 'apply' && e.outcome === 'success' && e.fromVersion === '1.1.0'), 'no unexpected second success');
    assert.ok(finalAudit.length <= 200, 'audit log stays bounded');

    await assertNoTokenLeak('final');
    await shot('v64-updates-apply-e2e-09-applied-after-idle.png');
    evidence.checks.applyAfterIdle = {
      ok: apply2Body.ok, fromVersion: apply2Body.fromVersion, toVersion: apply2Body.toVersion,
      backupId: apply2Body.backupId, dataPreserved: apply2Body.dataPreserved,
      revisionBefore: revisionBeforeFinalApply, revisionAfter: finalStatus.revision,
      uiInstalledVersion: ui.installedVersion, statusVersion: finalStatus.version, activeTasks: finalStatus.activeTasks,
      ownerDataSha256Unchanged: true, consentAccepted: ui.consentResult,
    };

    // =====================================================================
    // H. Final invariants: token handling, console/browser health, evidence
    // =====================================================================
    assert.equal(tokens.size, 3, 'exactly three distinct one-time consent tokens were issued');
    evidence.tokenHandling.issuedTokens = tokens.size;
    evidence.tokenHandling.final = {
      tokensIssued: tokens.size,
      inDom: 0, inLocalStorage: 0, inSessionStorage: 0, inBrowserConsole: 0, inPageErrors: 0, inServerConsole: 0,
      responsePathsThatCarriedAToken: [...new Set(updatesResponseTexts
        .filter((r) => [...tokens].some((token) => r.text.includes(token))).map((r) => r.path))].sort(),
      applyResponsesEchoedToken: false,
    };

    const consoleErrors = consoleMessages.filter((m) => m.type === 'error');
    const updatesRequestCounts = {};
    for (const entry of updatesRequests) {
      const key = `${entry.method} ${entry.path.replace('/api/v1/updates/', '')}`;
      updatesRequestCounts[key] = (updatesRequestCounts[key] ?? 0) + 1;
    }
    evidence.checks.browser = {
      consoleMessages: consoleMessages.length,
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length,
      requestFailures: requestFailures.length,
      httpErrors: serverErrors.length,
      updatesRequests: updatesRequestCounts,
      applyPosts: applyPostRequests.length,
      serverConsoleMessages: serverConsole.length,
    };
    assert.equal(consoleErrors.length, 0, `browser console errors: ${consoleErrors.map((m) => m.text).join(' | ').slice(0, 500)}; HTTP errors: ${serverErrors.join(' | ').slice(0, 500)}`);
    assert.equal(pageErrors.length, 0, `page errors: ${pageErrors.join(' | ').slice(0, 500)}`);
    assert.equal(requestFailures.length, 0, `request failures: ${requestFailures.join(' | ').slice(0, 500)}`);
    assert.equal(serverErrors.length, 0, `HTTP errors: ${serverErrors.join(' | ').slice(0, 500)}`);
    evidence.checks.final = {
      installedVersion: finalStatus.version, activeTasks: finalStatus.activeTasks,
      ownerDataSha256: dataSha, ownerDataSha256Unchanged: true,
      appMarker: readFileSync(markerPath, 'utf8').trim(),
      auditCount: finalAudit.length,
      auditApplySuccess: countAudit('apply', 'success'),
      auditApplyFailedActiveTasks: countAudit('apply', 'failed', 'active_tasks_running'),
      auditRollbackSuccess: countAudit('rollback', 'success'),
      auditRecent: finalAudit.slice(-8).map((e) => ({ action: e.action, outcome: e.outcome, code: e.code ?? null, fromVersion: e.fromVersion ?? null, toVersion: e.toVersion ?? null })),
      tokensIssued: tokens.size, tokensLeaked: 0,
    };

    evidence.finishedAt = new Date().toISOString();
    evidence.ok = true;
    const evidenceText = `${JSON.stringify(evidence, null, 2)}\n`;
    for (const token of tokens) assert.equal(evidenceText.includes(token), false, 'the evidence file must not contain any consent token');
    mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
    writeFileSync(EVIDENCE_PATH, evidenceText);

    t.diagnostic(`V6.4 updates apply E2E ok — chromium ${evidence.browser.version}; 1.0.0 → 1.1.0 → rollback 1.0.0 → activeTasks=1 blocked → 1.1.0; ${tokens.size} tokens issued, 0 leaked; ${evidence.screenshots.length} screenshots`);
  } finally {
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => server.close(res)); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const method of Object.keys(originalConsole)) console[method] = originalConsole[method];
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
