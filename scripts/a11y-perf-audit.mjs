#!/usr/bin/env node
// Reproducible local accessibility + interaction-performance baseline for
// Shall Control Center. Uses an isolated temporary data directory, synthetic
// fixtures, and headless Google Chrome via a temporary playwright-core install.
//
// Required environment:
//   PLAYWRIGHT_CORE_PATH  path to a playwright-core package directory
//   AXE_CORE_PATH         path to axe-core/axe.min.js
// Optional:
//   CHROME_PATH           absolute Chrome executable path (macOS default below)
//
// Example:
//   PLAYWRIGHT_CORE_PATH=/tmp/shall-visual/node_modules/playwright-core \
//   AXE_CORE_PATH=/tmp/shall-a11y/node_modules/axe-core/axe.min.js \
//   node scripts/a11y-perf-audit.mjs --stem a11y-perf-baseline-2026-12-21
//
// No product dependencies are added. This script creates and removes its own
// temporary data directory and stops its server/browser in finally.

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir, platform, arch, release } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DATE_UTC = new Date().toISOString().slice(0, 10);
const DEFAULT_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];
const SCREENS = ['overview', 'compose', 'integrations', 'workforce', 'models'];
const VARIANTS = [
  { id: 'desktop-light', viewportName: 'desktop', width: 1440, height: 1000, theme: 'light' },
  { id: 'desktop-dark', viewportName: 'desktop', width: 1440, height: 1000, theme: 'dark' },
  { id: 'mobile-dark', viewportName: 'mobile', width: 390, height: 844, theme: 'dark' },
];
const KEYBOARD_VARIANTS = [
  { id: 'desktop-dark', viewportName: 'desktop', width: 1440, height: 1000, theme: 'dark' },
  { id: 'mobile-dark', viewportName: 'mobile', width: 390, height: 844, theme: 'dark' },
];

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq > 0) out[arg.slice(2, eq)] = arg.slice(eq + 1);
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) out[arg.slice(2)] = argv[++i];
    else out[arg.slice(2)] = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const playwrightPath = args['playwright-core'] ?? process.env.PLAYWRIGHT_CORE_PATH;
const axePath = args.axe ?? process.env.AXE_CORE_PATH;
const chromePath = args.chrome ?? process.env.CHROME_PATH ?? DEFAULT_CHROME;
const outDir = resolve(ROOT, args['out-dir'] ?? 'reports/evidence');
const stem = args.stem ?? `a11y-perf-baseline-${DATE_UTC}`;
const jsonPath = join(outDir, `${stem}.json`);
const mdPath = join(outDir, `${stem}.md`);

if (!playwrightPath || !axePath) {
  console.error('Set PLAYWRIGHT_CORE_PATH and AXE_CORE_PATH (or pass --playwright-core and --axe).');
  process.exit(2);
}
if (!existsSync(axePath)) {
  console.error(`axe-core file not found: ${axePath}`);
  process.exit(2);
}
if (!existsSync(chromePath)) {
  console.error(`Chrome executable not found: ${chromePath}`);
  process.exit(2);
}

const round = (n, digits = 3) => Number(Number(n).toFixed(digits));
const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
const percentileStats = (values) => {
  const xs = [...values].map(Number).sort((a, b) => a - b);
  if (!xs.length) return { n: 0 };
  const nearestRank = (p) => xs[Math.max(0, Math.min(xs.length - 1, Math.ceil(p * xs.length) - 1))];
  return {
    n: xs.length,
    minMs: round(xs[0]),
    p50Ms: round(nearestRank(0.50)),
    p95Ms: round(nearestRank(0.95)),
    maxMs: round(xs[xs.length - 1]),
    meanMs: round(xs.reduce((a, b) => a + b, 0) / xs.length),
  };
};
const safeUrl = (raw) => {
  try {
    const u = new URL(raw);
    return `${u.origin}${u.pathname}`;
  } catch {
    return String(raw).split('?')[0].slice(0, 220);
  }
};

function syntheticAgentFixtures(nowIso) {
  const states = [
    { installed: true, health: 'available', compat: 'compatible', selected: true, enabled: true },
    { installed: true, health: 'available', compat: 'compatible', selected: false, enabled: false },
    { installed: true, health: 'needs_auth', compat: 'handoff_only', selected: true, enabled: false },
    { installed: true, health: 'installed_not_running', compat: 'compatible', selected: false, enabled: false },
    { installed: true, health: 'handoff_ready', compat: 'handoff_only', selected: false, enabled: false },
    { installed: false, health: 'unavailable', compat: 'not_installed', selected: false, enabled: false },
  ];
  return Array.from({ length: 10 }, (_, i) => {
    const s = states[i % states.length];
    const n = String(i + 1).padStart(2, '0');
    return {
      key: `synthetic-agent-${n}`,
      name: `Synthetic Agent ${n}`,
      vendor: 'Fixture Vendor',
      icon: '◆',
      category: i % 2 ? 'coding-agent' : 'local-runtime',
      costCategory: 'existing subscription',
      localOrRemote: 'local',
      installed: s.installed,
      installPath: s.installed ? `/synthetic/tools/agent-${n}` : null,
      version: s.installed ? '1.0.0-fixture' : null,
      runtimeStatus: s.installed ? s.health === 'installed_not_running' ? 'installed_not_running' : 'installed' : 'not_installed',
      authStatus: s.installed ? s.health === 'needs_auth' ? 'action_required' : 'authenticated' : 'not_applicable',
      healthStatus: s.health,
      compatibility: s.compat,
      availableModels: s.installed ? ['fixture-code-small', 'fixture-general'] : [],
      capabilities: ['text', 'tools'],
      executionModes: s.compat === 'handoff_only' ? ['handoff'] : ['interactive', 'handoff'],
      requiredConfig: 'Synthetic fixture configuration only.',
      lastVerifiedAt: nowIso,
      selected: s.selected,
      enabled: s.enabled,
    };
  });
}

function syntheticIntegrationsFixtures(nowIso) {
  return {
    llm: [
      {
        kind: 'synthetic-one', name: 'Synthetic Provider One', vendor: 'Fixture Vendor',
        blurb: 'Synthetic provider fixture for accessibility and layout evaluation only.',
        status: 'connected', connected: true, connectedLabel: 'Connected (fixture)',
        unattendedEligible: true, loginSteps: ['Synthetic sign-in step one.', 'Synthetic sign-in step two.'],
        note: 'Synthetic fixture only.', liveEvidence: 'Synthetic fixture status.',
      },
      {
        kind: 'synthetic-two', name: 'Synthetic Provider Two', vendor: 'Fixture Vendor',
        blurb: 'Synthetic provider fixture requiring an action.',
        status: 'action_required', connected: false, unattendedEligible: false,
        loginSteps: ['Synthetic sign-in step one.', 'Synthetic sign-in step two.'],
        note: null, liveEvidence: 'Synthetic fixture status.',
      },
      {
        kind: 'synthetic-three', name: 'Synthetic Provider Three', vendor: 'Fixture Vendor',
        blurb: 'Synthetic provider fixture that is not installed.',
        status: 'not_installed', connected: false, unattendedEligible: false,
        loginSteps: ['Synthetic sign-in step one.'],
        note: 'Synthetic fixture note.', liveEvidence: 'Synthetic fixture status.',
      },
    ],
    cloud: {
      providers: [
        { name: 'Synthetic Cloud One', status: 'adapter_ready', detail: 'Synthetic cloud detail.', note: 'Synthetic cloud note.' },
        { name: 'Synthetic Cloud Two', status: 'connected_read_only', detail: 'Synthetic cloud detail.', note: 'Synthetic cloud note.' },
        { name: 'Synthetic Cloud Three', status: 'cli_ready_not_connected', detail: 'Synthetic cloud detail.', note: 'Synthetic cloud note.' },
      ],
      policy: 'Synthetic fixture policy only.',
      budgetAlarm: 'Synthetic fixture alarm',
    },
    remote: {
      tailscaleDetected: false,
      relay: { port: 3100, bind: '127.0.0.1 (synthetic fixture)', auth: 'Synthetic fixture signatures' },
      steps: ['Synthetic setup step one.', 'Synthetic setup step two.', 'Synthetic setup step three.'],
      note: 'Synthetic remote-access fixture only.',
    },
    storage: {
      googleDrive: {
        status: 'connected', detail: 'Synthetic storage detail.',
        folder: { name: 'Synthetic Folder', url: 'https://example.invalid/synthetic-folder' },
        note: 'Synthetic storage note.',
      },
      backupsRepo: {
        status: 'active', detail: 'Synthetic backup detail.',
        url: 'https://example.invalid/synthetic-backups',
      },
    },
    generatedAt: nowIso,
  };
}

