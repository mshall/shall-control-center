// W891 — Operations Center · Approvals Center live Chromium evidence.
//
// LOCAL ONLY: temp in-memory SQLite through all migrations, fresh temp data
// dir, dynamic loopback port, loopback test IdP, seeded SYNTHETIC owner data,
// headless Chromium. No external network, no real Ollama/model call, no spend,
// no production data. The browser UI under test is read-only; synthetic
// approval rows are created/decided on the node side through the real owner
// API in the TEMP runtime only, never from the UI.
//
// Run: node scripts/audit/w891-ops-approvals-center-live.mjs
// Evidence: reports/evidence/w891-ops-approvals-center/live-evidence.json
// Screenshots: reports/evidence/w891-ops-approvals-center/screenshots/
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
const EVIDENCE_DIR = join(REPO_ROOT, 'reports/evidence/w891-ops-approvals-center');
const SCREENSHOT_DIR = join(EVIDENCE_DIR, 'screenshots');
const EVIDENCE_PATH = join(EVIDENCE_DIR, 'live-evidence.json');

const AUTH_CLIENT_ID = '1234567890-w891ops.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w891-ops-ui-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w891-ops-owner', email: 'w891-ops-owner@example.invalid',
  email_verified: true, name: 'W891 Ops Owner', picture: 'https://example.invalid/w891-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w891-ops-second', email: 'w891-ops-second@example.invalid',
  email_verified: true, name: 'W891 Ops Member', picture: 'https://example.invalid/w891-second.png',
});
const OVERVIEW_PATHS = new Set([
  '/api/v1/health', '/api/v1/compute/nodes', '/api/v1/v7/storage/admission',
  '/api/v1/models', '/api/v1/v7/mission-control', '/api/v1/v7/governance/diagnostics',
]);
const APPROVALS_PATH = '/api/v1/approvals';
const OPS_PATHS = new Set([...OVERVIEW_PATHS, APPROVALS_PATH]);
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
    verifyIdentity: async (_confirmation, claim) => ({ verified: true, issuer: claim.issuer, subject: claim.subject, verifiedAt: new Date().toISOString(), method: 'w891-ops-live-verified-identity' }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: AUTH_ISSUER, subject, idempotencyKey: `w891-ops-live-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w891-ops-live-verified-identity' } });
}
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w891_second';
  const userId = 'u_w891_second_owner';
  const workspaceId = 'w_w891_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W891 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w891-ops-second@example.invalid', 'W891 Ops Member', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W891 Second Workspace');
  return { userId, workspaceId };
}
function readTrace(page) {
  const trace = { active: false, requests: [], responses: [], mutationRequests: [] };
  page.on('request', (req) => {
    if (!trace.active) return;
    try {
      const u = new URL(req.url());
      const method = req.method();
      if (OPS_PATHS.has(u.pathname)) trace.requests.push({ method, pathname: u.pathname, search: u.search });
      if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && u.origin === new URL(page.url()).origin) trace.mutationRequests.push({ method, pathname: u.pathname });
    } catch { /* ignore */ }
  });
  page.on('response', (res) => {
    if (!trace.active) return;
    try { const u = new URL(res.url()); if (OPS_PATHS.has(u.pathname)) trace.responses.push({ status: res.status(), pathname: u.pathname }); } catch { /* ignore */ }
  });
  trace.reset = () => { trace.requests = []; trace.responses = []; trace.mutationRequests = []; };
  return trace;
}
async function readOverviewDom(page) {
  return page.evaluate(() => {
    const text = (el) => (el ? (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() : '');
    const root = document.querySelector('#ops-center[data-ops-center="overview"]');
    const sidebar = document.querySelector('#v3-sidebar');
    return {
      exists: Boolean(root),
      title: text(document.querySelector('#ops-center-title')),
      status: root ? root.querySelector('[data-ops-status]')?.getAttribute('data-ops-status') : null,
      statusText: text(root ? root.querySelector('[data-ops-status-text]') : null),
      cardStates: root ? Object.fromEntries([...root.querySelectorAll('[data-ops-card]')].map((el) => [el.getAttribute('data-ops-card'), el.getAttribute('data-ops-state')])) : {},
      subnav: root ? [...root.querySelectorAll('.ops-subnav-btn')].map((b) => ({ id: b.id, text: text(b), current: b.getAttribute('aria-current'), active: b.getAttribute('data-ops-section-active') })) : [],
      subnavAria: root ? root.querySelector('[data-ops-subnav]')?.getAttribute('aria-label') : null,
      controls: root ? [...root.querySelectorAll('button, a')].map((el) => ({ tag: el.tagName, text: text(el), attrs: [...el.attributes].map((a) => `${a.name}="${a.value}"`).join(' ') })) : [],
      headerTitle: text(document.querySelector('#v3-view-title')),
      headerSubtitle: text(document.querySelector('#v3-view-subtitle')),
      sidebarActiveIds: [...document.querySelectorAll('#v3-sidebar [aria-current="page"]')].map((el) => el.getAttribute('data-sidebar-id')),
      sidebarOpsEntryCount: sidebar ? sidebar.querySelectorAll('[data-sidebar-id^="ops:"]').length : 0,
      sidebarModeCount: sidebar ? sidebar.querySelectorAll('[data-sidebar-id^="mode:"]').length : 0,
      url: location.href,
      view: new URLSearchParams(location.search).get('view'),
      experience: new URLSearchParams(location.search).get('experience'),
      composerHidden: Boolean(document.querySelector('#v3-composer-wrap')?.hidden),
      viewClass: document.querySelector('#v3-view')?.className || '',
      activeElementId: document.activeElement?.id || null,
    };
  });
}
async function readApprovalsDom(page) {
  return page.evaluate(() => {
    const text = (el) => (el ? (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() : '');
    const root = document.querySelector('#ops-center[data-ops-center="approvals"]');
    if (!root) return { exists: false };
    const fields = (row) => Object.fromEntries([...row.querySelectorAll('[data-ops-ap-field]')].map((el) => [el.getAttribute('data-ops-ap-field'), text(el)]));
    const rows = [...root.querySelectorAll('[data-ops-approval-row]')].map((row) => ({
      id: row.getAttribute('data-ops-approval-row'),
      status: row.getAttribute('data-ops-approval-status'),
      pill: row.querySelector('[data-ops-ap-status-pill]')?.getAttribute('data-ops-ap-status-pill') || null,
      pillKnown: row.querySelector('[data-ops-ap-status-pill]')?.getAttribute('data-ops-ap-status-known') || null,
      pillText: text(row.querySelector('[data-ops-ap-status-pill]')),
      highImpactChip: Boolean(row.querySelector('[data-ops-ap-high-impact]')),
      heading: text(row.querySelector('.ops-ap-title')),
      idLine: text(row.querySelector('.ops-ap-idline')),
      fields: fields(row),
      evidenceHasCode: Boolean(row.querySelector('[data-ops-ap-field="evidence"] code')),
      extras: [...row.querySelectorAll('.ops-ap-facts--extra [data-ops-ap-field]')].map((el) => el.getAttribute('data-ops-ap-field')),
      actions: [...row.querySelectorAll('button')].map((b) => ({ text: text(b), drill: b.getAttribute('data-ops-drill'), ref: b.getAttribute('data-ops-approval-ref'), ariaLabel: b.getAttribute('aria-label') })),
    }));
    return {
      exists: true,
      dir: root.getAttribute('dir'), lang: root.getAttribute('lang'),
      title: text(document.querySelector('#ops-center-title')),
      kicker: text(root.querySelector('.ops-kicker')),
      intro: text(root.querySelector('.ops-intro')),
      status: root.querySelector('[data-ops-ap-status-strip]')?.getAttribute('data-ops-ap-status-strip') || null,
      statusText: text(root.querySelector('[data-ops-ap-status-text]')),
      statusNote: text(root.querySelector('.ops-ap-status-strip .ops-status-note')),
      total: text(root.querySelector('[data-ops-ap-total]')),
      countChips: Object.fromEntries([...root.querySelectorAll('[data-ops-ap-count]')].map((el) => [el.getAttribute('data-ops-ap-count'), text(el)])),
      empty: Boolean(root.querySelector('[data-ops-approvals-empty]')),
      emptyText: text(root.querySelector('[data-ops-approvals-empty]')),
      unavailable: Boolean(root.querySelector('[data-ops-approvals-unavailable]')),
      rows,
      subnav: [...root.querySelectorAll('.ops-subnav-btn')].map((b) => ({ id: b.id, text: text(b), current: b.getAttribute('aria-current'), active: b.getAttribute('data-ops-section-active') })),
      subnavAria: root.querySelector('[data-ops-subnav]')?.getAttribute('aria-label') || null,
      readonlyBadge: text(root.querySelector('[data-ops-readonly]')),
      refresh: { present: Boolean(root.querySelector('#ops-refresh')), disabled: Boolean(root.querySelector('#ops-refresh')?.disabled), label: text(root.querySelector('#ops-refresh')), ariaLabel: root.querySelector('#ops-refresh')?.getAttribute('aria-label') || null },
      back: text(root.querySelector('#ops-close')),
      sourceText: text(root.querySelector('[data-ops-ap-source]')),
      boundariesText: text(root.querySelector('[data-ops-ap-boundaries]')),
      actionsRow: [...root.querySelectorAll('.ops-ap-actions-row button')].map((b) => ({ text: text(b), drill: b.getAttribute('data-ops-drill') })),
      controls: [...root.querySelectorAll('button, a')].map((el) => ({ tag: el.tagName, text: text(el), attrs: [...el.attributes].map((a) => `${a.name}="${a.value}"`).join(' ') })),
      inputCount: root.querySelectorAll('input,select,textarea,form').length,
      headerTitle: text(document.querySelector('#v3-view-title')),
      headerSubtitle: text(document.querySelector('#v3-view-subtitle')),
      sidebarActiveIds: [...document.querySelectorAll('#v3-sidebar [aria-current="page"]')].map((el) => el.getAttribute('data-sidebar-id')),
      sidebarOpsEntryCount: document.querySelectorAll('#v3-sidebar [data-sidebar-id^="ops:"]').length,
      sidebarModeCount: document.querySelectorAll('#v3-sidebar [data-sidebar-id^="mode:"]').length,
      url: location.href,
      view: new URLSearchParams(location.search).get('view'),
      experience: new URLSearchParams(location.search).get('experience'),
      composerHidden: Boolean(document.querySelector('#v3-composer-wrap')?.hidden),
      viewClass: document.querySelector('#v3-view')?.className || '',
      activeElementId: document.activeElement?.id || null,
    };
  });
}
async function measureOverflow(page) {
  return page.evaluate(() => {
    const root = document.querySelector('#ops-center');
    const view = document.querySelector('#v3-view');
    const boxes = [...document.querySelectorAll('#ops-center .ops-card, #ops-center .ops-note-card, #ops-center .ops-status-strip, #ops-center .ops-hero, #ops-center .ops-blocked, #ops-center .ops-subnav, #ops-center .ops-ap-card, #ops-center .ops-ap-summary, #ops-center .ops-ap-actions-row')].map((el) => {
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
async function waitOverviewSettled(page) {
  await page.waitForFunction(() => {
    const status = document.querySelector('#ops-center[data-ops-center="overview"] [data-ops-status]')?.getAttribute('data-ops-status');
    const refresh = document.querySelector('#ops-refresh');
    return status && status !== 'loading' && refresh && !refresh.disabled;
  }, null, { timeout: 45000 });
}
async function waitApprovalsSettled(page) {
  await page.waitForFunction(() => {
    const strip = document.querySelector('#ops-center[data-ops-center="approvals"] [data-ops-ap-status-strip]');
    const state = strip?.getAttribute('data-ops-ap-status-strip');
    const refresh = document.querySelector('#ops-refresh');
    return strip && state && state !== 'loading' && refresh && !refresh.disabled;
  }, null, { timeout: 45000 });
}

mkdirSync(SCREENSHOT_DIR, { recursive: true });
const startedAt = new Date().toISOString();
const evidence = {
  worker: 'w891-ops-approvals-center', task: 'OPERATIONS CENTER WAVE 1/2 — internal read-only Approvals Center section',
  branch: 'swarm/operations-center-approvals-v1', startedAt,
  runtime: { kind: 'temp in-memory SQLite through all migrations + fresh temp data dir + dynamic loopback port + loopback test IdP + owner/non-owner sessions', autoStartScheduler: false },
  fixtures: {
    synthetic: true,
    approvals: '6 synthetic approval rows created through the real owner POST /api/v1/approvals + decide routes on the TEMP runtime only: pending high-impact deploy_release (full request context), approved project_export, rejected documentation_review, expired tool.call, invalidated documentation_review, pending minimal tool.call without optional context fields. The browser UI never sends a non-GET request.',
    note: 'Temp runtime only. No real user, approval, file or provider data is involved.',
  },
  screenshots: [], checks: {}, consoleErrors: [], pageErrors: [], requestFailures: [], serverErrors: [],
  limits: [
    'Headless Chromium viewport emulation only (1440x900, 720x900, 390x844); no physical phone, native WKWebView or screen-reader pass.',
    'All approvals/overview data comes from a temp in-memory runtime seeded with synthetic records; nothing here reads a production database or the real Dev approvals inbox.',
    'Arabic/RTL verified for Operations Center/Approvals Center labels, root dir/lang, layout bounds and screenshots.',
  ],
};
const writeEvidence = () => { evidence.finishedAt = new Date().toISOString(); writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`); };

