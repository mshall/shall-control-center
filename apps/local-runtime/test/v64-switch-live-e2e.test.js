// V6.4 A07 — switch account mid-stream: real headless Chromium, a temp runtime
// with a temp SQLite database and auth, the gated loopback test IdP with two
// accounts, and the real DurablePromptScheduler whose worker body is a
// deterministic BLOCKING gate (createApp({ scheduler: { worker } })).
//
// Default run: only the always-on static contract test runs; the live Chromium
// E2E is skipped. Run it with:
//
//   SHALL_V64_SWITCH_E2E=1 \
//   SHALL_V64_SWITCH_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V64_SWITCH_E2E_EVIDENCE=reports/evidence/v64-switch-live-e2e-2026-12-22.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v64-switch-live-e2e.test.js
//
// The live test never contacts real Google. The loopback IdP has no account
// chooser page (it selects user 0 or the ?test_user=<n> index), so a browser
// context route adds ?test_user=<n> to the real authorization URL before the
// request reaches the loopback IdP. No response is faked or fulfilled; the
// authorize → callback → session flow is the real local runtime auth loop.
//
// What the live test does (all browser data comes through real HTTP/UI):
//   1. Owner A signs in through the real landing button → loopback IdP → /v3.
//   2. A project/goal/badge are seeded; A sends a running prompt through the
//      composer; the real scheduler claims it and the deterministic worker gate
//      holds it (status running, lease_owner = scheduler.ownerId, initiator A).
//   3. A second A prompt is queued; the goal is attached to A's conversation;
//      A composes an unsent draft. UI shows 1 running + 1 queued, the goal
//      strip, the badge and the draft.
//   4. A chat-messages poll is held after its real response was fetched. The
//      test signs A out through the account menu → the signed-out landing
//      clears DOM/local drafts/state (auth epoch bumped). The held response,
//      which contains A's running prompt, is then released: the client's
//      epoch guard must reject it and the landing must stay clean.
//   5. B signs in through the landing button (loopback IdP test_user=1). B
//      sees only B's own workspace/project; every A project/prompt/goal/
//      conversation/inbox request through B's cookie is denied and leaks
//      nothing. B's own prompt/goal/draft are then created through the UI/API
//      and visible in B's UI only.
//   6. While B is signed in, the A row is still running and owned by A (same
//      lease, initiator A); a simultaneous second browser context signed in as
//      A sees A's running work. Releasing A's gate completes the job
//      server-side; that page shows the result, B's page still shows only B.
//   7. B uses the real "Switch account" menu → sign out → Google start with
//      intent switch_account → loopback IdP (test_user=0) → callback → /v3.
//      A is back: A's result is visible, the goal strip and badge return, and
//      every B marker/draft is gone. A's pre-switch draft is not resurrected.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const CLIENT_SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const APP_SOURCE = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
const API_SOURCE_LINE = CLIENT_SOURCE.split('\n').findIndex((line) => line.startsWith('async function api(path, opts = {}) {')) + 1;

// ---------------------------------------------------------------------------
// Always-on static contract checks (no browser; runs in the default suite)
// ---------------------------------------------------------------------------
test('V6.4 A07 static: the switch boundary clears account state, bumps the auth epoch and rejects late responses; the scheduler.worker gate seam is real', () => {
  for (const marker of [
    "auth: defaultAuthState(),",
    "const epoch = state.auth.epoch;",
    "if (state.auth.epoch !== epoch)",
    "error.code = 'auth/epoch-changed'",
    'function resetWorkspaceMemory() {',
    'state.auth.epoch += 1;',
    'state.projectRuns = []; state.queueItems = []; state.queueCounts = { running: 0, queued: 0, waiting: 0 };',
    'state.goals = []; state.deletedGoals = []; state.goalsLoaded = false;',
    'state.workspaces = []; state.workspacesError = null; state.projects = []; state.projectsWorkspaceId = null; state.projectsError = null;',
    'state.conversations = []; state.messages = []; state.actions = []; state.actionCounts = 0;',
    "const input = $('#v3-input'); if (input) input.value = '';",
    "const queueBox = $('#v3-queue-ui'); if (queueBox) { queueBox.innerHTML = ''; queueBox.hidden = true; }",
    'function clearAccountMirrors()',
    "key.startsWith('shall.v3.draft.') || key.startsWith('shall.v3.conversation.')",
    "localStorage.removeItem(key);", 'shall.v3.project', 'shall.v3.workspaceId',
    'function finishSignedOut(',
    'resetWorkspaceMemory();\n  clearAccountMirrors();',
    "history.replaceState(null, '', '/v3')",
    'function loadChat(',
    'auth/epoch-changed',
  ]) assert.ok(CLIENT_SOURCE.includes(marker), `missing V6.4 A07 client wiring: ${marker}`);

  // resetWorkspaceMemory must clear every cross-account family the switch E2E
  // checks: messages, queue, goals, conversations, workspaces, projects,
  // actions/badges and the composer input.
  const resetStart = CLIENT_SOURCE.indexOf('function resetWorkspaceMemory()');
  // W886 added the inline guard `typeof opsCenterReset === 'function'`; only a
  // top-level declaration (a line starting with `function `) ends this slice.
  const resetEnd = CLIENT_SOURCE.indexOf('\nfunction ', resetStart + 20);
  const reset = CLIENT_SOURCE.slice(resetStart, resetEnd);
  for (const cleared of ['state.messages = []', 'state.queueItems = []', 'state.goals = []', 'state.conversations = []', 'state.actionCounts = 0', 'state.workspaces = []', 'state.projects = []', 'state.queueCounts = { running: 0, queued: 0, waiting: 0 }']) {
    assert.ok(reset.includes(cleared), `resetWorkspaceMemory must clear ${cleared}`);
  }
  assert.ok(reset.includes('state.auth.epoch += 1'));

  // The "Switch account" action is literally sign-out here followed by a
  // Google start carrying the switch intent + select_account prompt.
  const switchStart = CLIENT_SOURCE.indexOf('function openSwitchAccountModal()');
  const switchModal = CLIENT_SOURCE.slice(switchStart, CLIENT_SOURCE.indexOf('function authSessionRowHtml', switchStart));
  assert.ok(switchModal.includes("performSignOut('here')"), 'switch account signs this browser out first');
  assert.ok(switchModal.includes("startGoogleSignIn({ intent: 'switch_account', prompt: 'select_account' })"), 'switch account asks Google for an account choice');
  assert.ok(switchModal.indexOf("performSignOut('here')") < switchModal.indexOf("startGoogleSignIn({ intent: 'switch_account', prompt: 'select_account' })"));

  // The deterministic worker gate is installed through the existing createApp
  // scheduler.worker seam; the real Goal-aware scheduler wrapper still runs.
  assert.ok(APP_SOURCE.includes('const { worker: injectedPromptWorker, ...schedulerRestOptions } = schedulerOptions ?? {};'));
  assert.ok(APP_SOURCE.includes('worker: (run, ctx) => goalAwarePromptWorker(run, ctx, promptWorker),'));
  assert.ok(APP_SOURCE.includes('const goalAwarePromptWorker = async (run, ctx, innerWorker) => {'));
  assert.ok(API_SOURCE_LINE > 0, 'api() exists in v3-client.js');

  // w128 fixes that close the two findings recorded before its merge (160ce4e):
  // resetWorkspaceMemory now clears the tool-picker restriction DOM, and the
  // google/start route now forwards prompt=select_account for switch_account and
  // add_account intents (not only reauth).
  assert.ok(CLIENT_SOURCE.includes("const toolsHost = $('#v3-tools-picker'); if (toolsHost) { toolsHost.innerHTML = ''; toolsHost.hidden = true; }"),
    'A07-UI-1 regression: resetWorkspaceMemory must clear the #v3-tools-picker host');
  assert.ok(APP_SOURCE.includes("const wantsAccountChoice = !wantsOwnerLink && (intent === 'switch_account' || intent === 'add_account');"),
    'A07-AUTH-1 regression: google/start must recognise switch_account/add_account account-choice intents');
  assert.ok(APP_SOURCE.includes('...(wantsReauth || wantsAccountChoice ? { prompt: \'select_account\' } : {}),'),
    'A07-AUTH-1 regression: the account-choice prompt must be forwarded to the authorization URL');
});