async function startServer(dataDir) {
  const child = spawn(process.execPath, ['apps/local-runtime/src/server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      SHALL_DATA_DIR: dataDir,
      SHALL_COCKPIT_AUTOSTART: '0',
      PORT: '0',
      SHALL_PROMPT_POLL_MS: '50',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  let settled = false;
  let resolveUrl;
  let rejectUrl;
  const urlPromise = new Promise((resolvePromise, rejectPromise) => {
    resolveUrl = resolvePromise;
    rejectUrl = rejectPromise;
  });
  const inspect = (chunk) => {
    log += chunk.toString();
    if (log.length > 40_000) log = log.slice(-40_000);
    const m = log.match(/Shall Control Center\s+→\s+http:\/\/localhost:(\d+)\//);
    if (m && !settled) {
      settled = true;
      resolveUrl(`http://127.0.0.1:${m[1]}`);
    }
  };
  child.stdout.on('data', inspect);
  child.stderr.on('data', inspect);
  child.once('exit', (code, signal) => {
    if (!settled) {
      settled = true;
      rejectUrl(new Error(`Server exited before publishing its URL (code=${code}, signal=${signal}). Log: ${log.slice(-1500)}`));
    }
  });
  const timer = setTimeout(() => {
    if (!settled) {
      settled = true;
      rejectUrl(new Error(`Timed out waiting for server URL. Log: ${log.slice(-1500)}`));
    }
  }, 20_000);
  try {
    const baseUrl = await urlPromise;
    clearTimeout(timer);
    return { child, baseUrl, getLog: () => log };
  } catch (error) {
    clearTimeout(timer);
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
    throw error;
  }
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([once(child, 'exit').catch(() => {}), delay(6000)]);
  if (child.exitCode === null) {
    child.kill('SIGKILL');
    await Promise.race([once(child, 'exit').catch(() => {}), delay(2000)]);
  }
}

async function requestJson(baseUrl, path, { method = 'GET', body } = {}) {
  const res = await fetch(baseUrl + path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* keep null */ }
  if (!res.ok) throw new Error(`${method} ${path} -> HTTP ${res.status}: ${text.slice(0, 300)}`);
  return data;
}

async function seedFixture(baseUrl) {
  const projectDefs = [
    ['Atlas', 'Synthetic Atlas', 'greenfield'],
    ['Beacon', 'Synthetic Beacon', 'existing'],
    ['Harbor', 'Synthetic Harbor', 'greenfield'],
  ];
  const projects = {};
  for (const [key, name, kind] of projectDefs) {
    const data = await requestJson(baseUrl, '/api/v1/projects', {
      method: 'POST',
      body: { name, kind, description: `Synthetic ${key} fixture for local UI evaluation only.` },
    });
    projects[key] = data.project;
  }

  const taskDefs = [
    ['Atlas', 'Synthetic task: map service boundaries', 'high'],
    ['Atlas', 'Synthetic task: draft recovery checklist', 'medium'],
    ['Atlas', 'Synthetic task: review keyboard flow', 'low'],
    ['Atlas', 'Synthetic task: profile list rendering', 'high'],
    ['Atlas', 'Synthetic task: verify empty states', 'medium'],
    ['Beacon', 'Synthetic task: outline telemetry schema', 'high'],
    ['Beacon', 'Synthetic task: test backup restore', 'low'],
    ['Harbor', 'Synthetic task: summarize release notes', 'medium'],
  ];
  const workItems = [];
  for (const [projectKey, title, priority] of taskDefs) {
    const data = await requestJson(baseUrl, '/api/v1/initiatives', {
      method: 'POST',
      body: {
        projectId: projects[projectKey].id,
        title,
        promptText: `Synthetic fixture work item only: ${title}. No real project data.`,
        priority,
      },
    });
    workItems.push(data.id);
  }

  await requestJson(baseUrl, `/api/v1/projects/${encodeURIComponent(projects.Atlas.id)}/activate`, { method: 'POST' });
  const mixedPrompt = 'Synthetic mixed-language prompt: راجع حالة المشروع التجريبي واشرح الخطوة التالية. Please summarize the next step in English. No real project data.';
  const promptCreated = await requestJson(baseUrl, '/api/v1/prompts', {
    method: 'POST',
    body: { projectId: projects.Atlas.id, mode: 'ask', priority: 'medium', promptText: mixedPrompt },
  });
  let promptStatus = 'queued';
  let promptRunId = promptCreated.id;
  for (let i = 0; i < 400; i++) {
    const data = await requestJson(baseUrl, `/api/v1/prompts?projectId=${encodeURIComponent(projects.Atlas.id)}`);
    const run = data.runs.find((r) => r.id === promptCreated.id);
    if (run) {
      promptStatus = run.status;
      promptRunId = run.id;
      if (run.status !== 'queued' && run.status !== 'running') break;
    }
    await delay(50);
  }
  const summary = await requestJson(baseUrl, '/api/v1/state/summary');
  return {
    projects,
    activeProjectId: projects.Atlas.id,
    workItemCountSeeded: workItems.length,
    promptRunId,
    promptStatus,
    promptHasArabic: /[\u0600-\u06FF]/.test(mixedPrompt),
    promptHasLatin: /[A-Za-z]/.test(mixedPrompt),
    summary: {
      projects: summary.projects,
      workItems: summary.workItems,
      providers: summary.providers,
      models: summary.models,
      devices: summary.devices,
    },
  };
}

async function benchmarkApi(baseUrl, fixture) {
  const endpoints = [
    { name: 'projects', path: '/api/v1/projects' },
    { name: 'prompts', path: `/api/v1/prompts?projectId=${encodeURIComponent(fixture.activeProjectId)}` },
  ];
  const results = {};
  for (const endpoint of endpoints) {
    const samples = [];
    for (let i = 0; i < 20; i++) {
      const started = performance.now();
      const res = await fetch(baseUrl + endpoint.path, { headers: { accept: 'application/json' } });
      const body = await res.arrayBuffer();
      const elapsed = performance.now() - started;
      if (!res.ok) throw new Error(`${endpoint.name} benchmark HTTP ${res.status}`);
      let shapeOk = false;
      try {
        const parsed = JSON.parse(Buffer.from(body).toString('utf8'));
        shapeOk = endpoint.name === 'projects'
          ? Array.isArray(parsed.projects)
          : Array.isArray(parsed.runs) && typeof parsed.queued === 'number';
      } catch { shapeOk = false; }
      if (!shapeOk) throw new Error(`${endpoint.name} benchmark response shape invalid`);
      samples.push({ index: i + 1, ms: round(elapsed), status: res.status, bytes: body.byteLength });
    }
    results[endpoint.name] = {
      method: 'GET',
      path: endpoint.name === 'projects' ? endpoint.path : '/api/v1/prompts?projectId=<synthetic-active-project>',
      samples,
      stats: percentileStats(samples.map((s) => s.ms)),
      statuses: [...new Set(samples.map((s) => s.status))],
      responseBytes: [...new Set(samples.map((s) => s.bytes))],
    };
  }
  return {
    requestsPerEndpoint: 20,
    sequential: true,
    order: ['all /api/v1/projects requests', 'all /api/v1/prompts?projectId= requests'],
    warmupRequestsDiscarded: 0,
    firstRequestIncluded: true,
    percentileMethod: 'nearest-rank over the 20 samples (index = ceil(p*n)-1)',
    timer: 'node:perf_hooks performance.now() around fetch + full response body consumption; JSON parsing outside timer except shape validation',
    transport: 'Node fetch (HTTP/1.1, default keep-alive) to loopback',
    endpoints: results,
  };
}

async function installSyntheticIntegrationRoutes(context) {
  const hits = { discover: 0, integrations: 0, adapters: 0, blockedOther: 0 };
  const nowIso = new Date().toISOString();
  const integrationsBody = JSON.stringify(syntheticIntegrationsFixtures(nowIso));
  const discoverBody = JSON.stringify({ readOnly: true, agents: syntheticAgentFixtures(nowIso) });
  await context.route('**/api/v1/agent-integrations/discover', async (route) => {
    hits.discover++;
    await route.fulfill({ status: 200, contentType: 'application/json', body: discoverBody });
  });
  await context.route('**/api/v1/integrations**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/v1/integrations') {
      hits.integrations++;
      await route.fulfill({ status: 200, contentType: 'application/json', body: integrationsBody });
    } else if (pathname === '/api/v1/integrations/adapters') {
      hits.adapters++;
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"adapters":[]}' });
    } else {
      hits.blockedOther++;
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"synthetic audit fixture blocks live integration calls"}' });
    }
  });
  return hits;
}