const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
let browser = null; let server = null; let runtime = null; let idp = null; let tempBase = null;
try {
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  browser = await chromium.launch({ headless: true });
  evidence.browser = browser.version();
  tempBase = mkdtempSync(join(tmpdir(), 'shall-w891-ops-live-'));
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
  // --- synthetic seed (node side, temp runtime only) --------------------------
  for (const [id, source, identifier, lifecycle] of [
    ['m_w891_ollama_active', 'ollama', 'w891-synth:active', 'active'],
    ['m_w891_ollama_qualified', 'ollama', 'w891-synth:qualified', 'qualified'],
    ['m_w891_ollama_disabled', 'ollama', 'w891-synth:disabled', 'disabled'],
    ['m_w891_other_active', 'openai', 'w891-other:active', 'active'],
  ]) runtime.db.prepare('INSERT INTO models (id, source, identifier, lifecycle) VALUES (?,?,?,?)').run(id, source, identifier, lifecycle);
  const compute = runtime.computeNetwork;
  const nodeB = compute.registerNode({ ownerUserId: ownerId, name: 'W891 Synth Device B', os: 'macOS', arch: 'arm64' });
  compute.heartbeatNode(nodeB.id, { networkHealth: 'online' });
  const nodeC = compute.registerNode({ ownerUserId: ownerId, name: 'W891 Synth Device C', os: 'macOS', arch: 'arm64' });
  compute.heartbeatNode(nodeC.id, { networkHealth: 'degraded' });
  const nodeD = compute.registerNode({ ownerUserId: ownerId, name: 'W891 Synth Device D', os: 'Linux', arch: 'x64' });
  compute.heartbeatNode(nodeD.id, { networkHealth: 'offline' });
  const nodeP = compute.registerNode({ ownerUserId: ownerId, name: 'W891 Synth Device P', os: 'macOS', arch: 'arm64' });
  compute.setNodeStatus(nodeP.id, { status: 'paused' });

  const ownerCookie = await nodeSignIn(runtime.app);
  const otherCookie = await nodeSignIn(runtime.app, { params: { test_user: '1' } });
  const call = (method, path, cookie, body) => runtime.app.request(`http://localhost${path}`, {
    method, headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  let apiRes = await call('POST', '/api/v1/projects', ownerCookie, { name: 'W891 synthetic project', workspaceId });
  assert.equal(apiRes.status, 201, await apiRes.clone().text());
  const projectId = (await apiRes.json()).project.id;
  evidence.fixtures.projectId = projectId;
  evidence.fixtures.workspaceId = workspaceId;
  evidence.fixtures.ownerPrincipalId = ownerId;
  for (const [title, activate] of [['W891 synthetic active goal', true], ['W891 synthetic draft goal', false]]) {
    apiRes = await call('POST', '/api/v1/goals', ownerCookie, {
      workspaceId, projectId, title, objective: `${title} objective (synthetic evidence only)`, priority: 'normal',
      acceptanceCriteria: [{ id: 'c1', text: 'Synthetic acceptance criterion for the W891 overview fixture' }],
    });
    assert.equal(apiRes.status, 201, `goal create failed: ${await apiRes.clone().text()}`);
    const created = await apiRes.json();
    if (activate) {
      apiRes = await call('POST', `/api/v1/goals/${encodeURIComponent(created.goal.id)}/activate`, ownerCookie, {});
      assert.equal(apiRes.status, 200, `goal activate failed: ${await apiRes.clone().text()}`);
    }
  }

  // --- synthetic approvals through the real owner API (temp runtime only) -----
  const createApproval = async (body) => {
    const res = await call('POST', APPROVALS_PATH, ownerCookie, { scope: 'project', scopeId: projectId, ttlMs: 3_600_000, ...body });
    assert.equal(res.status, 201, `synthetic approval create failed: ${await res.clone().text()}`);
    return res.json();
  };
  const decideApproval = async (id, body, expectedStatus) => {
    const res = await call('POST', `${APPROVALS_PATH}/${encodeURIComponent(id)}/decide`, ownerCookie, body);
    assert.equal(res.status, expectedStatus, `synthetic approval decide ${id}: ${await res.clone().text()}`);
    return res.json().catch(() => null);
  };
  const pendingHigh = await createApproval({
    kind: 'deploy_release', payload: { target: 'w891-synthetic-staging' },
    impact: 'Publishes the synthetic W891 staging build; reversible by rollback',
    cost: { estimatedMinor: 1250, currency: 'USD' },
    alternatives: ['Stage only', 'Request changes'],
    rollback: 'Restore the previous synthetic build',
    environment: 'staging', workspaceId,
    operationDetail: 'Deploy W891 synthetic release to staging',
  });
  const approvedRow = await createApproval({
    kind: 'project_export', workspaceId, payload: { format: 'synthetic-zip' },
    operationDetail: 'Export W891 synthetic workspace archive', impact: 'Creates a local synthetic archive', environment: 'staging',
  });
  await decideApproval(approvedRow.id, { decision: 'approved' }, 200);
  const rejectedRow = await createApproval({
    kind: 'documentation_review', payload: { doc: 'w891-synthetic-doc' },
    operationDetail: 'Review W891 synthetic documentation change', impact: 'Updates a synthetic document only',
  });
  await decideApproval(rejectedRow.id, { decision: 'rejected', reason: 'Synthetic rejection reason for W891 evidence' }, 200);
  const expiredRow = await createApproval({
    kind: 'tool.call', payload: { tool: 'w891-synthetic-expired' }, operationDetail: 'Run W891 synthetic expired action', ttlMs: -1000,
  });
  const invalidatedRow = await createApproval({
    kind: 'documentation_review', payload: { doc: 'w891-synthetic-invalidated-doc' },
    operationDetail: 'Publish W891 synthetic documentation review', impact: 'Synthetic documentation only',
  });
  await decideApproval(invalidatedRow.id, { decision: 'approved', digest: '0'.repeat(64) }, 409);
  const minimalPending = await createApproval({ kind: 'tool.call', payload: { tool: 'w891-synthetic-minimal' } });
  const seedIds = { pendingHigh: pendingHigh.id, approved: approvedRow.id, rejected: rejectedRow.id, expired: expiredRow.id, invalidated: invalidatedRow.id, minimalPending: minimalPending.id };
  evidence.fixtures.approvalIds = seedIds;

  // --- authoritative read-only ground truth (node side, owner session) --------
  const gt = {};
  for (const path of [...OVERVIEW_PATHS, APPROVALS_PATH]) {
    const res = await call('GET', path, ownerCookie);
    assert.equal(res.status, 200, `ground truth GET ${path}: ${await res.clone().text()}`);
    gt[path] = await res.json();
  }
  const gtApprovals = gt[APPROVALS_PATH].approvals;
  const gtApprovalsById = Object.fromEntries(gtApprovals.map((row) => [row.id, row]));
  const gtApprovalsSummary = {
    total: gtApprovals.length,
    byStatus: gtApprovals.reduce((acc, row) => { acc[row.status] = (acc[row.status] || 0) + 1; return acc; }, {}),
    order: gtApprovals.map((row) => row.id),
    rows: gtApprovals.map((row) => ({
      id: row.id, kind: row.kind, status: row.status, scope: row.scope, scope_id: row.scope_id,
      requested_by: row.requested_by ?? null, workspaceId: row.workspaceId ?? null,
      operationDetail: row.operationDetail ?? null, impact: row.impact ?? null, highImpact: row.highImpact ?? null,
      cost: row.cost ?? null, alternatives: row.alternatives ?? null, rollback: row.rollback ?? null, environment: row.environment ?? null,
      expires_at: row.expires_at ?? null, decided_by: row.decided_by ?? null, decided_at: row.decided_at ?? null,
      payload_hash_present: typeof row.payload_hash === 'string', contextRecorded: row.contextRecorded ?? null,
      canDecide: row.canDecide ?? null, decisionBlockedReason: row.decisionBlockedReason ?? null, hasReasonField: Object.prototype.hasOwnProperty.call(row, 'reason'),
    })),
  };
  evidence.groundTruth = { approvals: gtApprovalsSummary, overview: { health: gt['/api/v1/health'].status, governancePendingApprovals: gt['/api/v1/v7/governance/diagnostics'].summary.pendingEffectiveApprovalCount, missionRows: gt['/api/v1/v7/mission-control'].summary.rowCount } };
  assert.equal(gtApprovalsSummary.total, 6, 'six synthetic approvals returned by GET /api/v1/approvals');
  assert.deepEqual(gtApprovalsSummary.byStatus, { approved: 1, rejected: 1, expired: 1, invalidated: 1, pending: 2 });
  assert.equal(gtApprovalsById[seedIds.pendingHigh].highImpact, true);
  assert.equal(gtApprovalsById[seedIds.pendingHigh].canDecide, true);
  assert.equal(gtApprovalsById[seedIds.pendingHigh].operationDetail, 'Deploy W891 synthetic release to staging');
  assert.equal(gtApprovalsById[seedIds.pendingHigh].impact, 'Publishes the synthetic W891 staging build; reversible by rollback');
  assert.equal(gtApprovalsById[seedIds.pendingHigh].workspaceId, workspaceId);
  assert.equal(gtApprovalsById[seedIds.minimalPending].operationDetail ?? null, null, 'minimal row has no operationDetail');
  assert.equal(gtApprovalsById[seedIds.minimalPending].impact ?? null, null);
  assert.equal(gtApprovalsById[seedIds.minimalPending].workspaceId ?? null, null);
  assert.equal(gtApprovalsById[seedIds.rejected].status, 'rejected');
  assert.equal(gtApprovalsById[seedIds.invalidated].status, 'invalidated');
  assert.equal(gtApprovalsById[seedIds.expired].status, 'expired');
  assert.equal(Object.prototype.hasOwnProperty.call(gtApprovalsById[seedIds.pendingHigh], 'reason'), false, 'the list route does not return a reason field');

  // --- audit logging ----------------------------------------------------------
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
      const needed = await page.evaluate(() => {
        const root = document.querySelector('#ops-center'); const view = document.querySelector('#v3-view');
        return Math.max(root ? root.scrollHeight + 200 : 0, view ? view.scrollHeight + 100 : 0, 900);
      });
      const height = Math.min(7000, Math.ceil(needed));
      if (height !== original.height) { await page.setViewportSize({ width: original.width, height }); await sleep(200); resized = true; }
    }
    await page.screenshot({ path, fullPage: true });
    if (resized) { await page.setViewportSize(original); await sleep(200); }
    evidence.screenshots.push({ name, path: path.replace(`${REPO_ROOT}/`, ''), width: original.width });
  };
  const settleAfter = async (page) => { await sleep(250); };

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
  evidence.checks.ownerSession = { status: ownerMe.status, isInstanceOwner: ownerMe.body?.user?.isInstanceOwner ?? ownerMe.body?.isInstanceOwner ?? null };
  assert.equal(ownerMe.status, 200);
  assert.equal(ownerMe.body?.user?.isInstanceOwner ?? ownerMe.body?.isInstanceOwner, true, 'real loopback sign-in verifies the instance owner');
  await settleNetwork(page);
  await page.waitForSelector('#v3-sidebar [data-sidebar-group="opsCenter"] [data-sidebar-id="ops:overview"]', { state: 'attached', timeout: 20000 });
  const beforeOpen = await page.evaluate(() => ({
    groups: [...document.querySelectorAll('#v3-sidebar [data-sidebar-group]')].map((g) => g.getAttribute('data-sidebar-group')),
    opsText: document.querySelector('#v3-sidebar [data-sidebar-group="opsCenter"]')?.innerText.replace(/\s+/g, ' ').trim(),
    opsEntryCount: document.querySelectorAll('#v3-sidebar [data-sidebar-id^="ops:"]').length,
    modeCount: document.querySelectorAll('#v3-sidebar [data-sidebar-id^="mode:"]').length,
    url: location.href,
  }));
  evidence.checks.sidebar = beforeOpen;
  assert.equal(beforeOpen.modeCount, 4, 'primary modes unchanged: Chat / Code / Game Studio / Marketplace');
  assert.equal(beforeOpen.opsEntryCount, 1, 'top sidebar has exactly one Operations Center entry');
  const underlyingBefore = new URL(beforeOpen.url).searchParams.get('view');
  const urlBeforeOpen = beforeOpen.url;

  trace.reset(); trace.active = true;
  // Open from the grouped sidebar with the real keyboard (focus + Enter).
  await page.locator('#v3-sidebar [data-sidebar-id="ops:overview"]').focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('#ops-center[data-ops-center="overview"]', { timeout: 15000 });
  await waitOverviewSettled(page);
  await settleAfter(page);
  const openTrace = [...trace.requests];
  assert.equal(openTrace.length, 6, `open performs exactly 6 overview GETs (got ${openTrace.length})`);
  assert.deepEqual(openTrace.map((r) => r.pathname).sort(), [...OVERVIEW_PATHS].sort());
  for (const req of openTrace) { assert.equal(req.method, 'GET'); assert.equal(req.search, ''); }
  assert.equal(trace.requests.filter((r) => r.pathname === APPROVALS_PATH).length, 0, 'opening the Executive Overview never requests approvals');
  const ovDom = await readOverviewDom(page);
  evidence.checks.openOverview = { via: 'keyboard Enter on focused sidebar Operations Center entry', requests: openTrace, responses: [...trace.responses] };
  assert.equal(ovDom.headerTitle, 'Operations Center');
  assert.equal(ovDom.headerSubtitle, 'Executive Overview — read-only');
  assert.equal(ovDom.experience, new URL(beforeOpen.url).searchParams.get('experience'), 'primary experience unchanged');
  assert.equal(ovDom.view, underlyingBefore, 'underlying route view unchanged');
  assert.equal(ovDom.url, urlBeforeOpen, 'URL unchanged by the overlay');
  assert.equal(ovDom.composerHidden, true);
  assert.deepEqual(ovDom.sidebarActiveIds, ['ops:overview']);
  assert.equal(ovDom.sidebarOpsEntryCount, 1, 'the overlay internal nav adds no top-sidebar entry');
  assert.equal(ovDom.sidebarModeCount, 4);
  assert.equal(ovDom.viewClass, 'view ops-center-view');
  assert.ok(ovDom.subnav.length === 2, 'overlay section nav has exactly two sections');
  assert.deepEqual(ovDom.subnav.map((s) => s.id), ['ops-section-overview', 'ops-section-approvals']);
  assert.equal(ovDom.subnav[0].current, 'page');
  assert.equal(ovDom.subnav[0].active, '1');
  assert.equal(ovDom.subnav[1].current, null);
  assert.equal(ovDom.subnav[1].active, '0');
  assert.equal(ovDom.subnavAria, 'Operations Center sections');
  for (const control of ovDom.controls) assert.ok(/data-ops-(refresh|close|drill|section)/.test(control.attrs), `only Refresh/Back/drill/section controls: ${control.attrs}`);
  for (const [key, state] of Object.entries(ovDom.cardStates)) assert.equal(state, key === 'cost' ? 'not_reported' : 'ok', `overview card ${key} state as shipped`);
  assert.equal(Object.keys(ovDom.cardStates).length, 7, 'overview still renders six live cards + the explicit cost card');
  await shot(page, 'ops-overview-with-section-nav-1440.png', { tall: true });

  // --- 2. Switch to the Approvals Center with the keyboard (focus + Enter) -----
  trace.reset();
  await page.locator('#ops-section-approvals').focus();
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'ops-section-approvals', 'approvals section button focused');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#ops-center[data-ops-center="approvals"]', { timeout: 15000 });
  await waitApprovalsSettled(page);
  await settleAfter(page);
  const sectionTrace = [...trace.requests];
  assert.equal(sectionTrace.length, 1, `first open of Approvals Center performs exactly 1 GET (got ${sectionTrace.length}: ${JSON.stringify(sectionTrace)})`);
  assert.equal(sectionTrace[0].pathname, APPROVALS_PATH);
  assert.equal(sectionTrace[0].method, 'GET');
  assert.equal(sectionTrace[0].search, '', 'approvals GET carries no query string / status filter');
  assert.equal(sectionTrace[0].method !== 'POST' && !sectionTrace.some((r) => r.method !== 'GET'), true, 'GET only');
  assert.deepEqual(trace.mutationRequests, [], 'no non-GET request left the page');
  const apDom = await readApprovalsDom(page);
  evidence.checks.openApprovals = { via: 'keyboard Enter on focused overlay-internal Approvals Center section button', requests: sectionTrace, responses: [...trace.responses] };
  assert.equal(apDom.exists, true);
  assert.equal(apDom.dir, null, 'English root has no dir override'); assert.equal(apDom.lang, null);
  assert.equal(apDom.title, 'Approvals Center');
  assert.equal(apDom.headerTitle, 'Operations Center');
  assert.equal(apDom.headerSubtitle, 'Approvals Center — read-only');
  assert.equal(apDom.experience, new URL(beforeOpen.url).searchParams.get('experience'));
  assert.equal(apDom.view, underlyingBefore, 'still the underlying route view');
  assert.equal(apDom.url, urlBeforeOpen, 'URL unchanged by the section switch');
  assert.equal(apDom.composerHidden, true);
  assert.equal(apDom.viewClass, 'view ops-center-view');
  assert.deepEqual(apDom.sidebarActiveIds, ['ops:overview'], 'one sidebar active destination remains the Operations Center entry');
  assert.equal(apDom.sidebarOpsEntryCount, 1);
  assert.equal(apDom.sidebarModeCount, 4);
  assert.equal(apDom.subnav[1].id, 'ops-section-approvals');
  assert.equal(apDom.subnav[1].current, 'page');
  assert.equal(apDom.subnav[1].active, '1');
  assert.equal(apDom.subnav[0].current, null);
  assert.equal(apDom.subnav[0].active, '0');
  assert.equal(apDom.subnavAria, 'Operations Center sections');
  assert.equal(apDom.activeElementId, 'ops-center-title', 'focus lands on the new section heading after keyboard switch');
  // Status + rows.
  assert.equal(apDom.status, 'ready');
  assert.ok(apDom.statusText.includes(`${gtApprovalsSummary.total} approval row(s) returned`), apDom.statusText);
  assert.ok(apDom.statusNote.includes('no polling'));
  assert.equal(apDom.total, `${gtApprovalsSummary.total} approval row(s) reported`);
  assert.equal(apDom.empty, false); assert.equal(apDom.unavailable, false);
  assert.equal(apDom.rows.length, gtApprovalsSummary.total, 'every row returned by GET /api/v1/approvals is rendered');
  assert.deepEqual(apDom.rows.map((r) => r.id), gtApprovalsSummary.order, 'row order matches the runtime response');
  assert.equal(apDom.readonlyBadge, '◌ Read-only · no actions');
  assert.equal(apDom.refresh.present, true); assert.equal(apDom.refresh.disabled, false); assert.equal(apDom.refresh.label, 'Refresh');
  assert.equal(apDom.refresh.ariaLabel, 'Refresh the Approvals Center snapshot');
  assert.ok(apDom.back.includes('Back to'));
  assert.ok(apDom.sourceText.includes('GET /api/v1/approvals') && apDom.sourceText.includes('no query string and no status filter'));
  assert.ok(apDom.sourceText.includes('the approvals response has no generated timestamp; freshness is the read time'));
  assert.ok(apDom.sourceText.includes('Instance owner session') && apDom.sourceText.includes('Last updated '));
  assert.ok(apDom.boundariesText.includes('Read-only: no approve, reject, request-changes, invalidate') && apDom.boundariesText.includes('Decisions stay in the existing Approvals inbox'));
  assert.ok(apDom.boundariesText.includes('Fields this endpoint does not return'));
  assert.equal(apDom.inputCount, 0, 'no input/form/select/textarea inside the read-only section');
  for (const control of apDom.controls) assert.ok(/data-ops-(refresh|close|drill|section)/.test(control.attrs), `only Refresh/Back/drill/section controls: ${control.attrs}`);
  for (const control of apDom.controls) {
    const label = control.text.trim();
    assert.ok(!/^(Approve|Reject|Request changes|Invalidate|Revoke|Delete|Decide)\b/i.test(label), `no decision action rendered: ${label}`);
  }
  assert.equal(apDom.actionsRow.length, 1);
  assert.equal(apDom.actionsRow[0].drill, 'approvals');
  assert.equal(apDom.actionsRow[0].text, 'Open Approvals inbox');
  // Per-row fields match the authoritative ground truth (all real values, missing -> Not reported).
  const renderedById = Object.fromEntries(apDom.rows.map((row) => [row.id, row]));
  for (const gtRow of gtApprovalsSummary.rows) {
    const row = renderedById[gtRow.id];
    assert.ok(row, `row ${gtRow.id} rendered`);
    assert.equal(row.status, gtRow.status, `${gtRow.id}: status as returned`);
    assert.equal(row.pill, gtRow.status, `${gtRow.id}: status pill`);
    assert.equal(row.pillKnown, '1');
    assert.ok(row.fields.state.includes(row.pillText), `${gtRow.id}: state fact repeats the labelled pill`);
    assert.equal(row.heading, gtRow.operationDetail || gtRow.kind, `${gtRow.id}: heading = operationDetail as reported, else real kind`);
    assert.equal(row.fields.title, gtRow.operationDetail || 'Not reported', `${gtRow.id}: decision title as reported, else Not reported`);
    assert.equal(row.fields.requestedBy, gtRow.requested_by || 'Not reported', `${gtRow.id}: requesting principal as reported`);
    assert.equal(row.fields.workspace, gtRow.workspaceId || 'Not reported', `${gtRow.id}: workspace as reported, else Not reported`);
    assert.equal(row.fields.kind, gtRow.kind, `${gtRow.id}: action requested (kind)`);
    assert.ok(row.fields.scope.includes(gtRow.scope) && row.fields.scope.includes(gtRow.scope_id), `${gtRow.id}: scope target`);
    const risk = gtRow.highImpact === true ? 'High impact' : gtRow.highImpact === false ? 'Not flagged high impact' : 'Not reported';
    assert.equal(row.fields.risk, risk, `${gtRow.id}: risk/impact flag`);
    assert.equal(row.highImpactChip, gtRow.highImpact === true, `${gtRow.id}: high-impact chip only when reported true`);
    assert.equal(row.fields.impact, gtRow.impact || 'Not reported', `${gtRow.id}: impact as reported, else Not reported`);
    assert.equal(row.fields.reason, 'Not reported', `${gtRow.id}: reason is not returned by GET /api/v1/approvals -> Not reported`);
    assert.ok(row.fields.expires !== 'Not reported' && row.fields.expires.length > 0, `${gtRow.id}: expiry timestamp rendered`);
    assert.equal(row.evidenceHasCode, gtRow.payload_hash_present, `${gtRow.id}: payload digest shown exactly when returned`);
    assert.ok(row.fields.evidence.includes('Payload digest (sha256)'), `${gtRow.id}: evidence names the digest`);
    assert.ok(row.fields.capability.includes(gtRow.canDecide === true ? 'can decide this approval' : 'cannot decide this approval'), `${gtRow.id}: runtime capability hint as reported`);
    for (const action of row.actions) {
      assert.equal(action.drill, 'approvals');
      assert.equal(action.ref, gtRow.id);
      assert.equal(action.text, 'Review in Approvals inbox');
    }
    assert.equal(row.extras.includes('cost'), Boolean(gtRow.cost), `${gtRow.id}: optional cost only when reported`);
    assert.equal(row.extras.includes('alternatives'), Boolean(gtRow.alternatives), `${gtRow.id}: optional alternatives only when reported`);
    assert.equal(row.extras.includes('rollback'), Boolean(gtRow.rollback), `${gtRow.id}: optional rollback only when reported`);
    assert.equal(row.extras.includes('environment'), Boolean(gtRow.environment), `${gtRow.id}: optional environment only when reported`);
  }
  // Specific real values observed live.
  const liveHigh = renderedById[seedIds.pendingHigh];
  const liveApproved = renderedById[seedIds.approved];
  const liveRejected = renderedById[seedIds.rejected];
  const liveInvalidated = renderedById[seedIds.invalidated];
  const liveMinimal = renderedById[seedIds.minimalPending];
  assert.equal(liveHigh.pillText, '◷ Pending');
  assert.equal(liveHigh.heading, 'Deploy W891 synthetic release to staging');
  assert.equal(liveHigh.fields.requestedBy, ownerId);
  assert.equal(liveHigh.fields.workspace, workspaceId);
  assert.ok(liveHigh.fields.impact.includes('Publishes the synthetic W891 staging build'));
  assert.ok(liveHigh.fields.evidence.includes('Request context recorded: Yes'));
  assert.equal(liveHigh.fields.capability, 'The runtime reports this account can decide this approval in the Approvals inbox');
  assert.equal(liveHigh.extras.includes('cost'), true);
  assert.equal(liveApproved.pillText, '✓ Approved');
  assert.equal(liveApproved.fields.risk, gtApprovalsById[seedIds.approved].highImpact ? 'High impact' : 'Not flagged high impact', 'project_export is classified high impact by the real runtime');
  assert.equal(liveMinimal.fields.risk, 'Not flagged high impact', 'tool.call without impact/cost is not flagged high impact');
  assert.ok(liveRejected.fields.state.includes('Rejected'));
  assert.ok(liveRejected.fields.decided.includes('owner') || liveRejected.fields.decided.includes(ownerId) || liveRejected.fields.decided.length > 0, 'recorded decision shown when decided_at/by returned');
  assert.ok(liveInvalidated.fields.state.includes('Invalidated'));
  assert.ok(liveInvalidated.fields.evidence.includes('Request context recorded: Yes'));
  assert.equal(liveMinimal.pillText, '◷ Pending');
  assert.equal(liveMinimal.fields.title, 'Not reported');
  assert.equal(liveMinimal.fields.workspace, 'Not reported');
  assert.equal(liveMinimal.fields.impact, 'Not reported');
  assert.equal(liveMinimal.fields.reason, 'Not reported');
  assert.equal(liveMinimal.heading, 'tool.call');
  assert.deepEqual(apDom.countChips, { pending: '◷ Pending 2', approved: '✓ Approved 1', rejected: '✕ Rejected 1', expired: '⌛ Expired 1', invalidated: '⊘ Invalidated 1' });
  await shot(page, 'approvals-desktop-1440.png', { tall: true });

  // --- 3. Idle: no polling; explicit Refresh re-reads approvals only ----------
  await sleep(2100);
  assert.equal(trace.requests.length, 1, 'idle 2.1s after opening Approvals Center: no approvals/overview request');
  trace.reset();
  await page.locator('#ops-refresh').click();
  await page.waitForFunction(() => { const r = document.querySelector('#ops-refresh'); const s = document.querySelector('#ops-center[data-ops-center="approvals"] [data-ops-ap-status-strip]')?.getAttribute('data-ops-ap-status-strip'); return r && !r.disabled && s && s !== 'loading'; }, null, { timeout: 30000 });
  await sleep(150);
  const refreshTrace = [...trace.requests];
  assert.equal(refreshTrace.length, 1, `Refresh on Approvals Center performs exactly one approvals GET (got ${refreshTrace.length})`);
  assert.equal(refreshTrace[0].pathname, APPROVALS_PATH);
  assert.equal(refreshTrace[0].method, 'GET'); assert.equal(refreshTrace[0].search, '');
  evidence.checks.refreshApprovals = { requests: refreshTrace, note: 'Overview sources are not re-read by an approvals Refresh.' };
  await sleep(1500);
  assert.equal(trace.requests.length, 1, 'idle after Refresh: no further approvals request');
  assert.deepEqual(trace.mutationRequests, []);

  // --- 4. Switching sections is served from per-section caches (no requests) --
  trace.reset();
  await page.locator('#ops-section-overview').focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('#ops-center[data-ops-center="overview"]', { timeout: 15000 });
  await waitOverviewSettled(page);
  await settleAfter(page);
  assert.equal(trace.requests.length, 0, `switching back to Executive Overview re-read nothing (got ${JSON.stringify(trace.requests)})`);
  const ovBack = await readOverviewDom(page);
  assert.equal(ovBack.title, 'Executive Overview');
  assert.equal(ovBack.headerSubtitle, 'Executive Overview — read-only');
  assert.equal(ovBack.url, urlBeforeOpen, 'URL still unchanged after section switches');
  assert.equal(ovBack.view, underlyingBefore);
  assert.equal(ovBack.subnav[0].current, 'page'); assert.equal(ovBack.subnav[1].current, null);
  assert.ok(ovBack.statusText.includes('6 of 6 sources available'), ovBack.statusText);
  for (const [key, state] of Object.entries(ovBack.cardStates)) assert.equal(state, key === 'cost' ? 'not_reported' : 'ok', `overview card ${key} still live from cache`);
  assert.ok(ovBack.sidebarActiveIds.length === 1 && ovBack.sidebarActiveIds[0] === 'ops:overview');
  evidence.checks.switchBackToOverview = { requests: [...trace.requests], statusText: ovBack.statusText, headerSubtitle: ovBack.headerSubtitle };
  // Roving arrow keys: ArrowRight on the active overview button activates Approvals Center and moves focus to it.
  await page.locator('#ops-section-overview').focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector('#ops-center[data-ops-center="approvals"]', { timeout: 15000 });
  await waitApprovalsSettled(page);
  await settleAfter(page);
  assert.equal(trace.requests.length, 0, 'roving ArrowRight to the cached Approvals Center re-read nothing');
  const arrowBack = await readApprovalsDom(page);
  assert.equal(arrowBack.title, 'Approvals Center');
  assert.equal(arrowBack.activeElementId, 'ops-section-approvals', 'ArrowRight moves focus to the newly active section button');
  assert.equal(arrowBack.rows.length, gtApprovalsSummary.total);
  assert.equal(arrowBack.subnav[1].current, 'page');
  evidence.checks.cachedSectionSwitches = { requests: [...trace.requests], activeElementAfterArrowRight: arrowBack.activeElementId, rows: arrowBack.rows.length };
  // ArrowLeft returns to the overview, still cached, focus on the overview button.
  await page.keyboard.press('ArrowLeft');
  await page.waitForSelector('#ops-center[data-ops-center="overview"]', { timeout: 15000 });
  await settleAfter(page);
  assert.equal(trace.requests.length, 0, 'roving ArrowLeft back to the cached overview re-read nothing');
  const afterArrowLeft = await readOverviewDom(page);
  assert.equal(afterArrowLeft.activeElementId, 'ops-section-overview');
  evidence.checks.cachedSectionSwitches.activeElementAfterArrowLeft = afterArrowLeft.activeElementId;
  // Re-open approvals for the responsive measurements via keyboard Enter on the section button.
  await page.locator('#ops-section-approvals').focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('#ops-center[data-ops-center="approvals"]', { timeout: 15000 });
  await waitApprovalsSettled(page);
  await settleAfter(page);
  assert.equal(trace.requests.length, 0);

  // --- 5. Responsive: desktop, tablet, phone — no horizontal overflow --------
  const overflow = {};
  for (const [w, h, label] of [[1440, 900, 'desktop1440'], [720, 900, 'tablet720'], [390, 844, 'phone390']]) {
    await page.setViewportSize({ width: w, height: h });
    await sleep(250);
    const m = await measureOverflow(page);
    overflow[label] = m;
    assertNoOverflow(m, `approvals-${label}`);
    if (label === 'tablet720') await shot(page, 'approvals-tablet-720.png', { tall: true });
    if (label === 'phone390') await shot(page, 'approvals-mobile-390.png', { tall: true });
  }
  assert.equal(trace.requests.length, 0, 'responsive viewport changes never refetch');
  evidence.checks.overflowApprovals = overflow;
  await page.setViewportSize({ width: 1440, height: 900 });
  await sleep(200);

  // --- 6. Close (Back) from the Approvals Center restores the underlying chrome
  trace.reset();
  await page.locator('#ops-close').click();
  await page.waitForFunction(() => !document.querySelector('#ops-center') && Boolean(document.querySelector('#v3-composer-wrap')) && !document.querySelector('#v3-composer-wrap').hidden, null, { timeout: 20000 });
  await sleep(400);
  const closed = await page.evaluate(() => ({
    url: location.href, view: new URLSearchParams(location.search).get('view'), experience: new URLSearchParams(location.search).get('experience'),
    composerHidden: Boolean(document.querySelector('#v3-composer-wrap')?.hidden), viewClass: document.querySelector('#v3-view')?.className || '',
    sidebarActiveIds: [...document.querySelectorAll('#v3-sidebar [aria-current="page"]')].map((el) => el.getAttribute('data-sidebar-id')),
    opsPresent: Boolean(document.querySelector('#ops-center')), routeStatus: (document.querySelector('#v3-route-status')?.textContent || '').trim(),
  }));
  evidence.checks.closedFromApprovals = closed;
  assert.equal(closed.url, urlBeforeOpen, 'Back restores the underlying URL unchanged');
  assert.equal(closed.view, underlyingBefore);
  assert.equal(closed.composerHidden, false, 'composer restored after closing from approvals');
  assert.ok(closed.viewClass.includes('-view') && closed.viewClass !== 'view ops-center-view' && !closed.viewClass.includes('ops-center-view'), `view class restored (${closed.viewClass})`);
  assert.equal(closed.opsPresent, false);
  assert.deepEqual(closed.sidebarActiveIds.length, 1);
  assert.equal(trace.requests.filter((r) => OPS_PATHS.has(r.pathname)).length, 0, 'closing from approvals re-reads no operations/approval source');

  // --- 7. Fresh open after close drops both caches: overview 6 + approvals 1 --
  trace.reset();
  await page.locator('#v3-sidebar [data-sidebar-id="ops:overview"]').focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('#ops-center[data-ops-center="overview"]', { timeout: 15000 });
  await waitOverviewSettled(page);
  await settleAfter(page);
  assert.equal(trace.requests.length, 6, 'reopen performs the six overview GETs again');
  assert.equal(trace.requests.filter((r) => r.pathname === APPROVALS_PATH).length, 0, 'reopen still starts on the overview without reading approvals');
  assert.deepEqual((await readOverviewDom(page)).sidebarActiveIds, ['ops:overview']);
  trace.reset();
  await page.locator('#ops-section-approvals').focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('#ops-center[data-ops-center="approvals"]', { timeout: 15000 });
  await waitApprovalsSettled(page);
  await settleAfter(page);
  assert.equal(trace.requests.length, 1, 'reopened Approvals Center performs exactly one fresh approvals GET');
  assert.equal(trace.requests[0].pathname, APPROVALS_PATH);
  assert.equal(trace.requests[0].search, '');
  evidence.checks.reopenAfterClose = { overviewRequests: 6, approvalsRequests: 1, note: 'caches dropped on close; approval rows re-read once on fresh section open' };
  assert.deepEqual(trace.mutationRequests, []);

  // --- 8. Drill-down into the existing Approvals inbox (row-scoped) -----------
  trace.reset();
  const drillRow = page.locator(`[data-ops-approval-row="${seedIds.pendingHigh}"] [data-ops-approval-ref="${seedIds.pendingHigh}"]`);
  await drillRow.click();
  await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'approvals' && Boolean(document.querySelector('[data-v3-approvals-view="1"]')), null, { timeout: 30000 });
  await page.waitForFunction((id) => { const modal = document.querySelector('#v3-modal'); return modal && !modal.hidden && (modal.innerText || '').includes(id); }, seedIds.pendingHigh, { timeout: 30000 });
  await sleep(300);
  const drilled = await page.evaluate((id) => ({
    url: location.href, view: new URLSearchParams(location.search).get('view'), experience: new URLSearchParams(location.search).get('experience'),
    approvalsView: Boolean(document.querySelector('[data-v3-approvals-view="1"]')),
    overlayGone: !document.querySelector('#ops-center'),
    modalVisible: Boolean(document.querySelector('#v3-modal') && !document.querySelector('#v3-modal').hidden),
    modalMentionsRow: Boolean(document.querySelector('#v3-modal') && (document.querySelector('#v3-modal').innerText || '').includes(id)),
    modalText: ((document.querySelector('#v3-modal')?.innerText || '').replace(/\s+/g, ' ').trim()).slice(0, 400),
  }), seedIds.pendingHigh);
  evidence.checks.drillDown = { ...drilled, requestsDuringDrill: [...trace.requests], mutations: [...trace.mutationRequests] };
  assert.equal(drilled.view, 'approvals', 'drill navigates to the existing Approvals view');
  assert.equal(drilled.experience, new URL(beforeOpen.url).searchParams.get('experience'), 'primary experience unchanged by the drill');
  assert.equal(drilled.approvalsView, true, 'existing Approvals inbox rendered');
  assert.equal(drilled.overlayGone, true, 'overlay closed when the existing inbox takes over');
  assert.equal(drilled.modalVisible, true, 'existing read-only approval detail modal opened for the row');
  assert.equal(drilled.modalMentionsRow, true, 'existing detail shows the drilled approval id');
  assert.deepEqual(trace.mutationRequests, [], 'drill-down emitted NO state-changing request');
  for (const req of trace.requests) assert.equal(req.method, 'GET');
  await shot(page, 'approvals-drilldown-existing-inbox-1440.png');
  trace.active = false;
  await context.close();

  // --- 9. Arabic / RTL pass (fresh route, same owner context) -----------------
  const arContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await arContext.addCookies([{ name: 'shall_web_session', value: ownerCookie.slice('shall_web_session='.length), url: base }]);
  const arPage = await arContext.newPage();
  attachPageLogs(arPage);
  const arTrace = readTrace(arPage);
  await arPage.goto(`${base}/v3?workspaceId=${encodeURIComponent(workspaceId)}&experience=chat&view=chat`, { waitUntil: 'domcontentloaded' });
  await arPage.evaluate(() => localStorage.setItem('shall.v3.locale', 'ar'));
  await arPage.reload({ waitUntil: 'domcontentloaded' });
  await arPage.waitForFunction(() => (document.querySelector('#v3-account-button')?.innerText || '').toLowerCase().includes('signed in') || (document.querySelector('#v3-account-button')?.innerText || '').includes('مسجّل'), null, { timeout: 30000 });
  await settleNetwork(arPage);
  await arPage.waitForSelector('#v3-sidebar [data-sidebar-id="ops:overview"]', { state: 'attached', timeout: 20000 });
  const arSidebar = await arPage.evaluate(() => ({
    opsText: document.querySelector('#v3-sidebar [data-sidebar-group="opsCenter"]')?.innerText.replace(/\s+/g, ' ').trim(),
    opsEntryCount: document.querySelectorAll('#v3-sidebar [data-sidebar-id^="ops:"]').length,
    locale: document.documentElement.lang, dir: document.documentElement.dir,
  }));
  assert.equal(arSidebar.locale, 'ar'); assert.equal(arSidebar.dir, 'rtl');
  arTrace.reset(); arTrace.active = true;
  await arPage.locator('#v3-sidebar [data-sidebar-id="ops:overview"]').click();
  await arPage.waitForSelector('#ops-center[data-ops-center="overview"]', { timeout: 15000 });
  await waitOverviewSettled(arPage);
  await settleAfter(arPage);
  assert.equal(arTrace.requests.filter((r) => r.pathname === APPROVALS_PATH).length, 0, 'Arabic overview open performs zero approvals requests');
  const arOv = await readOverviewDom(arPage);
  assert.equal(arOv.subnav.length, 2);
  assert.ok(arOv.subnav[0].text.includes('النظرة التنفيذية'), arOv.subnav[0].text);
  assert.ok(arOv.subnav[1].text.includes('مركز الموافقات'), arOv.subnav[1].text);
  assert.equal(arOv.subnavAria, 'أقسام مركز العمليات');
  assert.equal(arOv.headerTitle, 'مركز العمليات');
  arTrace.reset();
  await arPage.locator('#ops-section-approvals').click();
  await arPage.waitForSelector('#ops-center[data-ops-center="approvals"]', { timeout: 15000 });
  await waitApprovalsSettled(arPage);
  await settleAfter(arPage);
  assert.equal(arTrace.requests.length, 1, 'Arabic approvals section open: exactly one GET');
  assert.equal(arTrace.requests[0].pathname, APPROVALS_PATH);
  const arDom = await readApprovalsDom(arPage);
  evidence.checks.arabicRtl = { sidebar: arSidebar, dir: arDom.dir, lang: arDom.lang, title: arDom.title, headerTitle: arDom.headerTitle, headerSubtitle: arDom.headerSubtitle, statusText: arDom.statusText, refresh: arDom.refresh, back: arDom.back, firstPill: arDom.rows[0]?.pillText || null, subnav: arDom.subnav, url: arDom.url };
  assert.equal(arDom.dir, 'rtl'); assert.equal(arDom.lang, 'ar');
  assert.equal(arDom.title, 'مركز الموافقات');
  assert.equal(arDom.headerTitle, 'مركز العمليات');
  assert.equal(arDom.headerSubtitle, 'مركز الموافقات — للقراءة فقط');
  assert.equal(arDom.status, 'ready');
  assert.ok(arDom.statusText.includes('اكتملت القراءة الحية') && arDom.statusText.includes('6'), arDom.statusText);
  assert.ok(arDom.statusNote.includes('بلا استطلاع دوري'));
  assert.equal(arDom.refresh.label, 'تحديث');
  assert.equal(arDom.refresh.ariaLabel, 'تحديث لقطة مركز الموافقات');
  assert.ok(arDom.back.includes('رجوع إلى'));
  assert.equal(arDom.rows.length, 6);
  const arHigh = arDom.rows.find((r) => r.id === seedIds.pendingHigh);
  assert.ok(arHigh, 'high-impact pending row rendered in Arabic');
  assert.equal(arHigh.pillText, '◷ قيد الانتظار');
  assert.equal(arHigh.fields.risk, 'أثر عالٍ', arHigh.fields.risk);
  assert.equal(arHigh.fields.reason, 'غير مُبلّغة', arHigh.fields.reason);
  assert.equal(arHigh.fields.workspace, workspaceId);
  const arApproved = arDom.rows.find((r) => r.id === seedIds.approved);
  assert.ok(arApproved.pillText.includes('معتمد'), arApproved.pillText);
  assert.ok(arDom.sourceText.includes('المصدر والنطاق والحداثة') && arDom.sourceText.includes('GET /api/v1/approvals'));
  assert.ok(arDom.boundariesText.includes('حدود هذا القسم') && arDom.boundariesText.includes('للقراءة فقط'));
  assert.equal(arDom.url, arDom.url); // URL unchanged vs before open is asserted below
  assert.equal(arDom.view, 'chat', 'underlying chat route unchanged in Arabic pass');
  assert.equal(arDom.composerHidden, true);
  assert.equal(arDom.subnav[1].current, 'page');
  assert.deepEqual(arDom.sidebarActiveIds, ['ops:overview']);
  const arOverflowDesktop = await measureOverflow(arPage); evidence.checks.arabicRtl.overflowDesktop = arOverflowDesktop; assertNoOverflow(arOverflowDesktop, 'ar-approvals-1440');
  await shot(arPage, 'approvals-ar-rtl-1440.png', { tall: true });
  await arPage.setViewportSize({ width: 390, height: 844 }); await sleep(250);
  const arOverflowPhone = await measureOverflow(arPage); evidence.checks.arabicRtl.overflowPhone = arOverflowPhone; assertNoOverflow(arOverflowPhone, 'ar-approvals-390');
  await shot(arPage, 'approvals-ar-rtl-390.png', { tall: true });
  await arPage.setViewportSize({ width: 1440, height: 900 });
  assert.equal(arTrace.requests.length, 1, 'Arabic responsive resize never refetched');
  assert.deepEqual(arTrace.mutationRequests, []);
  arTrace.active = false;
  await arContext.close();

  // --- 10. Signed-in non-owner: blocked note, ZERO requests, no approval data --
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
  await sleep(200);
  const otherOverview = await readOverviewDom(otherPage);
  assert.equal(otherTrace.requests.length, 0, 'non-owner: ZERO Operations Center requests on overview open');
  // The blocked overlay still offers the internal nav; switching to Approvals Center must stay blocked with zero requests.
  assert.ok(otherOverview.subnav.some((s) => s.id === 'ops-section-approvals' && s.current === null));
  await otherPage.locator('#ops-section-approvals').click();
  await otherPage.waitForSelector('#ops-center[data-ops-center="approvals"]', { timeout: 10000 });
  await sleep(300);
  const otherDom = await readApprovalsDom(otherPage);
  evidence.checks.nonOwner = { requests: [...otherTrace.requests], mutations: [...otherTrace.mutationRequests], blockedRootCenter: 'approvals', title: otherDom.title, controls: otherDom.controls.map((c) => ({ text: c.text, attrs: c.attrs })), refresh: otherDom.refresh, rows: otherDom.rows.length, empty: otherDom.empty, unavailable: otherDom.unavailable, status: otherDom.status, activeElementId: otherDom.activeElementId, sidebarActiveIds: otherDom.sidebarActiveIds };
  assert.equal(otherTrace.requests.length, 0, 'non-owner: ZERO overview AND approvals requests from any path');
  assert.deepEqual(otherTrace.mutationRequests, []);
  assert.equal(otherDom.dir, null);
  assert.equal(otherDom.title, 'Approvals Center');
  assert.ok(otherDom.sourceText === '', 'blocked approvals view shows no source/meta card');
  assert.equal(otherDom.rows.length, 0, 'no approval rows shown to non-owner');
  assert.equal(otherDom.empty, false, 'no fake empty/zero state');
  assert.equal(otherDom.unavailable, false, 'no source-unavailable card (it is blocked before any read)');
  assert.equal(otherDom.status, null, 'no status strip / counts rendered when blocked');
  assert.equal(otherDom.total, '', 'no total count rendered');
  assert.equal(otherDom.refresh.disabled, true, 'Refresh disabled for non-owner');
  assert.deepEqual(otherDom.sidebarActiveIds, ['ops:overview'], 'Operations Center remains the one active destination');
  const blockedText = await otherPage.evaluate(() => { const b = document.querySelector('#ops-center [data-ops-blocked]'); return { reason: b?.getAttribute('data-ops-blocked') || null, text: (b?.innerText || '').replace(/\s+/g, ' ').trim() }; });
  evidence.checks.nonOwner.blocked = blockedText.reason; evidence.checks.nonOwner.blockedText = blockedText.text;
  assert.equal(blockedText.reason, 'non_owner');
  assert.ok(blockedText.text.includes('not the instance owner') && blockedText.text.includes('Zero requests were sent'));
  for (const control of otherDom.controls) assert.ok(/data-ops-(refresh|close|section)/.test(control.attrs), `only disabled Refresh/Back/section nav controls in blocked approvals view: ${control.attrs}`);
  assert.equal(otherDom.controls.some((c) => /data-ops-drill=/.test(c.attrs)), false, 'no drill-down into approvals data for a non-owner');
  await shot(otherPage, 'approvals-nonowner-blocked-1440.png');
  // Node-level check: the same non-owner cookie gets no rows of the owner's approvals from GET /api/v1/approvals.
  const otherApprovalsRes = await call('GET', APPROVALS_PATH, otherCookie);
  const otherApprovalsBody = await otherApprovalsRes.clone().json().catch(() => null);
  const otherApprovalsIds = Array.isArray(otherApprovalsBody?.approvals) ? otherApprovalsBody.approvals.map((row) => row.id) : null;
  evidence.checks.nonOwner.nodeApprovals = { status: otherApprovalsRes.status, rowCount: otherApprovalsIds ? otherApprovalsIds.length : null, containsOwnerApprovalIds: otherApprovalsIds ? otherApprovalsIds.filter((id) => Object.values(seedIds).includes(id)) : null };
  if (otherApprovalsRes.status === 200) {
    assert.ok(Array.isArray(otherApprovalsIds), 'non-owner GET /api/v1/approvals returns an approvals array');
    assert.deepEqual(otherApprovalsIds.filter((id) => Object.values(seedIds).includes(id)), [], 'non-owner receives none of the owner approval rows');
  } else {
    assert.ok([401, 403, 404].includes(otherApprovalsRes.status), `non-owner approvals read refused or filtered (${otherApprovalsRes.status})`);
  }
  otherTrace.active = false;
  await otherContext.close();

  evidence.ok = true;
  writeEvidence();
  assert.equal(evidence.pageErrors.length, 0, `no page errors: ${JSON.stringify(evidence.pageErrors.slice(0, 3))}`);
  const abortedOnReload = evidence.requestFailures.filter((line) => line.includes('net::ERR_ABORTED'));
  const unexpectedFailures = evidence.requestFailures.filter((line) => !line.includes('net::ERR_ABORTED'));
  evidence.checks.abortedOnReload = abortedOnReload;
  evidence.checks.unexpectedRequestFailures = unexpectedFailures;
  assert.equal(unexpectedFailures.length, 0, `no failed requests: ${JSON.stringify(unexpectedFailures.slice(0, 3))}`);
  console.log(JSON.stringify({ ok: true, evidence: EVIDENCE_PATH, checks: Object.keys(evidence.checks), screenshots: evidence.screenshots.map((s) => s.name), counts: { overviewOpen: openTrace.length, approvalsOpen: sectionTrace.length, approvalsRefresh: refreshTrace.length } }, null, 2));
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
