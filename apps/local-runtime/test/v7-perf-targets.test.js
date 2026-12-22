// V7 E3 performance targets — opt-in live measurement against a real headless
// Chromium + an isolated temp runtime + a loopback IdP signed-in owner.
//
// Default runs SKIP this file and write nothing. Run it explicitly:
//
//   SHALL_V7_PERF_TARGETS_E2=1 \
//   node --test --test-reporter=spec \
//     apps/local-runtime/test/v7-perf-targets.test.js
//
// Optional evidence-path override: SHALL_V7_PERF_TARGETS_E2_EVIDENCE=/tmp/x.json
// (the default writes reports/evidence/v7-perf-targets-2026-12-22.json).
//
// What is measured (all on the same temp fixture + same host):
//   1. Warm interaction feedback: composer #v3-send click → the sent prompt's
//      .message.user .bubble-user appears in the chat DOM (requestAnimationFrame
//      observation). 3 discarded warm-up sends, then 20 measured sends.
//      Target: p95 <= 200 ms.
//   2. Cold composer: a FRESH browser context (only the signed-in session
//      cookie is copied; empty HTTP cache/localStorage/new JS realm) loads the
//      signed-in /v3 chat URL end to end → composer is usable (visible, enabled,
//      the explicit project is selected, the signed-in account is rendered and
//      the chat view exists). 12 measured page.goto() runs after 1 warm-up.
//      Target: p95 <= 5000 ms.
//   3. Persisted stop barrier: for 12 real POST /api/v1/emergency/stops
//      (pause_workspace) requests issued from the signed-in browser page, the
//      host receipt (Hono app.fetch entry) → EmergencyControlService.requestStop()
//      returned after its COMMIT. A second SQLite connection then confirms the
//      stop + freeze-scope rows are visible and that a real UPDATE that would
//      claim a queued prompt is rejected by the emergency dispatch trigger.
//      Target: p95 <= 1000 ms.
//
// The three clocks are kept separate:
//   - the barrier metric is measured on the HOST clock (Node performance.now)
//     from app-layer receipt to the service returning after COMMIT;
//   - host-receipt → HTTP-response-produced and host-receipt → second-connection
//     visibility are recorded as separate, conservative upper bounds;
//   - the browser-observed loopback round-trip is recorded separately and is
//     not claimed to be remote-network or remote-cancellation latency.
//
// It is NOT a baseline-vs-candidate comparison, a 14-day qualification, a
// battery/GPU/streaming test, a physical-device pass, or a remote/network
// cancellation measurement. Synthetic temp fixture only; no owner data.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import {
  arch as osArch, cpus as osCpus, platform as osPlatform, release as osRelease,
  tmpdir, totalmem as osTotalMem, type as osType,
} from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const RUN_LIVE = process.env.SHALL_V7_PERF_TARGETS_E2 === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const EVIDENCE_RAW = process.env.SHALL_V7_PERF_TARGETS_E2_EVIDENCE || '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const DEFAULT_EVIDENCE = join(REPO_ROOT, 'reports/evidence/v7-perf-targets-2026-12-22.json');

// Sample sizes (the E3 request: >=10 warm, >=5 cold, plus the stop barrier).
const WARMUP_SENDS = 3;
const WARM_SAMPLES = 20;
const COLD_WARMUP_LOADS = 1;
const COLD_SAMPLES = 12;
const STOP_SAMPLES = 12;

// V7 E3 initial targets (V7 master prompt §E3).
const TARGET_WARM_P95_MS = 200;
const TARGET_COLD_P95_MS = 5000;
const TARGET_STOP_BARRIER_P95_MS = 1000;

const VIEWPORT = Object.freeze({ width: 1440, height: 900 });
const AUTH_CLIENT_ID = '1234567890-v7perf.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'v7-perf-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'V7 Perf Targets Live E2E Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-v7-perf-targets-owner', email: 'v7-perf-owner@example.invalid', email_verified: true,
  name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/v7-perf-owner.png',
});

const round3 = (n) => Math.round(n * 1000) / 1000;
const runNonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try the next candidate */ }
  }
  return null;
}

const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in V7 E3 performance targets (real Chromium): set SHALL_V7_PERF_TARGETS_E2=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

function summarizeSamples(samples) {
  assert.ok(Array.isArray(samples) && samples.length > 0, 'summarizeSamples requires at least one sample');
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
  const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
  return {
    n: samples.length,
    minMs: round3(sorted[0]),
    p50Ms: round3(rank(50)),
    p95Ms: round3(rank(95)),
    maxMs: round3(sorted[sorted.length - 1]),
    meanMs: round3(mean),
    percentileMethod: 'nearest-rank: sorted[ceil(p/100 * n) - 1]',
    samplesMs: samples.map(round3),
  };
}

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

async function settleNetwork(target, timeout = 5000) {
  try { await target.waitForLoadState('networkidle', { timeout }); } catch { /* bounded best effort */ }
}