function observePage(page, observed) {
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    if (observed.consoleErrors.length < 10) observed.consoleErrors.push(msg.text().slice(0, 300));
  });
  page.on('pageerror', (error) => {
    if (observed.pageErrors.length < 10) observed.pageErrors.push(String(error.message ?? error).slice(0, 300));
  });
  page.on('requestfailed', (request) => {
    if (observed.requestFailures.length < 15) {
      observed.requestFailures.push({
        url: safeUrl(request.url()),
        error: request.failure()?.errorText ?? 'request failed',
      });
    }
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && observed.httpErrors.length < 15) {
      observed.httpErrors.push({ url: safeUrl(response.url()), status: response.status() });
    }
  });
}

async function createAuditContext(browser, variant) {
  const context = await browser.newContext({
    viewport: { width: variant.width, height: variant.height },
    deviceScaleFactor: 1,
    isMobile: variant.viewportName === 'mobile',
    hasTouch: variant.viewportName === 'mobile',
    colorScheme: variant.theme === 'light' ? 'light' : 'dark',
    locale: 'en-US',
    timezoneId: 'UTC',
    reducedMotion: 'no-preference',
  });
  await context.addInitScript((theme) => {
    try { localStorage.setItem('shall-theme', theme); } catch { /* about:blank */ }
  }, variant.theme);
  const hits = await installSyntheticIntegrationRoutes(context);
  const observed = { consoleErrors: [], pageErrors: [], requestFailures: [], httpErrors: [], stubHits: hits };
  return { context, observed };
}

function summarizeRuntime(observed) {
  return {
    consoleErrorCount: observed.consoleErrors.length,
    pageErrorCount: observed.pageErrors.length,
    requestFailureCount: observed.requestFailures.length,
    httpErrorCount: observed.httpErrors.length,
    consoleErrors: observed.consoleErrors,
    pageErrors: observed.pageErrors,
    requestFailures: observed.requestFailures,
    httpErrors: observed.httpErrors,
    syntheticIntegrationStubHits: observed.stubHits,
  };
}

async function waitBaseReady(page, theme) {
  await page.waitForFunction((expected) => document.documentElement.dataset.theme === expected, theme, { timeout: 15_000 });
  await page.waitForFunction(() => {
    const projects = document.querySelectorAll('#project-list .proj').length;
    const cards = document.querySelectorAll('#metrics .card').length;
    const status = document.querySelector('#status')?.textContent ?? '';
    return projects >= 3 && cards >= 6 && !status.includes('Loading verified');
  }, null, { timeout: 20_000 });
}

async function waitComposerReady(page, timeout = 15_000) {
  const started = performance.now();
  let ready = false;
  try {
    await page.waitForFunction(() => {
      const editor = document.getElementById('editor');
      return Boolean(editor && (editor.querySelector('.ProseMirror') || editor.isContentEditable));
    }, null, { timeout });
    ready = true;
  } catch { /* remain not-ready and report it */ }
  const state = await page.evaluate(() => {
    const editor = document.getElementById('editor');
    const prose = editor?.querySelector('.ProseMirror');
    return {
      ready: Boolean(editor && (prose || editor.isContentEditable)),
      engine: prose ? 'tiptap-prosemirror' : editor?.isContentEditable ? 'plain-contenteditable-fallback' : 'not-ready',
      contentEditable: Boolean(editor?.isContentEditable),
      editorRole: editor?.getAttribute('role') ?? null,
      editorAriaLabel: editor?.getAttribute('aria-label') ?? null,
      editorAriaLabelledby: editor?.getAttribute('aria-labelledby') ?? null,
      editorAriaPlaceholder: editor?.getAttribute('aria-placeholder') ?? null,
      proseMirrorRole: prose?.getAttribute('role') ?? null,
      proseMirrorAriaLabel: prose?.getAttribute('aria-label') ?? null,
      proseMirrorAriaLabelledby: prose?.getAttribute('aria-labelledby') ?? null,
      proseMirrorAriaPlaceholder: prose?.getAttribute('aria-placeholder') ?? null,
      proseMirrorContentEditable: prose ? prose.isContentEditable : null,
      proseMirrorTabIndex: prose ? prose.tabIndex : null,
      composerStatus: document.querySelector('#composer-status')?.textContent ?? '',
    };
  });
  return { ...state, ready, readyObserved: ready, waitedMs: round(performance.now() - started, 1) };
}

async function showScreen(page, screen) {
  await page.locator(`nav#tabs button[data-tab="${screen}"]`).click();
  await page.waitForFunction((name) => {
    const panel = document.getElementById(`tab-${name}`);
    return Boolean(panel?.classList.contains('active') && getComputedStyle(panel).display !== 'none');
  }, screen, { timeout: 10_000 });
  let extra = {};
  if (screen === 'overview') {
    await page.waitForFunction(() => document.querySelectorAll('#metrics .card').length >= 6, null, { timeout: 15_000 });
  } else if (screen === 'compose') {
    await page.waitForFunction(() => Boolean(document.querySelector('#thread .badge')), null, { timeout: 15_000 });
    extra.composer = await waitComposerReady(page);
  } else if (screen === 'integrations') {
    await page.waitForFunction(() => document.querySelectorAll('#llm-providers .int-card').length >= 3, null, { timeout: 15_000 });
    await page.waitForFunction(() => document.querySelectorAll('#storage .int-card').length >= 2, null, { timeout: 15_000 });
    await page.locator('#agents-discover').click();
    await page.waitForFunction(() => document.querySelectorAll('#agent-discovery-grid .int-card').length >= 10, null, { timeout: 15_000 });
  } else if (screen === 'workforce') {
    await page.waitForFunction(() => Boolean(document.querySelector('#wf-overview .card')), null, { timeout: 15_000 });
  } else if (screen === 'models') {
    await page.waitForFunction(() => Boolean(document.querySelector('#models .card')), null, { timeout: 15_000 });
  }
  await page.waitForTimeout(300);
  const counts = await page.evaluate((name) => {
    const qsa = (selector) => document.querySelectorAll(selector).length;
    const panel = document.getElementById(`tab-${name}`);
    return {
      activeTabs: qsa('nav#tabs button.active'),
      visiblePanels: [...document.querySelectorAll('.panel')].filter((p) => getComputedStyle(p).display !== 'none').length,
      visiblePanelId: panel?.id ?? null,
      metricsCards: qsa('#metrics .card'),
      projectRows: qsa('#project-list .proj'),
      threadBadges: qsa('#thread .badge'),
      threadActionLogs: qsa('#thread details'),
      agentDiscoveryCards: qsa('#agent-discovery-grid .int-card'),
      agentDiscoveryCheckboxes: qsa('#agent-discovery-grid input[type="checkbox"]'),
      llmProviderCards: qsa('#llm-providers .int-card'),
      cloudProviderCards: qsa('#cloud-providers .int-card'),
      storageCards: qsa('#storage .int-card'),
      workforceOverviewCards: qsa('#wf-overview .card'),
      modelCards: qsa('#models .card'),
    };
  }, screen);
  return { active: true, counts, ...extra };
}

