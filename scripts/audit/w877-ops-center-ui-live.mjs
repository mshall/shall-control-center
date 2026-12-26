// W877 — Operations Center (Wave 1) live Chromium evidence.
//
// LOCAL ONLY: temp in-memory SQLite through all migrations, fresh temp data
// dir, dynamic loopback port, loopback test IdP, seeded SYNTHETIC owner data,
// headless Chromium. No external network, no real Ollama/model call, no spend,
// no production data, no state-changing action from the UI.
//
// Run: node scripts/audit/w877-ops-center-ui-live.mjs
// Evidence: reports/evidence/w877-ops-center-ui-overview/live-evidence.json
// Screenshots: reports/evidence/w877-ops-center-ui-overview/screenshots/
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { chromium } from 'playwright-core';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../..');
const EVIDENCE_DIR = join(REPO_ROOT, 'reports/evidence/w877-ops-center-ui-overview');
const SCREENSHOT_DIR = join(EVIDENCE_DIR, 'screenshots');
const EVIDENCE_PATH = join(EVIDENCE_DIR, 'live-evidence.json');

const AUTH_CLIENT_ID = '1234567890-w877ops.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w877-ops-ui-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'W877 Ops Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w877-ops-owner', email: 'w877-ops-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME, picture: 'https://example.invalid/w877-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w877-ops-second', email: 'w877-ops-second@example.invalid',
  email_verified: true, name: 'W877 Ops Member', picture: 'https://example.invalid/w877-second.png',
});
const OPS_PATHS = new Set([
  '/api/v1/health', '/api/v1/compute/nodes', '/api/v1/v7/storage/admission',
  '/api/v1/models', '/api/v1/v7/mission-control', '/api/v1/v7/governance/diagnostics',
]);
const OPS_LIST = [...OPS_PATHS];
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}
async function settleNetwork(target, timeout = 3000) {
  try { await target.waitForLoadState('networkidle', { timeout }); } catch { /* bounded best effort */ }
}
function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), raw: line };
  }
  return null;
}
async function nodeSignIn(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `node start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'node start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `node IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, { headers: { cookie: `shall_auth_binding=${binding.value}` } });
  assert.equal(callbackRes.status, 302, `node callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'node callback must set a session cookie');
  return `shall_web_session=${session.value}`;
}
async function linkOwner(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const { AccountMigrationService } = await import('../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({ verified: true, issuer: claim.issuer, subject: claim.subject, verifiedAt: new Date().toISOString(), method: 'w877-ops-live-verified-identity' }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: AUTH_ISSUER, subject, idempotencyKey: `w877-ops-live-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w877-ops-live-verified-identity' } });
}
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w877_second';
  const userId = 'u_w877_second_owner';
  const workspaceId = 'w_w877_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W877 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w877-ops-second@example.invalid', 'W877 Ops Member', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W877 Second Workspace');
  return { userId, workspaceId };
}
function opsFmtBytes(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 'Not reported';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let n = value; let unit = 0;
  while (n >= 1024 && unit < units.length - 1) { n /= 1024; unit += 1; }
  return `${n.toFixed(unit === 0 ? 0 : (n >= 100 ? 1 : 2))} ${units[unit]}`;
}
function readTrace(page) {
  const trace = { active: false, requests: [], responses: [] };
  page.on('request', (req) => {
    if (!trace.active) return;
    try { const u = new URL(req.url()); if (OPS_PATHS.has(u.pathname)) trace.requests.push({ method: req.method(), pathname: u.pathname, search: u.search }); } catch { /* ignore */ }
  });
  page.on('response', (res) => {
    if (!trace.active) return;
    try { const u = new URL(res.url()); if (OPS_PATHS.has(u.pathname)) trace.responses.push({ status: res.status(), pathname: u.pathname }); } catch { /* ignore */ }
  });
  trace.reset = () => { trace.requests = []; trace.responses = []; };
  return trace;
}
async function readOpsDom(page) {
  return page.evaluate(() => {
    const text = (el) => (el ? (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() : '');
    const cards = {};
    for (const el of document.querySelectorAll('#ops-center [data-ops-card]')) {
      cards[el.getAttribute('data-ops-card')] = {
        state: el.getAttribute('data-ops-state'),
        badge: text(el.querySelector('[data-ops-state-badge]')),
        value: text(el.querySelector('.ops-card-value')),
        detail: text(el.querySelector('.ops-card-detail')),
        error: text(el.querySelector('.ops-error')),
        meta: text(el.querySelector('.ops-meta')),
        actions: [...el.querySelectorAll('button')].map((b) => ({ text: text(b), drill: b.getAttribute('data-ops-drill'), disabled: Boolean(b.disabled) })),
      };
    }
    const root = document.querySelector('#ops-center');
    const sidebar = document.querySelector('#v3-sidebar');
    const activeIds = [...document.querySelectorAll('#v3-sidebar [aria-current="page"]')].map((el) => el.getAttribute('data-sidebar-id'));
    return {
      exists: Boolean(root),
      dir: root ? root.getAttribute('dir') : null,
      lang: root ? root.getAttribute('lang') : null,
      title: text(document.querySelector('#ops-center-title')),
      kicker: text(document.querySelector('#ops-center .ops-kicker')),
      statusAttr: root ? root.querySelector('[data-ops-status]')?.getAttribute('data-ops-status') : null,
      statusText: text(root ? root.querySelector('[data-ops-status-text]') : null),
      readonlyBadge: text(root ? root.querySelector('[data-ops-readonly]') : null),
      refresh: root ? { present: Boolean(root.querySelector('#ops-refresh')), disabled: Boolean(root.querySelector('#ops-refresh')?.disabled), label: text(root.querySelector('#ops-refresh')) } : null,
      back: text(root ? root.querySelector('#ops-close') : null),
      cards,
      limitations: text(root ? root.querySelector('[data-ops-limitations]') : null),
      footnote: text(root ? root.querySelector('.ops-footnote') : null),
      blocked: root ? root.querySelector('[data-ops-blocked]')?.getAttribute('data-ops-blocked') : null,
      blockedText: text(root ? root.querySelector('[data-ops-blocked]') : null),
      inputCount: root ? root.querySelectorAll('input,select,textarea').length : 0,
      controls: root ? [...root.querySelectorAll('button, a')].map((el) => ({ tag: el.tagName, text: text(el), attrs: [...el.attributes].map((a) => `${a.name}="${a.value}"`).join(' ') })) : [],
      headerTitle: text(document.querySelector('#v3-view-title')),
      headerSubtitle: text(document.querySelector('#v3-view-subtitle')),
      sidebar: {
        opsGroupText: text(sidebar ? sidebar.querySelector('[data-sidebar-group="opsCenter"]') : null),
        activeIds,
        activeCount: activeIds.length,
        modeCount: sidebar ? sidebar.querySelectorAll('[data-sidebar-id^="mode:"]').length : 0,
        opsCurrent: sidebar ? sidebar.querySelector('[data-sidebar-id="ops:overview"]')?.getAttribute('aria-current') : null,
      },
      url: location.href,
      viewSearch: new URLSearchParams(location.search).get('view'),
      experience: new URLSearchParams(location.search).get('experience'),
      composerHidden: Boolean(document.querySelector('#v3-composer-wrap')?.hidden),
    };
  });
}
async function measureOverflow(page) {
  return page.evaluate(() => {
    const root = document.querySelector('#ops-center');
    const view = document.querySelector('#v3-view');
    const boxes = [...document.querySelectorAll('#ops-center .ops-card, #ops-center .ops-note-card, #ops-center .ops-status-strip, #ops-center .ops-hero, #ops-center .ops-blocked')].map((el) => {
      const rect = el.getBoundingClientRect();
      return { left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width) };
    });
    return {
      innerWidth: window.innerWidth, innerHeight: window.innerHeight,
      docScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      viewClientWidth: view ? view.clientWidth : null, viewScrollWidth: view ? view.scrollWidth : null,
      rootClientWidth: root ? root.clientWidth : null, rootScrollWidth: root ? root.scrollWidth : null,
      minLeft: boxes.length ? Math.min(...boxes.map((b) => b.left)) : null,
      maxRight: boxes.length ? Math.max(...boxes.map((b) => b.right)) : null,
      boxCount: boxes.length,
    };
  });
}
function assertNoOverflow(measure, label) {
  assert.ok(measure.boxCount > 0, `${label}: measured boxes present`);
  assert.ok(measure.maxRight <= measure.innerWidth + 1, `${label}: no box exceeds viewport right (${measure.maxRight} > ${measure.innerWidth})`);
  assert.ok(measure.minLeft >= -1, `${label}: no box exceeds viewport left (${measure.minLeft})`);
  assert.ok(measure.viewClientWidth === null || measure.viewScrollWidth <= measure.viewClientWidth + 1, `${label}: #v3-view has no horizontal overflow (${measure.viewScrollWidth}/${measure.viewClientWidth})`);
  assert.ok(measure.rootClientWidth === null || measure.rootScrollWidth <= measure.rootClientWidth + 1, `${label}: Operations Center has no horizontal overflow (${measure.rootScrollWidth}/${measure.rootClientWidth})`);
  assert.ok(measure.docScrollWidth <= measure.innerWidth + 1, `${label}: document has no horizontal overflow (${measure.docScrollWidth}/${measure.innerWidth})`);
}
async function waitOpsSettled(page) {
  await page.waitForFunction(() => {
    const status = document.querySelector('#ops-center [data-ops-status]')?.getAttribute('data-ops-status');
    const refresh = document.querySelector('#ops-refresh');
    return status && status !== 'loading' && refresh && !refresh.disabled;
  }, null, { timeout: 45000 });
}