// Same helper used by the other signed-in loopback-IdP live probes.
async function signInApp(runtime, { subject }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'v7-perf-e2e-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject,
    idempotencyKey: `v7-perf-live-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'v7-perf-e2e-verified-identity' },
  });
}

// "Composer usable" predicate: the signed-in shell is rendered, the chat view
// exists, the explicit project is selected and the composer is visible/enabled.
// It intentionally does NOT wait for document 'load'/images/networkidle: the
// target is a usable composer, not an idle page.
function composerReady({ projectId, ownerName }) {
  const ta = document.querySelector('#v3-input');
  const wrap = document.querySelector('#v3-composer-wrap');
  const select = document.querySelector('#v3-project-select');
  const send = document.querySelector('#v3-send');
  const account = document.querySelector('#v3-account-button');
  if (!ta || !wrap || wrap.hidden || !select || !send || !account) return false;
  if (document.visibilityState !== 'visible') return false;
  if (!(ta.getClientRects().length > 0) || !(send.getClientRects().length > 0)) return false;
  if (ta.disabled || send.disabled) return false;
  if (select.value !== projectId) return false;
  if (!(account.innerText || '').includes(ownerName)) return false;
  if (!document.querySelector('#v3-view .chat-shell')) return false;
  return true;
}

function readComposerReadyState() {
  const ta = document.querySelector('#v3-input');
  const wrap = document.querySelector('#v3-composer-wrap');
  const select = document.querySelector('#v3-project-select');
  const send = document.querySelector('#v3-send');
  const account = document.querySelector('#v3-account-button');
  return {
    composerExists: Boolean(ta),
    composerVisible: Boolean(ta && wrap && !wrap.hidden && ta.getClientRects().length > 0),
    composerEnabled: Boolean(ta && !ta.disabled),
    sendExists: Boolean(send),
    sendEnabled: Boolean(send && send.disabled === false),
    selectedProject: select ? select.value : null,
    accountText: account ? (account.innerText || '').trim().slice(0, 200) : null,
    chatViewRendered: Boolean(document.querySelector('#v3-view .chat-shell')),
    documentReadyState: document.readyState,
    url: location.href,
  };
}

test('V7 E3 performance targets — real headless Chromium, temp runtime, loopback-IdP signed-in owner', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : DEFAULT_EVIDENCE;
  const evidencePathLabel = EVIDENCE_RAW || 'reports/evidence/v7-perf-targets-2026-12-22.json';

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  process.env.SHALL_OWNER_EMAIL = 'v7-perf-owner@shall.test';
  process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

  const cpus = osCpus();
  const evidence = {
    schema: 'shall.v7E3.perfTargets.v1',
    kind: 'v7-perf-targets-live',
    title: 'V7.0 E3 latency targets — real headless Chromium against a temp signed-in runtime (synthetic fixture)',
    startedAt, finishedAt: null, ok: false, failure: null,
    optInEnv: 'SHALL_V7_PERF_TARGETS_E2=1', defaultSkipped: true,
    testFile: 'apps/local-runtime/test/v7-perf-targets.test.js',
    evidencePath: evidencePathLabel,
    environment: {
      os: `${osType()} ${osRelease()}`, platform: osPlatform(), arch: osArch(),
      cpuModel: cpus[0]?.model ?? null, logicalCpuCount: cpus.length, totalMemoryBytes: osTotalMem(),
      node: process.version, v8: process.versions.v8,
      chromium: null, playwrightCore: null, browserLaunch: { headless: true, chromiumChannel: 'bundled' },
      viewport: VIEWPORT,
      conditions: 'Loopback HTTP 127.0.0.1 (no TLS, no external network), one temp runtime process, real headless Chromium, signed in via the gated loopback IdP, temp SQLite file DB + temp dataDir; no owner data, no provider/model call, no scheduler start.',
    },
    git: { branch: null, head: null, dirty: null, note: 'Read from the worktree at run start; new workstream files may be uncommitted during the evidence run.' },
    fixture: null,
    metrics: {},
    subObservations: {},
    verdicts: {},
    targets: {
      source: 'V7.0 master prompt §E3 release gates — initial targets on the owner\'s machine',
      warmInteractionFeedbackP95Ms: TARGET_WARM_P95_MS,
      coldComposerP95Ms: TARGET_COLD_P95_MS,
      persistedStopBarrierP95Ms: TARGET_STOP_BARRIER_P95_MS,
    },
    errors: { pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [] },
    limits: [
      'Single machine / single run; p50/p95 use nearest-rank over the recorded samples. No baseline-vs-candidate comparison, no confidence intervals, no controlled A/B.',
      'Synthetic temp fixture only: one workspace, one project created through the real signed-in API, prompts created through the composer; the runtime scheduler is NOT started (autoStartScheduler:false), so no provider/model call happens and queued prompts are the only in-flight work.',
      'Warm interaction feedback is the in-browser click (capture listener) → sent user bubble in the visible chat DOM observed on requestAnimationFrame. It is not an input-to-photon/presentation measurement and does not include compositor/GPU/physical-display latency.',
      'Cold composer is a fresh browser context with only the signed-in session cookie (empty cache/localStorage, new JS realm) loading the signed-in /v3 chat URL via page.goto() to the composer-ready predicate. The Chromium process and the local runtime are already warm; this is not OS cold start, not first-ever app launch, and not a low-end device.',
      'Cold loads use one empty-conversation project with a small message history, not 10,000 messages; the warm loop grows one conversation to ~23 prompts. Large-queue / long-history browser rendering is not claimed here.',
      'Persisted stop barrier is measured server-side on the host clock: app.fetch receipt on POST /api/v1/emergency/stops → EmergencyControlService.requestStop() returned after its COMMIT (the same transaction writes the emergency_stops row, emergency_freeze_scopes and the freeze-first dispatch gate). A separate SQLite connection confirms the rows and that a claim-like UPDATE is blocked by the trigger. It is NOT the UI click latency and NOT network/remote cancellation latency.',
      'Network cancellation latency, remote-device cancellation latency, mobile reconnect and pairing are NOT measured. The recorded browser-observed loopback round-trip is a separate observation and must not be read as remote latency.',
      'CPU, battery impact, streaming responsiveness, GPU, disk pressure, failure rate under load and peak Chromium memory are not measured. Only Node process memory checkpoints and a page JS-heap snapshot (CDP) are recorded as optional context.',
      'Headless Chromium desktop viewport only (1440×900); no mobile viewport, physical phone, screen reader, real OS keyboard/pointer or native WKWebView pass.',
      'A 14-day real-use qualification log and full E3 release sign-off remain out of scope / Pending; this file contributes three measured latency observations only.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  // Best-effort git identity for the evidence (never required for the test).
  try {
    evidence.git.branch = execFileSync('git', ['branch', '--show-current'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    evidence.git.head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    evidence.git.dirty = execFileSync('git', ['status', '--porcelain'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim().split('\n').filter(Boolean).length;
  } catch { /* best effort only */ }
  try {
    const req = createRequire(import.meta.url);
    for (const candidate of [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
      try {
        const pkgPath = candidate.endsWith('package.json') ? candidate : join(candidate, 'package.json');
        const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
        if (pkg?.version) { evidence.environment.playwrightCore = pkg.version; break; }
      } catch {
        try { evidence.environment.playwrightCore = req('playwright-core/package.json').version; break; } catch { /* next */ }
      }
    }
  } catch { /* optional */ }

  let runtime = null; let server = null; let browser = null; let idp = null; let tempBase = '';
  let observerDb = null;
  let base = ''; let ws = ''; let projectId = ''; let chatUrl = '';
  const errors = evidence.errors;

  // Node memory checkpoints (optional context, not a target).
  const memoryCheckpoints = [];
  const recordNodeMemory = (label) => {
    const m = process.memoryUsage();
    const entry = { label, at: new Date().toISOString(), rssBytes: m.rss, heapUsedBytes: m.heapUsed, heapTotalBytes: m.heapTotal, externalBytes: m.external };
    memoryCheckpoints.push(entry);
    return entry;
  };
  evidence.subObservations.nodeMemory = memoryCheckpoints;
  evidence.subObservations.pagePerformance = {};

  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v7-perf-targets-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const dbPath = join(tempBase, 'shall-v7-perf.sqlite');
    const port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;

    // A valid synthetic local update install root keeps the boot health check
    // from hitting the well-known "no update root" 503 during measurement.
    const installRoot = join(tempBase, 'install');
    try {
      const { initializeInstall } = await import('../../../scripts/shall-updates.mjs');
      const init = initializeInstall({
        root: installRoot, version: '1.0.0', channel: 'stable', dataSchemaVersion: 1,
        files: { 'main.js': 'export const version = "1.0.0";\n' },
      });
      if (init?.ok) process.env.SHALL_UPDATE_ROOT = installRoot;
    } catch { /* optional: absence only adds a recorded baseline 503, never a target claim */ }

    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER_USER], issuer: AUTH_ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }

    process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    runtime = createApp({
      dbPath, dataDir, autoStartScheduler: false, authTestIdp: idp,
      proactiveScanIntervalMs: 0, scheduleTickMs: 0, v7WatchdogTickMs: 0,
    });
    assert.equal(runtime.scheduler?.started === true, false, 'scheduler must not be started in the perf fixture');
    recordNodeMemory('after_createApp_before_browser');

    // --- Host-side stop instrumentation (test-only; no product file edited) ---
    // (a) receipt: the Hono app.fetch entry for the signed-in stop POST carrying
    //     our sample id header; (b) barrier: requestStop() returned after COMMIT.
    const stopRequestReceipts = new Map();
    const stopServiceTimings = new Map();
    let activeStopHostSample = null;
    const rawRequestStop = runtime.emergencyControl.requestStop.bind(runtime.emergencyControl);
    runtime.emergencyControl.requestStop = (input) => {
      const serviceStartAt = performance.now();
      const result = rawRequestStop(input);
      const serviceEndAt = performance.now();
      if (result?.stopId && activeStopHostSample) {
        stopServiceTimings.set(result.stopId, {
          hostSampleId: activeStopHostSample.sampleId,
          receiptAt: activeStopHostSample.receiptAt,
          serviceStartAt, serviceEndAt,
        });
      }
      return result;
    };
    const rawFetch = runtime.app.fetch.bind(runtime.app);
    runtime.app.fetch = async (request, ...rest) => {
      let record = null;
      try {
        const url = new URL(request.url);
        const sampleId = request.headers.get('x-v7-perf-sample');
        if (url.pathname === '/api/v1/emergency/stops' && request.method === 'POST' && sampleId) {
          record = { sampleId, receiptAt: performance.now(), receiptWallIso: new Date().toISOString() };
          stopRequestReceipts.set(sampleId, record);
          activeStopHostSample = record;
        }
      } catch { /* ignore malformed URLs */ }
      try {
        const response = await rawFetch(request, ...rest);
        if (record) { record.responseProducedAt = performance.now(); record.responseStatus = response.status; }
        return response;
      } finally {
        if (record && activeStopHostSample === record) activeStopHostSample = null;
      }
    };

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    await signInApp(runtime, { subject: OWNER_USER.sub });
    observerDb = new DatabaseSync(dbPath);
    observerDb.exec('PRAGMA busy_timeout = 5000;');

    browser = await chromium.launch({ headless: true });
    evidence.environment.chromium = browser.version();
    const context = await browser.newContext({ viewport: VIEWPORT });
    const page = await context.newPage();

    const trackPage = (p, phaseLabel) => {
      p.on('console', (msg) => {
        if (msg.type() === 'error') errors.consoleErrors.push({ phase: phaseLabel, text: msg.text() });
      });
      p.on('pageerror', (err) => errors.pageErrors.push({ phase: phaseLabel, message: err.message }));
      p.on('response', (res) => {
        if (res.status() >= 400) errors.serverErrors.push({ phase: phaseLabel, status: res.status(), url: res.url().replace(base, '') });
      });
      p.on('requestfailed', (req) => errors.requestFailures.push({ phase: phaseLabel, url: req.url().replace(base, ''), error: req.failure()?.errorText || '' }));
    };
    trackPage(page, 'main');

    // ------------------------------------------------------------------
    // 0. Real sign-in through the loopback IdP; create one synthetic project.
    // ------------------------------------------------------------------
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('[data-auth-action="signin"]').click();
    await page.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
    }, null, { timeout: 30000 });
    await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });
    await settleNetwork(page);
    ws = new URL(page.url()).searchParams.get('workspaceId');
    assert.ok(ws, 'signed-in route carries the owner workspace');
    const authStatus = await page.evaluate(async () => (await fetch('/api/v1/auth/status')).json());
    assert.equal(authStatus.configured, true);
    assert.equal(authStatus.signedIn, true);

    const projectRes = await page.evaluate(async ({ workspaceId, name }) => {
      const res = await fetch('/api/v1/projects', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspaceId, name }),
      });
      let body = null; try { body = await res.json(); } catch { /* non-JSON */ }
      return { status: res.status, body };
    }, { workspaceId: ws, name: 'V7 Perf Targets Live Project' });
    assert.equal(projectRes.status, 201, `project create via signed-in page: ${JSON.stringify(projectRes.body)}`);
    projectId = projectRes.body?.project?.id;
    assert.ok(projectId, 'project id returned');
    chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}`;
    await page.goto(chatUrl, { waitUntil: 'commit' });
    await page.waitForFunction(composerReady, { projectId, ownerName: OWNER_DISPLAY_NAME }, { timeout: 60000, polling: 'raf' });
    await settleNetwork(page);
    const initialReady = await page.evaluate(readComposerReadyState);
    assert.equal(initialReady.composerVisible, true, 'initial signed-in composer is visible');
    assert.equal(initialReady.selectedProject, projectId, 'initial explicit project is selected');

    evidence.fixture = {
      db: { kind: 'temp SQLite file (all migrations via createApp)', pathInsideTempBase: 'shall-v7-perf.sqlite' },
      dataDir: 'fresh temp dataDir', port, workspaceId: ws, projectId,
      workspaceCount: runtime.db.prepare('SELECT COUNT(*) AS c FROM workspaces').get().c,
      projectCount: runtime.db.prepare('SELECT COUNT(*) AS c FROM projects').get().c,
      auth: { configured: authStatus.configured, signedIn: authStatus.signedIn, gatedLoopbackIdp: true, ownerIsSynthetic: true },
      schedulerStarted: runtime.scheduler?.started === true,
      promptRunsAtBoot: runtime.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c,
      initialReadyState: { composerVisible: initialReady.composerVisible, selectedProjectMatches: initialReady.selectedProject === projectId, chatViewRendered: initialReady.chatViewRendered, documentReadyState: initialReady.documentReadyState },
    };
    evidence.environment.runtime = 'temp runtime via createApp({ dbPath: <temp sqlite>, dataDir: <temp>, autoStartScheduler:false, authTestIdp: <loopback idp> }); @hono/node-server on 127.0.0.1:' + port;
    recordNodeMemory('after_signin_and_initial_chat_boot');

    // Optional page JS-heap context via CDP (not a target).
    let cdp = null;
    try { cdp = await context.newCDPSession(page); await cdp.send('Performance.enable'); } catch { cdp = null; }
    const pagePerfSnapshot = async (label) => {
      if (!cdp) return null;
      try {
        const { metrics } = await cdp.send('Performance.getMetrics');
        const pick = new Set(['JSHeapUsedSize', 'JSHeapTotalSize', 'Nodes', 'Documents', 'TaskDuration', 'ScriptDuration', 'LayoutDuration']);
        const out = {};
        for (const m of metrics) if (pick.has(m.name)) out[m.name] = m.value;
        evidence.subObservations.pagePerformance[label] = out;
        return out;
      } catch { return null; }
    };
    await pagePerfSnapshot('after_initial_chat_boot');

    // ------------------------------------------------------------------
    // 1. Warm interaction feedback — composer send click → sent bubble.
    // ------------------------------------------------------------------
    async function sendAndMeasureWarm(text) {
      await page.waitForFunction(() => {
        const ta = document.querySelector('#v3-input');
        const send = document.querySelector('#v3-send');
        return Boolean(ta && send && ta.getClientRects().length > 0 && !send.disabled);
      }, null, { timeout: 20000 });
      await page.locator('#v3-input').fill(text);
      await page.evaluate(() => {
        window.__v7PerfWarm = { start: null, matchedAt: null };
        document.addEventListener('click', function v7PerfCapture() {
          window.__v7PerfWarm.start = performance.now();
        }, { capture: true, once: true });
      });
      await page.locator('#v3-send').click();
      const handle = await page.waitForFunction((wanted) => {
        const state = window.__v7PerfWarm;
        if (!state || state.start === null) return false;
        const bubbles = [...document.querySelectorAll('#v3-view .message.user .bubble-user')];
        const found = bubbles.some((b) => (b.textContent || '').trim() === wanted && b.getClientRects().length > 0);
        if (!found) return false;
        state.matchedAt = performance.now();
        return state.matchedAt - state.start;
      }, text, { timeout: 20000, polling: 'raf' });
      const ms = await handle.jsonValue();
      await handle.dispose();
      // Let sendPrompt finish (button re-enabled, input cleared) before next click.
      await page.waitForFunction(() => {
        const ta = document.querySelector('#v3-input');
        const send = document.querySelector('#v3-send');
        return Boolean(ta && send && !send.disabled && ta.value === '');
      }, null, { timeout: 20000 });
      return ms;
    }

    for (let i = 0; i < WARMUP_SENDS; i += 1) {
      const text = `V7 perf warmup ${String(i + 1).padStart(2, '0')} ${runNonce}`;
      await sendAndMeasureWarm(text);
    }
    const warmSamples = [];
    for (let i = 0; i < WARM_SAMPLES; i += 1) {
      const text = `V7 perf measured ${String(i + 1).padStart(2, '0')} ${runNonce}`;
      const ms = await sendAndMeasureWarm(text);
      assert.ok(Number.isFinite(ms) && ms >= 0, `warm sample ${i} must be a finite non-negative duration`);
      warmSamples.push(ms);
    }
    const warmSummary = summarizeSamples(warmSamples);
    evidence.metrics.warmInteractionFeedback = {
      ...warmSummary,
      sampleCount: WARM_SAMPLES, discardedWarmups: WARMUP_SENDS,
      definition: 'In-browser click capture timestamp on #v3-send → the just-sent prompt text is present (and laid out) in a rendered user bubble in #v3-view .message.user .bubble-user, observed on requestAnimationFrame.',
      startsAt: 'capture-phase document click listener installed immediately before the real Playwright click',
      endsAt: 'first requestAnimationFrame poll in which the exact bubble text is present in the chat DOM',
      includes: 'sendPrompt(): POST /api/v1/prompts, conversation navigation, loadChat() fetch and renderChat() innerHTML update',
      excludes: 'compositor/presentation latency after that frame; GPU and physical display',
      sameConversationAcrossSamples: true,
      promptsCreatedThroughComposer: WARMUP_SENDS + WARM_SAMPLES,
    };
    recordNodeMemory('after_warm_sends');
    await pagePerfSnapshot('after_warm_sends');
    const promptStatusCounts = runtime.db.prepare('SELECT status, COUNT(*) AS c FROM prompt_runs WHERE project_id = ? GROUP BY status ORDER BY status').all(projectId);
    const createdByComposer = runtime.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE project_id = ?').get(projectId).c;
    assert.equal(createdByComposer, WARMUP_SENDS + WARM_SAMPLES, 'every composer send created exactly one prompt row (no silent drop/duplicate)');
    evidence.subObservations.composerPromptRows = { total: createdByComposer, statusCounts: promptStatusCounts };

    // ------------------------------------------------------------------
    // 2. Cold composer — fresh browser context → usable composer.
    // ------------------------------------------------------------------
    const authCookies = (await context.storageState()).cookies;
    assert.ok(authCookies.length > 0, 'signed-in session cookie exists for the fresh cold context');
    evidence.fixture.coldContext = {
      freshBrowserContextPerIteration: true,
      copiedState: 'cookies only (signed-in session), origins/localStorage NOT copied',
      cache: 'fresh context ⇒ empty HTTP cache; service worker registration starts fresh per context',
      navigation: 'page.goto(signed-in /v3?workspaceId=…&experience=chat&view=chat&projectId=…) initiated from the Node test clock until the composer-ready predicate passes',
      start: 'immediately before page.goto(); waitUntil:"commit"',
      end: 'composerReady predicate: #v3-input visible+enabled, #v3-send visible+enabled, #v3-project-select value === projectId, signed-in owner name rendered, #v3-view .chat-shell present',
      doesNotWaitFor: 'document load event, images, fonts, networkidle (target is usable composer, not idle page)',
    };

    async function coldLoad() {
      const coldContext = await browser.newContext({
        viewport: VIEWPORT,
        storageState: { cookies: authCookies, origins: [] },
      });
      const coldPage = await coldContext.newPage();
      trackPage(coldPage, 'cold-context');
      const t0 = performance.now();
      await coldPage.goto(chatUrl, { waitUntil: 'commit', timeout: 30000 });
      await coldPage.waitForFunction(composerReady, { projectId, ownerName: OWNER_DISPLAY_NAME }, { timeout: 30000, polling: 'raf' });
      const elapsedMs = performance.now() - t0;
      const readyState = await coldPage.evaluate(readComposerReadyState);
      // Evidence that this really was a fresh document: the Navigation Timing
      // entry plus the resources fetched in this new browser context.
      const navigation = await coldPage.evaluate(() => {
        const r3 = (x) => Math.round(x * 1000) / 1000;
        const nav = performance.getEntriesByType('navigation')[0];
        const resources = performance.getEntriesByType('resource');
        const scripts = resources.filter((x) => x.initiatorType === 'script');
        return {
          navigationType: nav?.type ?? null,
          navigationDurationMs: nav ? r3(nav.duration) : null,
          responseEndMs: nav ? r3(nav.responseEnd) : null,
          domContentLoadedEventEndMs: nav ? r3(nav.domContentLoadedEventEnd) : null,
          loadEventEndMs: nav ? r3(nav.loadEventEnd) : null,
          documentTransferBytes: nav?.transferSize ?? null,
          documentEncodedBodyBytes: nav?.encodedBodySize ?? null,
          resourceCount: resources.length,
          resourceTransferBytes: resources.reduce((a, x) => a + (x.transferSize || 0), 0),
          scriptCount: scripts.length,
          scriptTransferBytes: scripts.reduce((a, x) => a + (x.transferSize || 0), 0),
          v3ClientTransferBytes: scripts.filter((x) => new URL(x.name).pathname === '/v3/client.js').reduce((a, x) => a + (x.transferSize || 0), 0),
          scriptPaths: scripts.map((x) => new URL(x.name).pathname),
          localStorageEntryCountAtReady: (() => { try { return localStorage.length; } catch { return -1; } })(),
          serviceWorkerControlled: Boolean(navigator.serviceWorker?.controller),
        };
      });
      return { coldContext, coldPage, elapsedMs, readyState, navigation };
    }

    for (let i = 0; i < COLD_WARMUP_LOADS; i += 1) {
      const warmup = await coldLoad();
      await warmup.coldContext.close();
    }
    const coldSamples = [];
    const coldPerSample = [];
    let coldUsabilityProbe = null;
    for (let i = 0; i < COLD_SAMPLES; i += 1) {
      const { coldContext, coldPage, elapsedMs, readyState, navigation } = await coldLoad();
      assert.equal(readyState.composerVisible, true, `cold sample ${i}: composer visible`);
      assert.equal(readyState.composerEnabled, true, `cold sample ${i}: composer enabled`);
      assert.equal(readyState.sendEnabled, true, `cold sample ${i}: send enabled`);
      assert.equal(readyState.selectedProject, projectId, `cold sample ${i}: selected project`);
      assert.equal(readyState.chatViewRendered, true, `cold sample ${i}: chat view rendered`);
      assert.ok((readyState.accountText || '').includes(OWNER_DISPLAY_NAME), `cold sample ${i}: signed-in owner name rendered`);
      coldSamples.push(elapsedMs);
      coldPerSample.push({
        index: i, elapsedMs: round3(elapsedMs), readyState: readyState.documentReadyState,
        navigationType: navigation.navigationType, navigationDurationMs: navigation.navigationDurationMs,
        responseEndMs: navigation.responseEndMs, domContentLoadedEventEndMs: navigation.domContentLoadedEventEndMs,
        loadEventEndMs: navigation.loadEventEndMs, documentTransferBytes: navigation.documentTransferBytes,
        resourceCount: navigation.resourceCount, resourceTransferBytes: navigation.resourceTransferBytes,
        scriptCount: navigation.scriptCount, scriptTransferBytes: navigation.scriptTransferBytes,
        v3ClientTransferBytes: navigation.v3ClientTransferBytes, scriptPaths: navigation.scriptPaths,
        localStorageEntryCountAtReady: navigation.localStorageEntryCountAtReady,
        serviceWorkerControlled: navigation.serviceWorkerControlled,
      });

      if (i === COLD_SAMPLES - 1) {
        // Concrete "usable" proof on the final cold page: type + click send and
        // see the bubble appear (documented separately; not part of the timing).
        const probeText = `V7 perf cold usability probe ${runNonce}`;
        await coldPage.locator('#v3-input').fill(probeText);
        await coldPage.locator('#v3-send').click();
        await coldPage.waitForFunction((wanted) => {
          const bubbles = [...document.querySelectorAll('#v3-view .message.user .bubble-user')];
          return bubbles.some((b) => (b.textContent || '').trim() === wanted);
        }, probeText, { timeout: 20000, polling: 'raf' });
        coldUsabilityProbe = { typed: true, clicked: true, bubbleVisible: true };
      }
      await coldContext.close();
    }
    const coldSummary = summarizeSamples(coldSamples);
    evidence.metrics.coldComposer = {
      ...coldSummary,
      sampleCount: COLD_SAMPLES, discardedWarmups: COLD_WARMUP_LOADS,
      definition: evidence.fixture.coldContext,
      perSample: coldPerSample,
      coldUsabilityProbe,
    };
    evidence.subObservations.coldReady = { composerVisible: true, composerEnabled: true, sendEnabled: true, selectedProjectMatches: true, chatViewRendered: true, signedInOwnerRendered: true };
    recordNodeMemory('after_cold_loads');
    await pagePerfSnapshot('after_cold_loads');

    // ------------------------------------------------------------------
    // 3. Persisted stop barrier — real emergency stop route → committed DB.
    // ------------------------------------------------------------------
    const queuedBefore = runtime.db.prepare("SELECT id, status FROM prompt_runs WHERE project_id = ? AND status = 'queued' ORDER BY created_at ASC LIMIT 1").get(projectId);
    assert.ok(queuedBefore, 'a real queued prompt exists to verify the dispatch barrier against');

    const stopRecords = [];
    const stopSamples = [];
    for (let i = 0; i < STOP_SAMPLES; i += 1) {
      const sampleId = `v7perf-${runNonce}-stop-${String(i + 1).padStart(2, '0')}`;
      const pageResult = await page.evaluate(async ({ sampleId, workspaceId }) => {
        const t0 = performance.now();
        const res = await fetch('/api/v1/emergency/stops', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-v7-perf-sample': sampleId },
          body: JSON.stringify({
            control: 'pause_workspace', scope: 'workspace', scopeId: workspaceId,
            reason: 'V7 perf targets synthetic persisted-barrier sample',
            idempotencyKey: sampleId,
          }),
        });
        const responseAt = performance.now();
        let body = null; try { body = await res.json(); } catch { /* non-JSON */ }
        return { status: res.status, body, startedAt: t0, responseAt, bodyAt: performance.now() };
      }, { sampleId, workspaceId: ws });
      assert.equal(pageResult.status, 201, `stop response: ${JSON.stringify(pageResult.body)}`);
      const stopId = pageResult.body?.stopId;
      assert.ok(stopId, 'stop response carries stopId');

      const hostRecord = stopRequestReceipts.get(sampleId);
      assert.ok(hostRecord, `host receipt timestamp captured for ${sampleId}`);
      const serviceTiming = stopServiceTimings.get(stopId);
      assert.ok(serviceTiming, `requestStop() timing captured for ${stopId}`);
      assert.ok(serviceTiming.serviceEndAt >= serviceTiming.serviceStartAt, 'requestStop timing is ordered');

      const dbVisibleAt = performance.now();
      const stopRow = observerDb.prepare('SELECT id, control, scope_type, scope_id, status, freeze_mode, requested_at, confirmed_at FROM emergency_stops WHERE id = ?').get(stopId);
      const freezeRows = observerDb.prepare('SELECT scope_kind, scope_id FROM emergency_freeze_scopes WHERE stop_id = ? ORDER BY scope_kind, scope_id').all(stopId);
      assert.ok(stopRow, 'second SQLite connection sees the emergency_stops row after commit');
      assert.equal(stopRow.control, 'pause_workspace');
      assert.equal(stopRow.scope_type, 'workspace');
      assert.equal(stopRow.scope_id, ws);
      assert.ok(['requested', 'confirmed'].includes(stopRow.status), `stop status: ${stopRow.status}`);
      assert.ok(freezeRows.some((r) => r.scope_kind === 'workspace' && r.scope_id === ws), 'freeze scope row is durable in the same committed stop');

      // Barrier effectiveness: a dispatch-like claim must be rejected by the
      // SQLite trigger written by the same transaction.
      let blockedMessage = null;
      try {
        observerDb.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(queuedBefore.id);
      } catch (error) {
        blockedMessage = String(error?.message || error);
      }
      assert.match(blockedMessage || '', /emergency dispatch frozen/, 'the persisted freeze rejects a queued→running claim');
      const queuedAfterAttempt = observerDb.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(queuedBefore.id);
      assert.equal(queuedAfterAttempt.status, 'queued', 'rejected dispatch attempt leaves the queued prompt unchanged');

      const barrierMs = serviceTiming.serviceEndAt - serviceTiming.receiptAt;
      const responseProducedMs = hostRecord.responseProducedAt - hostRecord.receiptAt;
      const dbVisibleMs = dbVisibleAt - serviceTiming.receiptAt;
      const browserRoundTripMs = pageResult.bodyAt - pageResult.startedAt;
      assert.ok(barrierMs >= 0 && responseProducedMs >= 0 && dbVisibleMs >= 0 && browserRoundTripMs >= 0, 'all stop timings are non-negative');
      assert.ok(serviceTiming.serviceEndAt <= hostRecord.responseProducedAt + 0.001, 'requestStop returned before the response was produced');
      assert.ok(hostRecord.responseProducedAt <= dbVisibleAt + 0.001, 'response was produced before the post-request DB visibility check');

      stopSamples.push(barrierMs);
      stopRecords.push({
        sampleId, stopId, httpStatus: pageResult.status, responseStopStatus: pageResult.body.status,
        dbRowStatus: stopRow.status, dbRequestedAt: stopRow.requested_at, dbConfirmedAt: stopRow.confirmed_at,
        freezeScopes: freezeRows.map((r) => `${r.scope_kind}:${r.scope_id}`),
        barrierBlockedDispatch: true, blockedMessage,
        hostReceiptToBarrierReturnMs: round3(barrierMs),
        hostReceiptToResponseProducedMs: round3(responseProducedMs),
        hostReceiptToDbVisibleMs: round3(dbVisibleMs),
        browserLoopbackRoundTripMs: round3(browserRoundTripMs),
        browserResponseHeadersMs: round3(pageResult.responseAt - pageResult.startedAt),
      });

      // Explicitly resume the stop so the next sample starts unfrozen. Resume
      // time is not part of any target measurement.
      const resumeResult = await page.evaluate(async (id) => {
        const res = await fetch(`/api/v1/emergency/stops/${encodeURIComponent(id)}/resume`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ reason: 'V7 perf targets: lift freeze between independent samples' }),
        });
        let body = null; try { body = await res.json(); } catch { /* non-JSON */ }
        return { status: res.status, body };
      }, stopId);
      assert.equal(resumeResult.status, 200, `resume status: ${JSON.stringify(resumeResult.body)}`);
      assert.equal(resumeResult.body?.status, 'resumed', 'the stop was resumed between samples');
      const resumedRow = observerDb.prepare('SELECT status FROM emergency_stops WHERE id = ?').get(stopId);
      assert.equal(resumedRow.status, 'resumed');
    }

    const stopSummary = summarizeSamples(stopSamples);
    evidence.metrics.persistedStopBarrier = {
      ...stopSummary,
      sampleCount: STOP_SAMPLES,
      definition: 'Node host clock: Hono app.fetch entry on the signed-in POST /api/v1/emergency/stops (pause_workspace) → EmergencyControlService.requestStop() returned after its SQLite transaction COMMIT.',
      hostReceiptBoundary: 'Hono app.fetch entry for the stop POST carrying header x-v7-perf-sample (after Node HTTP parse). Browser send time is NOT used for this metric.',
      barrierBoundary: 'EmergencyControlService.requestStop() return, after #transaction() executed COMMIT (stop row, freeze-first scope row, events and effects are in that one transaction).',
      verificationAfterResponse: 'A second DatabaseSync connection reads the emergency_stops + emergency_freeze_scopes rows and successfully triggers the "emergency dispatch frozen" abort on a queued→running UPDATE.',
      separateUpperBounds: {
        hostReceiptToResponseProducedMs: summarizeSamples(stopRecords.map((r) => r.hostReceiptToResponseProducedMs)),
        hostReceiptToDbVisibleMs: summarizeSamples(stopRecords.map((r) => r.hostReceiptToDbVisibleMs)),
      },
      separateClientObservation: {
        description: 'Browser-observed loopback fetch(POST stop) before request → after response.json(): includes loopback HTTP, server work and JSON parse. NOT remote-network or remote-cancellation latency.',
        ...summarizeSamples(stopRecords.map((r) => r.browserLoopbackRoundTripMs)),
      },
      allBarrierBlockedDispatch: stopRecords.every((r) => r.barrierBlockedDispatch === true),
      perSample: stopRecords,
    };

    // After the final explicit resume the freeze must be lifted: an
    // UPDATE…ROLLBACK check (never committed) succeeds.
    runtime.db.exec('BEGIN IMMEDIATE');
    let dispatchPermittedAfterResume = false;
    try {
      runtime.db.prepare("UPDATE prompt_runs SET status = 'running' WHERE id = ?").run(queuedBefore.id);
      dispatchPermittedAfterResume = true;
    } finally {
      runtime.db.exec('ROLLBACK');
    }
    assert.equal(dispatchPermittedAfterResume, true, 'after explicit resume the freeze trigger no longer blocks the dispatch attempt');
    const stillQueuedAfterRollback = runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(queuedBefore.id);
    assert.equal(stillQueuedAfterRollback.status, 'queued', 'the post-resume probe was rolled back and left no mutation');
    assert.equal(observerDb.prepare("SELECT COUNT(*) AS c FROM emergency_stops WHERE status IN ('requested','confirmed')").get().c, 0, 'no active stop remains after the loop');
    evidence.subObservations.stopResumeLifecycle = { dispatchBlockedWhileFrozen: true, dispatchAllowedAfterResumeRolledBack: true, activeStopsAfterLoop: 0 };

    recordNodeMemory('after_stop_samples');
    await pagePerfSnapshot('after_stop_samples');

    // ------------------------------------------------------------------
    // 4. Verdicts + assertions. A missed target fails the test; never a claim.
    // ------------------------------------------------------------------
    const verdicts = {
      warmInteractionFeedback: {
        target: `p95 <= ${TARGET_WARM_P95_MS} ms`, n: warmSummary.n,
        observedP50Ms: warmSummary.p50Ms, observedP95Ms: warmSummary.p95Ms, observedMaxMs: warmSummary.maxMs,
        met: warmSamples.length >= 10 && warmSummary.p95Ms <= TARGET_WARM_P95_MS,
      },
      coldComposer: {
        target: `p95 <= ${TARGET_COLD_P95_MS} ms`, n: coldSummary.n,
        observedP50Ms: coldSummary.p50Ms, observedP95Ms: coldSummary.p95Ms, observedMaxMs: coldSummary.maxMs,
        met: coldSamples.length >= 5 && coldSummary.p95Ms <= TARGET_COLD_P95_MS,
      },
      persistedStopBarrier: {
        target: `p95 <= ${TARGET_STOP_BARRIER_P95_MS} ms`, n: stopSummary.n,
        observedP50Ms: stopSummary.p50Ms, observedP95Ms: stopSummary.p95Ms, observedMaxMs: stopSummary.maxMs,
        met: stopSamples.length >= 10 && stopSummary.p95Ms <= TARGET_STOP_BARRIER_P95_MS,
      },
    };
    evidence.verdicts = {
      ...verdicts,
      allTargetsMet: Object.values(verdicts).every((v) => v.met === true),
      scopeNote: 'Only the three measured latency targets are judged. Remote/network cancellation latency, UI click-to-server stop latency, 14-day qualification and the rest of E3 remain unmeasured / Pending.',
    };
    evidence.subObservations.notMeasured = [
      'remote/network cancellation latency (not conflated with the persisted barrier or with the browser loopback round-trip)',
      'mobile reconnect, paired-device takeover, stale approval, exhausted budget flows',
      'baseline build on the same hardware/fixture (no candidate-vs-baseline comparison was run)',
      'CPU, battery impact, GPU, streaming responsiveness, large-queue/long-history browser rendering, provider-outage behavior',
      '14-day real-use qualification log',
    ];

    t.diagnostic(`warm click→bubble p50=${warmSummary.p50Ms}ms p95=${warmSummary.p95Ms}ms n=${warmSummary.n} (target <=${TARGET_WARM_P95_MS}ms): ${verdicts.warmInteractionFeedback.met ? 'MET' : 'MISSED'}`);
    t.diagnostic(`cold fresh-context goto→composer p50=${coldSummary.p50Ms}ms p95=${coldSummary.p95Ms}ms n=${coldSummary.n} (target <=${TARGET_COLD_P95_MS}ms): ${verdicts.coldComposer.met ? 'MET' : 'MISSED'}`);
    t.diagnostic(`stop host-receipt→COMMIT barrier p50=${stopSummary.p50Ms}ms p95=${stopSummary.p95Ms}ms n=${stopSummary.n} (target <=${TARGET_STOP_BARRIER_P95_MS}ms): ${verdicts.persistedStopBarrier.met ? 'MET' : 'MISSED'}`);

    assert.ok(warmSamples.length >= 10, 'warm sample size >= 10');
    assert.ok(coldSamples.length >= 5, 'cold sample size >= 5');
    assert.ok(stopSamples.length >= 10, 'stop sample size >= 10');
    assert.ok(verdicts.warmInteractionFeedback.met, `MISSED warm interaction feedback p95: ${warmSummary.p95Ms} ms > ${TARGET_WARM_P95_MS} ms`);
    assert.ok(verdicts.coldComposer.met, `MISSED cold composer p95: ${coldSummary.p95Ms} ms > ${TARGET_COLD_P95_MS} ms`);
    assert.ok(verdicts.persistedStopBarrier.met, `MISSED persisted stop barrier p95: ${stopSummary.p95Ms} ms > ${TARGET_STOP_BARRIER_P95_MS} ms`);

    // Page-error / failed-request visibility: the synthetic profile is healthy,
    // so all four error collections must stay empty (recorded above).
    assert.deepEqual(errors.pageErrors, [], 'no page errors during sign-in, boot, warm sends, cold loads or stop samples');
    assert.deepEqual(errors.requestFailures, [], 'no failed browser requests during the run');
    assert.deepEqual(errors.consoleErrors, [], 'no browser console errors during the run');
    assert.deepEqual(errors.serverErrors, [], 'no HTTP >= 400 responses during the run');
    evidence.subObservations.errorCounts = {
      pageErrors: errors.pageErrors.length,
      consoleErrors: errors.consoleErrors.length,
      serverErrors: errors.serverErrors.length,
      requestFailures: errors.requestFailures.length,
    };
    evidence.ok = true;
  } catch (error) {
    evidence.failure = `${error?.name || 'Error'}: ${error?.message || String(error)}`;
    throw error;
  } finally {
    writeEvidence();
    try { if (observerDb) observerDb.close(); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    evidence.cleanup = {
      browserClosed: browser ? true : 'not-started', serverClosed: server ? true : 'not-started',
      runtimeDbClosed: runtime ? true : 'not-started', tempRootRemoved: tempBase ? !existsSync(tempBase) : 'not-created',
      tempRootKind: tempBase ? 'mkdtemp under os.tmpdir()' : null,
    };
    // cleanup block is written again so the committed evidence records it.
    writeEvidence();
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