async function getNavigationTiming(page) {
  const raw = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const resources = performance.getEntriesByType('resource');
    const origin = location.origin;
    const external = [...new Set(resources.map((r) => {
      try { return new URL(r.name).origin; } catch { return null; }
    }).filter((x) => x && x !== origin))];
    const totalTransfer = resources.reduce((sum, r) => sum + (r.transferSize || 0), 0);
    return {
      ttfbMs: nav ? nav.responseStart - nav.startTime : null,
      domInteractiveMs: nav ? nav.domInteractive - nav.startTime : null,
      domContentLoadedMs: nav ? nav.domContentLoadedEventEnd - nav.startTime : null,
      loadEventEndMs: nav ? nav.loadEventEnd - nav.startTime : null,
      durationMs: nav ? nav.duration : null,
      transferSizeBytes: nav?.transferSize ?? null,
      resourceCountAtRead: resources.length,
      resourceTransferBytesAtRead: totalTransfer,
      externalResourceOriginsAtRead: external,
    };
  });
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [
    k,
    typeof v === 'number' ? round(v, 1) : v,
  ]));
}

async function runAxeAndOverflow(page, axeSource) {
  await page.evaluate((source) => {
    if (!window.axe) {
      const script = document.createElement('script');
      script.textContent = source;
      document.documentElement.appendChild(script);
      script.remove();
    }
  }, axeSource);
  if (!(await page.evaluate(() => Boolean(window.axe)))) throw new Error('axe-core did not load into page');

  const axe = await page.evaluate(async (tags) => {
    const pickData = (data) => {
      if (!data || typeof data !== 'object') return null;
      const out = {};
      for (const key of ['contrastRatio', 'expectedContrastRatio', 'fgColor', 'bgColor', 'fontSize', 'fontWeight', 'messageKey']) {
        if (data[key] !== undefined) out[key] = data[key];
      }
      return Object.keys(out).length ? out : null;
    };
    const checks = (list) => (list ?? []).map((c) => ({
      id: c.id,
      impact: c.impact ?? null,
      messageKey: c.messageKey ?? null,
      data: pickData(c.data),
    }));
    const packRule = (rule) => ({
      id: rule.id,
      impact: rule.impact ?? null,
      help: rule.help ?? null,
      description: rule.description ?? null,
      helpUrl: rule.helpUrl ?? null,
      wcagTags: (rule.tags ?? []).filter((t) => t.startsWith('wcag')),
      nodeCount: (rule.nodes ?? []).length,
      nodes: (rule.nodes ?? []).map((node) => ({
        target: Array.isArray(node.target) ? node.target.map(String) : [String(node.target)],
        impact: node.impact ?? null,
        checks: { any: checks(node.any), all: checks(node.all), none: checks(node.none) },
      })),
    });
    const results = await window.axe.run(document, {
      runOnly: { type: 'tag', values: tags },
    });
    return {
      engine: results.testEngine ?? null,
      url: location.pathname + location.hash,
      timestamp: results.timestamp ?? null,
      passesCount: results.passes?.length ?? 0,
      incompleteCount: results.incomplete?.length ?? 0,
      inapplicableCount: results.inapplicable?.length ?? 0,
      violations: (results.violations ?? []).map(packRule),
      incomplete: (results.incomplete ?? []).map(packRule),
    };
  }, AXE_TAGS);

  const overflow = await page.evaluate(() => {
    const visible = (el) => {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const selectorOf = (el) => {
      if (el.id) return `#${el.id}`;
      const classes = [...el.classList].slice(0, 2).map((c) => `.${c}`).join('');
      const attr = el.getAttribute('data-tab') ? `[data-tab="${el.getAttribute('data-tab')}"]` : '';
      return `${el.tagName.toLowerCase()}${attr}${classes}`;
    };
    const inScrollContainer = (el) => {
      let parent = el.parentElement;
      while (parent && parent !== document.body) {
        const style = getComputedStyle(parent);
        if (['auto', 'scroll'].includes(style.overflowX) && parent.scrollWidth > parent.clientWidth + 1) return true;
        parent = parent.parentElement;
      }
      return false;
    };
    const vw = window.innerWidth;
    const doc = document.documentElement;
    const body = document.body;
    const all = [...document.querySelectorAll('body *')].filter(visible);
    const offenders = [];
    for (const el of all) {
      const rect = el.getBoundingClientRect();
      if (!inScrollContainer(el) && (rect.right > vw + 1 || rect.left < -1)) {
        offenders.push({
          selector: selectorOf(el),
          tag: el.tagName.toLowerCase(),
          id: el.id || null,
          class: [...el.classList].join(' ') || null,
          left: Math.round(rect.left * 10) / 10,
          right: Math.round(rect.right * 10) / 10,
          width: Math.round(rect.width * 10) / 10,
        });
        if (offenders.length >= 25) break;
      }
    }
    const scrollRegions = all.filter((el) => {
      const style = getComputedStyle(el);
      return ['auto', 'scroll'].includes(style.overflowX) && el.scrollWidth > el.clientWidth + 1;
    }).slice(0, 15).map((el) => ({
      selector: selectorOf(el),
      id: el.id || null,
      class: [...el.classList].join(' ') || null,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      overflowX: getComputedStyle(el).overflowX,
    }));
    return {
      innerWidth: vw,
      documentClientWidth: doc.clientWidth,
      documentScrollWidth: doc.scrollWidth,
      bodyScrollWidth: body.scrollWidth,
      pageHorizontalOverflowPx: Math.max(0, Math.max(doc.scrollWidth, body.scrollWidth) - doc.clientWidth),
      overflowingVisibleElements: offenders,
      horizontalScrollRegions: scrollRegions,
    };
  });

  return {
    engine: axe.engine,
    page: axe.url,
    passesCount: axe.passesCount,
    incompleteCount: axe.incompleteCount,
    inapplicableCount: axe.inapplicableCount,
    violationCount: axe.violations.length,
    violationNodeCount: axe.violations.reduce((sum, v) => sum + v.nodeCount, 0),
    violations: axe.violations,
    incomplete: axe.incomplete,
    overflow,
  };
}

async function auditMatrix(browser, baseUrl, axeSource) {
  const variants = [];
  for (const variant of VARIANTS) {
    const { context, observed } = await createAuditContext(browser, variant);
    const page = await context.newPage();
    observePage(page, observed);
    await page.goto(baseUrl + '/', { waitUntil: 'load', timeout: 30_000 });
    await waitBaseReady(page, variant.theme);
    const screens = {};
    for (const screen of SCREENS) {
      const state = await showScreen(page, screen);
      const result = await runAxeAndOverflow(page, axeSource);
      screens[screen] = { state, ...result };
    }
    variants.push({
      id: variant.id,
      viewport: { name: variant.viewportName, width: variant.width, height: variant.height },
      theme: variant.theme,
      runtime: summarizeRuntime(observed),
      screens,
    });
    await context.close();
  }
  return {
    tool: 'axe-core run on the real rendered DOM',
    runOnlyTags: AXE_TAGS,
    matrix: variants,
  };
}

async function measureTabSwitches(page, names, rounds) {
  const samples = Object.fromEntries(names.map((name) => [name, []]));
  for (let roundIndex = 0; roundIndex < rounds; roundIndex++) {
    for (const name of names) {
      const result = await page.evaluate(async (tabName) => {
        const button = document.querySelector(`nav#tabs button[data-tab="${tabName}"]`);
        const panel = document.getElementById(`tab-${tabName}`);
        if (!button || !panel) return { error: `missing tab ${tabName}` };
        const t0 = performance.now();
        button.click();
        const handlerEnd = performance.now();
        const display = getComputedStyle(panel).display;
        const rect = panel.getBoundingClientRect(); // force layout
        const layoutEnd = performance.now();
        const frameEnd = await new Promise((resolveFrame) => requestAnimationFrame(() => resolveFrame(performance.now())));
        return {
          syncMs: handlerEnd - t0,
          layoutMs: layoutEnd - t0,
          frameMs: frameEnd - t0,
          active: panel.classList.contains('active') && display !== 'none',
          display,
          width: Math.round(rect.width * 10) / 10,
          height: Math.round(rect.height * 10) / 10,
          hash: location.hash,
        };
      }, name);
      if (result.error || !result.active) throw new Error(`tab switch failed for ${name}: ${JSON.stringify(result)}`);
      samples[name].push({
        round: roundIndex + 1,
        syncMs: round(result.syncMs),
        layoutMs: round(result.layoutMs),
        frameMs: round(result.frameMs),
        panelWidth: result.width,
        panelHeight: result.height,
        hash: result.hash,
      });
    }
  }
  const summary = {};
  for (const name of names) {
    const list = samples[name];
    summary[name] = {
      n: list.length,
      syncMs: percentileStats(list.map((s) => s.syncMs)),
      layoutMs: percentileStats(list.map((s) => s.layoutMs)),
      frameMs: percentileStats(list.map((s) => s.frameMs)),
    };
  }
  return {
    definition: {
      syncMs: 'performance.now() from button.click() through the synchronous showTab handler',
      layoutMs: 'syncMs plus getComputedStyle(panel).display and getBoundingClientRect() forced layout',
      frameMs: 'performance.now() at click through the next requestAnimationFrame callback (frame timing is display-refresh dependent; not a full paint/FCP instrument)',
      state: 'all three tabs already loaded and visited; repeated cached tab switches, not first data load',
    },
    rounds,
    orderPerRound: names,
    totalSwitches: rounds * names.length,
    samples,
    summary,
  };
}

async function cdpHeapSnapshot(cdp, page) {
  await cdp.send('HeapProfiler.collectGarbage');
  await delay(30);
  const { metrics } = await cdp.send('Performance.getMetrics');
  const byName = Object.fromEntries(metrics.map((m) => [m.name, m.value]));
  const wanted = ['JSHeapUsedSize', 'JSHeapTotalSize', 'Documents', 'Nodes', 'JSEventListeners', 'Frames', 'LayoutCount', 'RecalcStyleCount'];
  const picked = {};
  for (const name of wanted) if (byName[name] !== undefined) picked[name] = byName[name];
  const memory = await page.evaluate(() => (performance.memory ? {
    usedJSHeapSize: performance.memory.usedJSHeapSize,
    totalJSHeapSize: performance.memory.totalJSHeapSize,
    jsHeapSizeLimit: performance.memory.jsHeapSizeLimit,
  } : null));
  return {
    cdpPerformanceMetrics: picked,
    performanceMemory: memory,
    gcForcedBeforeSample: true,
  };
}

async function measureHeapAfterFiveSwitches(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  await showScreen(page, 'overview');
  await page.waitForTimeout(150);
  const before = await cdpHeapSnapshot(cdp, page);
  const sequence = ['compose', 'integrations', 'overview', 'compose', 'integrations'];
  for (const name of sequence) {
    await page.evaluate(async (tabName) => {
      const button = document.querySelector(`nav#tabs button[data-tab="${tabName}"]`);
      button.click();
      await new Promise((resolveFrame) => requestAnimationFrame(resolveFrame));
    }, name);
  }
  await page.waitForTimeout(50);
  const after = await cdpHeapSnapshot(cdp, page);
  await cdp.detach();
  const beforeBytes = before.cdpPerformanceMetrics.JSHeapUsedSize ?? before.performanceMemory?.usedJSHeapSize ?? null;
  const afterBytes = after.cdpPerformanceMetrics.JSHeapUsedSize ?? after.performanceMemory?.usedJSHeapSize ?? null;
  return {
    sampleCount: 2,
    switches: sequence,
    before,
    after,
    deltaUsedHeapBytes: beforeBytes !== null && afterBytes !== null ? afterBytes - beforeBytes : null,
    deltaUsedHeapPct: beforeBytes ? round(((afterBytes - beforeBytes) / beforeBytes) * 100, 2) : null,
    caveat: 'Single before/after pair after five cached switches; two samples cannot establish a trend or prove absence of leaks. Background thread polling may allocate between samples.',
  };
}

async function performanceAudit(browser, baseUrl, fixture) {
  const variant = VARIANTS[1]; // desktop dark
  const { context, observed } = await createAuditContext(browser, variant);
  const page = await context.newPage();
  observePage(page, observed);
  const wallStart = Date.now();
  await page.goto(baseUrl + '/', { waitUntil: 'load', timeout: 30_000 });
  const navigationTiming = await getNavigationTiming(page);
  const firstLoadWallMs = Date.now() - wallStart;
  await waitBaseReady(page, variant.theme);
  await page.waitForTimeout(300);

  const warmups = {};
  for (const name of ['compose', 'integrations', 'overview']) {
    const state = await showScreen(page, name);
    if (name === 'compose') warmups.composer = state.composer;
  }
  await page.waitForTimeout(200);
  const tabSwitch = await measureTabSwitches(page, ['compose', 'integrations', 'overview'], 10);
  const heap = await measureHeapAfterFiveSwitches(page);
  const resourcesAtEnd = await page.evaluate(() => {
    const resources = performance.getEntriesByType('resource');
    const origin = location.origin;
    const external = [...new Set(resources.map((r) => {
      try { return new URL(r.name).origin; } catch { return null; }
    }).filter((x) => x && x !== origin))];
    return { resourceCount: resources.length, externalResourceOrigins: external };
  });
  await context.close();
  return {
    contextVariant: variant.id,
    viewport: { width: variant.width, height: variant.height },
    theme: variant.theme,
    initialPageLoad: {
      cache: 'fresh browser context; server process already warm from seeding, API benchmark, and axe matrix; no explicit cache flush',
      waitUntil: 'load',
      scopeNote: 'DOMContentLoaded/load cover the eager shell read. TipTap is imported dynamically by the page and its esm.sh resources appear only in the later resource list; load timing is not full composer readiness.',
      wallClockUntilLoadEventMs: firstLoadWallMs,
      navigation: navigationTiming,
    },
    composerFirstObserved: warmups.composer,
    resourcesAtEnd,
    tabSwitch,
    heap,
    runtime: summarizeRuntime(observed),
  };
}

const PRIMARY_SELECTORS = {
  overview: [
    { name: 'new-project', selector: '#new-project-btn' },
    { name: 'primary-tabs-overview-compose-integrations', selector: 'nav#tabs button[data-tab="overview"], nav#tabs button[data-tab="compose"], nav#tabs button[data-tab="integrations"]' },
    { name: 'theme-select', selector: '#theme' },
    { name: 'overview-metric-cards', selector: '#metrics [data-detail]' },
  ],
  compose: [
    { name: 'new-project', selector: '#new-project-btn' },
    { name: 'primary-tabs-overview-compose-integrations', selector: 'nav#tabs button[data-tab="overview"], nav#tabs button[data-tab="compose"], nav#tabs button[data-tab="integrations"]' },
    { name: 'theme-select', selector: '#theme' },
    { name: 'composer-attach', selector: '#attach-btn' },
    { name: 'composer-editor', selector: '#editor .ProseMirror, #editor[contenteditable="true"]' },
    { name: 'composer-mode', selector: '#mode' },
    { name: 'composer-priority', selector: '#priority' },
    { name: 'composer-submit', selector: '#submit-initiative' },
  ],
  integrations: [
    { name: 'new-project', selector: '#new-project-btn' },
    { name: 'primary-tabs-overview-compose-integrations', selector: 'nav#tabs button[data-tab="overview"], nav#tabs button[data-tab="compose"], nav#tabs button[data-tab="integrations"]' },
    { name: 'theme-select', selector: '#theme' },
    { name: 'agents-discover', selector: '#agents-discover' },
    { name: 'agents-save', selector: '#agents-save' },
    { name: 'agents-refresh', selector: '#agents-refresh' },
    { name: 'synthetic-agent-checkboxes', selector: '#agent-discovery-grid input[type="checkbox"]:not([disabled])' },
    { name: 'synthetic-agent-actions', selector: '#agent-discovery-grid button:not([disabled])' },
  ],
  workforce: [
    { name: 'new-project', selector: '#new-project-btn' },
    { name: 'primary-tabs-overview-compose-integrations', selector: 'nav#tabs button[data-tab="overview"], nav#tabs button[data-tab="compose"], nav#tabs button[data-tab="integrations"]' },
    { name: 'theme-select', selector: '#theme' },
    { name: 'workforce-subnav', selector: '#wf-subnav button' },
  ],
  models: [
    { name: 'new-project', selector: '#new-project-btn' },
    { name: 'primary-tabs-overview-compose-integrations', selector: 'nav#tabs button[data-tab="overview"], nav#tabs button[data-tab="compose"], nav#tabs button[data-tab="integrations"]' },
    { name: 'theme-select', selector: '#theme' },
    { name: 'discover-toggle', selector: '#discover-toggle' },
  ],
};

async function installKeyboardHelpers(page) {
  await page.evaluate(() => {
    const w = window;
    if (!w.__a11yKbKeys) w.__a11yKbKeys = new WeakMap();
    if (!w.__a11yKbNext) w.__a11yKbNext = 1;
    w.__a11yKbId = (el) => {
      let key = w.__a11yKbKeys.get(el);
      if (!key) {
        key = `k${w.__a11yKbNext++}`;
        w.__a11yKbKeys.set(el, key);
      }
      return key;
    };
    w.__a11yVisible = (el) => {
      if (!el || el.closest('[inert]') || el.closest('[aria-hidden="true"]')) return false;
      if (el.closest('details:not([open])') && !el.closest('summary')) return false;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    w.__a11yFocusable = (el) => {
      if (!el || el.disabled) return false;
      if (el.matches('input[type="hidden"]')) return false;
      if (el.tabIndex < 0) return false;
      return w.__a11yVisible(el);
    };
    w.__a11ySelector = (el) => {
      if (el.id) return `#${el.id}`;
      let selector = el.tagName.toLowerCase();
      for (const attr of ['data-tab', 'data-wf', 'name', 'type', 'data-agent-key', 'data-detail', 'data-kind']) {
        if (el.hasAttribute(attr)) {
          const value = el.getAttribute(attr).replace(/["\\]/g, '\\$&');
          selector += `[${attr}="${value}"]`;
        }
      }
      if (el.classList.length) selector += [...el.classList].slice(0, 2).map((c) => `.${c}`).join('');
      return selector;
    };
    w.__a11yLabel = (el) => {
      const raw = el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || el.innerText || el.value || '';
      return String(raw).replace(/\s+/g, ' ').trim().slice(0, 80);
    };
    w.__a11yCandidates = () => [...document.querySelectorAll('a[href],button,input,select,textarea,summary,[tabindex],[contenteditable="true"]')]
      .filter(w.__a11yFocusable)
      .map((el) => ({
        key: w.__a11yKbId(el),
        selector: w.__a11ySelector(el),
        tag: el.tagName.toLowerCase(),
        id: el.id || null,
        dataTab: el.getAttribute('data-tab'),
        type: el.getAttribute('type'),
        label: w.__a11yLabel(el),
      }));
    w.__a11yFocusInfo = (el) => {
      if (!el) return null;
      return {
        key: el === document.body ? 'BODY' : w.__a11yKbId(el),
        selector: el === document.body ? 'body' : w.__a11ySelector(el),
        tag: el.tagName.toLowerCase(),
        id: el.id || null,
        class: [...el.classList].join(' ') || null,
        dataTab: el.getAttribute('data-tab'),
        type: el.getAttribute('type'),
        label: w.__a11yLabel(el),
      };
    };
  });
}

async function keyboardScreenAudit(page, screen, variant) {
  await showScreen(page, screen);
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    const nav = document.querySelector('nav#tabs');
    const projects = document.querySelector('#project-list');
    if (nav) nav.scrollLeft = 0;
    if (projects) projects.scrollLeft = 0;
    if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur();
    // A previous click leaves Chrome's sequential-focus starting point after
    // that clicked tab. Focus body explicitly so Tab traversal starts at the
    // document's first focusable element.
    document.body.tabIndex = -1;
    document.body.focus();
  });
  await installKeyboardHelpers(page);
  const candidates = await page.evaluate(() => window.__a11yCandidates());
  const start = await page.evaluate(() => window.__a11yFocusInfo(document.activeElement));
  const visited = [];
  const firstSeen = new Map();
  let cycle = null;
  const maxTabs = Math.max(220, candidates.length + 20);
  let consecutiveOutside = 0;
  for (let step = 1; step <= maxTabs; step++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => window.__a11yFocusInfo(document.activeElement));
    const entry = { step, ...info };
    visited.push(entry);
    if (info.key === 'BODY') {
      entry.outsideDocument = true;
      consecutiveOutside++;
      if (consecutiveOutside >= 3) break;
      continue;
    }
    consecutiveOutside = 0;
    if (firstSeen.has(info.key)) {
      cycle = {
        firstStep: firstSeen.get(info.key),
        repeatStep: step,
        uniqueTargetsBeforeRepeat: firstSeen.size,
        reason: 'focus target repeated',
        passedThroughOutsideDocument: visited.some((v) => v.outsideDocument),
      };
      break;
    }
    firstSeen.set(info.key, step);
  }
  const primary = await page.evaluate(({ groups, visitedKeys }) => {
    const visited = new Set(visitedKeys);
    return groups.map((group) => {
      const elements = [...document.querySelectorAll(group.selector)].filter(window.__a11yFocusable);
      const keys = elements.map((el) => window.__a11yKbId(el));
      return {
        name: group.name,
        selector: group.selector,
        focusableMatches: elements.length,
        reachableInCycle: keys.filter((key) => visited.has(key)).length,
        reachablePct: elements.length ? Math.round((keys.filter((key) => visited.has(key)).length / elements.length) * 1000) / 10 : null,
      };
    });
  }, { groups: PRIMARY_SELECTORS[screen], visitedKeys: visited.map((v) => v.key).filter((k) => k && k !== 'BODY') });
  const unvisited = candidates.filter((candidate) => !firstSeen.has(candidate.key));
  const unreachablePrimary = primary.filter((p) => p.focusableMatches > 0 && p.reachableInCycle < p.focusableMatches);
  return {
    variant: variant.id,
    screen,
    startFocus: start,
    candidateCount: candidates.length,
    tabPresses: visited.length,
    uniqueVisited: firstSeen.size,
    cycle,
    first30FocusTargets: visited.slice(0, 30),
    primaryControls: primary,
    unreachablePrimaryControls: unreachablePrimary.map((p) => ({
      name: p.name,
      focusableMatches: p.focusableMatches,
      reachableInCycle: p.reachableInCycle,
    })),
    unvisitedCandidates: unvisited.map((c) => ({ selector: c.selector, id: c.id, label: c.label })),
    focusTrapDetected: Boolean(cycle && unvisited.length > 0),
  };
}

async function modalKeyboardAudit(page) {
  await page.goto(page.url().split('#')[0], { waitUntil: 'load', timeout: 30_000 });
  await waitBaseReady(page, 'dark');
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur();
  });
  await installKeyboardHelpers(page);
  await page.locator('#new-project-btn').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#modal-overlay')).display !== 'none', null, { timeout: 5000 });
  const openState = await page.evaluate(() => {
    const overlay = document.querySelector('#modal-overlay');
    const box = document.querySelector('#modal-box');
    const app = document.querySelector('#app');
    return {
      overlayRole: overlay.getAttribute('role'),
      overlayAriaModal: overlay.getAttribute('aria-modal'),
      overlayAriaLabel: overlay.getAttribute('aria-label'),
      overlayAriaLabelledby: overlay.getAttribute('aria-labelledby'),
      boxRole: box.getAttribute('role'),
      boxAriaModal: box.getAttribute('aria-modal'),
      boxAriaLabel: box.getAttribute('aria-label'),
      boxAriaLabelledby: box.getAttribute('aria-labelledby'),
      backgroundInert: Boolean(app.inert),
      backgroundAriaHidden: app.getAttribute('aria-hidden'),
      activeFocus: window.__a11yFocusInfo(document.activeElement),
      activeInsideModal: Boolean(document.activeElement.closest('#modal-overlay')),
    };
  });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  const afterEscape = await page.evaluate(() => ({
    overlayDisplay: getComputedStyle(document.querySelector('#modal-overlay')).display,
    stillOpen: getComputedStyle(document.querySelector('#modal-overlay')).display !== 'none',
    activeFocus: window.__a11yFocusInfo(document.activeElement),
  }));
  const tabSequence = [];
  let focusEscaped = false;
  for (let step = 1; step <= 8; step++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => ({
      ...window.__a11yFocusInfo(document.activeElement),
      insideModal: Boolean(document.activeElement?.closest('#modal-overlay')),
      overlayVisible: getComputedStyle(document.querySelector('#modal-overlay')).display !== 'none',
    }));
    tabSequence.push({ step, ...info });
    if (!info.insideModal && info.overlayVisible) focusEscaped = true;
  }
  const cancelVisible = await page.locator('#modal-cancel').isVisible().catch(() => false);
  if (cancelVisible) {
    await page.locator('#modal-cancel').click();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#modal-overlay')).display === 'none', null, { timeout: 5000 }).catch(() => {});
  }
  const afterClose = await page.evaluate(() => ({
    overlayDisplay: getComputedStyle(document.querySelector('#modal-overlay')).display,
    activeFocus: window.__a11yFocusInfo(document.activeElement),
  }));
  return {
    openMethod: 'focus #new-project-btn then press Enter',
    openState,
    escape: { ...afterEscape, closedModal: !afterEscape.stillOpen },
    firstTabTargetsWhileOpen: tabSequence,
    focusEscapedModalWhileOpen: focusEscaped,
    afterCancelClose: afterClose,
    focusReturnedToTriggerAfterClose: afterClose.activeFocus?.id === 'new-project-btn',
  };
}