mkdirSync(SCREENSHOT_DIR, { recursive: true });
const startedAt = new Date().toISOString();
const evidence = {
  worker: 'w877-ops-center-ui', task: 'OPERATIONS CENTER WAVE 1 — global nav destination + read-only Executive Overview',
  branch: 'swarm/operations-center-ui-overview', startedAt,
  runtime: { kind: 'temp in-memory SQLite through all migrations + fresh temp data dir + dynamic loopback port + loopback test IdP + owner/non-owner sessions', autoStartScheduler: false },
  fixtures: {
    synthetic: true,
    computeNodes: '4 synthetic nodes: Device B online, Device C degraded, Device D offline, Device P paused (registerNode/heartbeatNode/setNodeStatus services)',
    models: '4 synthetic catalog rows: 2 ollama active/qualified, 1 ollama disabled, 1 openai active',
    goals: '2 synthetic goals created through the real owner goal API for the synthetic project (one activated)',
    approvals: '1 synthetic pending project-scope approval',
    note: 'Temp runtime only. No real user, device, model, file or provider data is involved.',
  },
  screenshots: [], checks: {}, consoleErrors: [], pageErrors: [], requestFailures: [], serverErrors: [],
  limits: [
    'Headless Chromium viewport emulation only (1440x900, 720x900, 390x844); no physical phone, native WKWebView or screen-reader pass.',
    'All endpoint data comes from a temp in-memory runtime seeded with synthetic records; nothing here reads a production database or a real Ollama runtime.',
    'The LIVE state of the real Device B was not queried by this script; the card reads the runtime-projected networkHealth from whichever runtime serves the page.',
    'Arabic/RTL verified for Operations Center labels, root dir/lang, layout bounds and screenshot; existing detailed Settings content remains as shipped.',
  ],
};
const writeEvidence = () => { evidence.finishedAt = new Date().toISOString(); writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`); };

const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
let browser = null; let server = null; let runtime = null; let idp = null; let tempBase = null;
try {
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  browser = await chromium.launch({ headless: true });
  evidence.browser = browser.version();
  tempBase = mkdtempSync(join(tmpdir(), 'shall-w877-ops-live-'));
  const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
  const port = await reserveLoopbackPort();
  const base = `http://127.0.0.1:${port}`;
  evidence.runtime.port = port;

  const { startLoopbackTestIdentityProvider } = await import('../../packages/shall-product/src/authIdentity.js');
  const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    idp = await startLoopbackTestIdentityProvider({ clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET, redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER_USER, SECOND_USER], issuer: AUTH_ISSUER });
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

  const { createApp } = await import('../../apps/local-runtime/src/app.js');
  runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp });
  await linkOwner(runtime, { subject: OWNER_USER.sub });
  const second = createSecondAccount(runtime);
  await linkOwner(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
  server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
  await once(server, 'listening');

  const ownerId = runtime.bootstrap.owner.id;
  const workspaceId = runtime.bootstrap.workspaceId;
  // --- synthetic seed --------------------------------------------------------
  for (const [id, source, identifier, lifecycle] of [
    ['m_w877_ollama_active', 'ollama', 'w877-synth:active', 'active'],
    ['m_w877_ollama_qualified', 'ollama', 'w877-synth:qualified', 'qualified'],
    ['m_w877_ollama_disabled', 'ollama', 'w877-synth:disabled', 'disabled'],
    ['m_w877_other_active', 'openai', 'w877-other:active', 'active'],
  ]) runtime.db.prepare('INSERT INTO models (id, source, identifier, lifecycle) VALUES (?,?,?,?)').run(id, source, identifier, lifecycle);
  const compute = runtime.computeNetwork;
  const nodeB = compute.registerNode({ ownerUserId: ownerId, name: 'W877 Synth Device B', os: 'macOS', arch: 'arm64' });
  compute.heartbeatNode(nodeB.id, { networkHealth: 'online' });
  const nodeC = compute.registerNode({ ownerUserId: ownerId, name: 'W877 Synth Device C', os: 'macOS', arch: 'arm64' });
  compute.heartbeatNode(nodeC.id, { networkHealth: 'degraded' });
  const nodeD = compute.registerNode({ ownerUserId: ownerId, name: 'W877 Synth Device D', os: 'Linux', arch: 'x64' });
  compute.heartbeatNode(nodeD.id, { networkHealth: 'offline' });
  const nodeP = compute.registerNode({ ownerUserId: ownerId, name: 'W877 Synth Device P', os: 'macOS', arch: 'arm64' });
  compute.setNodeStatus(nodeP.id, { status: 'paused' });

  const ownerCookie = await nodeSignIn(runtime.app);
  const otherCookie = await nodeSignIn(runtime.app, { params: { test_user: '1' } });
  const call = (method, path, cookie, body) => runtime.app.request(`http://localhost${path}`, {
    method, headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  let apiRes = await call('POST', '/api/v1/projects', ownerCookie, { name: 'W877 synthetic project', workspaceId });
  assert.equal(apiRes.status, 201, await apiRes.clone().text());
  const projectId = (await apiRes.json()).project.id;
  const goalIds = [];
  for (const [title, activate] of [['W877 synthetic active goal', true], ['W877 synthetic draft goal', false]]) {
    apiRes = await call('POST', '/api/v1/goals', ownerCookie, {
      workspaceId, projectId, title, objective: `${title} objective (synthetic evidence only)`, priority: 'normal',
      acceptanceCriteria: [{ id: 'c1', text: 'Synthetic acceptance criterion for the W877 overview fixture' }],
    });
    assert.equal(apiRes.status, 201, `goal create failed: ${await apiRes.clone().text()}`);
    const created = await apiRes.json();
    const goalId = created.goal.id;
    goalIds.push(goalId);
    if (activate) {
      apiRes = await call('POST', `/api/v1/goals/${encodeURIComponent(goalId)}/activate`, ownerCookie, {});
      assert.equal(apiRes.status, 200, `goal activate failed: ${await apiRes.clone().text()}`);
    }
  }
  evidence.fixtures.goalIds = goalIds;
  runtime.db.prepare('INSERT INTO approvals (id, kind, scope, scope_id, payload_hash, status, requested_by, expires_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('ap_w877_pending', 'tool.call', 'project', projectId, 'w877-synthetic-payload-hash', 'pending', ownerId, new Date(Date.now() + 3600_000).toISOString());
  evidence.fixtures.projectId = projectId;
  evidence.fixtures.workspaceId = workspaceId;

  // --- authoritative read-only ground truth (node side, owner session) ------
  const gt = {};
  for (const path of OPS_LIST) {
    const res = await call('GET', path, ownerCookie);
    assert.equal(res.status, 200, `ground truth GET ${path}: ${await res.clone().text()}`);
    gt[path] = await res.json();
  }
  const gtNodes = gt['/api/v1/compute/nodes'].nodes;
  const enrolled = gtNodes.filter((n) => n.status === 'enrolled');
  const gtSummary = {
    healthStatus: gt['/api/v1/health'].status,
    nodes: {
      total: gtNodes.length, enrolled: enrolled.length,
      online: enrolled.filter((n) => n.networkHealth === 'online').length,
      degraded: enrolled.filter((n) => n.networkHealth === 'degraded').length,
      offline: enrolled.filter((n) => n.networkHealth === 'offline').length,
      paused: gtNodes.filter((n) => n.status === 'paused').length,
      revoked: gtNodes.filter((n) => n.status === 'revoked').length,
      names: gtNodes.map((n) => `${n.name}:${n.status}:${n.networkHealth}`),
    },
    storage: {
      pressureLevel: gt['/api/v1/v7/storage/admission'].pressure.level,
      freeBytes: gt['/api/v1/v7/storage/admission'].snapshot.freeBytes,
      totalBytes: gt['/api/v1/v7/storage/admission'].snapshot.totalBytes,
      reasons: gt['/api/v1/v7/storage/admission'].pressure.reasons,
    },
    models: {
      total: gt['/api/v1/models'].models.length,
      localAdmitted: gt['/api/v1/models'].models.filter((m) => m.source === 'ollama' && ['active', 'qualified'].includes(m.lifecycle)).length,
      localOther: gt['/api/v1/models'].models.filter((m) => m.source === 'ollama' && !['active', 'qualified'].includes(m.lifecycle)).length,
      otherSource: gt['/api/v1/models'].models.filter((m) => m.source !== 'ollama').length,
    },
    mission: {
      rowCount: gt['/api/v1/v7/mission-control'].summary.rowCount,
      byState: gt['/api/v1/v7/mission-control'].summary.byState,
      runningPromptRuns: gt['/api/v1/v7/mission-control'].runtime?.sources?.runningPromptRuns ?? null,
    },
    governance: {
      status: gt['/api/v1/v7/governance/diagnostics'].summary.status,
      findingCount: gt['/api/v1/v7/governance/diagnostics'].summary.findingCount,
      bySeverity: gt['/api/v1/v7/governance/diagnostics'].summary.bySeverity,
      pendingEffectiveApprovalCount: gt['/api/v1/v7/governance/diagnostics'].summary.pendingEffectiveApprovalCount,
      activeEmergencyStopCount: gt['/api/v1/v7/governance/diagnostics'].summary.activeEmergencyStopCount,
      stopControlDisplay: gt['/api/v1/v7/governance/diagnostics'].summary.stopControlDisplay,
      findings: (gt['/api/v1/v7/governance/diagnostics'].findings || []).map((f) => `${f.severity}:${f.code}`),
    },
  };
  evidence.groundTruth = gtSummary;
  // Synthetic seed sanity (fail early if the fixture did not land as intended).
  assert.equal(gtSummary.nodes.total, 4);
  assert.equal(gtSummary.nodes.enrolled, 3);
  assert.equal(gtSummary.nodes.online, 1);
  assert.equal(gtSummary.nodes.degraded, 1);
  assert.equal(gtSummary.nodes.offline, 1);
  assert.equal(gtSummary.nodes.paused, 1);
  assert.equal(gtSummary.models.total, 4);
  assert.equal(gtSummary.models.localAdmitted, 2);
  assert.equal(gtSummary.models.localOther, 1);
  assert.equal(gtSummary.models.otherSource, 1);
  assert.equal(gtSummary.mission.rowCount, 2, 'two synthetic goals appear as Mission Control rows');
  assert.equal(gtSummary.governance.pendingEffectiveApprovalCount, 1, 'one synthetic pending approval is visible');
  // --- audit logging ---------------------------------------------------------
  const attachPageLogs = (page) => {
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.consoleErrors.push(msg.text()); });
    page.on('pageerror', (err) => evidence.pageErrors.push(err.message));
    page.on('requestfailed', (req) => evidence.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`));
    page.on('response', (res) => { if (res.status() >= 400) evidence.serverErrors.push(`${res.status()} ${new URL(res.url()).pathname}`); });
  };
  const shot = async (page, name, { tall = false } = {}) => {
    const path = join(SCREENSHOT_DIR, name);
    const original = page.viewportSize();
    let resized = false;
    if (tall) {
      // #v3-view is the scroll container, so a plain fullPage screenshot only
      // captures the viewport. Temporarily grow the viewport (same width, so
      // media queries are unchanged) to capture every card for visual review,
      // then restore it before any measurement.
      const needed = await page.evaluate(() => {
        const root = document.querySelector('#ops-center'); const view = document.querySelector('#v3-view');
        return Math.max(root ? root.scrollHeight + 200 : 0, view ? view.scrollHeight + 100 : 0, 900);
      });
      const height = Math.min(5200, Math.ceil(needed));
      if (height !== original.height) { await page.setViewportSize({ width: original.width, height }); await sleep(200); resized = true; }
    }
    await page.screenshot({ path, fullPage: true });
    if (resized) { await page.setViewportSize(original); await sleep(200); }
    evidence.screenshots.push({ name, path: path.replace(`${REPO_ROOT}/`, ''), width: original.width });
  };

  // --- 1. Owner browser: real loopback sign-in, open Operations Center from grouped sidebar
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  attachPageLogs(page);
  const trace = readTrace(page);
  await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
  await page.locator('[data-auth-action="signin"]').click();
  await page.waitForFunction(() => { const u = new URL(location.href); return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId')); }, null, { timeout: 30000 });
  await page.waitForFunction(() => (document.querySelector('#v3-account-button')?.innerText || '').toLowerCase().includes('signed in'), null, { timeout: 30000 });
  const ownerMe = await page.evaluate(async () => { const r = await fetch('/api/v1/auth/me'); return { status: r.status, body: await r.json() }; });
  evidence.checks.ownerSession = { status: ownerMe.status, email: ownerMe.body?.user?.email || ownerMe.body?.email || null, isInstanceOwner: ownerMe.body?.user?.isInstanceOwner ?? ownerMe.body?.isInstanceOwner ?? null };
  assert.equal(ownerMe.status, 200);
  assert.equal(ownerMe.body?.user?.isInstanceOwner ?? ownerMe.body?.isInstanceOwner, true, 'real loopback sign-in verifies the instance owner');
  await settleNetwork(page);
  await page.waitForSelector('#v3-sidebar [data-sidebar-group="opsCenter"] [data-sidebar-id="ops:overview"]', { state: 'attached', timeout: 20000 });
  const beforeOpen = await page.evaluate(() => ({
    groups: [...document.querySelectorAll('#v3-sidebar [data-sidebar-group]')].map((g) => g.getAttribute('data-sidebar-group')),
    opsText: document.querySelector('#v3-sidebar [data-sidebar-group="opsCenter"]')?.innerText.replace(/\s+/g, ' ').trim(),
    modeCount: document.querySelectorAll('#v3-sidebar [data-sidebar-id^="mode:"]').length,
    url: location.href,
  }));
  evidence.checks.sidebar = beforeOpen;
  assert.ok(beforeOpen.groups.includes('opsCenter'), 'Operations Center group rendered in grouped sidebar');
  assert.ok(beforeOpen.opsText.includes('Operations Center') && beforeOpen.opsText.includes('Executive Overview'));
  assert.equal(beforeOpen.modeCount, 4, 'primary modes unchanged: Chat / Code / Game Studio / Marketplace');
  const underlyingBefore = new URL(beforeOpen.url).searchParams.get('view');

  trace.reset(); trace.active = true;
  // Open from the grouped sidebar with the keyboard (focus + Enter) to prove
  // the roving sidebar entry is a real native button.
  const opsEntryLocator = page.locator('#v3-sidebar [data-sidebar-id="ops:overview"]');
  await opsEntryLocator.focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('#ops-center', { timeout: 15000 });
  await waitOpsSettled(page);
  const openTrace = [...trace.requests]; const openResponses = [...trace.responses];
  assert.equal(openTrace.length, 6, `open performs exactly 6 GETs (got ${openTrace.length}: ${JSON.stringify(openTrace)})`);
  assert.deepEqual(openTrace.map((r) => r.pathname).sort(), [...OPS_LIST].sort());
  for (const req of openTrace) { assert.equal(req.method, 'GET'); assert.equal(req.search, '', `global source has no project/workspace query: ${req.pathname}`); }
  assert.equal(openResponses.length, 6); for (const res of openResponses) assert.equal(res.status, 200, `Ops source ${res.pathname} 200`);
  const dom = await readOpsDom(page);
  evidence.checks.open = { via: 'keyboard Enter on focused sidebar Operations Center entry', requests: openTrace, responses: openResponses, dom, underlyingView: underlyingBefore };

  // Header / route / active-state semantics.
  assert.equal(dom.headerTitle, 'Operations Center');
  assert.equal(dom.headerSubtitle, 'Executive Overview — read-only');
  assert.equal(dom.experience, new URL(beforeOpen.url).searchParams.get('experience'), 'primary experience unchanged');
  assert.equal(dom.viewSearch, underlyingBefore, 'underlying route view unchanged (overlay, not a fourth mode)');
  assert.equal(dom.composerHidden, true);
  assert.equal(dom.sidebar.activeCount, 1, 'exactly one aria-current in the sidebar');
  assert.deepEqual(dom.sidebar.activeIds, ['ops:overview']);
  assert.equal(dom.sidebar.opsCurrent, 'page');
  assert.equal(dom.sidebar.modeCount, 4);
  assert.equal(dom.inputCount, 0, 'no filter inputs / fake controls');
  assert.equal(dom.readonlyBadge, '◌ Read-only · no actions');
  assert.equal(dom.refresh.present, true); assert.equal(dom.refresh.disabled, false);
  // W891 added the overlay-internal section buttons (data-ops-section); they
  // switch between Executive Overview and the read-only Approvals Center only.
  for (const control of dom.controls) assert.ok(/data-ops-(refresh|close|drill|section)/.test(control.attrs), `only Refresh/Back/drill/section controls: ${control.attrs}`);
  assert.equal(dom.cards.cost.state, 'not_reported');
  assert.ok(dom.cards.cost.value.includes('Not reported in this global view'));
  assert.ok(!dom.cards.cost.actions.some((a) => a.drill === 'outcomes'), 'project-less route cannot open project-scoped Outcome Economics');

  // Live values match authoritative runtime state.
  assert.ok(dom.cards.health.value.includes(`Status: ${gtSummary.healthStatus}`));
  assert.ok(dom.cards.compute.value.includes(`${gtSummary.nodes.enrolled} active of ${gtSummary.nodes.total} registered`), dom.cards.compute.value);
  for (const [label, count] of [['Online', gtSummary.nodes.online], ['Degraded', gtSummary.nodes.degraded], ['Offline', gtSummary.nodes.offline]]) {
    assert.ok(dom.cards.compute.detail.includes(`${label} ${count}`), `compute detail ${label} ${count}: ${dom.cards.compute.detail}`);
  }
  assert.ok(dom.cards.compute.detail.includes(`Active ${gtSummary.nodes.enrolled} · paused ${gtSummary.nodes.paused} · revoked ${gtSummary.nodes.revoked}`));
  assert.ok(dom.cards.storage.value.includes(' free of '), 'storage shows real free/total bytes');
  assert.ok(dom.cards.storage.detail.includes(`Pressure: ${gtSummary.storage.pressureLevel}`), `storage pressure ${gtSummary.storage.pressureLevel}: ${dom.cards.storage.detail}`);
  assert.ok(dom.cards.models.value.includes(`${gtSummary.models.localAdmitted} admitted for local routing`));
  assert.ok(dom.cards.models.detail.includes(`${gtSummary.models.total} catalog entries`));
  assert.ok(dom.cards.models.detail.includes(`local not admitted ${gtSummary.models.localOther}`));
  assert.ok(dom.cards.mission.value.includes(`${gtSummary.mission.rowCount} goal row(s)`));
  assert.ok(dom.cards.mission.detail.includes(`Running prompt runs: ${gtSummary.mission.runningPromptRuns}`));
  assert.ok(dom.cards.governance.value.toLowerCase().includes(gtSummary.governance.status), `governance status ${dom.cards.governance.value}`);
  assert.ok(dom.cards.governance.detail.includes(`Findings: ${gtSummary.governance.findingCount} (critical ${gtSummary.governance.bySeverity.critical} · warning ${gtSummary.governance.bySeverity.warning} · info ${gtSummary.governance.bySeverity.info})`), dom.cards.governance.detail);
  assert.ok(dom.cards.governance.detail.includes(`Pending effective approvals: ${gtSummary.governance.pendingEffectiveApprovalCount}`), dom.cards.governance.detail);
  assert.ok(dom.cards.governance.detail.includes(`Active emergency stops: ${gtSummary.governance.activeEmergencyStopCount}`));
  for (const key of ['health', 'compute', 'storage', 'models', 'mission', 'governance']) {
    assert.equal(dom.cards[key].state, 'ok', `${key} live`);
    for (const label of ['Definition', 'Source', 'Scope', 'Freshness']) assert.ok(dom.cards[key].meta.includes(label), `${key} shows ${label}`);
  }
  await shot(page, 'ops-overview-desktop-1440.png', { tall: true });

  // Idle: no polling / no refetch after the view is open.
  await sleep(2100);
  assert.equal(trace.requests.length, 6, 'idle 2.1s: no Operations Center refetch');
  // Explicit Refresh: one more GET per source, nothing else.
  trace.reset();
  await page.locator('#ops-refresh').click();
  await page.waitForFunction(() => { const r = document.querySelector('#ops-refresh'); return r && !r.disabled && document.querySelector('#ops-center [data-ops-status]')?.getAttribute('data-ops-status') !== 'loading'; }, null, { timeout: 30000 });
  await sleep(100);
  const refreshTrace = [...trace.requests];
  assert.equal(refreshTrace.length, 6, `Refresh performs exactly one GET per source (got ${refreshTrace.length})`);
  assert.deepEqual(refreshTrace.map((r) => r.pathname).sort(), [...OPS_LIST].sort());
  evidence.checks.refresh = { requests: refreshTrace };
  await sleep(1500);
  assert.equal(trace.requests.length, 12 - 6, 'idle after Refresh: no further refetch');
  evidence.checks.idleNoPolling = { openRequests: openTrace.length, afterIdle: 6, afterRefresh: refreshTrace.length, afterSecondIdle: trace.requests.length };

  // Responsive: desktop, tablet, phone — no horizontal overflow.
  const overflow = {};
  for (const [w, h, label] of [[1440, 900, 'desktop1440'], [720, 900, 'tablet720'], [390, 844, 'phone390']]) {
    await page.setViewportSize({ width: w, height: h });
    await sleep(200);
    const m = await measureOverflow(page);
    overflow[label] = m;
    assertNoOverflow(m, label);
    if (label === 'tablet720') await shot(page, 'ops-overview-tablet-720.png', { tall: true });
    if (label === 'phone390') await shot(page, 'ops-overview-mobile-390.png', { tall: true });
  }
  assert.equal(trace.requests.length, 6, 'responsive resize/idle never refetches');
  evidence.checks.overflow = overflow;
  await page.setViewportSize({ width: 1440, height: 900 });

  // Drill-down to the existing Settings → V7 Controls storage admission surface.
  await page.locator('#ops-drill-storage').click();
  await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings' && document.querySelector('[data-settings-card="v7-controls"]'), null, { timeout: 30000 });
  await page.waitForSelector('#v3-storage-admission', { state: 'attached', timeout: 20000 });
  // opsCenterDrill awaits the settings load, then highlights/scrolls to V7 Controls
  // via the existing selectSettingsNav (aria-current + active on the nav item).
  await page.waitForFunction(() => {
    const nav = document.querySelector('[data-v7-settings-nav="v7-controls"]');
    return nav && (nav.classList.contains('active') || nav.getAttribute('aria-current') === 'true');
  }, null, { timeout: 30000 });
  await sleep(150);
  const drill = await page.evaluate(() => ({
    url: location.href,
    view: new URLSearchParams(location.search).get('view'),
    hasStorageCard: Boolean(document.querySelector('#v3-storage-admission')),
    navActive: document.querySelector('[data-v7-settings-nav="v7-controls"]')?.classList.contains('active') || false,
    navCurrent: document.querySelector('[data-v7-settings-nav="v7-controls"]')?.getAttribute('aria-current') || null,
    opsStillOpen: Boolean(document.querySelector('#ops-center')),
  }));
  evidence.checks.storageDrilldown = drill;
  assert.equal(drill.view, 'settings'); assert.equal(drill.hasStorageCard, true); assert.equal(drill.opsStillOpen, false);
  assert.equal(drill.navActive || drill.navCurrent === 'true', true, 'V7 Controls settings section is highlighted/current');
  trace.active = false;

  // Arabic / RTL on a fresh route in the same authenticated owner context.
  await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(workspaceId)}&experience=chat&view=chat`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.setItem('shall.v3.locale', 'ar'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (document.querySelector('#v3-account-button')?.innerText || '').toLowerCase().includes('signed in'), null, { timeout: 30000 });
  await settleNetwork(page);
  await page.waitForSelector('#v3-sidebar [data-sidebar-id="ops:overview"]', { state: 'attached', timeout: 20000 });
  const arSidebar = await page.evaluate(() => document.querySelector('#v3-sidebar [data-sidebar-group="opsCenter"]')?.innerText.replace(/\s+/g, ' ').trim());
  assert.ok(arSidebar.includes('مركز العمليات') && arSidebar.includes('النظرة التنفيذية'), `Arabic sidebar labels: ${arSidebar}`);
  await page.locator('#v3-sidebar [data-sidebar-id="ops:overview"]').click();
  await page.waitForSelector('#ops-center', { timeout: 15000 });
  await waitOpsSettled(page);
  const arDom = await readOpsDom(page);
  evidence.checks.arabicRtl = { sidebar: arSidebar, dir: arDom.dir, lang: arDom.lang, title: arDom.title, headerTitle: arDom.headerTitle, headerSubtitle: arDom.headerSubtitle, statusText: arDom.statusText, refresh: arDom.refresh, back: arDom.back };
  assert.equal(arDom.dir, 'rtl'); assert.equal(arDom.lang, 'ar');
  assert.equal(arDom.title, 'النظرة التنفيذية');
  assert.equal(arDom.headerTitle, 'مركز العمليات');
  assert.ok(arDom.statusText.includes('مصادر'));
  assert.equal(arDom.sidebar.activeCount, 1); assert.deepEqual(arDom.sidebar.activeIds, ['ops:overview']);
  await shot(page, 'ops-overview-ar-rtl-1440.png', { tall: true });
  const arOverflowDesktop = await measureOverflow(page); evidence.checks.arabicRtl.overflowDesktop = arOverflowDesktop; assertNoOverflow(arOverflowDesktop, 'ar-rtl-1440');
  await page.setViewportSize({ width: 390, height: 844 }); await sleep(200);
  const arOverflowPhone = await measureOverflow(page); evidence.checks.arabicRtl.overflowPhone = arOverflowPhone; assertNoOverflow(arOverflowPhone, 'ar-rtl-390');
  await shot(page, 'ops-overview-ar-rtl-390.png', { tall: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await context.close();

  // --- 2. Signed-in non-owner: blocked note, ZERO Operations Center requests, no cards
  const otherContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await otherContext.addCookies([{ name: 'shall_web_session', value: otherCookie.slice('shall_web_session='.length), url: base }]);
  const otherPage = await otherContext.newPage();
  attachPageLogs(otherPage);
  const otherTrace = readTrace(otherPage);
  await otherPage.goto(`${base}/v3?workspaceId=${encodeURIComponent(second.workspaceId)}&experience=chat&view=chat`, { waitUntil: 'domcontentloaded' });
  await otherPage.waitForFunction(() => (document.querySelector('#v3-account-button')?.innerText || '').toLowerCase().includes('signed in'), null, { timeout: 30000 });
  const otherMe = await otherPage.evaluate(async () => { const r = await fetch('/api/v1/auth/me'); return { status: r.status, body: await r.json() }; });
  evidence.checks.nonOwnerSession = { status: otherMe.status, isInstanceOwner: otherMe.body?.user?.isInstanceOwner ?? otherMe.body?.isInstanceOwner ?? null };
  assert.equal(otherMe.body?.user?.isInstanceOwner ?? otherMe.body?.isInstanceOwner, false, 'second browser context is a verified signed-in non-owner');
  await settleNetwork(otherPage);
  await otherPage.waitForSelector('#v3-sidebar [data-sidebar-id="ops:overview"]', { state: 'attached', timeout: 20000 });
  otherTrace.reset(); otherTrace.active = true;
  await otherPage.locator('#v3-sidebar [data-sidebar-id="ops:overview"]').click();
  await otherPage.waitForSelector('#ops-center [data-ops-blocked="non_owner"]', { timeout: 10000 });
  await sleep(300);
  const otherDom = await readOpsDom(otherPage);
  evidence.checks.nonOwner = { requests: [...otherTrace.requests], blocked: otherDom.blocked, blockedText: otherDom.blockedText, refresh: otherDom.refresh, cardCount: Object.keys(otherDom.cards).length, activeIds: otherDom.sidebar.activeIds, url: otherDom.url };
  assert.equal(otherTrace.requests.length, 0, 'non-owner: ZERO Operations Center requests');
  assert.equal(otherDom.blocked, 'non_owner');
  assert.ok(otherDom.blockedText.includes('not the instance owner') && otherDom.blockedText.includes('Zero requests were sent'));
  assert.equal(otherDom.refresh.disabled, true, 'Refresh disabled for non-owner');
  assert.equal(Object.keys(otherDom.cards).length, 0, 'no metric cards or fake zeros for non-owner');
  assert.deepEqual(otherDom.sidebar.activeIds, ['ops:overview'], 'Operations Center is still the current destination with the blocked note');
  await shot(otherPage, 'ops-overview-nonowner-blocked-1440.png');
  // Node-level double check: same non-owner cookie is refused by the owner-only data routes.
  const otherStatus = {};
  for (const path of ['/api/v1/v7/mission-control', '/api/v1/v7/governance/diagnostics', '/api/v1/v7/storage/admission']) {
    const res = await call('GET', path, otherCookie); otherStatus[path] = res.status;
  }
  evidence.checks.nonOwner.nodeStatuses = otherStatus;
  for (const status of Object.values(otherStatus)) assert.equal(status, 403, 'non-owner is refused by runtime owner gate too');
  await otherContext.close();

  evidence.checks.open = { ...evidence.checks.open, openRequests: openTrace.length };
  evidence.pageErrors = evidence.pageErrors;
  evidence.ok = true;
  writeEvidence();
  // Only unrelated known dev warnings (update-center etc.) may appear; there must be no page error or failed request.
  assert.equal(evidence.pageErrors.length, 0, `no page errors: ${JSON.stringify(evidence.pageErrors.slice(0, 3))}`);
  // Reloading for the Arabic/RTL pass aborts whatever unrelated background request
  // the previous page had in flight (for example /api/v1/workforce/roles). Record
  // those as benign navigation aborts; anything else is a failure.
  const abortedOnReload = evidence.requestFailures.filter((line) => line.includes('net::ERR_ABORTED'));
  const unexpectedFailures = evidence.requestFailures.filter((line) => !line.includes('net::ERR_ABORTED'));
  evidence.checks.abortedOnReload = abortedOnReload;
  evidence.checks.unexpectedRequestFailures = unexpectedFailures;
  assert.equal(unexpectedFailures.length, 0, `no failed requests: ${JSON.stringify(unexpectedFailures.slice(0, 3))}`);
  console.log(JSON.stringify({ ok: true, evidence: EVIDENCE_PATH, checks: Object.keys(evidence.checks), screenshots: evidence.screenshots.map((s) => s.name) }, null, 2));
} catch (error) {
  evidence.error = String(error?.stack || error);
  try { writeEvidence(); } catch { /* best effort */ }
  console.error(error);
  process.exitCode = 1;
} finally {
  try { if (runtime?.scheduler) await runtime.scheduler.stop({ timeoutMs: 200 }); } catch { /* already stopped */ }
  try { if (runtime?.db) runtime.db.close(); } catch { /* already closed */ }
  try { if (server && typeof server.close === 'function') await new Promise((res) => server.close(res)); } catch { /* best effort */ }
  try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
  try { if (browser) await browser.close(); } catch { /* best effort */ }
  try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  for (const [key, value] of savedShallEnv) process.env[key] = value;
}