// ---------------------------------------------------------------------------
// Opt-in live Chromium E2E (default skipped)
// ---------------------------------------------------------------------------
const RUN_LIVE = process.env.SHALL_V64_SWITCH_E2E === '1';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V64_SWITCH_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V64_SWITCH_E2E_EVIDENCE || '';
const E2E_CLIENT_ID = '1234567890-w129switch.apps.googleusercontent.com';
const E2E_CLIENT_SECRET = 'w129-switch-e2e-test-only-client-secret';
const E2E_ISSUER = 'https://accounts.google.com';
const E2E_OWNER = Object.freeze({
  sub: 'google-sub-w129-switch-a', email: 'w129-switch-a@example.invalid', email_verified: true,
  name: 'Amira Switch Owner', picture: 'https://example.invalid/w129-a.png',
});
const E2E_OTHER = Object.freeze({
  sub: 'google-sub-w129-switch-b', email: 'w129-switch-b@example.invalid', email_verified: true,
  name: 'Bilal Switch Other', picture: 'https://example.invalid/w129-b.png',
});
const E2E_ORG_B = 'o_w129_switch_other';
const E2E_USER_B = 'u_w129_switch_other';
const E2E_WORKSPACE_B = 'w_w129_switch_other';
const E2E_PROJECT_B = 'p_w129_switch_other';
const E2E_WORKSPACE_B_NAME = 'W129 Other B Workspace';
const E2E_PROJECT_B_NAME = 'W129 OTHER B PROJECT (account-only)';
const A = Object.freeze({
  projectName: 'W129 OWNER A PROJECT (account-only)',
  goalTitle: 'W129-A GOAL — owner A only',
  actionTitle: 'W129-A BADGE — owner A approval needed',
  runningText: 'W129-A RUNNING: hold the real scheduler worker gate for account A.',
  queuedText: 'W129-A QUEUED: second account A prompt while A runs.',
  queuedTitle: 'W129-A QUEUED — stays in the owner queue',
  draftText: 'W129-A DRAFT — never sent; must clear on sign out',
});
const B = Object.freeze({
  goalTitle: 'W129-B GOAL — other B only',
  promptText: 'W129-B RUNNING: a B prompt in B own project.',
  promptTitle: 'W129-B PROMPT — other B only',
  draftText: 'W129-B DRAFT — other B only draft',
});
const A_MARKERS = [A.projectName, A.goalTitle, A.actionTitle, A.runningText, A.queuedText, A.queuedTitle, A.draftText];
const B_MARKERS = [E2E_PROJECT_B_NAME, B.goalTitle, B.promptText, B.promptTitle, B.draftText];

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [process.env.SHALL_PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try {
      const mod = req(candidate);
      if (mod && mod.chromium) return mod;
    } catch { /* try the next candidate */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live account-switch E2E: set SHALL_V64_SWITCH_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH or install it in the repo root');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const squash = (text) => String(text || '').replace(/\s+/g, ' ').trim();

async function waitFor(check, { timeoutMs = 20000, intervalMs = 60, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) { lastError = error; }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? ` (last error: ${lastError.message})` : ''}`);
}

async function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_res, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), ms);
    timer.unref?.();
  });
  try { return await Promise.race([promise, timeout]); }
  finally { clearTimeout(timer); }
}

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

function createWorkerControl() {
  const started = []; const finished = []; const gates = new Map();
  // Deterministic stand-in for the model call. The scheduler (and the real
  // Goal-aware wrapper around it) is real: only the inner worker body waits
  // on a gate. No model inference, provider, tool or network call happens.
  const worker = async (run, ctx = {}) => {
    started.push({ id: run.id, projectId: run.project_id, status: run.status, at: new Date().toISOString() });
    return await new Promise((resolveOutcome) => {
      let settled = false;
      const done = (outcome) => {
        if (settled) return;
        settled = true;
        if (outcome.status === 'completed') finished.push({ id: run.id, at: new Date().toISOString() });
        resolveOutcome(outcome);
      };
      gates.set(run.id, () => done({ status: 'completed', output: `deterministic switch E2E worker completion for ${run.id}` }));
      if (ctx.signal) ctx.signal.addEventListener('abort', () => done({ status: 'cancelled' }), { once: true });
    });
  };
  const release = (id) => {
    const gate = gates.get(id);
    if (!gate) throw new Error(`no worker gate for prompt ${id} (started: ${started.map((s) => s.id).join(', ')})`);
    gates.delete(id);
    gate();
  };
  const releaseAll = () => { for (const [id, gate] of [...gates]) { gates.delete(id); gate(); } };
  return { worker, started, finished, gates, release, releaseAll };
}

function attachDiagnostics(target, bucket) {
  target.on('console', (msg) => { if (msg.type() === 'error') bucket.consoleErrors.push(msg.text()); });
  target.on('pageerror', (err) => bucket.pageErrors.push(err.message));
  target.on('response', (res) => {
    if (res.status() < 400) return;
    let path = res.url();
    try { path = new URL(res.url()).pathname; } catch { /* keep raw */ }
    bucket.httpErrors.push(`${res.status()} ${res.request().method()} ${path}`);
  });
  target.on('requestfailed', (req) => {
    let path = req.url();
    try { path = new URL(req.url()).pathname; } catch { /* keep raw */ }
    bucket.requestFailures.push(`${req.method()} ${path} ${req.failure()?.errorText || ''}`);
  });
  return bucket;
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...rest] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), attributes: rest.map((part) => part.trim()).filter(Boolean) };
  }
  return null;
}

function markerHits(haystack, markers) {
  return markers.filter((marker) => haystack.includes(marker));
}

async function readUi(page) {
  return await page.evaluate(() => {
    const txt = (el) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
    return {
      url: location.pathname + location.search,
      bodyText: (document.body.innerText || '').replace(/\s+/g, ' ').trim(),
      html: document.documentElement.outerHTML,
      localStorage: Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])),
      sessionStorage: Object.fromEntries(Object.keys(sessionStorage).map((k) => [k, sessionStorage.getItem(k)])),
      projectOptions: [...document.querySelectorAll('#v3-sidebar-project option')].map((o) => ({ value: o.value, text: (o.textContent || '').trim() })),
      sidebarCounts: Object.fromEntries([...document.querySelectorAll('#v3-sidebar [data-sidebar-id]')]
        .map((el) => [el.dataset.sidebarId, txt(el.querySelector('.sidebar-count'))]).filter(([, v]) => v)),
      queueCounts: txt(document.querySelector('.queue-tray-counts')),
      queueRows: [...document.querySelectorAll('.queue-row')].map((row) => ({
        id: row.dataset.queueRow || null, status: row.dataset.queueStatus || null, title: txt(row.querySelector('.queue-row-title')),
      })),
      goalStrips: [...document.querySelectorAll('.goal-strip-title')].map((el) => txt(el)),
      bubbles: [...document.querySelectorAll('.message .bubble-user')].map((el) => txt(el)),
      assistant: [...document.querySelectorAll('.message.assistant')].map((el) => txt(el)),
      signinVisible: Boolean(document.querySelector('#v3-view [data-auth-action="signin"]')),
      accountButton: txt(document.querySelector('#v3-account-button')),
      inputValue: document.querySelector('#v3-input')?.value ?? null,
      viewText: txt(document.querySelector('#v3-view')),
      queueUiText: txt(document.querySelector('#v3-queue-ui')),
      lockScreen: Boolean(document.querySelector('#v3-lock-screen')),
    };
  });
}

function uiText(snap) {
  return [snap.bodyText, snap.html, JSON.stringify(snap.localStorage), JSON.stringify(snap.sessionStorage)].join('\n');
}

// Reads module-scoped `state` (v3-client.js is an ES module) by pausing inside
// its real api() function through the Chrome DevTools Protocol. This is only
// evidence: the late-response rejection is separately asserted through the DOM.
function createClientStateSampler(page) {
  return (async () => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Debugger.enable');
    let chain = Promise.resolve();
    const expression = '({ epoch: state.auth.epoch, phase: state.auth.phase, locked: Boolean(state.auth.locked), blocked: Boolean(state.auth.blocked), messages: state.messages.length, conversations: state.conversations.length, queueItems: state.queueItems.length, goals: state.goals.length, actionCounts: state.actionCounts, projectId: state.projectId || null, conversationId: state.conversationId || null, user: state.auth.user ? state.auth.user.email : null, inputValue: document.querySelector("#v3-input") ? document.querySelector("#v3-input").value : null })';
    let pendingPaused = null;
    cdp.on('Debugger.paused', (event) => { if (pendingPaused) { const resolvePaused = pendingPaused; pendingPaused = null; resolvePaused(event); } });
    async function evaluatePaused(event) {
      for (const frame of event.callFrames) {
        try {
          const result = await cdp.send('Debugger.evaluateOnCallFrame', {
            callFrameId: frame.callFrameId, expression, returnByValue: true, silent: true,
          });
          if (!result.exceptionDetails && result.result && result.result.value !== undefined) return result.result.value;
        } catch { /* try the next frame */ }
      }
      throw new Error('no paused frame could read the v3-client module state');
    }
    async function pauseAndRead() {
      const paused = new Promise((resolvePaused) => { pendingPaused = resolvePaused; });
      const breakpoint = await cdp.send('Debugger.setBreakpointByUrl', {
        urlRegex: '.*\\/v3\\/client\\.js(?:\\?.*)?$', lineNumber: API_SOURCE_LINE - 1,
      });
      let event = null;
      try {
        event = await withTimeout(paused, 9000, 'api() breakpoint after switch');
        return await evaluatePaused(event);
      } finally {
        try { await cdp.send('Debugger.removeBreakpoint', { breakpointId: breakpoint.breakpointId }); } catch { /* ignore */ }
        if (event) { try { await cdp.send('Debugger.resume'); } catch { /* ignore */ } }
        pendingPaused = null;
      }
    }
    const api = (label) => {
      const run = async () => {
        const value = await pauseAndRead();
        return { label, ...value };
      };
      chain = chain.then(run, run);
      return chain;
    };
    return { api, close: () => cdp.detach().catch(() => {}) };
  })();
}

test('V6.4 A07 live E2E — real Chromium + temp runtime/DB/auth + loopback IdP two accounts + real scheduler blocking worker: switch account mid-stream', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : join(REPO_ROOT, 'reports', 'screenshots');
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : join(REPO_ROOT, 'reports', 'evidence', 'v64-switch-live-e2e-2026-12-22.json');
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  let runtime = null; let server = null; let browser = null; let idp = null;
  let contextA = null; let contextSim = null; let pageA = null; let pageSim = null;
  let tempBase = ''; let base = ''; let port = null;
  let sampler = null;
  const screenshots = [];
  const secrets = new Set([E2E_CLIENT_SECRET]);
  const noteSecret = (value) => { if (typeof value === 'string' && value.length >= 8) secrets.add(value); };
  const requests = [];
  const idpRouteLog = [];
  const mainFrameNavigations = [];
  const redirectResponses = [];
  const diagA = { consoleErrors: [], pageErrors: [], httpErrors: [], requestFailures: [] };
  const diagSim = { consoleErrors: [], pageErrors: [], httpErrors: [], requestFailures: [] };
  const wire = { startRequests: [], logoutResponses: [] };
  const controls = createWorkerControl();
  const epochSamples = {};
  const checks = {};
  let idpUserIndex = 0;

  const evidence = {
    kind: 'v64-switch-live-e2e',
    startedAt, finishedAt: null, ok: false,
    branch: 'swarm/v64-switch-e2e', base: '01b6711',
    browser: null,
    runtime: {
      port: null, db: 'temp SQLite file (real migrations)', dataDirIsTemp: true, authConfigured: true,
      scheduler: { concurrency: 2, perProjectConcurrency: 1, pollMs: 20, leaseMs: 30000, heartbeatMs: 5000, monitorMs: 10 },
      workerSeam: 'createApp({ scheduler: { worker } }) — real DurablePromptScheduler + real Goal-aware wrapper; the inner worker waits on a deterministic blocking gate (no model/provider/tool/network call)',
    },
    identityProvider: 'gated loopback test IdP (SHALL_TEST_ONLY_IDP=1, SHALL_AUTH_TEST_IDP=1, SHALL_AUTH_TEST_DATA=1) — real Google never contacted; the browser context route only appends ?test_user=<index> to the real authorization URL to pick the loopback test account (no response is faked)',
    accounts: {
      ownerA: { name: E2E_OWNER.name, email: E2E_OWNER.email, subject: E2E_OWNER.sub },
      otherB: { name: E2E_OTHER.name, email: E2E_OTHER.email, subject: E2E_OTHER.sub },
    },
    fixture: {},
    checks, wire, epochSamples, screenshots,
    defectsFound: [],
    observations: [
      'The loopback IdP has no account chooser UI; the test context route appends test_user (0=A, 1=B) to the real authorization URL. Authorization, PKCE, state, callback and session issuing are the real temp-runtime routes.',
      'The deterministic worker gate stands in for the model call only: scheduler claims, leases, Goal eligibility/dispatch, DB rows, HTTP routes and the client DOM are real; no model output is claimed.',
    ],
    optInEnv: 'SHALL_V64_SWITCH_E2E=1',
    command: 'SHALL_V64_SWITCH_E2E=1 SHALL_V64_SWITCH_E2E_SCREENSHOT_DIR=reports/screenshots SHALL_V64_SWITCH_E2E_EVIDENCE=reports/evidence/v64-switch-live-e2e-2026-12-22.json node --test --test-reporter=spec apps/local-runtime/test/v64-switch-live-e2e.test.js',
    limits: [
      'Headless Chromium only (1440×900, light theme): no physical display, screen reader, native WKWebView or mobile pass.',
      'The loopback test IdP only stands in for Google. No real Google account, client credential or endpoint was contacted; A02 remains Blocked.',
      'All data is a fresh temp SQLite file + temp data dir; no owner runtime or owner data was used.',
      'The worker body is a deterministic blocking gate installed through the existing createApp scheduler.worker seam (no model inference, provider, tool or network call); no model output is claimed.',
      'The late response is a real GET /api/v1/conversations/:id/messages response fetched upstream via Playwright route.fetch() and held until after the real sign-out boundary; only its delivery timing is controlled, its content is the real A transcript.',
      'The second simultaneous A session is an API-created real session cookie (same start→loopback IdP→callback flow) used in a second browser context; the main page still switches through the real UI.',
      'Auth epoch values are sampled from the v3-client module state through a CDP api() breakpoint (evidence only); the primary epoch assertions are the observed late-response rejection and a fresh-document reset.',
    ],
  };

  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    evidence.screenshots = screenshots;
    evidence.runtime.port = port;
    const serialized = JSON.stringify(evidence, null, 2);
    for (const secret of secrets) if (secret && serialized.includes(secret)) throw new Error('evidence would contain a session token or secret — refusing to write');
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${serialized}\n`);
  };
  const capture = async (filename, target = pageA) => {
    if (!screenshotDir) return;
    mkdirSync(screenshotDir, { recursive: true });
    await target.screenshot({ path: join(screenshotDir, filename), fullPage: false });
    screenshots.push(filename);
  };
  const accountButtonText = async (page) => {
    try { return squash(await page.locator('#v3-account-button').innerText()); } catch { return ''; }
  };
  const snapshot = async (page = pageA) => readUi(page);
  const observeSafely = async (label) => {
    try {
      const value = await sampler.api(label);
      epochSamples[label] = value;
      return value;
    } catch (error) {
      epochSamples[label] = { label, error: String(error?.message || error) };
      return null;
    }
  };

  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v64-switch-live-e2e-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;

    process.env.SHALL_OWNER_EMAIL = E2E_OWNER.email;
    process.env.SHALL_OWNER_NAME = E2E_OWNER.name;
    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');

    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: E2E_CLIENT_ID, clientSecret: E2E_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [E2E_OWNER, E2E_OTHER], issuer: E2E_ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }
    process.env.SHALL_GOOGLE_CLIENT_ID = E2E_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = E2E_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE; delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    runtime = createApp({
      dbPath: join(tempBase, 'switch.sqlite'), dataDir,
      autoStartScheduler: true,
      queueUndoWindowMs: 120000,
      scheduler: { concurrency: 2, perProjectConcurrency: 1, pollMs: 20, leaseMs: 30000, heartbeatMs: 5000, monitorMs: 10, worker: controls.worker },
      authTestIdp: idp, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });
    evidence.runtime.port = port;

    const linkIdentity = async (subject, ownerUserId, key) => {
      const service = new AccountMigrationService(runtime.db, {
        verifyIdentity: async (_confirmation, claim) => ({
          verified: true, issuer: claim.issuer, subject: claim.subject,
          verifiedAt: new Date().toISOString(), method: 'w129-live-e2e-verified-identity',
        }),
      });
      const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
      const claim = service.prepareLink({ ownerUserId, issuer: E2E_ISSUER, subject, idempotencyKey: key });
      return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w129-live-e2e-verified-identity' } });
    };
    await linkIdentity(E2E_OWNER.sub, runtime.bootstrap.owner.id, 'w129-link-owner-a');

    // Other account B: its own organization, workspace, project (different org
    // from A -> w58 authorization must deny every A resource).
    const ownerRow = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
    runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(E2E_ORG_B, ownerRow.tenant_id, 'W129 Switch Other Org');
    runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(E2E_USER_B, ownerRow.tenant_id, E2E_OTHER.email, E2E_OTHER.name, 'org_owner', 'active', new Date().toISOString());
    runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(E2E_ORG_B, E2E_USER_B, 'org_owner');
    runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(E2E_WORKSPACE_B, E2E_ORG_B, E2E_WORKSPACE_B_NAME);
    runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(E2E_PROJECT_B, E2E_WORKSPACE_B, E2E_PROJECT_B_NAME, 'greenfield', 'active');
    await linkIdentity(E2E_OTHER.sub, E2E_USER_B, 'w129-link-other-b');
    const defaultB = runtime.workspaceLifecycle.setDefault({ ownerId: E2E_USER_B, workspaceId: E2E_WORKSPACE_B });
    assert.equal(defaultB.isDefault, true, 'B workspace is B org default');

    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    // API-side sign-in helper: real start -> loopback IdP -> callback. Used to
    // make an extra simultaneous A session (the main browser still uses UI).
    const apiSignIn = async (testUser) => {
      const startRes = await fetch(`${base}/api/v1/auth/google/start`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
      });
      assert.equal(startRes.status, 200, 'api start returns 200');
      const started = await startRes.json();
      const binding = setCookieInfo(startRes, 'shall_auth_binding');
      assert.ok(binding, 'start sets a binding cookie');
      const url = new URL(started.authorizationUrl);
      url.searchParams.set('test_user', String(testUser));
      const idpRes = await fetch(url, { redirect: 'manual' });
      assert.equal(idpRes.status, 302, 'loopback IdP authorize must redirect');
      const callback = new URL(idpRes.headers.get('location'));
      const cbRes = await fetch(callback, { redirect: 'manual', headers: { cookie: `shall_auth_binding=${binding.value}` } });
      assert.equal(cbRes.status, 302, `api callback status ${cbRes.status}: ${await cbRes.clone().text()}`);
      const session = setCookieInfo(cbRes, 'shall_web_session');
      assert.ok(session, 'callback sets shall_web_session');
      noteSecret(session.value);
      return { token: session.value, cookie: `shall_web_session=${session.value}` };
    };

    const jsonFetch = async (path, { method = 'GET', body, cookie } = {}) => {
      const headers = {};
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (cookie) headers.cookie = cookie;
      const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text();
      let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
      return { status: res.status, body: json, text, headers: res.headers };
    };

    browser = await chromium.launch({ headless: true });
    evidence.browser = { engine: 'chromium', headless: true, version: browser.version() };
    contextA = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    pageA = await contextA.newPage();
    attachDiagnostics(pageA, diagA);
    pageA.on('request', (req) => {
      let path = null; try { path = new URL(req.url()).pathname; } catch { /* external */ }
      let post = null; try { post = req.postDataJSON(); } catch { /* not JSON */ }
      requests.push({ method: req.method(), path, post, at: Date.now() });
      if (path === '/api/v1/auth/google/start' && post) wire.startRequests.push({ ...post });
    });
    pageA.on('framenavigated', (frame) => {
      if (frame === pageA.mainFrame()) {
        let path = frame.url(); try { path = new URL(frame.url()).pathname; } catch { /* keep raw */ }
        mainFrameNavigations.push(path);
      }
    });
    pageA.on('response', (res) => {
      if (res.status() < 300 || res.status() >= 400) return;
      let path = res.url(); try { path = new URL(res.url()).pathname; } catch { /* keep raw */ }
      const location = res.headers()['location'] || '';
      let locationPath = location; try { locationPath = new URL(location, res.url()).pathname; } catch { /* keep raw */ }
      redirectResponses.push({ status: res.status(), path, locationPath });
    });

    // The loopback IdP has no account chooser: select the real test account by
    // appending ?test_user=<index> to the authorization URL it receives.
    await contextA.route(`${idp.baseUrl}/o/oauth2/v2/auth**`, async (route) => {
      const url = new URL(route.request().url());
      const seenPrompt = url.searchParams.get('prompt');
      url.searchParams.set('test_user', String(idpUserIndex));
      idpRouteLog.push({ selectedTestUser: idpUserIndex, promptParam: seenPrompt, hasState: Boolean(url.searchParams.get('state')), redirectIsCallback: url.searchParams.get('redirect_uri') === `${base}/api/v1/auth/google/callback` });
      await route.continue({ url: url.toString() });
    });

    // =====================================================================
    // 1. Owner A signs in through the real landing → loopback IdP → /v3.
    // =====================================================================
    await pageA.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await pageA.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    idpUserIndex = 0;
    await pageA.locator('#v3-view [data-auth-action="signin"]').click();
    await waitFor(async () => (await accountButtonText(pageA)).includes(E2E_OWNER.name), { timeoutMs: 30000, label: 'owner A signed in through the landing UI' });
    await pageA.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    const meA0 = await pageA.evaluate(async () => (await fetch('/api/v1/auth/me')).json());
    assert.equal(meA0.principal.email, E2E_OWNER.email);
    assert.equal(meA0.identity.subject, E2E_OWNER.sub);
    const cookieA0 = (await contextA.cookies()).find((c) => c.name === 'shall_web_session')?.value;
    assert.ok(cookieA0); noteSecret(cookieA0);
    const aCookie = `shall_web_session=${cookieA0}`;
    const aSessionFirstId = meA0.session.id;
    checks.signInOwnerUI = {
      via: 'landing Sign in with Google → POST start → loopback IdP → callback → /v3; /me verified owner email',
      accountButton: squash(await accountButtonText(pageA)),
      sessionCookieHttpOnly: Boolean((await contextA.cookies()).find((c) => c.name === 'shall_web_session')?.httpOnly),
      sessionIdTail: String(aSessionFirstId).slice(-8),
    };

    // =====================================================================
    // 2. Seed A's project/goal/badge, then let A start real pending work.
    // =====================================================================
    const projectARes = await jsonFetch('/api/v1/projects', {
      method: 'POST', body: { workspaceId: runtime.bootstrap.workspaceId, name: A.projectName }, cookie: aCookie,
    });
    assert.equal(projectARes.status, 201, `A project create: ${projectARes.text.slice(0, 400)}`);
    const aProjectId = projectARes.body.project?.id ?? projectARes.body.id;
    assert.ok(aProjectId);
    const goalARes = await jsonFetch('/api/v1/goals', {
      method: 'POST', body: { projectId: aProjectId, title: A.goalTitle, objective: 'Owner A goal for the account switch test' }, cookie: aCookie,
    });
    assert.equal(goalARes.status, 201, `A goal create: ${goalARes.text.slice(0, 400)}`);
    const aGoalId = goalARes.body.goal?.id ?? goalARes.body.id;
    assert.ok(aGoalId);
    const actionARes = await jsonFetch('/api/v1/action-items', {
      method: 'POST', body: { projectId: aProjectId, title: A.actionTitle, kind: 'decision', detail: 'A-only badge fixture' }, cookie: aCookie,
    });
    assert.equal(actionARes.status, 201, `A action item create: ${actionARes.text.slice(0, 400)}`);
    const aActionId = actionARes.body.id ?? actionARes.body.item?.id;
    assert.ok(aActionId);

    const aWorkspaceId = runtime.bootstrap.workspaceId;
    const aChatBase = `${base}/v3?workspaceId=${encodeURIComponent(aWorkspaceId)}&experience=chat&view=chat&projectId=${encodeURIComponent(aProjectId)}`;
    await pageA.goto(aChatBase, { waitUntil: 'domcontentloaded' });
    await pageA.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await waitFor(async () => (await accountButtonText(pageA)).includes(E2E_OWNER.name), { timeoutMs: 30000, label: 'A project view booted for A' });
    await waitFor(() => pageA.evaluate(() => document.querySelector('#v3-sidebar [data-sidebar-id="work:needsAction"] .sidebar-count')?.textContent?.trim() === '1'), { timeoutMs: 20000, label: 'A badge (1) visible in the sidebar' });
    const projectOptionsA = await pageA.locator('#v3-sidebar-project option').evaluateAll((opts) => opts.map((o) => o.value));
    assert.ok(projectOptionsA.includes(aProjectId), 'A sees the seeded A project in the sidebar');

    await pageA.locator('#v3-input').fill(A.runningText);
    const postRunWait = pageA.waitForResponse((res) => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/v1/prompts', { timeout: 20000 });
    await pageA.locator('#v3-send').click();
    const postRunRes = await postRunWait;
    assert.equal(postRunRes.status(), 201, 'A running prompt create via real composer succeeded');
    const aRun = await postRunRes.json();
    const aRunningId = aRun.id;
    const aConversationId = aRun.conversationId;
    assert.ok(aRunningId && aConversationId, 'composer response names the prompt and conversation');
    await waitFor(() => controls.started.some((s) => s.id === aRunningId), { timeoutMs: 20000, label: 'real scheduler claims A and the deterministic worker gate holds it' });
    await waitFor(() => pageA.evaluate((text) => [...document.querySelectorAll('.message .bubble-user')].some((el) => el.textContent.includes(text)), A.runningText), { timeoutMs: 20000, label: 'A running prompt bubble visible' });
    await waitFor(() => pageA.evaluate(() => (document.querySelector('.queue-tray-counts')?.textContent || '').includes('1 running')), { timeoutMs: 20000, label: 'queue tray shows A prompt 1 running' });
    await waitFor(() => pageA.evaluate(() => document.body.innerText.includes('Working')), { timeoutMs: 10000, label: 'A running prompt shows Working…' });
    const rowWhileRunning = runtime.db.prepare('SELECT id, project_id, status, lease_owner, output_text, started_at, context_json FROM prompt_runs WHERE id = ?').get(aRunningId);
    assert.equal(rowWhileRunning.status, 'running');
    assert.equal(rowWhileRunning.lease_owner, runtime.scheduler.ownerId);
    assert.equal(rowWhileRunning.output_text, null);
    const aRunContext = JSON.parse(rowWhileRunning.context_json || '{}');
    assert.equal(aRunContext.initiatingUserId, runtime.bootstrap.owner.id, 'the running prompt is attributed to owner A');
    assert.equal(rowWhileRunning.project_id, aProjectId);

    // Second A prompt: queued behind A's running prompt (perProjectConcurrency 1).
    const queuedARes = await jsonFetch('/api/v1/prompts', {
      method: 'POST', body: { projectId: aProjectId, promptText: A.queuedText, title: A.queuedTitle }, cookie: aCookie,
    });
    assert.equal(queuedARes.status, 201, `A queued prompt create: ${queuedARes.text.slice(0, 400)}`);
    const aQueuedId = queuedARes.body.id;
    assert.ok(aQueuedId);
    await waitFor(() => pageA.evaluate(() => {
      const text = document.querySelector('.queue-tray-counts')?.textContent || '';
      return text.includes('1 running') && text.includes('1 queued');
    }), { timeoutMs: 20000, label: 'queue tray shows 1 running + 1 queued for A' });
    await waitFor(() => pageA.evaluate((title) => document.body.innerText.includes(title), A.queuedTitle), { timeoutMs: 15000, label: 'A queued prompt title visible' });
    assert.ok(!controls.started.some((s) => s.id === aQueuedId), 'A queued prompt is not claimed while the A lane is busy');

    // Attach A's goal to A's conversation so the conversation goal strip shows it.
    const attachARes = await jsonFetch(`/api/v1/goals/${encodeURIComponent(aGoalId)}/attach`, {
      method: 'POST', body: { conversationId: aConversationId }, cookie: aCookie,
    });
    assert.ok(attachARes.status >= 200 && attachARes.status < 300, `A goal attach: ${attachARes.status} ${attachARes.text.slice(0, 300)}`);
    await pageA.reload({ waitUntil: 'domcontentloaded' });
    await pageA.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await waitFor(async () => (await accountButtonText(pageA)).includes(E2E_OWNER.name), { timeoutMs: 30000, label: 'A reloaded signed-in view' });
    await waitFor(() => pageA.evaluate((title) => [...document.querySelectorAll('.goal-strip-title')].some((el) => el.textContent.includes(title)), A.goalTitle), { timeoutMs: 20000, label: 'A goal strip visible in A chat' });
    await waitFor(() => pageA.evaluate(() => (document.querySelector('.queue-tray-counts')?.textContent || '').includes('1 running')), { timeoutMs: 20000, label: 'A reloaded queue tray shows 1 running' });
    await waitFor(() => pageA.evaluate(() => (document.querySelector('.queue-tray-counts')?.textContent || '').includes('1 queued')), { timeoutMs: 20000, label: 'A reloaded queue tray shows 1 queued' });
    await waitFor(() => pageA.evaluate(() => document.querySelector('#v3-sidebar [data-sidebar-id="work:needsAction"] .sidebar-count')?.textContent?.trim() === '1'), { timeoutMs: 20000, label: 'A reloaded badge visible' });

    // A's unsent draft (saved by the composer's 250 ms debounce).
    await pageA.locator('#v3-input').fill(A.draftText);
    await waitFor(() => pageA.evaluate((text) => Object.keys(localStorage).some((k) => k.startsWith('shall.v3.draft.') && localStorage.getItem(k) === text), A.draftText), { timeoutMs: 5000, label: 'A draft saved in localStorage' });
    await sleep(400);
    const aBefore = await snapshot();
    assert.equal(aBefore.inputValue, A.draftText, 'A composer holds the unsent draft');
    // The action item is rendered as the sidebar badge count (1); its title is
    // not printed in the shell, so it is checked for absence/leak only.
    const aBeforeExpected = A_MARKERS.filter((marker) => marker !== A.actionTitle);
    const aBeforeMissing = aBeforeExpected.filter((marker) => !uiText(aBefore).includes(marker));
    assert.deepEqual(aBeforeMissing, [], `A's own state should contain every visible A marker before sign-out: missing ${aBeforeMissing.join(' | ')}`);
    assert.ok(aBefore.bubbles.some((t) => t.includes(A.runningText)));
    assert.ok(aBefore.queueRows.some((r) => r.id === aRunningId && r.status === 'running'));
    assert.ok(aBefore.queueRows.some((r) => r.id === aQueuedId && r.status === 'queued'));
    assert.ok(aBefore.goalStrips.some((t) => t.includes(A.goalTitle)));
    assert.equal(aBefore.sidebarCounts['work:needsAction'], '1', 'A badge count is 1');
    checks.ownerAState = {
      projectId: aProjectId, goalId: aGoalId, actionItemId: aActionId, conversationId: aConversationId,
      runningPromptId: aRunningId, queuedPromptId: aQueuedId,
      runningRow: { status: rowWhileRunning.status, leaseOwnerIsScheduler: rowWhileRunning.lease_owner === runtime.scheduler.ownerId, initiatingUserId: aRunContext.initiatingUserId, startedAt: Boolean(rowWhileRunning.started_at) },
      workerStarted: controls.started.map((s) => s.id),
      queueTray: aBefore.queueCounts, queueRows: aBefore.queueRows, goalStrips: aBefore.goalStrips,
      sidebarCounts: aBefore.sidebarCounts, draftSaved: Object.keys(aBefore.localStorage).filter((k) => k.startsWith('shall.v3.draft.')),
      accountButton: aBefore.accountButton,
    };
    await capture('v64-switch-live-e2e-01-a-running-queued-draft-badge.png');

    // =====================================================================
    // 3. A chat poll is held (real response, delayed delivery); then A signs
    //    out via the real account menu; then the held response is released.
    // =====================================================================
    let holdArmed = true;
    let heldResolve;
    const heldSignal = new Promise((resolveHeld) => { heldResolve = resolveHeld; });
    let releaseResolve;
    const releaseSignal = new Promise((resolveRelease) => { releaseResolve = resolveRelease; });
    let routeFinishedResolve;
    const routeFinished = new Promise((resolveFinished) => { routeFinishedResolve = resolveFinished; });
    let heldInfo = null;
    let routeError = null;
    const messagesHandler = async (route) => {
      if (!holdArmed) return route.continue();
      holdArmed = false;
      try {
        const upstream = await route.fetch();
        const text = await upstream.text();
        let body = null; try { body = JSON.parse(text); } catch { /* non-JSON */ }
        heldInfo = {
          path: new URL(route.request().url()).pathname,
          status: upstream.status(), bytes: text.length,
          messageCount: Array.isArray(body?.messages) ? body.messages.length : null,
          containsRunningText: text.includes(A.runningText),
          containsQueuedText: text.includes(A.queuedText),
        };
        heldResolve();
        await releaseSignal;
        await route.fulfill({ response: upstream });
        routeFinishedResolve();
      } catch (error) {
        routeError = String(error?.message || error);
        try { heldResolve(); } catch { /* ignore */ }
        try { routeFinishedResolve(); } catch { /* ignore */ }
      }
    };
    await pageA.route(`**/api/v1/conversations/${aConversationId}/messages?*`, messagesHandler);
    await withTimeout(heldSignal, 15000, 'the chat messages poll was held after fetching the real A transcript');
    assert.ok(heldInfo, `held transcript info present${routeError ? `: ${routeError}` : ''}`);
    assert.equal(heldInfo.status, 200);
    assert.equal(heldInfo.containsRunningText, true, 'the held response is real A transcript data');
    const heldAt = Date.now();

    // Real sign-out: account button → Sign out → Sign out here.
    await pageA.locator('#v3-account-button').click();
    await pageA.waitForSelector('#v3-account-menu:not([hidden])', { timeout: 10000 });
    await pageA.locator('#v3-account-menu [data-account-action="sign-out"]').click();
    await pageA.waitForSelector('#v3-signout-here', { state: 'visible', timeout: 10000 });
    const logoutWait = pageA.waitForResponse((res) => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/v1/auth/logout', { timeout: 15000 });
    await pageA.locator('#v3-signout-here').click();
    const logoutRes = await logoutWait;
    let logoutBody = null; try { logoutBody = await logoutRes.json(); } catch { /* non-JSON */ }
    assert.equal(logoutRes.status(), 200, 'POST /api/v1/auth/logout returns 200');
    wire.logoutResponses.push({ status: logoutRes.status(), ok: logoutBody?.ok ?? null, signedIn: logoutBody?.signedIn ?? null, scope: logoutBody?.scope ?? null, everywhere: logoutBody?.everywhere ?? null });
    await pageA.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 20000 });
    const aSignedOut = await snapshot();
    assert.equal(new URL(base + aSignedOut.url).pathname, '/v3', 'sign-out returns the URL to /v3');
    assert.equal(new URL(base + aSignedOut.url).search, '', 'sign-out drops the old project/conversation query');
    assert.equal(aSignedOut.signinVisible, true, 'signed-out landing shown');
    assert.equal(aSignedOut.inputValue, '', 'composer input is cleared at the sign-out boundary');
    // w128 fix (merged 160ce4e): resetWorkspaceMemory now clears/hides the
    // composer plugin-tools host (#v3-tools-picker) so its aria-live restriction
    // summary no longer names the previous account project after sign-out.
    // A07-UI-1 was observed before that merge; this rerun requires zero residual.
    const aSignedOutVisible = [aSignedOut.bodyText, JSON.stringify(aSignedOut.localStorage), JSON.stringify(aSignedOut.sessionStorage)].join('\n');
    assert.deepEqual(markerHits(aSignedOutVisible, A_MARKERS), [], 'sign-out clears every visible A marker, localStorage and sessionStorage');
    const residualAfterSignOut = await pageA.evaluate((projectName) => {
      const el = document.querySelector('.shall-pd-tools-restriction-text');
      const host = document.querySelector('#v3-tools-picker');
      const composer = document.querySelector('#v3-composer-wrap');
      return {
        host: Boolean(host),
        hostInnerHtmlLength: host ? host.innerHTML.length : null,
        hostHidden: host ? host.hidden : null,
        selector: el ? '.shall-pd-tools-restriction-text (inside #v3-tools-picker)' : null,
        text: el ? el.textContent.trim() : null,
        namesOldProject: Boolean(el && el.textContent.includes(projectName)),
        renderedRects: el ? el.getClientRects().length : null,
        bodyInnerTextIncludesProject: document.body.innerText.includes(projectName),
        composerHidden: composer ? (composer.hidden || composer.getClientRects().length === 0) : null,
      };
    }, A.projectName);
    const residualHtmlMarkers = markerHits(aSignedOut.html, A_MARKERS);
    assert.deepEqual(residualHtmlMarkers, [], 'A07-UI-1 fixed: sign-out clears every A marker from the full DOM (incl. #v3-tools-picker restriction text), localStorage and sessionStorage');
    assert.equal(residualAfterSignOut.namesOldProject, false, 'A07-UI-1 fixed: the plugin-tools restriction summary no longer names A project');
    assert.equal(residualAfterSignOut.hostInnerHtmlLength, 0, 'A07-UI-1 fixed: #v3-tools-picker innerHTML is cleared');
    assert.equal(residualAfterSignOut.hostHidden, true, 'A07-UI-1 fixed: #v3-tools-picker is hidden');
    assert.equal(residualAfterSignOut.bodyInnerTextIncludesProject, false, 'old project name is not visible in innerText');
    assert.deepEqual(Object.keys(aSignedOut.localStorage).filter((k) => k.startsWith('shall.v3.draft.') || k.startsWith('shall.v3.conversation.')), [], 'draft + conversation mirrors removed');
    assert.equal(aSignedOut.localStorage['shall.v3.project'], undefined);
    assert.equal(aSignedOut.localStorage['shall.v3.workspaceId'], undefined);
    assert.deepEqual(aSignedOut.projectOptions, [], 'project options cleared after sign-out');
    assert.equal(squash(aSignedOut.queueUiText || ''), '', 'queue tray cleared after sign-out');
    checks.signOutClearsA = {
      logoutStatus: logoutRes.status(), logoutBodyFields: wire.logoutResponses.at(-1),
      landingVisible: aSignedOut.signinVisible, url: aSignedOut.url, inputCleared: aSignedOut.inputValue === '',
      draftsAfterSignOut: Object.keys(aSignedOut.localStorage).filter((k) => k.startsWith('shall.v3.draft.')),
      markersLeftVisible: markerHits(aSignedOutVisible, A_MARKERS),
      hiddenDomResidualAfterSignOut: { markers: residualHtmlMarkers, ...residualAfterSignOut },
      toolsPickerCleared: residualAfterSignOut.hostInnerHtmlLength === 0 && residualAfterSignOut.hostHidden === true,
      allAMarkersAfterSignOut: markerHits(uiText(aSignedOut), A_MARKERS),
      projectMirror: aSignedOut.localStorage['shall.v3.project'] ?? null,
      workspaceMirror: aSignedOut.localStorage['shall.v3.workspaceId'] ?? null,
      accountButton: aSignedOut.accountButton,
    };

    // Release the held real A transcript AFTER the sign-out boundary. The
    // client's auth epoch guard must reject it; nothing of A may paint onto
    // the signed-out landing.
    releaseResolve();
    await withTimeout(routeFinished, 10000, 'held A transcript delivery completes');
    await sleep(700);
    const afterLateRelease = await snapshot();
    assert.ok(!routeError, `held response delivery should not error: ${routeError || ''}`);
    assert.equal(afterLateRelease.signinVisible, true, 'late A response must not replace the signed-out landing');
    assert.deepEqual(markerHits(afterLateRelease.bodyText, A_MARKERS), [], 'late A response must not paint any visible A data after sign-out');
    assert.deepEqual(markerHits(JSON.stringify(afterLateRelease.localStorage) + JSON.stringify(afterLateRelease.sessionStorage), A_MARKERS), [], 'late A response must not write A data into storage');
    assert.deepEqual(markerHits(afterLateRelease.html, A_MARKERS), [], 'A07-UI-1 fixed + late response rejected: no A marker in the full DOM after release');
    assert.deepEqual(markerHits(uiText(afterLateRelease), A_MARKERS), [], 'late A response must not paint/write any A data after sign-out');
    assert.equal(afterLateRelease.inputValue, '', 'late A response must not restore the draft into the composer');
    assert.equal(afterLateRelease.lockScreen, false);
    checks.lateResponseAfterSignOut = {
      upstreamStatus: heldInfo.status, bytes: heldInfo.bytes, messageCount: heldInfo.messageCount,
      containedRunningPromptText: heldInfo.containsRunningText, containedQueuedPromptText: heldInfo.containsQueuedText,
      deliveredAfter: 'real sign-out boundary (POST /api/v1/auth/logout 200 → signed-out landing)',
      landingStillVisible: afterLateRelease.signinVisible,
      aMarkersInVisibleDomAfterRelease: markerHits(afterLateRelease.bodyText, A_MARKERS),
      aMarkersInStorageAfterRelease: markerHits(JSON.stringify(afterLateRelease.localStorage) + JSON.stringify(afterLateRelease.sessionStorage), A_MARKERS),
      htmlResidualMarkersUnchangedFromSignOut: markerHits(afterLateRelease.html, A_MARKERS),
      visibleViewTextAfterRelease: afterLateRelease.viewText.slice(0, 200),
      draftRestored: false,
    };
    await pageA.unroute(`**/api/v1/conversations/${aConversationId}/messages?*`, messagesHandler);
    await capture('v64-switch-live-e2e-02-a-signed-out-landing-after-late-response.png');

    // =====================================================================
    // 4. B signs in through the real landing button → loopback IdP (B).
    //    The auth epoch is a fresh document; B must see none of A.
    // =====================================================================
    if (RUN_LIVE) sampler = await createClientStateSampler(pageA);
    idpUserIndex = 1;
    // Arm the api() breakpoint BEFORE the real sign-in click: the start call is
    // the first api() call after sign-out and samples the bumped epoch.
    const signedOutSamplePromise = observeSafely('afterSignOutBeforeBSignIn');
    await sleep(350);
    await pageA.evaluate(() => { setTimeout(() => document.querySelector('#v3-view [data-auth-action="signin"]').click(), 0); });
    await signedOutSamplePromise;
    await waitFor(async () => (await accountButtonText(pageA)).includes(E2E_OTHER.name), { timeoutMs: 45000, label: 'account B signed in through the landing UI' });
    await pageA.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await waitFor(() => pageA.evaluate(() => [...document.querySelectorAll('#v3-sidebar-project option')].some((o) => o.value.length > 0)), { timeoutMs: 20000, label: 'B workspace project options loaded' });
    const meB = await pageA.evaluate(async () => (await fetch('/api/v1/auth/me')).json());
    assert.equal(meB.principal.email, E2E_OTHER.email);
    assert.equal(meB.identity.subject, E2E_OTHER.sub);
    const cookieB = (await contextA.cookies()).find((c) => c.name === 'shall_web_session')?.value;
    assert.ok(cookieB); noteSecret(cookieB);
    const bCookie = `shall_web_session=${cookieB}`;
    const bLanding = await snapshot();
    assert.deepEqual(markerHits(uiText(bLanding), A_MARKERS), [], 'B landing after switch shows no A data');
    assert.equal(bLanding.signinVisible, false, 'B is signed in');
    assert.equal(bLanding.inputValue, '', 'B composer is empty (no A draft)');
    assert.deepEqual(bLanding.projectOptions.map((o) => o.value).filter(Boolean), [E2E_PROJECT_B], 'B project picker shows only B workspace project (plus its empty placeholder)');
    assert.deepEqual(Object.keys(bLanding.localStorage).filter((k) => k.startsWith('shall.v3.draft.')), [], 'no draft mirrors survive into B');
    assert.ok(String(bLanding.sessionStorage['shall.v3.accountHint'] || '').includes(E2E_OTHER.email), 'per-tab hint is B after verified /me');
    checks.signInOtherB = {
      via: 'signed-out landing Sign in with Google → loopback IdP test_user=1 → callback → /v3',
      email: meB.principal.email, subject: meB.identity.subject,
      accountButton: bLanding.accountButton,
      projectOptions: bLanding.projectOptions, sidebarCounts: bLanding.sidebarCounts,
      aMarkersOnBLanding: markerHits(uiText(bLanding), A_MARKERS),
      sessionHintIsB: String(bLanding.sessionStorage['shall.v3.accountHint'] || '').includes(E2E_OTHER.email),
    };
    // Server-side isolation through B's real session cookie: every A resource
    // is denied, and no response body leaks an A marker.
    const deniedPaths = [
      `/api/v1/prompts?projectId=${encodeURIComponent(aProjectId)}&limit=50`,
      `/api/v1/goals?projectId=${encodeURIComponent(aProjectId)}`,
      `/api/v1/conversations?projectId=${encodeURIComponent(aProjectId)}`,
      `/api/v1/conversations/${encodeURIComponent(aConversationId)}/messages?projectId=${encodeURIComponent(aProjectId)}`,
      `/api/v1/projects/${encodeURIComponent(aProjectId)}`,
      `/api/v1/projects?workspaceId=${encodeURIComponent(aWorkspaceId)}`,
      `/api/v1/inbox?status=open&projectId=${encodeURIComponent(aProjectId)}`,
    ];
    const denied = [];
    for (const path of deniedPaths) {
      const res = await jsonFetch(path, { cookie: bCookie });
      const hit = markerHits(res.text, A_MARKERS);
      denied.push({ path: path.replace(/\?.*/, (q) => q.replace(/=[^&]*/g, '=…')), status: res.status, code: res.body?.code ?? null, bodyBytes: res.text.length, leakedAMarkers: hit });
      assert.ok(res.status === 403 || res.status === 404, `B must be denied A resource ${path} (got ${res.status})`);
      assert.deepEqual(hit, [], `B denial for ${path} must not include A data`);
    }
    const deniedMutation = await jsonFetch('/api/v1/prompts', {
      method: 'POST', cookie: bCookie, body: { projectId: aProjectId, promptText: 'W129-B CROSS-PROJECT WRITE ATTEMPT', title: 'W129-B CROSS-PROJECT WRITE ATTEMPT' },
    });
    assert.ok([403, 404].includes(deniedMutation.status), `B cannot create a prompt in A project (got ${deniedMutation.status})`);
    const crossWrites = runtime.db.prepare("SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ? AND prompt_text LIKE 'W129-B CROSS-PROJECT WRITE ATTEMPT%'").get(aProjectId).n;
    assert.equal(crossWrites, 0, 'no cross-account prompt row was inserted');
    const bWorkspaces = await jsonFetch('/api/v1/workspaces', { cookie: bCookie });
    assert.equal(bWorkspaces.status, 200);
    const bWorkspaceIds = (bWorkspaces.body.workspaces || []).map((w) => w.id);
    assert.deepEqual(bWorkspaceIds, [E2E_WORKSPACE_B], 'B workspace list contains only B workspace');
    assert.ok(!bWorkspaces.text.includes(A.projectName));
    const bProjects = await jsonFetch(`/api/v1/projects?workspaceId=${encodeURIComponent(E2E_WORKSPACE_B)}`, { cookie: bCookie });
    assert.equal(bProjects.status, 200);
    const bProjectIds = (bProjects.body.projects || []).map((p) => p.id);
    assert.deepEqual(bProjectIds, [E2E_PROJECT_B], 'B project list contains only B project');
    checks.serverIsolation = {
      bSessionEmail: meB.principal.email,
      deniedRequests: denied,
      deniedMutation: { path: '/api/v1/prompts', status: deniedMutation.status, code: deniedMutation.body?.code ?? null, crossAccountRowsInserted: crossWrites },
      bWorkspaceIds, bProjectIds,
    };

    // =====================================================================
    // 5. B creates its own visible data (project select → composer → goal →
    //    draft). B UI shows only B; no A and no A badge remains.
    // =====================================================================
    // Sample the freshly loaded B document at the first api() call made by the
    // real project selection: epoch 0 (new document), signed in as B, empty state.
    const bLoadedSamplePromise = observeSafely('afterBLoaded');
    await sleep(350);
    const selectBPromise = pageA.locator('#v3-sidebar-project').selectOption(E2E_PROJECT_B);
    await bLoadedSamplePromise;
    await selectBPromise;
    await waitFor(() => pageA.evaluate((pid) => new URL(location.href).searchParams.get('projectId') === pid, E2E_PROJECT_B), { timeoutMs: 15000, label: 'B selected its own project through the sidebar selector' });
    await pageA.waitForSelector('#v3-input', { state: 'visible', timeout: 15000 });
    await pageA.locator('#v3-input').fill(B.promptText);
    const bPromptWait = pageA.waitForResponse((res) => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/v1/prompts', { timeout: 20000 });
    await pageA.locator('#v3-send').click();
    const bPromptRes = await bPromptWait;
    assert.equal(bPromptRes.status(), 201, 'B prompt create via real composer succeeded');
    const bPromptBody = await bPromptRes.json();
    const bPromptId = bPromptBody.id;
    const bConversationId = bPromptBody.conversationId;
    assert.ok(bPromptId && bConversationId);
    await waitFor(() => controls.started.some((s) => s.id === bPromptId), { timeoutMs: 20000, label: 'scheduler claims B prompt with the blocking gate' });
    await waitFor(() => pageA.evaluate((text) => [...document.querySelectorAll('.message .bubble-user')].some((el) => el.textContent.includes(text)), B.promptText), { timeoutMs: 20000, label: 'B prompt bubble visible' });
    await waitFor(() => pageA.evaluate(() => (document.querySelector('.queue-tray-counts')?.textContent || '').includes('1 running')), { timeoutMs: 20000, label: 'B queue tray shows B prompt running' });

    const bGoalRes = await jsonFetch('/api/v1/goals', {
      method: 'POST', cookie: bCookie, body: { projectId: E2E_PROJECT_B, title: B.goalTitle, objective: 'Other B goal in B own project' },
    });
    assert.equal(bGoalRes.status, 201, `B goal create: ${bGoalRes.status} ${bGoalRes.text.slice(0, 300)}`);
    const bGoalId = bGoalRes.body.goal?.id ?? bGoalRes.body.id;
    const bAttach = await jsonFetch(`/api/v1/goals/${encodeURIComponent(bGoalId)}/attach`, { method: 'POST', cookie: bCookie, body: { conversationId: bConversationId } });
    assert.ok(bAttach.status >= 200 && bAttach.status < 300, `B goal attach: ${bAttach.status}`);
    const bChatUrl = `${base}/v3?workspaceId=${encodeURIComponent(E2E_WORKSPACE_B)}&experience=chat&view=chat&projectId=${encodeURIComponent(E2E_PROJECT_B)}&conversationId=${encodeURIComponent(bConversationId)}`;
    await pageA.goto(bChatUrl, { waitUntil: 'domcontentloaded' });
    await pageA.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await waitFor(async () => (await accountButtonText(pageA)).includes(E2E_OTHER.name), { timeoutMs: 30000, label: 'B own chat booted' });
    await waitFor(() => pageA.evaluate((title) => [...document.querySelectorAll('.goal-strip-title')].some((el) => el.textContent.includes(title)), B.goalTitle), { timeoutMs: 20000, label: 'B goal strip visible in B chat' });
    await waitFor(() => pageA.evaluate(() => (document.querySelector('.queue-tray-counts')?.textContent || '').includes('1 running')), { timeoutMs: 20000, label: 'B own chat shows the B queue row' });
    await pageA.locator('#v3-input').fill(B.draftText);
    await waitFor(() => pageA.evaluate((text) => Object.keys(localStorage).some((k) => k.startsWith('shall.v3.draft.') && localStorage.getItem(k) === text), B.draftText), { timeoutMs: 5000, label: 'B draft saved' });
    await sleep(400);
    const bWithData = await snapshot();
    assert.deepEqual(markerHits(uiText(bWithData), A_MARKERS), [], 'B with its own data still has zero A markers');
    for (const marker of [B.goalTitle, B.promptText, B.draftText]) assert.ok(uiText(bWithData).includes(marker), `B sees its own data: ${marker}`);
    assert.deepEqual(bWithData.projectOptions.map((o) => o.value).filter(Boolean), [E2E_PROJECT_B]);
    assert.deepEqual(bWithData.queueRows.map((r) => r.id), [bPromptId]);
    assert.equal(bWithData.sidebarCounts['work:needsAction'], undefined, 'no A action badge for B (inbox is owner-only → 403, fail-closed)');
    assert.equal(bWithData.sidebarCounts['work:queue'], '1', 'B queue count is B own only');
    assert.equal(bWithData.bubbles.length, 1, 'B conversation has one message (its own prompt)');
    assert.ok(bWithData.bubbles[0].includes(B.promptText));
    assert.ok(bWithData.goalStrips.every((t) => !t.includes(A.goalTitle)));
    checks.bOwnData = {
      noAMarkers: markerHits(uiText(bWithData), A_MARKERS),
      goalStrip: bWithData.goalStrips, queueRows: bWithData.queueRows, queueTray: bWithData.queueCounts,
      bubbles: bWithData.bubbles, sidebarCounts: bWithData.sidebarCounts,
      projectOptions: bWithData.projectOptions, draftSaved: Object.keys(bWithData.localStorage).filter((k) => k.startsWith('shall.v3.draft.')),
      badgeNeedsAction: bWithData.sidebarCounts['work:needsAction'] ?? null,
      bGoalId, bPromptId, bConversationId,
    };
    await capture('v64-switch-live-e2e-03-b-own-data.png');

    // =====================================================================
    // 6. While B is signed in: A's job keeps running server-side, owned by A.
    //    A second simultaneous browser context signed in as A sees A's work;
    //    releasing the gate completes the job server-side; B's page never
    //    receives any A marker.
    // =====================================================================
    const rowDuringB = runtime.db.prepare('SELECT id, project_id, status, lease_owner, output_text, started_at, context_json FROM prompt_runs WHERE id = ?').get(aRunningId);
    assert.equal(rowDuringB.status, 'running', 'A job keeps running while B is signed in');
    assert.equal(rowDuringB.lease_owner, runtime.scheduler.ownerId, 'A job lease is the scheduler owner, not B');
    assert.equal(rowDuringB.output_text, null);
    assert.equal(JSON.parse(rowDuringB.context_json || '{}').initiatingUserId, runtime.bootstrap.owner.id);
    assert.equal(controls.started.filter((s) => s.id === aRunningId).length, 1, 'A worker gate started exactly once');
    assert.ok(controls.gates.has(aRunningId), 'A worker gate is still held while B is signed in');
    assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(bPromptId).status, 'running');
    assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(aQueuedId).status, 'queued');

    const simSignIn = await apiSignIn(0);
    const simMe = await jsonFetch('/api/v1/auth/me', { cookie: simSignIn.cookie });
    assert.equal(simMe.status, 200);
    assert.equal(simMe.body.principal.email, E2E_OWNER.email);
    contextSim = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    await contextSim.addCookies([{ name: 'shall_web_session', value: simSignIn.token, domain: '127.0.0.1', path: '/', httpOnly: true, sameSite: 'Strict' }]);
    pageSim = await contextSim.newPage();
    attachDiagnostics(pageSim, diagSim);
    await pageSim.goto(`${base}/v3?workspaceId=${encodeURIComponent(aWorkspaceId)}&experience=chat&view=chat&projectId=${encodeURIComponent(aProjectId)}&conversationId=${encodeURIComponent(aConversationId)}`, { waitUntil: 'domcontentloaded' });
    await pageSim.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await waitFor(async () => (await accountButtonText(pageSim)).includes(E2E_OWNER.name), { timeoutMs: 30000, label: 'simultaneous A session booted' });
    await waitFor(() => pageSim.evaluate((text) => [...document.querySelectorAll('.message .bubble-user')].some((el) => el.textContent.includes(text)), A.runningText), { timeoutMs: 20000, label: 'simultaneous A session sees A running prompt' });
    await waitFor(() => pageSim.evaluate(() => document.querySelector('#v3-sidebar [data-sidebar-id="work:needsAction"] .sidebar-count')?.textContent?.trim() === '1'), { timeoutMs: 20000, label: 'simultaneous A page shows the A badge' });
    const simBefore = await snapshot(pageSim);
    assert.deepEqual(markerHits(uiText(simBefore), B_MARKERS), [], 'simultaneous A page shows no B data');
    assert.equal(simBefore.sidebarCounts['work:needsAction'], '1', 'simultaneous A page still sees A badge');
    assert.ok(simBefore.queueRows.some((r) => r.id === aRunningId && r.status === 'running'));

    controls.release(aRunningId);
    await waitFor(() => runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(aRunningId).status === 'completed', { timeoutMs: 20000, label: 'A job completes server-side after gate release' });
    const rowAfterRelease = runtime.db.prepare('SELECT id, status, output_text, lease_owner, completed_at FROM prompt_runs WHERE id = ?').get(aRunningId);
    const aCompletionText = `deterministic switch E2E worker completion for ${aRunningId}`;
    assert.equal(rowAfterRelease.output_text, aCompletionText);
    assert.equal(rowAfterRelease.lease_owner, null);
    await waitFor(() => pageSim.evaluate((text) => document.body.innerText.includes(text), aCompletionText), { timeoutMs: 20000, label: 'simultaneous A page shows the completed result' });
    await sleep(500);
    const bPageAfterACompletion = await snapshot();
    assert.deepEqual(markerHits(uiText(bPageAfterACompletion), A_MARKERS), [], 'A completing must not paint into B page');
    assert.ok(bPageAfterACompletion.bubbles.some((t) => t.includes(B.promptText)), 'B page still shows B own prompt');
    // After A's lane frees, the A queued prompt is claimed and reaches the gate.
    await waitFor(() => controls.started.some((s) => s.id === aQueuedId), { timeoutMs: 20000, label: 'A queued prompt is claimed after A running completes' });
    assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(aQueuedId).status, 'running');
    checks.jobContinuesServerSide = {
      whileBSignedIn: {
        status: rowDuringB.status, leaseOwner: rowDuringB.lease_owner, leaseOwnerIsScheduler: rowDuringB.lease_owner === runtime.scheduler.ownerId,
        initiatingUserId: JSON.parse(rowDuringB.context_json || '{}').initiatingUserId, projectId: rowDuringB.project_id,
        workerStartedOnce: controls.started.filter((s) => s.id === aRunningId).length === 1, gateStillHeld: true,
        bPromptStatus: 'running', aQueuedStatus: 'queued',
      },
      afterGateRelease: { status: rowAfterRelease.status, outputText: rowAfterRelease.output_text, leaseOwnerCleared: rowAfterRelease.lease_owner === null, completedAt: rowAfterRelease.completed_at },
      completedWhileBSignedIn: (await accountButtonText(pageA)).includes(E2E_OTHER.name),
      aQueuedPromptClaimedAfterLaneFreed: true,
      bPageAfterACompletion: { aMarkers: markerHits(uiText(bPageAfterACompletion), A_MARKERS), bubbles: bPageAfterACompletion.bubbles, queueRows: bPageAfterACompletion.queueRows },
    };
    checks.twoSimultaneousSessions = {
      via: 'second browser context with the API-created real A session cookie (same start→loopback IdP→callback flow)',
      aSeesRunningPrompt: true, aSeesOwnBadge: simBefore.sidebarCounts['work:needsAction'],
      aQueueRows: simBefore.queueRows, aSawCompletedResult: true, bPageUnchanged: true,
    };
    await capture('v64-switch-live-e2e-04-b-signed-in-while-a-job-completes.png');
    await contextSim.close(); contextSim = null; pageSim = null;

    // =====================================================================
    // 7. B → A through the real "Switch account" menu (sign out → Google
    //    start intent switch_account → loopback IdP test_user=0 → /v3).
    // =====================================================================
    await pageA.locator('#v3-account-button').click();
    await pageA.waitForSelector('#v3-account-menu:not([hidden])', { timeout: 10000 });
    await pageA.locator('#v3-account-menu [data-account-action="switch-account"]').click();
    await pageA.waitForSelector('#v3-switch-continue', { state: 'visible', timeout: 10000 });
    const switchModalText = squash(await pageA.locator('#v3-modal-box').innerText());
    assert.match(switchModalText, /Switch account/);
    const startsBeforeSwitch = wire.startRequests.length;
    const idpLogBeforeSwitch = idpRouteLog.length;
    idpUserIndex = 0;
    await pageA.locator('#v3-switch-continue').click();
    await waitFor(async () => (await accountButtonText(pageA)).includes(E2E_OWNER.name), { timeoutMs: 45000, label: 'switched back to owner A through Switch account' });
    await pageA.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    const switchStarts = wire.startRequests.slice(startsBeforeSwitch);
    const switchStart = switchStarts.find((post) => post && post.intent === 'switch_account');
    assert.ok(switchStart, 'UI Switch account posted intent switch_account to the real google/start route');
    assert.equal(switchStart.prompt, 'select_account');
    assert.equal(switchStart.switchAccount, true);
    assert.equal(switchStart.returnTo, '/v3');
    assert.equal(switchStart.channel, 'web');
    const switchIdp = idpRouteLog.slice(idpLogBeforeSwitch);
    assert.ok(switchIdp.length >= 1, 'the switch reached the loopback IdP authorization endpoint');
    const switchIdpEntry = switchIdp.at(-1);
    assert.equal(switchIdpEntry.selectedTestUser, 0, 'loopback IdP selected account A');
    assert.equal(switchIdpEntry.promptParam, 'select_account', 'A07-AUTH-1 fixed: google/start forwards prompt=select_account for switch_account');
    checks.switchBackA = {
      via: 'account menu Switch account → Switch account modal Continue to Google → sign out here → POST /auth/google/start intent switch_account → loopback IdP test_user=0 → callback → /v3',
      modalText: switchModalText.slice(0, 300),
      startRequest: { returnTo: switchStart.returnTo, channel: switchStart.channel, intent: switchStart.intent, switchAccount: switchStart.switchAccount, prompt: switchStart.prompt },
      idpAuthorizePromptParam: switchIdpEntry.promptParam,
      idpAuthorizeHasState: switchIdpEntry.hasState, idpRedirectIsCallback: switchIdpEntry.redirectIsCallback,
      idpSelectedTestUser: switchIdpEntry.selectedTestUser,
      serverDroppedSelectAccountPrompt: switchIdpEntry.promptParam !== 'select_account',
      accountChoicePromptForwarded: switchIdpEntry.promptParam === 'select_account',
    };
    await waitFor(() => pageA.evaluate((pid) => [...document.querySelectorAll('#v3-sidebar-project option')].some((o) => o.value === pid), aProjectId), { timeoutMs: 20000, label: 'A project options loaded after switching back' });
    const afterSwitchA = await snapshot();
    assert.equal(new URL(base + afterSwitchA.url).pathname, '/v3');
    assert.equal(afterSwitchA.signinVisible, false);
    assert.deepEqual(markerHits(uiText(afterSwitchA), B_MARKERS), [], 'B markers gone after switching back to A');
    assert.deepEqual(Object.keys(afterSwitchA.localStorage).filter((k) => k.startsWith('shall.v3.draft.') || k.startsWith('shall.v3.conversation.')), [], 'B draft/conversation mirrors cleared on switch');
    assert.deepEqual(markerHits(uiText(afterSwitchA), [A.draftText]), [], 'A pre-switch unsent draft is not resurrected after the account round trip');
    assert.ok(String(afterSwitchA.sessionStorage['shall.v3.accountHint'] || '').includes(E2E_OWNER.email));
    assert.ok(afterSwitchA.projectOptions.some((o) => o.value === aProjectId), 'A project visible again after switch back');
    assert.ok(!afterSwitchA.projectOptions.some((o) => o.value === E2E_PROJECT_B), 'B project not visible to A');
    // Sample epoch 0 during the fresh A document boot (armed before the goto).
    const backSamplePromise = observeSafely('afterSwitchBackA');
    await sleep(350);
    // A opens its old conversation again: the completed result is visible.
    const aChatWithConversation = `${aChatBase}&conversationId=${encodeURIComponent(aConversationId)}`;
    const aGotoPromise = pageA.goto(aChatWithConversation, { waitUntil: 'domcontentloaded' });
    await backSamplePromise;
    await aGotoPromise;
    await pageA.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await waitFor(async () => (await accountButtonText(pageA)).includes(E2E_OWNER.name), { timeoutMs: 30000, label: 'A conversation rebooting after switch' });
    await waitFor(() => pageA.evaluate((text) => document.body.innerText.includes(text), aCompletionText), { timeoutMs: 25000, label: 'A completed job result visible after switching back' });
    await waitFor(() => pageA.evaluate((title) => [...document.querySelectorAll('.goal-strip-title')].some((el) => el.textContent.includes(title)), A.goalTitle), { timeoutMs: 20000, label: 'A goal strip visible after switching back' });
    await waitFor(() => pageA.evaluate(() => document.querySelector('#v3-sidebar [data-sidebar-id="work:needsAction"] .sidebar-count')?.textContent?.trim() === '1'), { timeoutMs: 20000, label: 'A badge visible after switching back' });
    await waitFor(() => pageA.evaluate((id) => Boolean(document.querySelector(`.queue-row[data-queue-row="${id}"]`)), aQueuedId), { timeoutMs: 20000, label: 'A second prompt row visible after switching back' });
    await sleep(300);
    const aBack = await snapshot();
    assert.deepEqual(markerHits(uiText(aBack), B_MARKERS), [], 'A page after switch-back shows no B data');
    assert.equal(aBack.inputValue, '', 'A composer is empty after switch-back (draft not resurrected)');
    assert.ok(aBack.bubbles.some((t) => t.includes(A.runningText)), 'A running prompt visible again');
    assert.ok(aBack.assistant.some((t) => t.includes(aCompletionText)), 'A completed result text visible again');
    assert.ok(aBack.goalStrips.some((t) => t.includes(A.goalTitle)));
    assert.equal(aBack.sidebarCounts['work:needsAction'], '1');
    assert.ok(aBack.queueRows.some((r) => r.id === aQueuedId));
    assert.ok(!aBack.queueRows.some((r) => r.id === bPromptId), 'B prompt row is not in A queue');
    assert.ok(aBack.projectOptions.some((o) => o.value === aProjectId));
    assert.ok(!aBack.projectOptions.some((o) => o.value === E2E_PROJECT_B));
    checks.afterSwitchBackA = {
      visibleResultText: aCompletionText, bubbles: aBack.bubbles, assistant: aBack.assistant.map((t) => t.replace(aCompletionText, '<A_RESULT>')),
      goalStrips: aBack.goalStrips, queueRows: aBack.queueRows, sidebarCounts: aBack.sidebarCounts,
      projectOptions: aBack.projectOptions, inputValue: aBack.inputValue,
      bMarkers: markerHits(uiText(aBack), B_MARKERS),
      bDraftKeys: Object.keys(aBack.localStorage).filter((k) => k.startsWith('shall.v3.draft.')),
      aPreSwitchDraftResurrected: uiText(aBack).includes(A.draftText),
    };
    await observeSafely('afterBackOnAConversation');
    await capture('v64-switch-live-e2e-05-a-result-after-switch-back.png');
    evidence.fixture = {
      ownerA: { workspaceId: aWorkspaceId, projectId: aProjectId, goalId: aGoalId, actionItemId: aActionId, conversationId: aConversationId, runningPromptId: aRunningId, queuedPromptId: aQueuedId },
      otherB: { workspaceId: E2E_WORKSPACE_B, projectId: E2E_PROJECT_B, goalId: bGoalId, conversationId: bConversationId, promptId: bPromptId },
    };

    // =====================================================================
    // 8. Epoch evidence + diagnostics + evidence write.
    // =====================================================================
    assert.ok(epochSamples.afterSignOutBeforeBSignIn && epochSamples.afterSignOutBeforeBSignIn.epoch !== undefined, `signed-out epoch sample: ${JSON.stringify(epochSamples.afterSignOutBeforeBSignIn)}`);
    assert.ok(epochSamples.afterSignOutBeforeBSignIn.epoch >= 1, 'sign-out bumped the auth epoch');
    assert.equal(epochSamples.afterSignOutBeforeBSignIn.phase, 'signed_out');
    assert.equal(epochSamples.afterSignOutBeforeBSignIn.messages, 0);
    assert.equal(epochSamples.afterSignOutBeforeBSignIn.queueItems, 0);
    assert.equal(epochSamples.afterSignOutBeforeBSignIn.goals, 0);
    assert.equal(epochSamples.afterSignOutBeforeBSignIn.actionCounts, 0);
    assert.equal(epochSamples.afterSignOutBeforeBSignIn.user, null);
    assert.ok(epochSamples.afterBLoaded && epochSamples.afterBLoaded.epoch !== undefined, `B loaded epoch sample: ${JSON.stringify(epochSamples.afterBLoaded)}`);
    assert.equal(epochSamples.afterBLoaded.epoch, 0, 'B sign-in is a fresh document with a reset auth epoch');
    assert.equal(epochSamples.afterBLoaded.phase, 'signed_in');
    assert.equal(epochSamples.afterBLoaded.user, E2E_OTHER.email);
    assert.equal(epochSamples.afterBLoaded.messages, 0, 'B module state has no A messages');
    assert.equal(epochSamples.afterBLoaded.goals, 0);
    assert.equal(epochSamples.afterBLoaded.actionCounts, 0);
    assert.ok(epochSamples.afterSwitchBackA && epochSamples.afterSwitchBackA.epoch !== undefined, `switch-back epoch sample: ${JSON.stringify(epochSamples.afterSwitchBackA)}`);
    assert.equal(epochSamples.afterSwitchBackA.epoch, 0, 'switch back is a fresh document with a reset auth epoch');
    assert.equal(epochSamples.afterSwitchBackA.user, E2E_OWNER.email);
    if (epochSamples.afterBackOnAConversation && epochSamples.afterBackOnAConversation.epoch !== undefined) {
      assert.equal(epochSamples.afterBackOnAConversation.epoch, 0, 'A conversation after switch back still has a reset auth epoch');
      assert.equal(epochSamples.afterBackOnAConversation.user, E2E_OWNER.email);
      assert.equal(epochSamples.afterBackOnAConversation.phase, 'signed_in');
      assert.ok(epochSamples.afterBackOnAConversation.messages >= 1, 'A conversation module state holds A messages again');
      assert.ok(epochSamples.afterBackOnAConversation.goals >= 1, 'A conversation module state holds A goal');
    }
    checks.authEpoch = {
      mechanism: 'v3-client state.auth.epoch captured at api() entry via CDP; resetWorkspaceMemory() bumps it and api() rejects pre-boundary responses with auth/epoch-changed',
      samples: epochSamples,
      lateResponseRejected: checks.lateResponseAfterSignOut.landingStillVisible
        && checks.lateResponseAfterSignOut.aMarkersInVisibleDomAfterRelease.length === 0
        && checks.lateResponseAfterSignOut.aMarkersInStorageAfterRelease.length === 0,
    };

    // Diagnostics: page errors must be zero. HTTP errors are expected only as
    // 401/403 from background reads after the sign-out boundary or from B's
    // owner-only families (inbox/models/workforce/plugins/...): fail-closed,
    // never a 5xx and never A data.
    assert.equal(diagA.pageErrors.length, 0, `owner page errors: ${diagA.pageErrors.join(' | ')}`);
    assert.ok(!diagA.httpErrors.some((line) => /^5\d\d /.test(line)), `no 5xx in browser requests: ${diagA.httpErrors.join(' | ')}`);
    const unexpectedHttpA = diagA.httpErrors.filter((line) => !/^(401|403) /.test(line));
    assert.deepEqual(unexpectedHttpA, [], `only 401/403 boundary/non-owner responses expected: ${unexpectedHttpA.join(' | ')}`);
    const unexpectedFailuresA = diagA.requestFailures.filter((line) => !line.includes('net::ERR_ABORTED'));
    assert.deepEqual(unexpectedFailuresA, [], `only navigation aborts are expected: ${unexpectedFailuresA.join(' | ')}`);
    const unexpectedConsoleA = diagA.consoleErrors.filter((line) => !/401|403|Failed to load resource/.test(line));
    assert.deepEqual(unexpectedConsoleA, [], `only expected 401/403 resource console lines: ${unexpectedConsoleA.join(' | ')}`);
    if (diagSim) {
      assert.equal(diagSim.pageErrors.length, 0, `simultaneous A page errors: ${diagSim.pageErrors.join(' | ')}`);
      assert.ok(!diagSim.httpErrors.some((line) => /^5\d\d /.test(line)));
    }
    evidence.diagnostics = {
      mainPage: {
        ...diagA,
        expectedBoundary401s: diagA.httpErrors.filter((line) => line.startsWith('401 ')),
        expectedOtherAccount403s: diagA.httpErrors.filter((line) => line.startsWith('403 ')),
        navigationAborts: diagA.requestFailures.filter((line) => line.includes('net::ERR_ABORTED')),
      },
      simultaneousAPage: diagSim,
    };
    evidence.wire = {
      startRequests: wire.startRequests,
      logoutResponses: wire.logoutResponses,
      idpAuthorizeRequests: idpRouteLog,
      redirectResponses,
      mainFrameNavigations,
    };
    checks.redirectsAndAborts = {
      mainFramePaths: mainFrameNavigations.map((p) => p.replace(/(code|state)=[^&]+/g, '$1=…')),
      redirectStatuses: redirectResponses.map((r) => `${r.status} ${r.path} → ${r.locationPath}`),
      navigationAborts: diagA.requestFailures.filter((line) => line.includes('net::ERR_ABORTED')),
      note: 'The real browser followed start → loopback IdP → /api/v1/auth/google/callback → /v3; background polls aborted by a document navigation (net::ERR_ABORTED) were recorded and did not error the app.',
    };

    // Both findings reported before w128 merged are fixed upstream at 160ce4e
    // (w128) and observed fixed in this rerun. Keep the defect records with
    // their final status + the observed evidence from this run.
    evidence.defectsFound = [
      {
        id: 'A07-UI-1', status: 'FIXED upstream by w128 at 160ce4e (merged into this branch); observed fixed in this rerun',
        summary: 'Before the fix, sign-out left the hidden composer plugin-tools host (#v3-tools-picker) restriction summary naming the previous account project. resetWorkspaceMemory now clears #v3-tools-picker innerHTML and hides it; this rerun asserts zero A markers in the full DOM after sign-out and after the late response release.',
        observedInThisRerun: {
          allAMarkersAfterSignOut: checks.signOutClearsA.allAMarkersAfterSignOut,
          toolsPickerCleared: checks.signOutClearsA.toolsPickerCleared,
          hostInnerHtmlLength: residualAfterSignOut.hostInnerHtmlLength, hostHidden: residualAfterSignOut.hostHidden,
          namesOldProject: residualAfterSignOut.namesOldProject,
        },
      },
      {
        id: 'A07-AUTH-1', status: 'FIXED upstream by w128 at 160ce4e (merged into this branch); observed fixed in this rerun',
        summary: 'Before the fix, the server only forwarded prompt=select_account for reauth, dropping the UI switch_account/add_account prompt hint. google/start now recognises switch_account/add_account as account-choice intents and forwards prompt=select_account to the authorization URL; this rerun observed prompt=select_account on the real loopback authorize URL.',
        observedInThisRerun: {
          startRequest: checks.switchBackA.startRequest,
          idpAuthorizePromptParam: switchIdpEntry.promptParam,
          accountChoicePromptForwarded: true,
        },
      },
    ];
    evidence.ok = true;
  } catch (error) {
    evidence.error = String(error?.stack || error?.message || error);
    throw error;
  } finally {
    try { await sampler?.close?.(); } catch { /* best-effort */ }
    try { await browser?.close(); } catch { /* best-effort cleanup */ }
    try { if (server) await new Promise((resolveClose) => server.close(resolveClose)); } catch { /* best-effort cleanup */ }
    try { await idp?.close?.(); } catch { /* best-effort cleanup */ }
    try { try { controls.releaseAll(); } catch { /* ignore */ } runtime?.scheduler?.stop?.(); } catch { /* best-effort cleanup */ }
    try { runtime?.db?.close(); } catch { /* best-effort cleanup */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
    try { writeEvidence(); } catch (error) { if (evidence.ok) throw error; }
  }
});