async function keyboardAudit(browser, baseUrl) {
  const results = [];
  let modal = null;
  for (const variant of KEYBOARD_VARIANTS) {
    const { context } = await createAuditContext(browser, variant);
    for (const screen of SCREENS) {
      const page = await context.newPage();
      await page.goto(baseUrl + '/', { waitUntil: 'load', timeout: 30_000 });
      await waitBaseReady(page, variant.theme);
      const result = await keyboardScreenAudit(page, screen, variant);
      results.push(result);
      if (variant.id === 'desktop-dark' && screen === 'overview') {
        modal = await modalKeyboardAudit(page);
      }
      await page.close();
    }
    await context.close();
  }
  return {
    method: 'Real Tab key presses from body (document.activeElement body); each active element recorded by tag/id/class/data-tab and a short UI label; no text inputs were filled; traversal stops on first repeated target; candidates are visible, enabled, tabIndex>=0 focusables on the active screen.',
    runs: results,
    modal: { variant: 'desktop-dark', screen: 'overview', ...modal },
  };
}

function aggregateViolations(axe) {
  const rules = new Map();
  for (const variant of axe.matrix) {
    for (const [screen, result] of Object.entries(variant.screens)) {
      for (const v of result.violations) {
        if (!rules.has(v.id)) {
          rules.set(v.id, {
            id: v.id,
            impact: v.impact,
            help: v.help,
            wcagTags: v.wcagTags,
            occurrences: [],
          });
        }
        const entry = rules.get(v.id);
        entry.occurrences.push({
          variant: variant.id,
          screen,
          nodeCount: v.nodeCount,
          selectors: v.nodes.map((n) => n.target.join(' >> ')),
        });
      }
    }
  }
  return [...rules.values()].sort((a, b) => {
    const order = { critical: 0, serious: 1, moderate: 2, minor: 3 };
    return (order[a.impact] ?? 9) - (order[b.impact] ?? 9) || a.id.localeCompare(b.id);
  });
}

function makeEvidenceMarkdown(evidence, jsonName) {
  const lines = [];
  lines.push(`# Accessibility + local interaction performance — evidence (${evidence.generatedAt.slice(0, 10)})`);
  lines.push('');
  lines.push('Generated by `scripts/a11y-perf-audit.mjs`. Machine-readable detail, selectors, and samples: `' + jsonName + '`.');
  lines.push('');
  lines.push('## Conditions');
  lines.push('');
  lines.push(`- **Runtime:** Node ${evidence.environment.node}, headless Google Chrome ${evidence.environment.chrome} via temporary playwright-core ${evidence.environment.playwrightCore}, axe-core ${evidence.environment.axeCore}.`);
  lines.push(`- **App:** isolated local server at an ephemeral loopback port; fresh temporary data directory; \`SHALL_COCKPIT_AUTOSTART=0\`; temporary directory removed after the run.`);
  lines.push(`- **Fixture:** ${evidence.fixture.projectCount} synthetic projects, ${evidence.fixture.workItemCountSeeded} synthetic work items, ${evidence.fixture.promptRunCount} mixed Arabic/English prompt run (status: ${evidence.fixture.promptStatus}). No live project data was used.`);
  lines.push('- **Integration isolation:** browser-level synthetic responses for `/api/v1/agent-integrations/discover`, `/api/v1/integrations`, and `/api/v1/integrations/adapters`; host CLI/storage inventory was not rendered.');
  lines.push(`- **Axe tags:** ${evidence.axe.runOnlyTags.join(', ')}. Viewports: ${evidence.axe.matrix.map((v) => `${v.id} ${v.viewport.width}x${v.viewport.height} ${v.theme}`).join('; ')}.`);
  lines.push('');
  lines.push('## Axe results');
  lines.push('');
  lines.push('| Variant | Screen | Violations | Violating nodes | Passes | Incomplete | Page overflow px |');
  lines.push('|---|---|---:|---:|---:|---:|---:|');
  for (const variant of evidence.axe.matrix) {
    for (const [screen, result] of Object.entries(variant.screens)) {
      lines.push(`| ${variant.id} | ${screen} | ${result.violationCount} | ${result.violationNodeCount} | ${result.passesCount} | ${result.incompleteCount} | ${result.overflow.pageHorizontalOverflowPx} |`);
    }
  }
  lines.push('');
  const rules = aggregateViolations(evidence.axe);
  if (rules.length) {
    lines.push('### Violations by rule');
    lines.push('');
    for (const rule of rules) {
      const totalNodes = rule.occurrences.reduce((sum, o) => sum + o.nodeCount, 0);
      lines.push(`- **${rule.id}** (${rule.impact ?? 'n/a'}, ${totalNodes} nodes across ${rule.occurrences.length} screen runs): ${rule.help}`);
      for (const occurrence of rule.occurrences) {
        lines.push(`  - ${occurrence.variant}/${occurrence.screen}: ${occurrence.nodeCount} node(s) — ${occurrence.selectors.slice(0, 8).map((s) => `\`${s}\``).join(', ')}${occurrence.selectors.length > 8 ? ', …' : ''}`);
      }
    }
  } else {
    lines.push('**No axe violations** were returned for these rendered states and tag set.');
  }
  lines.push('');
  lines.push('## Keyboard traversal');
  lines.push('');
  lines.push('| Variant | Screen | Tab presses | Unique targets | Cycle detected | Focus trap detected | Unreachable primary groups |');
  lines.push('|---|---|---:|---:|---|---|---|');
  for (const run of evidence.keyboard.runs) {
    lines.push(`| ${run.variant} | ${run.screen} | ${run.tabPresses} | ${run.uniqueVisited} | ${run.cycle ? 'yes' : 'no'} | ${run.focusTrapDetected ? 'YES' : 'no'} | ${run.unreachablePrimaryControls.map((x) => x.name).join(', ') || 'none'} |`);
  }
  lines.push('');
  if (evidence.keyboard.modal) {
    const m = evidence.keyboard.modal;
    lines.push(`- **Modal:** Escape closed = ${m.escape.closedModal}; focus escaped modal while open = ${m.focusEscapedModalWhileOpen}; focus returned to trigger after close = ${m.focusReturnedToTriggerAfterClose}; dialog role = ${m.openState.boxRole ?? m.openState.overlayRole ?? 'none'}; aria-modal = ${m.openState.boxAriaModal ?? m.openState.overlayAriaModal ?? 'none'}.`);
  }
  lines.push('');
  lines.push('## Performance');
  lines.push('');
  const projects = evidence.performance.api.endpoints.projects;
  const prompts = evidence.performance.api.endpoints.prompts;
  lines.push(`- **API, 20 sequential GETs each (first included, no warm-up discarded):** /api/v1/projects p50 ${projects.stats.p50Ms} ms, p95 ${projects.stats.p95Ms} ms, max ${projects.stats.maxMs} ms; /api/v1/prompts?projectId= p50 ${prompts.stats.p50Ms} ms, p95 ${prompts.stats.p95Ms} ms, max ${prompts.stats.maxMs} ms.`);
  const nav = evidence.performance.initialPageLoad.navigation;
  lines.push(`- **Initial desktop-dark navigation (${evidence.performance.viewport.width}x${evidence.performance.viewport.height}; fresh browser context, warm server process):** TTFB ${nav.ttfbMs} ms; DOMContentLoaded ${nav.domContentLoadedMs} ms; load ${nav.loadEventEndMs} ms; ${nav.resourceCountAtRead} resources at the first timing read. This is eager-shell load, not TipTap readiness.`);
  for (const name of ['compose', 'integrations', 'overview']) {
    const s = evidence.performance.tabSwitch.summary[name];
    lines.push(`- **Cached tab switch ${name} (${s.n} samples):** sync p50 ${s.syncMs.p50Ms} / max ${s.syncMs.maxMs} ms; layout p50 ${s.layoutMs.p50Ms} / max ${s.layoutMs.maxMs} ms; next-rAF p50 ${s.frameMs.p50Ms} / max ${s.frameMs.maxMs} ms.`);
  }
  const heap = evidence.performance.heap;
  lines.push(`- **JS heap (single before/after pair, GC forced):** ${heap.before.cdpPerformanceMetrics.JSHeapUsedSize ?? 'n/a'} -> ${heap.after.cdpPerformanceMetrics.JSHeapUsedSize ?? 'n/a'} bytes after 5 cached switches (delta ${heap.deltaUsedHeapBytes ?? 'n/a'} bytes; ${heap.deltaUsedHeapPct ?? 'n/a'}%). Not a leak-trend claim.`);
  lines.push('');
  lines.push('## Runtime / caveats');
  lines.push('');
  lines.push(`- Composer engine observed: ${evidence.performance.composerFirstObserved?.engine ?? 'unknown'} (residual wait for editor readiness after the thread was ready: ${evidence.performance.composerFirstObserved?.waitedMs ?? 'n/a'} ms). TipTap is imported dynamically from esm.sh in the app; a CDN failure/slow load changes the editor and load conditions.`);
  lines.push('- Headless Chrome, local loopback, single machine, one run; synthetic fixture only; no live data or external provider execution. Measurements are descriptive, not production SLAs.');
  lines.push('- DOM/focus/axe results cover the rendered synthetic states listed above, not every state, modal, locale, browser, screen reader, zoom level, or future change.');
  lines.push('- Selectors and counts are retained; node HTML, prompt text, and form values are intentionally not included in axe evidence.');
  return lines.join('\n') + '\n';
}

async function main() {
  const tempDataDir = mkdtempSync(join(tmpdir(), 'shall-a11y-perf-'));
  let server = null;
  let browser = null;
  let pwPkg;
  let axePkg;
  try {
    const axeSource = readFileSync(axePath, 'utf8');
    const pwEntry = join(playwrightPath, 'index.mjs');
    const pwImport = existsSync(pwEntry) ? pwEntry : playwrightPath;
    const { chromium } = await import(pathToFileURL(pwImport).href);
    try {
      pwPkg = JSON.parse(readFileSync(join(playwrightPath, 'package.json'), 'utf8'));
    } catch { pwPkg = { version: 'unknown' }; }
    try {
      axePkg = JSON.parse(readFileSync(join(dirname(axePath), 'package.json'), 'utf8'));
    } catch { axePkg = { version: 'unknown' }; }

    console.log('Starting isolated local server…');
    server = await startServer(tempDataDir);
    console.log(`Seeding synthetic fixture at ${server.baseUrl}…`);
    const fixture = await seedFixture(server.baseUrl);
    console.log(`Seeded ${fixture.summary.projects} projects, ${fixture.summary.workItems} work items, prompt status ${fixture.promptStatus}.`);
    console.log('Benchmarking the two API routes (20 sequential requests each)…');
    const apiBenchmark = await benchmarkApi(server.baseUrl, fixture);
    console.log('Launching headless Google Chrome…');
    browser = await chromium.launch({
      executablePath: chromePath,
      headless: true,
      args: ['--no-first-run', '--no-default-browser-check'],
    });
    const chromeVersion = await browser.version();

    console.log('Running axe matrix…');
    const axe = await auditMatrix(browser, server.baseUrl, axeSource);
    console.log('Running local interaction performance measurements…');
    const performanceResult = await performanceAudit(browser, server.baseUrl, fixture);
    console.log('Running keyboard + modal checks…');
    const keyboard = await keyboardAudit(browser, server.baseUrl);

  const evidence = {
    schemaVersion: 1,
    kind: 'shall-control-center/a11y-performance-baseline',
    generatedAt: new Date().toISOString(),
    label: 'Headless synthetic local baseline; not production acceptance',
    branch: 'swarm/accessibility-performance-audit',
    environment: {
      platform: platform(),
      osRelease: release(),
      arch: arch(),
      node: process.version,
      chrome: chromeVersion,
      playwrightCore: pwPkg.version ?? 'unknown',
      playwrightEntry: 'temporary environment package; not a product dependency',
      axeCore: axePkg.version ?? 'unknown',
      headless: true,
      browserLocale: 'en-US',
      browserTimezone: 'UTC',
      deviceScaleFactor: 1,
      reducedMotion: 'no-preference',
      appBaseUrl: 'http://127.0.0.1:<ephemeral> (loopback; port omitted from persisted evidence)',
      serverCommand: 'node apps/local-runtime/src/server.js',
      serverEnv: {
        SHALL_DATA_DIR: 'temporary per-run directory; removed in finally',
        SHALL_COCKPIT_AUTOSTART: '0',
        PORT: '0',
        SHALL_PROMPT_POLL_MS: '50',
      },
    },
    fixture: {
      syntheticOnly: true,
      liveProjectDataUsed: false,
      projectCount: fixture.summary.projects,
      projectNamesNote: 'synthetic names only (Atlas/Beacon/Harbor); not persisted in evidence',
      workItemCountSeeded: fixture.workItemCountSeeded,
      stateSummaryAtSeed: fixture.summary,
      promptRunCount: 1,
      promptStatus: fixture.promptStatus,
      mixedArabicEnglishPrompt: fixture.promptHasArabic && fixture.promptHasLatin,
      promptTextPersistedInEvidence: false,
      integrationIsolation: {
        syntheticBrowserRouteFixtures: [
          'GET /api/v1/agent-integrations/discover',
          'GET /api/v1/integrations',
          'GET /api/v1/integrations/adapters',
        ],
        liveHostCliOrStorageInventoryRendered: false,
      },
    },
    axe,
    keyboard,
    performance: {
      api: apiBenchmark,
      ...performanceResult,
    },
    limitations: [
      'Headless Google Chrome only, single macOS machine, local loopback, one run.',
      'Synthetic fixture only; no owner project data, provider execution, or live host integration inventory.',
      'Axe tests the rendered DOM in the listed states; it is not a screen-reader, cognitive-load, or full WCAG conformance audit.',
      'TipTap is dynamically imported from esm.sh by the app; CDN availability and caching can change editor timing and fallback state.',
      'Tab switch samples measure already-loaded cached tabs; they exclude first data fetch and are not a paint/FCP trace.',
      'Heap is a single before/after pair after forced GC; two samples cannot establish a leak or unbounded-growth trend.',
      'No app/source edits were made by this audit.',
    ],
  };
    mkdirSync(outDir, { recursive: true });
    writeFileSync(jsonPath, JSON.stringify(evidence, null, 2) + '\n');
    writeFileSync(mdPath, makeEvidenceMarkdown(evidence, `${stem}.json`));
    console.log(`Wrote ${jsonPath} and ${mdPath}`);
    console.log(`Summary: axe violations ${axe.matrix.reduce((sum, v) => sum + Object.values(v.screens).reduce((s, r) => s + r.violationCount, 0), 0)}, composer=${evidence.performance.composerFirstObserved?.engine}, projects p50=${apiBenchmark.endpoints.projects.stats.p50Ms}ms, prompts p50=${apiBenchmark.endpoints.prompts.stats.p50Ms}ms`);
  } finally {
    if (browser) {
      try { await browser.close(); } catch { /* best effort */ }
    }
    if (server) {
      try { await stopServer(server.child); } catch { /* best effort */ }
    }
    try { rmSync(tempDataDir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

main().catch((error) => {
  console.error(error?.stack ?? error);
  process.exitCode = 1;
});
