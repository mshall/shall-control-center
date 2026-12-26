// W850 — opt-in live Chromium evidence for the W847 "Storage admission" card
// against the REAL default W845 route in a real createApp runtime.
//
// Closes the W847 residual: the browser GETs reach the real W845 route with the
// shipped default policy file and a REAL fs.statfsSync reading of the runtime
// data volume. No storageAdmissionSnapshot / Inventory / Policy / Device
// option is passed to createApp, and NO Playwright route handles the storage
// admission path. Page GETs are observed at the server fetch boundary and the
// JSON response is compared field by field with the rendered DOM.
//
// W853 update: no storageAdmission* option is still passed, so the W845 route
// now runs its default bounded read-only storage inventory scanner over the
// shipped policy roots. Category usage/visibility and the explicit dry-run
// verdict follow that real scan (measured categories, or unmeasured when a
// category is protected/rootless/missing/truncated); cache hit state follows
// the fixed v7Now clock. No spy route, no fabricated usage and no injected
// inventory are added here.
//
// Run explicitly (default is skipped):
//   SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E=1 \
//   SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E_SCREENSHOT_DIR=reports/evidence/storage-admission-ui-live-real-r244 \
//   SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E_EVIDENCE=reports/evidence/storage-admission-ui-live-real-r244/live-smoke.json \
//   SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E_NEGATIVE_EVIDENCE=reports/evidence/storage-admission-ui-live-real-r244/negative-control-404.json \
//   node --test apps/local-runtime/test/w850-storage-admission-ui-live-real-e2e.test.js
//
// Scope: fresh temp file SQLite + fresh temp dataDir + dynamic loopback port +
// loopback test IdP (signed-in instance owner) + real Chromium. Synthetic DB
// project only; no production data, provider call, credentials, external
// network, full L4 or pin/R01 edit. The default W853 scanner reads only
// policy-root metadata (lstat/readdir; no file content, no symlink follow, no
// writes). Storage admission is read-only: no cleanup/apply/deletion is
// called. The negative control is a
// separate runtime that simulates a server-level 404 on the route (observed
// wrapper, no Playwright route), then disables the simulation and recovers via
// the real default route.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs, { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  STORAGE_ADMISSION_DEFAULT_POLICY_PATH,
  STORAGE_ADMISSION_NOTES,
  STORAGE_ADMISSION_LIMITATIONS,
} from '../src/storageAdmissionApi.js';
import {
  STORAGE_INVENTORY_CACHE_TTL_MS,
  STORAGE_INVENTORY_LIMITS,
  STORAGE_INVENTORY_SCANNER_NAME,
  STORAGE_INVENTORY_SCANNER_VERSION,
} from '../src/storageInventoryScanner.js';
import { normalizePolicy, evaluateAdmission } from '../../../packages/shall-product/src/storageBudget.js';

const RUN_LIVE = process.env.SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E_EVIDENCE || '';
const NEGATIVE_EVIDENCE_RAW = process.env.SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E_NEGATIVE_EVIDENCE || '';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [PLAYWRIGHT_CORE_PATH, 'playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live W850 storage admission UI real-default-route E2E: set SHALL_W850_STORAGE_ADMISSION_UI_LIVE_REAL_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const ROUTE = '/api/v1/v7/storage/admission';
const SCHEMA = 'shall.storageAdmission.v1';
const FIXED_NOW = Date.parse('2026-12-26T12:00:00.000Z');
const FIXED_NOW_ISO = new Date(FIXED_NOW).toISOString();
const POLICY_REL = 'scripts/local/vanthor-storage-policy.json';
const PROJECT_ID = 'p_w850_live_storage_main';
const PROJECT_NAME = 'W850 synthetic storage admission project';
const AUTH_CLIENT_ID = '1234567890-w850live.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w850-live-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'W850 Storage Live Owner';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w850-storage-live-owner',
  email: 'w850-storage-live-owner@example.invalid',
  email_verified: true,
  name: OWNER_DISPLAY_NAME,
  picture: 'https://example.invalid/w850-owner.png',
});
const OWNER_EMAIL_ENV = 'w850-storage-live-owner@shall.test';
const NON_OWNER_USER_ID = 'u_w850_nonowner';
const NON_OWNER_NAME = 'W850 Storage Non Owner';

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const sha256Hex = (data) => createHash('sha256').update(data).digest('hex');

function gitLine(args) {
  try {
    return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return null; }
}
function snapshotShallEnv() {
  return new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
}
function restoreShallEnv(saved) {
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  for (const [key, value] of saved) process.env[key] = value;
}
async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}
async function waitFor(predicate, label, tries = 300) {
  for (let i = 0; i < tries; i += 1) {
    if (await predicate()) return;
    await sleep(100);
  }
  assert.fail(`timed out waiting for ${label}`);
}

// ───────────────────────────────────────────────────────────────────────────
// statfs helpers — the route's own fs.statfsSync call is observed (not
// replaced) AND independently corroborated with a child-process statfs and
// `df -k` on the same runtime data volume.
// ───────────────────────────────────────────────────────────────────────────
function rawStatfs(stats) {
  const out = {};
  for (const key of Object.keys(stats)) {
    const value = stats[key];
    out[key] = typeof value === 'bigint' ? value.toString() : value;
  }
  return out;
}
function deriveStatfs(raw) {
  const n = (v) => Number(v);
  const bsize = n(raw.frsize ?? raw.bsize);
  const blocks = n(raw.blocks);
  const bfree = n(raw.bfree);
  const bavail = n(raw.bavail ?? raw.bfree);
  const totalBytes = bsize * blocks;
  const freeBytes = bsize * bavail;
  return {
    bsize, blocks, bfree, bavail, totalBytes, freeBytes,
    // Same arithmetic as snapshotFromStatfs + normalizeSnapshot in the W845
    // core: total - bavail*bsize is the reported usedBytes.
    usedBytes: Math.max(0, totalBytes - freeBytes),
  };
}
function round6(value) { return Math.round(value * 1e6) / 1e6; }
function pressureFromSnapshot(snapshot, device) {
  const rank = { ok: 0, warn: 1, critical: 2, emergency: 3 };
  let level = 'ok';
  const reasons = [];
  const bump = (lvl, reason) => {
    if (rank[lvl] > rank[level]) level = lvl;
    if (!reasons.includes(reason)) reasons.push(reason);
  };
  const p = device.thresholds;
  const free = snapshot.freeBytes;
  const usedRatio = snapshot.usedBytes / snapshot.totalBytes;
  if (p.emergencyFreeBytes !== null && free <= p.emergencyFreeBytes) bump('emergency', 'emergency-free-bytes');
  if (p.criticalFreeBytes !== null && free <= p.criticalFreeBytes) bump('critical', 'critical-free-bytes');
  if (p.warnFreeBytes !== null && free <= p.warnFreeBytes) bump('warn', 'warn-free-bytes');
  if (p.emergencyUsedRatio !== null && usedRatio >= p.emergencyUsedRatio) bump('emergency', 'emergency-used-ratio');
  if (p.criticalUsedRatio !== null && usedRatio >= p.criticalUsedRatio) bump('critical', 'critical-used-ratio');
  if (p.warnUsedRatio !== null && usedRatio >= p.warnUsedRatio) bump('warn', 'warn-used-ratio');
  if (free < device.minFreeBytes) bump('warn', 'below-min-free-bytes');
  if (snapshot.usedBytes > device.budgetBytes) bump('critical', 'device-budget-exceeded');
  return { level, reasons, budgetExceededBytes: Math.max(0, snapshot.usedBytes - device.budgetBytes) };
}
function nodeStatfsCommand(path) {
  const script = [
    'const fs = require("node:fs");',
    'const s = fs.statfsSync(process.argv[1]);',
    'const out = {}; for (const k of Object.keys(s)) out[k] = typeof s[k] === "bigint" ? s[k].toString() : s[k];',
    'console.log(JSON.stringify(out));',
  ].join(' ');
  const raw = JSON.parse(execFileSync(process.execPath, ['-e', script, path], { encoding: 'utf8' }).trim());
  return { at: new Date().toISOString(), command: `node -e fs.statfsSync(${JSON.stringify(path)})`, raw, derived: deriveStatfs(raw) };
}
function dfCommand(path) {
  const stdout = execFileSync('df', ['-k', path], { encoding: 'utf8' });
  const lines = stdout.trim().split(/\r?\n/).filter((line) => line.trim());
  const dataLine = lines[lines.length - 1] || '';
  const parts = dataLine.trim().split(/\s+/);
  const blocks1024 = Number(parts[1]);
  const usedColumn1024 = Number(parts[2]);
  const avail1024 = Number(parts[3]);
  return {
    at: new Date().toISOString(), command: `df -k ${JSON.stringify(path)}`, stdout, dataLine, parts,
    parsed: {
      blocks1024, usedColumn1024, avail1024,
      filesystem: parts[0] || null, capacity: parts[4] || null,
      totalBytes: Number.isFinite(blocks1024) ? blocks1024 * 1024 : null,
      availableBytes: Number.isFinite(avail1024) ? avail1024 * 1024 : null,
      // macOS df's "Used" column is not the statfs bfree-based value; the
      // total - available expression is what fs.statfsSync reports as used.
      usedDerivedFromAvailableBytes: Number.isFinite(blocks1024) && Number.isFinite(avail1024)
        ? blocks1024 * 1024 - avail1024 * 1024 : null,
      usedColumnBytes: Number.isFinite(usedColumn1024) ? usedColumn1024 * 1024 : null,
    },
  };
}
// Independent child-process statfs sampler: tries (bounded) to reproduce the
// exact free-byte value the route reported. The host volume is shared, so a
// non-match is recorded honestly and never forced.
function nodeStatfsExactMatchCommand(path, targetFreeBytes, timeoutMs = 4000) {
  const script = [
    'const fs = require("node:fs");',
    'const path = process.argv[1], target = Number(process.argv[2]), timeout = Number(process.argv[3]);',
    'const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);',
    'const start = Date.now(); let samples = 0; let last = null;',
    'const snap = () => { const s = fs.statfsSync(path); const out = {}; for (const k of Object.keys(s)) out[k] = typeof s[k] === "bigint" ? s[k].toString() : s[k]; const bsize = Number(s.frsize ?? s.bsize); const total = bsize * Number(s.blocks); const free = bsize * Number(s.bavail ?? s.bfree); return { raw: out, derived: { totalBytes: total, freeBytes: free, usedBytes: Math.max(0, total - free) } }; };',
    'while (Date.now() - start < timeout) { const x = snap(); samples += 1; last = x; if (String(x.derived.freeBytes) === String(target)) { console.log(JSON.stringify({ matched: true, samples, elapsedMs: Date.now() - start, raw: x.raw, derived: x.derived })); process.exit(0); } sleep(2); }',
    'console.log(JSON.stringify({ matched: false, samples, elapsedMs: Date.now() - start, raw: last.raw, derived: last.derived }));',
  ].join(' ');
  const parsed = JSON.parse(execFileSync(process.execPath, ['-e', script, path, String(targetFreeBytes), String(timeoutMs)], { encoding: 'utf8' }).trim());
  return { at: new Date().toISOString(), targetFreeBytes, timeoutMs, ...parsed };
}

// ───────────────────────────────────────────────────────────────────────────
// Real createApp stack: temp file SQLite + temp dataDir + dynamic loopback
// port + loopback test IdP. NO storageAdmission* option is passed: the route
// uses the shipped default policy + real fs.statfsSync(dataDir) + the default
// W853 bounded read-only scanner (no explicit inventory or scan options).
// ───────────────────────────────────────────────────────────────────────────
async function linkOwnerIdentity(runtime) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w850-live-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer: AUTH_ISSUER, subject: OWNER_USER.sub,
    idempotencyKey: `w850-live-link-${OWNER_USER.sub}`,
  });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w850-live-verified-identity' } });
}

function createNonOwnerSession(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(NON_OWNER_USER_ID, owner.tenant_id, 'w850-nonowner@example.invalid', NON_OWNER_NAME, 'engineer', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(runtime.bootstrap.orgId, NON_OWNER_USER_ID, 'engineer');
  runtime.accountMigration.ensureAccountForUser(NON_OWNER_USER_ID);
  const session = runtime.accountMigration.createSessionForUser({ userId: NON_OWNER_USER_ID });
  return { token: session.token, cookie: `shall_web_session=${session.token}` };
}

function emptyLog() {
  return { requests: [], storageResponses: [], pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [] };
}
function attachPageObservers(page, base, log) {
  page.on('request', (request) => {
    const url = new URL(request.url());
    log.requests.push({
      method: request.method(), path: url.pathname, sameOrigin: url.origin === base,
      search: url.search, at: new Date().toISOString(), accept: request.headers().accept || '',
    });
  });
  page.on('response', (res) => {
    const url = new URL(res.url());
    if (url.pathname === ROUTE) log.storageResponses.push({ status: res.status(), path: url.pathname, search: url.search });
    if (res.status() >= 400) log.serverErrors.push(`${res.status()} ${res.url()}`);
  });
  page.on('console', (msg) => { if (msg.type() === 'error') log.consoleErrors.push(msg.text()); });
  page.on('pageerror', (err) => log.pageErrors.push(err.message));
  page.on('requestfailed', (req) => log.requestFailures.push(`${req.url()} ${req.failure()?.errorText || ''}`));
}

async function withLiveStack({ label, negative404 = null }, run) {
  const savedEnv = snapshotShallEnv();
  const tempBase = mkdtempSync(join(tmpdir(), `shall-w850-${label}-`));
  const dataDir = join(tempBase, 'data');
  mkdirSync(dataDir, { recursive: true });
  let idp = null; let runtime = null; let server = null;
  const serverHits = [];
  const bodyTexts = [];
  const statfsCalls = [];
  const previousStatfs = fs.statfsSync;
  let patchedStatfs = false;
  try {
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    process.env.SHALL_OWNER_EMAIL = OWNER_EMAIL_ENV;
    process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;
    process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;

    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [OWNER_USER], issuer: AUTH_ISSUER,
      });
    } finally {
      delete process.env.SHALL_TEST_ONLY_IDP;
    }

    const { createApp } = await import('../src/app.js');
    const { serve } = await import('@hono/node-server');
    const clock = { now: FIXED_NOW };
    const appOptions = {
      dbPath: join(dataDir, 'w850-live.db'), dataDir, autoStartScheduler: false,
      authTestIdp: idp, v7Now: () => clock.now,
    };
    assert.deepEqual(Object.keys(appOptions).filter((key) => key.startsWith('storageAdmission')), [],
      'no storageAdmission* option is passed to createApp');
    runtime = createApp(appOptions);
    const bootstrap = runtime.bootstrap;
    assert.ok(bootstrap.workspaceId, 'bootstrap workspace exists');
    assert.ok(bootstrap.owner?.id, 'bootstrap owner exists');

    // Synthetic project row only (no storage content; no real data).
    runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(PROJECT_ID, bootstrap.workspaceId, PROJECT_NAME, 'greenfield', 'active');

    const dataDirReal = fs.realpathSync(dataDir);
    fs.statfsSync = function observedStatfsSync(pathArg, ...rest) {
      const result = previousStatfs.call(fs, pathArg, ...rest);
      try {
        let realPath = null;
        try { realPath = fs.realpathSync(String(pathArg)); } catch { realPath = null; }
        if (realPath === dataDirReal || String(pathArg) === dataDir) {
          const raw = rawStatfs(result);
          statfsCalls.push({ at: new Date().toISOString(), path: String(pathArg), raw, derived: deriveStatfs(raw) });
        }
      } catch { /* observation only */ }
      return result;
    };
    patchedStatfs = true;

    const baseFetch = runtime.app.fetch.bind(runtime.app);
    const observedFetch = async (request, env, ctx) => {
      const url = new URL(request.url);
      if (url.pathname !== ROUTE) return baseFetch(request, env, ctx);
      const probe = request.headers.get('x-w850-probe') === '1';
      const common = {
        at: new Date().toISOString(), method: request.method, path: url.pathname, query: url.search,
        sameOrigin: url.origin === base,
        hasSessionCookie: /(?:^|;\s*)shall_web_session=/.test(request.headers.get('cookie') || ''),
        accept: request.headers.get('accept') || '',
        probe,
      };
      if (negative404 && negative404.active) {
        const body = JSON.stringify({ error: 'not found (W850 negative control)', code: 'w850/negative-control-404' });
        serverHits.push({
          ...common, status: 404, cacheControl: 'no-store', contentType: 'application/json; charset=utf-8',
          bytes: Buffer.byteLength(body), bodySha256: sha256Hex(body), bodyIndex: null,
          parsed: { error: 'not found (W850 negative control)', code: 'w850/negative-control-404' },
          simulated: 'server-level 404 (W850 negative control only; the main evidence run has no wrapper)',
        });
        return new Response(body, {
          status: 404, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
      const statfsMark = statfsCalls.length;
      const res = await baseFetch(request, env, ctx);
      const text = await res.clone().text();
      let parsed = null;
      try { parsed = JSON.parse(text); } catch { parsed = null; }
      const calls = statfsCalls.slice(statfsMark);
      const bodyIndex = text ? bodyTexts.length : null;
      if (bodyIndex !== null) bodyTexts.push(text);
      serverHits.push({
        ...common, status: res.status, cacheControl: res.headers.get('cache-control'),
        contentType: res.headers.get('content-type'), bytes: Buffer.byteLength(text),
        bodySha256: sha256Hex(text), bodyIndex, parsed,
        statfsCalls: calls.length,
        statfsLast: calls.length ? calls[calls.length - 1] : null,
      });
      return res;
    };
    server = serve({ fetch: observedFetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    await linkOwnerIdentity(runtime);

    return await run({
      runtime, base, port, dataDir, workspaceId: bootstrap.workspaceId,
      serverHits, bodyTexts, statfsCalls, appOptionsKeys: Object.keys(appOptions),
    });
  } finally {
    if (patchedStatfs) {
      try { fs.statfsSync = previousStatfs; } catch { /* best effort */ }
    }
    try { if (server) await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    restoreShallEnv(savedEnv);
  }
}

async function signInOwner(page, base) {
  await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
  await page.locator('[data-auth-action="signin"]').click();
  await page.waitForFunction(() => {
    const u = new URL(location.href);
    return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
  }, null, { timeout: 30000 });
  await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });
}

function settingsUrl(base, workspaceId, projectId) {
  return `${base}/v3?workspaceId=${encodeURIComponent(workspaceId)}&experience=chat&view=settings&projectId=${encodeURIComponent(projectId)}`;
}

async function scrollStorageTop(page, selector = null) {
  await page.evaluate((sel) => {
    const section = document.querySelector('#v3-storage-admission');
    const target = sel ? document.querySelector(sel) : section;
    if (!target) return;
    const scroller = document.querySelector('#v3-view');
    if (scroller && scroller.scrollHeight > scroller.clientHeight) {
      const previous = scroller.style.scrollBehavior;
      scroller.style.scrollBehavior = 'auto';
      scroller.scrollTop = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 8;
      scroller.style.scrollBehavior = previous;
    } else {
      target.scrollIntoView({ block: 'start' });
    }
  }, selector);
  await sleep(250);
}

// ───────────────────────────────────────────────────────────────────────────
// DOM snapshot of the storage admission card (attributes + visible text only;
// no document source, no cookie, no secret). Mirrors the W847 data-sa*
// contract so the snapshot can be compared field-for-field with the route.
// ───────────────────────────────────────────────────────────────────────────
const SNAP_FN = () => {
  const section = document.querySelector('#v3-storage-admission');
  if (!section) return null;
  const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const txt = (el) => norm(el?.textContent ?? '');
  const a = (el, name) => el?.getAttribute(name) ?? null;
  const q = (sel) => section.querySelector(sel);
  const qa = (sel) => [...section.querySelectorAll(sel)];

  const flags = qa('[data-sa-flag]').map((el) => ({ key: a(el, 'data-sa-flag'), value: a(el, 'data-sa-flag-value') }));
  const thresholds = {};
  for (const el of qa('[data-sa-threshold]')) thresholds[a(el, 'data-sa-threshold')] = txt(el);
  const quota = {};
  for (const key of ['categories', 'measured', 'used', 'cap', 'reserved', 'overcap', 'reclaimable']) {
    quota[key] = a(q(`[data-sa-qt-${key}]`), `data-sa-qt-${key}`);
  }
  const categories = qa('[data-sa-cat]').map((el) => {
    const dds = [...el.querySelectorAll('.sa-cat-dl dd')];
    return {
      id: a(el, 'data-sa-cat'), status: a(el, 'data-sa-cat-status'),
      label: txt(el.querySelector('.sa-cat-head strong')),
      used: a(el.querySelector('[data-sa-cat-used]'), 'data-sa-cat-used'),
      usedCell: txt(el.querySelector('[data-sa-cat-used-cell]')),
      statusLabel: txt(el.querySelector('[data-sa-cat-status-label]')),
      block: a(el.querySelector('.sa-cat-dl [data-sa-level]'), 'data-sa-level'),
      cap: txt(dds[1]), reserved: txt(dds[2]), reclaimable: txt(dds[3]),
      statusText: txt(dds[4]), remaining: txt(dds[6]), overCapBy: txt(dds[7]),
      protectedTag: Boolean(el.querySelector('[data-sa-cat-protected]')),
      tags: txt(el.querySelector('.sa-tags')),
    };
  });
  const previewEl = q('[data-sa-preview="1"]');
  let preview = null;
  if (previewEl) {
    const headroom = {};
    for (const el of previewEl.querySelectorAll('[data-sa-headroom-field]')) headroom[a(el, 'data-sa-headroom-field')] = txt(el);
    preview = {
      verdict: a(previewEl, 'data-sa-verdict'),
      label: txt(previewEl.querySelector('[data-sa-verdict-label]')),
      allowed: a(previewEl.querySelector('[data-sa-allowed]'), 'data-sa-allowed'),
      blocked: a(previewEl.querySelector('[data-sa-blocked]'), 'data-sa-blocked'),
      applied: a(previewEl.querySelector('[data-sa-applied]'), 'data-sa-applied'),
      measured: a(previewEl.querySelector('[data-sa-category-usage-measured]'), 'data-sa-category-usage-measured'),
      categoryUsed: a(previewEl.querySelector('[data-sa-preview-category-used]'), 'data-sa-preview-category-used'),
      categoryUsedText: txt(previewEl.querySelector('[data-sa-preview-category-used]')),
      requested: a(previewEl.querySelector('[data-sa-preview-requested]'), 'data-sa-preview-requested'),
      requestText: txt(previewEl.querySelector('[data-sa-preview-request]')),
      reasons: [...previewEl.querySelectorAll('[data-sa-preview-reasons] [data-sa-reason]')].map((x) => a(x, 'data-sa-reason')),
      headroom,
      unmeasuredNote: Boolean(previewEl.querySelector('[data-sa-preview-unmeasured-note]')),
      text: txt(previewEl),
    };
  }
  const errorEl = q('[data-sa-error]');
  const capturedTime = q('[data-sa-snapshot-captured] time');
  const rect = section.getBoundingClientRect();
  const kpiGrid = q('.sa-kpis');

  return {
    present: true,
    inV7Budget: Boolean(section.closest('[data-v7-section="budget"]')),
    inSettingsView: Boolean(document.querySelector('#v3-view #v3-storage-admission')),
    lang: section.getAttribute('lang') || '',
    dir: section.getAttribute('dir') || '',
    htmlLang: document.documentElement.lang || '',
    htmlDir: document.documentElement.dir || '',
    title: txt(q('#v3-storage-admission-title')),
    readOnlyBadge: txt(q('[data-sa-readonly]')),
    dryRunBadge: txt(q('[data-sa-dryrun]')),
    scopeCopy: txt(q('[data-sa-scope-copy]')),
    hasView: Boolean(q('[data-sa="view"]')),
    hasError: Boolean(errorEl),
    error: errorEl ? {
      status: a(errorEl, 'data-sa-error-status'), code: a(errorEl, 'data-sa-error-code'), text: txt(errorEl),
    } : null,
    blocked: q('[data-sa-blocked]') ? a(q('[data-sa-blocked]'), 'data-sa-blocked') : null,
    blockedText: txt(q('[data-sa-blocked]')),
    pressure: {
      level: a(q('[data-sa-pressure-block]'), 'data-sa-pressure'),
      label: txt(q('[data-sa-pressure-label]')),
      code: txt(q('[data-sa-pressure-block] .sa-level-code')),
      reasons: qa('[data-sa-pressure-reasons] [data-sa-reason]').map((x) => a(x, 'data-sa-reason')),
      budgetExceeded: a(q('[data-sa-budget-exceeded-bytes]'), 'data-sa-budget-exceeded-bytes'),
      budgetText: txt(q('[data-sa-budget-exceeded-bytes]')),
    },
    flags,
    safetyCopy: txt(q('[data-sa-safety-copy]')),
    snapshot: {
      total: a(q('[data-sa-snapshot-total]'), 'data-sa-snapshot-total'),
      free: a(q('[data-sa-snapshot-free]'), 'data-sa-snapshot-free'),
      used: a(q('[data-sa-snapshot-used]'), 'data-sa-snapshot-used'),
      totalText: txt(q('[data-sa-snapshot-total]')),
      freeText: txt(q('[data-sa-snapshot-free]')),
      usedText: txt(q('[data-sa-snapshot-used]')),
      usedRatio: a(q('[data-sa-used-ratio]'), 'data-sa-used-ratio'),
      capturedAt: capturedTime?.getAttribute('datetime') ?? null,
      capturedDir: capturedTime?.getAttribute('dir') ?? null,
      capturedText: txt(q('[data-sa-snapshot-captured]')),
      path: txt(q('[data-sa-snapshot-path] code')),
      pathDir: q('[data-sa-snapshot-path] code')?.getAttribute('dir') ?? null,
      source: txt(q('[data-sa-snapshot] code')),
    },
    device: {
      label: txt(q('[data-sa-device-label]')),
      budget: a(q('[data-sa-device-budget]'), 'data-sa-device-budget'),
      minFree: a(q('[data-sa-device-min-free]'), 'data-sa-device-min-free'),
      budgetText: txt(q('[data-sa-device-budget]')),
      minFreeText: txt(q('[data-sa-device-min-free]')),
      block: a(q('[data-sa-device] [data-sa-level]'), 'data-sa-level'),
      thresholds,
    },
    quota,
    inventory: {
      supplied: a(q('[data-sa-inventory-supplied]'), 'data-sa-inventory-supplied'),
      suppliedText: txt(q('[data-sa-inventory-supplied]')),
      measuredText: txt(q('[data-sa-inventory-measured]')),
      capturedText: txt(q('[data-sa-inventory-captured]')),
    },
    categories,
    categoryCount: categories.length,
    unmeasuredCount: categories.filter((c) => c.used === 'unmeasured').length,
    limitations: qa('[data-sa-limitations-list] li').map(txt),
    notes: qa('[data-sa-notes-list] li').map(txt),
    refreshButton: {
      text: txt(q('#sa-refresh')), type: a(q('#sa-refresh'), 'type'),
      disabled: q('#sa-refresh')?.disabled === true, ariaLabel: a(q('#sa-refresh'), 'aria-label'),
    },
    checkButton: {
      text: txt(q('#sa-check')), disabled: q('#sa-check')?.disabled === true,
      ariaDisabled: a(q('#sa-check'), 'aria-disabled'),
    },
    buttons: qa('button').map(txt),
    form: {
      present: Boolean(q('#v3-storage-admission-form')),
      options: qa('#sa-category option').map((o) => ({ value: o.value, text: txt(o), selected: o.selected })),
      selected: q('#sa-category')?.value ?? null,
      bytes: q('#sa-bytes')?.value ?? null,
    },
    preview,
    hasNaN: /\bNaN\b/.test(txt(section)),
    hasUndefined: /\bundefined\b/.test(txt(section)),
    anchorCount: qa('a').length,
    overflow: {
      width: window.innerWidth,
      sectionScroll: section.scrollWidth - section.clientWidth,
      docScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      left: rect.left, right: rect.right,
      checkHeight: q('#sa-check') ? Math.round(q('#sa-check').getBoundingClientRect().height) : 0,
      kpiColumns: kpiGrid ? getComputedStyle(kpiGrid).gridTemplateColumns.split(' ').filter((x) => x && x !== 'none').length : 0,
      selectWidth: q('#sa-category') ? Math.round(q('#sa-category').getBoundingClientRect().width) : 0,
      inputWidth: q('#sa-bytes') ? Math.round(q('#sa-bytes').getBoundingClientRect().width) : 0,
    },
  };
};

// ───────────────────────────────────────────────────────────────────────────
// Expected-text helpers mirroring the W847 rendering contract (EN + AR).
// ───────────────────────────────────────────────────────────────────────────
function groupInt(value) {
  return String(Math.abs(Math.trunc(Number(value)))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
function fmtBytes(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let v = Math.abs(n); let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  const approx = i === 0 ? '' : ` (~${v >= 100 ? v.toFixed(1) : v.toFixed(2)} ${units[i]})`;
  return `${n < 0 ? '-' : ''}${groupInt(n)} B${approx}`;
}
function fmtSignedBytes(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return `${n > 0 ? '+' : ''}${fmtBytes(n)}`;
}
function pct(value) { return `${(Number(value) * 100).toFixed(2)}%`; }
function labelsFor(locale) {
  const ar = locale === 'ar';
  return {
    title: ar ? 'قبول التخزين' : 'Storage admission',
    readOnly: ar ? 'للقراءة فقط' : 'Read-only',
    refresh: ar ? 'تحديث' : 'Refresh',
    refreshAria: ar ? 'تحديث قبول التخزين' : 'Refresh storage admission',
    check: ar ? 'فحص القبول (تجريبي)' : 'Check admission (dry-run)',
    unmeasured: ar ? 'غير مقيسة' : 'unmeasured',
    notSet: ar ? 'غير محدَّد' : 'not set',
    notReported: ar ? 'غير مُبلَّغ' : 'not reported',
    level: ar
      ? { ok: 'سليم', warn: 'تحذير', critical: 'حرج', emergency: 'طوارئ' }
      : { ok: 'OK', warn: 'Warning', critical: 'Critical', emergency: 'Emergency' },
    verdictAllowed: ar ? 'مسموح — تشغيل تجريبي فقط' : 'Allowed — dry-run only',
    verdictBlocked: ar ? 'ممنوع — تشغيل تجريبي فقط' : 'Blocked — dry-run only',
    inventoryNotSupplied: ar
      ? 'غير متوفر — استخدام الفئات غير مقيس والقبول يفشل مُغلَقاً'
      : 'not supplied — category usage is unmeasured and admission fails closed',
  };
}

function assertSnapMatchesView(snap, view, { locale }) {
  const L = labelsFor(locale);
  const ar = locale === 'ar';
  const cmp = {
    locale, categoriesCompared: 0, flagsCompared: 0, thresholdsCompared: 0,
    notesCompared: 0, limitationsCompared: 0, snapshotFieldsCompared: 0,
  };
  assert.ok(snap, 'storage admission section snapshot exists');
  assert.equal(snap.present, true);
  assert.equal(snap.hasView, true, 'storage admission view rendered');
  assert.equal(snap.hasError, false, 'no section error');
  assert.equal(snap.blocked, null, 'not blocked');
  assert.equal(snap.inV7Budget, true, 'card lives inside the existing V7 budget section');
  assert.equal(snap.inSettingsView, true, 'card lives inside the existing Settings view');
  assert.equal(snap.hasNaN, false, 'no NaN in the rendered card');
  assert.equal(snap.hasUndefined, false, 'no "undefined" in the rendered card');
  assert.equal(snap.title, L.title);
  assert.equal(snap.readOnlyBadge, L.readOnly);
  assert.equal(snap.lang, ar ? 'ar' : '');
  assert.equal(snap.dir, ar ? 'rtl' : '');
  if (ar) assert.equal(snap.htmlDir, 'rtl');
  assert.equal(snap.refreshButton.type, 'button');
  assert.equal(snap.refreshButton.disabled, false, 'Refresh is enabled on a loaded view');
  assert.equal(snap.refreshButton.text, L.refresh);
  assert.equal(snap.refreshButton.ariaLabel, L.refreshAria);
  assert.equal(snap.checkButton.text, L.check);
  assert.equal(snap.checkButton.disabled, false, 'Check is enabled for the allowed owner');
  assert.equal(snap.anchorCount, 0, 'no anchor/cleanup link on the card');
  assert.deepEqual(snap.buttons, [L.refresh, L.check], 'only Refresh + Check buttons exist');

  // ---- pressure ----
  assert.equal(snap.pressure.level, view.pressure.level, 'pressure level attribute equals the response');
  assert.equal(snap.pressure.code, view.pressure.level);
  assert.equal(snap.pressure.label, L.level[view.pressure.level], 'pressure has a localized text label');
  assert.deepEqual(snap.pressure.reasons, view.pressure.reasons, 'pressure reasons equal the response');
  assert.equal(snap.pressure.budgetExceeded, String(view.pressure.budgetExceededBytes));
  if (view.pressure.budgetExceededBytes > 0) {
    assert.ok(snap.pressure.budgetText.includes(fmtBytes(view.pressure.budgetExceededBytes)), 'budget exceeded amount rendered');
  } else {
    assert.ok(snap.pressure.budgetText.includes(ar ? 'ضمن ميزانية الجهاز.' : 'Within the device budget.'));
  }

  // ---- safety contract: exact flags + copy ----
  const expectedFlags = [
    { key: 'sideEffects', value: String(view.sideEffects) },
    { key: 'deletionPerformed', value: String(view.deletionPerformed) },
    { key: 'cleanupNotOffered', value: String(view.cleanupNotOffered) },
    { key: 'actionsAvailable', value: String(view.actionsAvailable) },
    { key: 'approvalToken', value: view.approvalToken === null ? 'null' : String(view.approvalToken) },
  ];
  assert.deepEqual(snap.flags, expectedFlags, 'safety flags equal the real response');
  assert.equal(view.sideEffects, false);
  assert.equal(view.deletionPerformed, false);
  assert.equal(view.cleanupNotOffered, true);
  assert.equal(view.actionsAvailable, false);
  assert.equal(view.approvalToken, null);
  for (const f of expectedFlags) {
    assert.ok(snap.flags.some((x) => x.key === f.key && x.value === f.value), `${f.key}:${f.value} rendered`);
    cmp.flagsCompared += 1;
  }
  assert.ok(snap.safetyCopy.includes(ar ? 'التنظيف عملية منفصلة' : 'Cleanup is a separate owner-approved operation'));
  assert.ok(snap.scopeCopy.includes(ar ? 'التنظيف عملية منفصلة' : 'Cleanup is a separate owner-approved operation'));

  // ---- snapshot ----
  const s = view.snapshot;
  assert.equal(snap.snapshot.total, String(s.totalBytes));
  assert.equal(snap.snapshot.free, String(s.freeBytes));
  assert.equal(snap.snapshot.used, String(s.usedBytes));
  assert.equal(snap.snapshot.totalText, fmtBytes(s.totalBytes));
  assert.equal(snap.snapshot.freeText, fmtBytes(s.freeBytes));
  assert.equal(snap.snapshot.usedText, fmtBytes(s.usedBytes));
  assert.equal(snap.snapshot.usedRatio, String(s.usedRatio));
  assert.ok(snap.snapshot.usedRatio !== '', 'used ratio rendered');
  assert.equal(snap.snapshot.capturedAt, s.capturedAt);
  assert.equal(snap.snapshot.capturedDir, 'ltr', 'UTC instant stays dir=ltr');
  assert.ok(snap.snapshot.capturedText.includes(s.capturedAt), 'capturedAt text equal');
  assert.equal(snap.snapshot.path, s.path, 'snapshot path equals the runtime data volume');
  assert.equal(snap.snapshot.pathDir, 'ltr');
  assert.equal(snap.snapshot.source, s.source);
  cmp.snapshotFieldsCompared = 9;

  // ---- device policy ----
  assert.equal(snap.device.label, view.device.label);
  assert.equal(snap.device.budget, String(view.device.budgetBytes));
  assert.equal(snap.device.minFree, String(view.device.minFreeBytes));
  assert.equal(snap.device.budgetText, fmtBytes(view.device.budgetBytes));
  assert.equal(snap.device.minFreeText, fmtBytes(view.device.minFreeBytes));
  assert.equal(snap.device.block, view.device.admissionBlockAtOrAbove);
  for (const key of ['warnFreeBytes', 'criticalFreeBytes', 'emergencyFreeBytes', 'warnUsedRatio', 'criticalUsedRatio', 'emergencyUsedRatio']) {
    const value = view.device.thresholds[key];
    const expected = value === null || value === undefined
      ? L.notSet
      : key.endsWith('Ratio') ? pct(value) : fmtBytes(value);
    assert.equal(snap.device.thresholds[key], expected, `threshold ${key} rendered`);
    cmp.thresholdsCompared += 1;
  }

  // ---- quota totals / inventory ----
  const qt = view.quotaTotals;
  assert.equal(snap.quota.categories, String(qt.categories));
  assert.equal(snap.quota.measured, String(qt.measuredCategories));
  assert.equal(snap.quota.used, String(qt.usedBytes));
  assert.equal(snap.quota.cap, String(qt.capBytes));
  assert.equal(snap.quota.reserved, String(qt.reservedBytes));
  assert.equal(snap.quota.overcap, String(qt.overCapBytes));
  assert.equal(snap.quota.reclaimable, String(qt.reclaimableBytes));
  assert.equal(snap.inventory.supplied, String(view.inventory.supplied));
  assert.ok(snap.inventory.suppliedText.includes(view.inventory.supplied
    ? (ar ? 'متوفر' : 'supplied') : L.inventoryNotSupplied));
  assert.equal(snap.inventory.measuredText, `${view.inventory.measuredCategories} / ${view.inventory.categoryCount}`);
  assert.ok(snap.inventory.capturedText.includes(view.inventory.capturedAt || L.notReported));

  // ---- all categories: exact id/status/used value; unmeasured is not zero ----
  assert.equal(snap.categories.length, view.categories.length, 'all returned categories rendered');
  view.categories.forEach((c, i) => {
    const d = snap.categories[i];
    assert.equal(d.id, c.id, `category[${i}] id`);
    assert.equal(d.status, c.status, `category[${i}] status`);
    assert.equal(d.label, c.label, `category[${i}] label`);
    assert.equal(d.block, c.admissionBlockAtOrAbove, `category[${i}] block level`);
    assert.equal(d.protectedTag, c.protected === true, `category[${i}] protected tag`);
    const expectedUsed = c.usedBytes === null ? 'unmeasured' : String(c.usedBytes);
    assert.equal(d.used, expectedUsed, `category[${i}] usedBytes attr equals the response (null -> unmeasured)`);
    assert.equal(d.usedCell, c.usedBytes === null ? L.unmeasured : fmtBytes(c.usedBytes), `category[${i}] used text`);
    if (c.usedBytes === null) {
      assert.equal(c.measured, false, `category[${i}] null usedBytes is not measured`);
      assert.equal(d.status, 'unmeasured');
    }
    assert.equal(d.cap, fmtBytes(c.capBytes), `category[${i}] cap`);
    assert.equal(d.reserved, fmtBytes(c.reservedBytes), `category[${i}] reserved`);
    assert.equal(d.reclaimable, fmtBytes(c.reclaimableBytes), `category[${i}] reclaimable`);
    assert.equal(d.remaining, c.remainingToCapBytes === null || c.remainingToCapBytes === undefined ? L.notReported : fmtBytes(c.remainingToCapBytes));
    assert.equal(d.overCapBy, c.overCapBytes === null || c.overCapBytes === undefined ? L.notReported : fmtBytes(c.overCapBytes));
    cmp.categoriesCompared += 1;
  });

  // ---- notes / limitations (W845 contract text remains English, dir=auto) ----
  assert.deepEqual(snap.notes, view.notes, 'notes rendered equal the response');
  assert.deepEqual(snap.limitations, view.limitations, 'limitations rendered equal the response');
  cmp.notesCompared = snap.notes.length;
  cmp.limitationsCompared = snap.limitations.length;

  // ---- dry-run form is populated from the returned policy categories ----
  assert.equal(snap.form.present, true);
  assert.deepEqual(snap.form.options.map((o) => o.value), view.categories.map((c) => c.id), 'select options equal returned categories in order');
  assert.equal(snap.form.options[0].selected, true, 'first category is the default draft');

  return cmp;
}

// W853 default-scan contract (no storageAdmission* option is passed to
// createApp). The real host determines which policy roots complete within the
// scanner bounds; every other assertion here is a strict invariant over that
// live response: protected/rootless categories stay unmeasured, truncated
// categories can never be measured, measured usage drives the quota arithmetic,
// and the scan itself stays within its declared bounds.
function assertDefaultScannerInventory(view, policyDevice, { expectedCacheHit }) {
  assert.equal(view.inventory.source, 'scanner', 'default no-inventory route uses the W853 scanner');
  assert.equal(view.inventory.supplied, true);
  assert.equal(view.inventory.capturedAt, FIXED_NOW_ISO, 'scanner generatedAt is the fixed server now');
  assert.equal(view.inventory.categoryCount, 11);
  const meta = view.inventory.scanner;
  assert.ok(meta && typeof meta === 'object', 'scanner metadata is present');
  assert.equal(meta.name, STORAGE_INVENTORY_SCANNER_NAME);
  assert.equal(meta.version, STORAGE_INVENTORY_SCANNER_VERSION);
  assert.equal(meta.readOnly, true);
  assert.equal(meta.followsSymlinks, false);
  assert.equal(meta.readsFileContent, false);
  assert.equal(meta.startedAt, FIXED_NOW_ISO);
  assert.deepEqual(meta.limits, { ...STORAGE_INVENTORY_LIMITS });
  assert.equal(Array.isArray(meta.truncatedCategories), true);
  assert.equal(meta.truncated, meta.truncatedCategories.length > 0);
  assert.equal(new Set(meta.truncatedCategories).size, meta.truncatedCategories.length, 'truncated category ids are unique');
  assert.equal(meta.cache.hit, expectedCacheHit, 'explicit fixed v7Now controls the 15s in-memory cache hit');
  assert.equal(meta.cache.ttlMs, STORAGE_INVENTORY_CACHE_TTL_MS);
  assert.equal(meta.cache.ageMs, 0);
  assert.ok(Number.isFinite(meta.durationMs) && meta.durationMs >= 0);
  assert.ok(meta.durationMs <= STORAGE_INVENTORY_LIMITS.maxDurationMs + 1000,
    `scanner duration ${meta.durationMs}ms stays within the 200ms cooperative budget plus one-syscall tolerance`);
  assert.ok(Number.isSafeInteger(meta.entries) && meta.entries >= 0 && meta.entries <= STORAGE_INVENTORY_LIMITS.maxEntriesTotal,
    `entries ${meta.entries} <= ${STORAGE_INVENTORY_LIMITS.maxEntriesTotal}`);
  assert.ok(Number.isSafeInteger(meta.files) && meta.files >= 0 && meta.files <= meta.entries);
  assert.ok(Number.isSafeInteger(meta.directories) && meta.directories >= 0 && meta.directories <= meta.entries);
  assert.ok(Number.isSafeInteger(meta.symlinksSkipped) && meta.symlinksSkipped >= 0 && meta.symlinksSkipped <= meta.entries);
  assert.ok(Number.isSafeInteger(meta.errors) && meta.errors >= 0);
  assert.ok(meta.categoriesProcessed >= 0 && meta.categoriesProcessed <= STORAGE_INVENTORY_LIMITS.maxCategories);

  const categoryIds = view.categories.map((c) => c.id);
  assert.deepEqual(categoryIds, Object.keys(policyDevice.categories), 'category ids/order equal the shipped default policy');
  assert.equal(view.quotaTotals.categories, categoryIds.length);
  const measuredIds = view.categories.filter((c) => c.measured === true).map((c) => c.id);
  assert.equal(view.inventory.measuredCategories, measuredIds.length, 'inventory measured count equals measured category rows');
  assert.equal(view.quotaTotals.measuredCategories, measuredIds.length, 'quota measured count equals measured category rows');
  assert.equal(meta.categoriesMeasured, measuredIds.length, 'scanner metadata measured count equals measured category rows');

  const truncatedIds = [...meta.truncatedCategories];
  for (const id of truncatedIds) {
    assert.ok(categoryIds.includes(id), `truncated category ${id} exists`);
    const policyCategory = policyDevice.categories[id];
    assert.equal(policyCategory.protected === true || !Array.isArray(policyCategory.roots) || policyCategory.roots.length === 0, false,
      `only a scannable category can be truncated: ${id}`);
    const category = view.categories.find((c) => c.id === id);
    assert.equal(category.measured, false, `truncated category ${id} is never reported measured`);
    assert.equal(category.usedBytes, null, `truncated category ${id} has null usedBytes (no undercount)`);
    assert.equal(category.status, 'unmeasured');
    assert.equal(category.overCap, false);
  }
  for (const id of measuredIds) {
    assert.equal(truncatedIds.includes(id), false, `measured category ${id} is not in truncatedCategories`);
  }

  // Protected categories and categories with roots [] are never measured.
  for (const [id, policyCategory] of Object.entries(policyDevice.categories)) {
    if (policyCategory.protected === true || !Array.isArray(policyCategory.roots) || policyCategory.roots.length === 0) {
      const category = view.categories.find((c) => c.id === id);
      assert.equal(category.measured, false, `${id} is protected/rootless and stays unmeasured`);
      assert.equal(category.usedBytes, null, `${id} has null usedBytes, never a fake zero`);
      assert.equal(category.status, 'unmeasured');
      assert.equal(category.overCap, false);
      assert.equal(category.reclaimableBytes, 0);
    }
  }

  // Independently re-check every quota row and the quota totals from the
  // measured values the route returned.
  let measuredUsedBytes = 0;
  const overCapIds = [];
  for (const category of view.categories) {
    const measured = category.usedBytes !== null;
    assert.equal(category.measured, measured, `${category.id} measured flag matches numeric/null usedBytes`);
    if (measured) {
      assert.ok(Number.isFinite(category.usedBytes) && category.usedBytes >= 0);
      measuredUsedBytes += category.usedBytes;
      assert.equal(category.overCapBytes, Math.max(0, category.usedBytes - category.capBytes));
      assert.equal(category.remainingToCapBytes, Math.max(0, category.capBytes - category.usedBytes));
      assert.equal(category.unreservedBytes, Math.max(0, category.usedBytes - category.reservedBytes));
      assert.equal(category.reclaimableBytes, category.evictable ? category.unreservedBytes : 0);
      assert.equal(category.overCap, category.overCapBytes > 0);
      assert.equal(category.status, category.overCap ? 'over-cap' : 'within-cap');
      if (category.overCap) overCapIds.push(category.id);
    } else {
      assert.equal(category.status, 'unmeasured');
      assert.equal(category.overCap, false);
      assert.equal(category.overCapBytes, null);
      assert.equal(category.remainingToCapBytes, null);
      assert.equal(category.unreservedBytes, null);
      assert.equal(category.reclaimableBytes, 0);
    }
  }
  assert.equal(view.quotaTotals.usedBytes, measuredUsedBytes, 'quota total used bytes equals sum of measured rows');
  assert.deepEqual(view.quotaTotals.overCapCategories, overCapIds);
  const sum = (key) => view.categories.reduce((total, category) => total + (category[key] ?? 0), 0);
  assert.equal(view.quotaTotals.capBytes, sum('capBytes'));
  assert.equal(view.quotaTotals.reservedBytes, sum('reservedBytes'));
  assert.equal(view.quotaTotals.overCapBytes, sum('overCapBytes'));
  assert.equal(view.quotaTotals.reclaimableBytes, sum('reclaimableBytes'));

  return { measuredIds, truncatedIds, meta };
}

function assertPreviewMatchesAdmission(preview, admission, view, { locale }) {
  const L = labelsFor(locale);
  const ar = locale === 'ar';
  assert.ok(preview, 'dry-run preview rendered');
  assert.equal(preview.verdict, admission.allowed ? 'allowed' : 'blocked', 'verdict equals the backend admission decision');
  assert.equal(preview.label, admission.allowed ? L.verdictAllowed : L.verdictBlocked);
  assert.equal(preview.allowed, String(admission.allowed));
  assert.equal(preview.blocked, String(admission.blocked));
  assert.equal(preview.applied, String(admission.applied));
  assert.equal(admission.applied, false);
  assert.equal(preview.measured, String(admission.categoryUsageMeasured));
  assert.equal(preview.categoryUsed, admission.categoryUsedBytes === null ? '' : String(admission.categoryUsedBytes));
  assert.equal(preview.categoryUsedText, admission.categoryUsedBytes === null ? L.unmeasured : fmtBytes(admission.categoryUsedBytes));
  assert.equal(preview.requested, String(admission.requestedBytes));
  assert.deepEqual(preview.reasons, admission.reasons, 'preview reasons equal the response reasons');
  assert.equal(preview.unmeasuredNote, admission.categoryUsageMeasured !== true);
  const h = admission.headroom;
  assert.equal(preview.headroom.freeBytesAfterRequest, fmtBytes(h.freeBytesAfterRequest));
  assert.equal(preview.headroom.minFreeFloorBytes, fmtBytes(h.minFreeFloorBytes));
  assert.equal(preview.headroom.freeBytesAboveMinFreeFloor, fmtSignedBytes(h.freeBytesAboveMinFreeFloor));
  assert.equal(preview.headroom.categoryCapHeadroomBytes, h.categoryCapHeadroomBytes === null ? L.notReported : fmtSignedBytes(h.categoryCapHeadroomBytes));
  assert.equal(preview.headroom.deviceBudgetHeadroomBytes, fmtSignedBytes(h.deviceBudgetHeadroomBytes));
  assert.ok(preview.text.includes(admission.allowed ? L.verdictAllowed : L.verdictBlocked));
  assert.ok(preview.text.includes(ar ? 'الهامش السالب يعني تجاوز المطلوب.' : 'Negative headroom means the requirement is exceeded.'));
  const cat = view.categories.find((c) => c.id === admission.category);
  assert.ok(preview.requestText.includes(admission.category));
  if (cat) assert.ok(preview.requestText.includes(cat.label));
}

function assertFreshAdmissionHit(hit, { probe = false, query = null } = {}) {
  assert.equal(hit.method, 'GET');
  assert.equal(hit.path, ROUTE);
  assert.equal(hit.sameOrigin, true);
  assert.equal(hit.hasSessionCookie, true, 'storage request carried the owner session cookie');
  assert.ok(String(hit.accept).includes('application/json'), 'accept: application/json');
  assert.equal(hit.status, 200, 'real default route answered 200');
  assert.equal(hit.cacheControl, 'no-store');
  assert.ok(String(hit.contentType).includes('application/json'));
  assert.equal(hit.probe, probe);
  if (query !== null) assert.equal(hit.query, query);
}

function readScreenshotDigest(evidence, name, screenshotDir) {
  if (!screenshotDir) return;
  evidence.screenshotDigests[name] = sha256Hex(readFileSync(join(screenshotDir, name)));
}

function classifyMainErrors(log, evidence) {
  const storageErrors = log.serverErrors.filter((line) => line.includes(ROUTE));
  const baselineUpdates503 = log.serverErrors.filter((line) => /^503 .*\/api\/v1\/updates\/status$/.test(line));
  const unexpectedServerErrors = log.serverErrors.filter((line) => !line.includes(ROUTE) && !/^503 .*\/api\/v1\/updates\/status$/.test(line));
  const consoleBaseline = log.consoleErrors.filter((text) => /503 \(Service Unavailable\)/.test(text));
  const consoleUnexpected = log.consoleErrors.filter((text) => !/503 \(Service Unavailable\)/.test(text));
  evidence.errorClassification = {
    storageErrors, baselineUpdates503, unexpectedServerErrors, consoleBaseline, consoleUnexpected,
    pageErrors: log.pageErrors, requestFailures: log.requestFailures,
  };
  assert.equal(log.pageErrors.length, 0, 'no page errors');
  assert.equal(storageErrors.length, 0, 'no HTTP >= 400 response on the storage admission route');
  assert.equal(unexpectedServerErrors.length, 0, `unexpected server errors: ${unexpectedServerErrors.join('; ')}`);
  assert.equal(consoleUnexpected.length, 0, `unexpected console errors: ${consoleUnexpected.join('; ')}`);
}

// ───────────────────────────────────────────────────────────────────────────
// 1. MAIN EVIDENCE — real default W845 route with shipped policy + real
//    fs.statfsSync on the temp runtime dataDir; signed-in owner; real Chromium.
// ───────────────────────────────────────────────────────────────────────────
test('W850 live real default route: real statfs snapshot/pressure, deep-equal owner probe, UI vs view, dry-run, Refresh click+Enter, >16s idle, AR/RTL, mobile 390, owner gates', { skip: SKIP, timeout: 300000 }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const policyText = readFileSync(STORAGE_ADMISSION_DEFAULT_POLICY_PATH, 'utf8');
  const policySha256 = sha256Hex(policyText);
  const policy = JSON.parse(policyText);
  const policyDevice = policy.devices[policy.defaultDevice];
  const evidence = {
    kind: 'w850-storage-admission-ui-live-real-smoke',
    startedAt, finishedAt: null, ok: false,
    branch: process.env.SHALL_W850_BRANCH || gitLine(['branch', '--show-current']),
    head: process.env.SHALL_W850_HEAD || gitLine(['rev-parse', 'HEAD']),
    mode: 'local-only; fresh temp file SQLite + fresh temp dataDir + dynamic loopback port; REAL default W845 route in createApp runtime with the shipped default policy + REAL fs.statfsSync(dataDir) + default W853 bounded read-only policy-root inventory scanner; no storageAdmission* options; loopback test IdP signed-in owner; real Chromium; no Playwright route for storage admission; no production data/credentials/external network',
    route: ROUTE, schema: SCHEMA,
    routeServedBy: 'real createApp runtime route (app.js registerStorageAdmissionRoute -> storageAdmissionApi.js)',
    playwrightRouteHandlersInstalledForStorageAdmission: 0,
    runtime: {
      db: 'temp file SQLite (w850-live.db)', dataDir: 'fresh temp dir', port: null,
      schedulerStarted: false, auth: 'configured: loopback test IdP, signed-in instance owner',
      storageAdmissionOptionsPassed: [],
      policyPath: POLICY_REL, policySha256,
      clock: `fixed server v7Now ${FIXED_NOW_ISO} for deterministic generatedAt/capturedAt/scanner generatedAt and 15s in-memory scanner cache hits; statfs stays real`,
    },
    seed: { projectId: PROJECT_ID, projectName: PROJECT_NAME, workspaceId: null, synthetic: true },
    requests: { pageStorage: [], serverHits: [], counts: {} },
    responseDigests: [],
    contract: null,
    statfs: null,
    checks: {},
    uiViewEquality: {},
    authGate: null,
    pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [],
    errorClassification: null,
    screenshots: [], screenshotDigests: {},
    limits: [
      'Headless Chromium desktop 1440×900 and mobile 390×844 viewport emulation only; no physical device or screen-reader pass is claimed.',
      'Temp file SQLite + fresh temp dataDir + loopback test IdP + dynamic loopback port. The single project row is synthetic DB data only; no cleanup/apply/deletion endpoint is called. The default W853 bounded scanner performs read-only lstat/readdir on the shipped policy roots (no file content reads, no symlink following, protected/rootless categories never visited); it never writes to those roots.',
      'The snapshot is the REAL read-only fs.statfsSync of the temp runtime dataDir on the host APFS data volume (mounted under the OS temp dir). FS free blocks move continuously because the host volume is shared; the evidence records the exact raw statfs call the route used plus independent command samples and their delta.',
      'The server clock is fixed to 2026-12-26T12:00:00.000Z via createApp v7Now for deterministic generatedAt/capturedAt/scanner generatedAt; statfs values are not frozen or injected. The fixed clock keeps the 15s in-memory scanner cache hit after the first scan.',
      'Default W853 scanner bounds: 20,000 total entries / 8,000 per category / 16 roots per category / 32 categories / depth 6 / 200ms fair cooperative time budget. Categories that complete are measured; categories that are protected, rootless, missing, truncated or error stay unmeasured. Actual measured/truncated sets depend on this host real policy-root content and are asserted from the live response invariants, not hard-coded.',
      'No full L4, no production data, no credentials/API keys, no provider call, no external network, no pin/R01 edit.',
      'The negative control is a separate runtime (negative-control-404.json): an observed server wrapper answers 404 for the admission path only, then is disabled so Refresh recovers against the real default route. The main evidence run has no such wrapper.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };
  const shot = async (page, name, selector = null) => {
    if (!screenshotDir) return;
    mkdirSync(screenshotDir, { recursive: true });
    await scrollStorageTop(page, selector);
    await page.screenshot({ path: join(screenshotDir, name), fullPage: false });
    evidence.screenshots.push(name);
    readScreenshotDigest(evidence, name, screenshotDir);
  };

  let browser = null;
  try {
    await withLiveStack({ label: 'main' }, async ({ runtime, base, port, dataDir, workspaceId, serverHits, bodyTexts, appOptionsKeys }) => {
      evidence.runtime.port = port;
      evidence.seed.workspaceId = workspaceId;
      evidence.runtime.storageAdmissionOptionsPassed = [];
      evidence.runtime.appOptionsKeys = appOptionsKeys;
      assert.deepEqual(appOptionsKeys.filter((key) => key.startsWith('storageAdmission')), [],
        'the live runtime passed no storageAdmission* option to createApp');
      const uiHits = () => serverHits.filter((h) => !h.probe);
      const probeHits = () => serverHits.filter((h) => h.probe);

      // The shipped file is the only default policy path; verify its identity.
      assert.equal(resolve(STORAGE_ADMISSION_DEFAULT_POLICY_PATH), resolve(REPO_ROOT, POLICY_REL));
      assert.equal(policy.defaultDevice, 'device-a-m5-local');
      assert.equal(Object.keys(policyDevice.categories).length, 11);
      evidence.runtime.policyFile = {
        path: STORAGE_ADMISSION_DEFAULT_POLICY_PATH, sha256: policySha256,
        bytes: Buffer.byteLength(policyText), defaultDevice: policy.defaultDevice,
        categoryIds: Object.keys(policyDevice.categories),
      };

      // Pre-browser independent statfs command samples on the same dataDir.
      const nodeCmdBefore = nodeStatfsCommand(dataDir);
      const dfBefore = dfCommand(dataDir);

      browser = await chromium.launch({ headless: true });
      evidence.browser = browser.version();
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const log = emptyLog();
      attachPageObservers(page, base, log);

      await signInOwner(page, base);
      const cookies = await context.cookies(base);
      const ownerSession = cookies.find((c) => c.name === 'shall_web_session');
      assert.ok(ownerSession, 'owner session cookie present after browser sign-in');
      const ownerCookie = `shall_web_session=${ownerSession.value}`;
      const observationStart = log.requests.length;
      assert.equal(uiHits().length, 0, 'no storage admission request before Settings view opened');

      // ---------- 1. Settings open: exactly one real status GET ----------
      await page.goto(settingsUrl(base, workspaceId, PROJECT_ID), { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#v3-storage-admission', { state: 'attached', timeout: 30000 });
      await page.waitForSelector('#v3-storage-admission [data-sa="view"]', { state: 'attached', timeout: 30000 });
      await waitFor(() => uiHits().length >= 1, 'first real storage admission GET');
      await page.waitForFunction(() => document.querySelector('#sa-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      await sleep(1200);
      assert.equal(uiHits().length, 1, 'exactly one storage admission GET on Settings open');

      const firstHit = uiHits()[0];
      assertFreshAdmissionHit(firstHit, { probe: false, query: '' });
      const pageStorageRequests = () => log.requests.filter((r) => r.path === ROUTE);
      assert.equal(pageStorageRequests().length, 1, 'exactly one page request to the storage admission path on open');
      assert.equal(uiHits().length, pageStorageRequests().length, 'page storage GETs == server UI hits (real route, no Playwright route)');
      const view = JSON.parse(bodyTexts[firstHit.bodyIndex]);
      evidence.responseDigests.push({
        phase: 'settings-open', sha256: firstHit.bodySha256, bytes: firstHit.bytes, status: firstHit.status,
      });

      // ---------- contract / real statfs / default policy ----------
      assert.equal(view.schema, SCHEMA);
      assert.equal(view.version, 1);
      assert.deepEqual(view.route, { method: 'GET', path: ROUTE });
      assert.equal(view.generatedAt, FIXED_NOW_ISO);
      assert.equal(view.readOnly, true);
      assert.equal(view.dryRun, true);
      assert.equal(view.sideEffects, false);
      assert.equal(view.deletionPerformed, false);
      assert.equal(view.cleanupNotOffered, true);
      assert.equal(view.actionsAvailable, false);
      assert.equal(view.approvalToken, null);
      assert.equal(view.releaseClaim, false);
      assert.equal(view.admission, null, 'status GET has no admission verdict');
      assert.equal(view.snapshot.capturedAt, FIXED_NOW_ISO);
      assert.equal(view.snapshot.source, 'fs.statfs');
      assert.equal(view.snapshot.path, dataDir, 'snapshot path is the temp runtime dataDir');
      assert.equal(view.device.id, policy.defaultDevice);
      assert.equal(view.device.label, policyDevice.label);
      assert.equal(view.device.role, policyDevice.role);
      assert.equal(view.device.budgetBytes, policyDevice.budgetBytes);
      assert.equal(view.device.minFreeBytes, policyDevice.minFreeBytes);
      assert.equal(view.device.admissionBlockAtOrAbove, policyDevice.admissionBlockAtOrAbove);
      assert.equal(view.device.thresholds.warnFreeBytes, policyDevice.pressure.warnFreeBytes);
      assert.equal(view.device.thresholds.criticalFreeBytes, policyDevice.pressure.criticalFreeBytes);
      assert.equal(view.device.thresholds.emergencyFreeBytes, policyDevice.pressure.emergencyFreeBytes);
      assert.equal(view.device.thresholds.warnUsedRatio, null);
      assert.equal(view.device.thresholds.criticalUsedRatio, null);
      assert.equal(view.device.thresholds.emergencyUsedRatio, null);

      assert.equal(view.categories.length, 11, 'all 11 default policy categories returned');
      const firstDefaultScan = assertDefaultScannerInventory(view, policyDevice, { expectedCacheHit: false });
      assert.deepEqual(view.notes, [...STORAGE_ADMISSION_NOTES]);
      assert.deepEqual(view.limitations, [...STORAGE_ADMISSION_LIMITATIONS]);
      evidence.contract = {
        schema: view.schema, version: view.version, route: view.route,
        generatedAt: view.generatedAt, capturedAt: view.snapshot.capturedAt,
        readOnly: view.readOnly, dryRun: view.dryRun, sideEffects: view.sideEffects,
        deletionPerformed: view.deletionPerformed, cleanupNotOffered: view.cleanupNotOffered,
        actionsAvailable: view.actionsAvailable, approvalToken: view.approvalToken, releaseClaim: view.releaseClaim,
        snapshot: view.snapshot, pressure: view.pressure,
        device: {
          id: view.device.id, label: view.device.label, role: view.device.role,
          budgetBytes: view.device.budgetBytes, minFreeBytes: view.device.minFreeBytes,
          admissionBlockAtOrAbove: view.device.admissionBlockAtOrAbove, thresholds: view.device.thresholds,
        },
        categories: view.categories.length, categoryIds: view.categories.map((c) => c.id),
        unmeasuredCategories: view.categories.filter((c) => c.usedBytes === null).length,
        quotaTotals: view.quotaTotals, inventory: view.inventory,
        notesCount: view.notes.length, limitationsCount: view.limitations.length,
        admission: view.admission,
      };
      evidence.contract.defaultScan = {
        source: view.inventory.source,
        measuredIds: firstDefaultScan.measuredIds,
        truncatedIds: firstDefaultScan.truncatedIds,
        durationMs: firstDefaultScan.meta.durationMs,
        entries: firstDefaultScan.meta.entries,
        files: firstDefaultScan.meta.files,
        directories: firstDefaultScan.meta.directories,
        symlinksSkipped: firstDefaultScan.meta.symlinksSkipped,
        errors: firstDefaultScan.meta.errors,
        cache: firstDefaultScan.meta.cache,
      };

      // Exact snapshot equality to the raw statfs reading the route itself
      // made (captured by the non-invasive fs.statfsSync observation wrapper).
      assert.equal(firstHit.statfsCalls, 1, 'the status GET caused exactly one fs.statfsSync(dataDir) call');
      assert.ok(firstHit.statfsLast, 'the route statfs raw reading was captured');
      const routeRaw = firstHit.statfsLast.raw;
      const routeDerived = deriveStatfs(routeRaw);
      assert.equal(view.snapshot.totalBytes, routeDerived.totalBytes, 'totalBytes equals bsize * blocks');
      assert.equal(view.snapshot.freeBytes, routeDerived.freeBytes, 'freeBytes equals bsize * bavail');
      assert.equal(view.snapshot.usedBytes, routeDerived.usedBytes, 'usedBytes equals totalBytes - freeBytes');
      assert.equal(view.snapshot.usedRatio, round6(view.snapshot.usedBytes / view.snapshot.totalBytes));
      assert.equal(view.snapshot.freeRatio, round6(view.snapshot.freeBytes / view.snapshot.totalBytes));
      const pressureExpected = pressureFromSnapshot(view.snapshot, view.device);
      assert.equal(view.pressure.level, pressureExpected.level, 'pressure level independently recomputed from statfs + policy');
      assert.deepEqual(view.pressure.reasons, pressureExpected.reasons, 'pressure reasons independently recomputed');
      assert.equal(view.pressure.budgetExceededBytes, pressureExpected.budgetExceededBytes);

      // Independent commands run after the page GET on the same dataDir.
      const nodeCmdAfter = nodeStatfsCommand(dataDir);
      const dfAfter = dfCommand(dataDir);
      const exactMatchAfter = nodeStatfsExactMatchCommand(dataDir, view.snapshot.freeBytes, 4000);
      const nodeFreeDelta = nodeCmdAfter.derived.freeBytes - view.snapshot.freeBytes;
      const dfFreeDelta = dfAfter.parsed.availableBytes - view.snapshot.freeBytes;
      assert.equal(nodeCmdAfter.derived.totalBytes, view.snapshot.totalBytes, 'child-process statfs total matches the route snapshot total');
      assert.equal(dfAfter.parsed.totalBytes, view.snapshot.totalBytes, 'df -k total matches the route snapshot total');
      assert.ok(Math.abs(nodeFreeDelta) <= Math.floor(view.snapshot.totalBytes * 0.01),
        `child-process statfs free moved within 1% of total: delta ${nodeFreeDelta}`);
      assert.ok(Math.abs(dfFreeDelta) <= Math.floor(view.snapshot.totalBytes * 0.01),
        `df -k available moved within 1% of total: delta ${dfFreeDelta}`);
      assert.equal(pressureFromSnapshot(routeDerived, view.device).level, view.pressure.level);
      assert.equal(pressureFromSnapshot(deriveStatfs(nodeCmdAfter.raw), view.device).level, view.pressure.level,
        'independent child-process statfs command reproduces the same pressure band');
      evidence.statfs = {
        volumePath: dataDir,
        source: 'real fs.statfsSync(dataDir) inside the default W845 readStorageAdmissionSnapshot; snapshot/inventory options not used',
        routeSnapshot: { ...view.snapshot },
        routeStatfsRaw: routeRaw,
        routeStatfsDerived: routeDerived,
        routeStatfsCallAt: firstHit.statfsLast.at,
        exactAgainstRouteStatfsCall: true,
        nodeStatfsCommandBefore: nodeCmdBefore,
        nodeStatfsCommandAfter: nodeCmdAfter,
        nodeStatfsExactMatchAfter: exactMatchAfter,
        dfBefore, dfAfter,
        deltasAfter: {
          nodeTotalDeltaBytes: nodeCmdAfter.derived.totalBytes - view.snapshot.totalBytes,
          nodeFreeDeltaBytes: nodeFreeDelta,
          nodeUsedDeltaBytes: nodeCmdAfter.derived.usedBytes - view.snapshot.usedBytes,
          dfTotalDeltaBytes: dfAfter.parsed.totalBytes - view.snapshot.totalBytes,
          dfAvailableDeltaBytes: dfFreeDelta,
          dfUsedDerivedDeltaBytes: dfAfter.parsed.usedDerivedFromAvailableBytes - view.snapshot.usedBytes,
          dfUsedColumnDeltaBytes: dfAfter.parsed.usedColumnBytes - view.snapshot.usedBytes,
          dfUsedColumnDeltaNote: 'macOS df Used column differs from fs.statfsSync bfree-based used; total-available is the statfs-consistent used value recorded above',
        },
        pressureRecomputed: {
          expected: pressureExpected,
          actual: view.pressure,
          matches: isDeepStrictEqual(pressureExpected, view.pressure),
        },
        pressureFromCommandSample: {
          expected: pressureFromSnapshot(deriveStatfs(nodeCmdAfter.raw), view.device),
          matchesResponseLevel: pressureFromSnapshot(deriveStatfs(nodeCmdAfter.raw), view.device).level === view.pressure.level,
          note: 'command sample runs shortly after the route snapshot; pressure level is a coarse band and agrees even when free bytes moved slightly',
        },
      };
      assert.equal(isDeepStrictEqual(pressureExpected, view.pressure), true, 'pressure matches independent statfs+policy recomputation');

      // The direct owner probe deep-equal check is taken alongside the explicit
      // Refresh click below. fs.statfsSync is a live host reading and other
      // work changes free blocks every few tens of ms, so a sequential probe
      // after the page response lands on a different snapshot; a read-only
      // owner probe loop runs concurrently with the page's own GET so the two
      // can observe the same statfs state (same fixed-clock JSON view).

      // ---------- UI vs REAL view equality (EN) ----------
      const snapEn = await page.evaluate(SNAP_FN);
      const cmpEn = assertSnapMatchesView(snapEn, view, { locale: 'en' });
      assert.equal(snapEn.categories.length, 11);
      const expectedUnmeasuredEn = view.categories.filter((c) => c.usedBytes === null).length;
      assert.equal(expectedUnmeasuredEn, 11 - view.inventory.measuredCategories,
        'unmeasured category rows equal 11 minus the scanner measured count');
      assert.equal(snapEn.unmeasuredCount, expectedUnmeasuredEn,
        'DOM unmeasured rows equal the route categories with null usedBytes');
      assert.equal(
        snapEn.categories.filter((c) => c.used === '0').length,
        view.categories.filter((c) => c.measured && c.usedBytes === 0).length,
        'zero text appears only for a measured zero category, never for an unmeasured one',
      );
      assert.equal(snapEn.form.options.length, 11);
      assert.equal(snapEn.form.selected, view.categories[0].id);
      assert.equal(snapEn.form.bytes, '');
      assert.equal(cmpEn.categoriesCompared, 11);
      assert.equal(cmpEn.flagsCompared, 5);
      assert.equal(cmpEn.thresholdsCompared, 6);
      assert.equal(cmpEn.notesCompared, STORAGE_ADMISSION_NOTES.length);
      assert.equal(cmpEn.limitationsCompared, STORAGE_ADMISSION_LIMITATIONS.length);
      evidence.uiViewEquality.en = cmpEn;
      evidence.uiViewEquality.desc = 'DOM snapshot compared field-for-field against the REAL default route response: pressure, snapshot total/free/used/capturedAt/path, device policy + thresholds, quota totals, W853 scanner inventory/metadata, all 11 categories (measured usage or unmeasured/truncated), safety flags, notes/limitations';
      evidence.checks.realView = {
        status: firstHit.status, cacheControl: firstHit.cacheControl, contentType: firstHit.contentType,
        bytes: firstHit.bytes, bodySha256: firstHit.bodySha256, hasSessionCookie: firstHit.hasSessionCookie,
        pressure: view.pressure.level, pressureReasons: view.pressure.reasons,
        snapshotTotalBytes: view.snapshot.totalBytes, snapshotFreeBytes: view.snapshot.freeBytes,
        snapshotUsedBytes: view.snapshot.usedBytes, snapshotPath: view.snapshot.path,
        categories: view.categories.length, unmeasured: snapEn.unmeasuredCount,
        measuredCategories: view.inventory.measuredCategories, inventorySupplied: view.inventory.supplied,
        inventorySource: view.inventory.source, scannerTruncated: view.inventory.scanner.truncated,
        scannerTruncatedCategories: view.inventory.scanner.truncatedCategories,
        notesCount: view.notes.length, limitationsCount: view.limitations.length,
        flags: snapEn.flags,
      };
      await shot(page, 'desktop-1440-storage-admission-live-real-en.png');

      // ---------- 2. >16s V7 repaint idle: no extra storage GET ----------
      await sleep(16500);
      assert.equal(uiHits().length, 1, 'idle >16s (V7 15s repaint) sent no extra storage admission GET');
      const afterIdle = await page.evaluate(() => ({
        hasView: Boolean(document.querySelector('#v3-storage-admission [data-sa="view"]')),
        pressure: document.querySelector('#v3-storage-admission [data-sa-pressure-block]')?.getAttribute('data-sa-pressure') || null,
        totalAttr: document.querySelector('#v3-storage-admission [data-sa-snapshot-total]')?.getAttribute('data-sa-snapshot-total') || null,
      }));
      assert.equal(afterIdle.hasView, true, 'V7 repaint kept the storage admission view');
      assert.equal(afterIdle.pressure, view.pressure.level);
      assert.equal(afterIdle.totalAttr, String(view.snapshot.totalBytes));
      evidence.checks.idleAfter16s = { storageUiGets: uiHits().length, ...afterIdle, idleWindowMs: 16500 };

      // ---------- 3. Refresh CLICK: exactly one extra GET ----------
      // A read-only owner probe loop runs concurrently with the page's own
      // Refresh GET so a deep-equal view can be observed while fs.statfsSync is
      // live. Every probe is flagged at the server boundary and never counts as
      // a UI hit.
      const probeResponses = [];
      let stopProbeLoop = false;
      const probeLoopErrors = [];
      const probeLoop = (async () => {
        while (!stopProbeLoop) {
          try {
            const r = await fetch(`${base}${ROUTE}`, {
              headers: { cookie: ownerCookie, accept: 'application/json', 'x-w850-probe': '1' },
            });
            const t = await r.text();
            probeResponses.push({
              status: r.status, text: t, json: JSON.parse(t),
              bytes: Buffer.byteLength(t), sha256: sha256Hex(t),
              cacheControl: r.headers.get('cache-control'),
              contentType: r.headers.get('content-type'),
            });
          } catch (error) {
            probeLoopErrors.push(String(error?.message || error));
            break;
          }
          await sleep(0);
        }
      })();
      await page.locator('#sa-refresh').click();
      await waitFor(() => uiHits().length >= 2, 'storage GET after Refresh click');
      await page.waitForFunction(() => document.querySelector('#sa-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      stopProbeLoop = true;
      await probeLoop;
      await sleep(900);
      assert.equal(uiHits().length, 2, 'Refresh click adds exactly one GET');
      assert.equal(pageStorageRequests().length, 2, 'Refresh click adds exactly one page request');
      const secondHit = uiHits()[1];
      assertFreshAdmissionHit(secondHit, { probe: false, query: '' });
      const view2 = JSON.parse(bodyTexts[secondHit.bodyIndex]);
      assert.equal(view2.schema, SCHEMA);
      assert.equal(view2.admission, null);
      assert.equal(view2.categories.length, 11);
      assertDefaultScannerInventory(view2, policyDevice, { expectedCacheHit: true });
      assert.deepEqual(view2.categories, view.categories, 'same in-memory scanned inventory keeps category usage identical across GETs');
      let probeMatch = probeResponses.find((p) => p.status === 200 && isDeepStrictEqual(p.json, view2));
      if (!probeMatch) {
        // Keep probing for a short bounded window; the same free-block state
        // can recur while the page view is still current.
        const deadline = Date.now() + 5000;
        while (!probeMatch && Date.now() < deadline) {
          const r = await fetch(`${base}${ROUTE}`, {
            headers: { cookie: ownerCookie, accept: 'application/json', 'x-w850-probe': '1' },
          });
          const t = await r.text();
          const p = { status: r.status, text: t, json: JSON.parse(t), bytes: Buffer.byteLength(t), sha256: sha256Hex(t) };
          probeResponses.push(p);
          if (p.status === 200 && isDeepStrictEqual(p.json, view2)) probeMatch = p;
          else await sleep(2);
        }
      }
      assert.ok(probeMatch, `direct owner probe deep-equal view observed alongside the page GET (${probeResponses.length} probe responses)`);
      assert.equal(probeMatch.sha256, secondHit.bodySha256, 'deep-equal owner probe digest equals the page Refresh response digest');
      assert.equal(probeMatch.cacheControl, 'no-store');
      assert.ok(String(probeMatch.contentType).includes('application/json'));
      assert.equal(uiHits().length, 2, 'owner probe loop is probe-flagged and never counted as a UI hit');
      evidence.checks.directOwnerProbe = {
        phase: 'refresh-click', probeResponsesObserved: probeResponses.length,
        status: probeMatch.status, bytes: probeMatch.bytes, sha256: probeMatch.sha256,
        deepEqualView: true, equalsPageDigest: probeMatch.sha256 === secondHit.bodySha256,
      };
      evidence.checks.probeLoop = {
        probeResponsesObserved: probeResponses.length, errors: probeLoopErrors,
        statuses: [...new Set(probeResponses.map((p) => p.status))],
        differentSnapshotFreeValues: [...new Set(probeResponses.map((p) => p.json?.snapshot?.freeBytes))].length,
        note: 'read-only owner probes (x-w850-probe: 1) run concurrently with the page Refresh GET; exactly one probe returned a view deep-equal to the page response',
      };
      evidence.checks.refreshClick = {
        before: 1, after: uiHits().length, extra: 1, status: secondHit.status,
        query: secondHit.query, sha256: secondHit.bodySha256, idleWindowMs: 900,
        snapshotFreeBytes: view2.snapshot.freeBytes,
      };
      const snap2 = await page.evaluate(SNAP_FN);
      assertSnapMatchesView(snap2, view2, { locale: 'en' });

      // ---------- 4. Refresh ENTER: exactly one extra GET ----------
      await page.locator('#sa-refresh').focus();
      const focused = await page.evaluate(() => document.activeElement?.id);
      assert.equal(focused, 'sa-refresh', 'Refresh is focusable');
      await page.keyboard.press('Enter');
      await waitFor(() => uiHits().length >= 3, 'storage GET after keyboard Enter on Refresh');
      await page.waitForFunction(() => document.querySelector('#sa-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      await sleep(900);
      assert.equal(uiHits().length, 3, 'keyboard Enter on Refresh adds exactly one GET');
      assert.equal(pageStorageRequests().length, 3);
      const thirdHit = uiHits()[2];
      assertFreshAdmissionHit(thirdHit, { probe: false, query: '' });
      const view3 = JSON.parse(bodyTexts[thirdHit.bodyIndex]);
      assert.equal(view3.admission, null);
      assert.equal(view3.categories.length, 11);
      assertDefaultScannerInventory(view3, policyDevice, { expectedCacheHit: true });
      assert.deepEqual(view3.categories, view.categories, 'cached scan also reused for Refresh Enter');
      evidence.checks.refreshEnter = {
        focused, before: 2, after: uiHits().length, extra: 1, query: thirdHit.query,
        sha256: thirdHit.bodySha256, idleWindowMs: 900, snapshotFreeBytes: view3.snapshot.freeBytes,
      };
      const snap3 = await page.evaluate(SNAP_FN);
      assertSnapMatchesView(snap3, view3, { locale: 'en' });

      // ---------- 5. Explicit-only dry-run: first measured category (or the
      // protected first-category default when none measured) + 1024 bytes ----------
      const firstCategory = view3.categories[0].id;
      assert.equal(await page.locator('#sa-category').inputValue(), firstCategory, 'first policy category is selected by default');
      const dryRunCategory = view3.categories.find((c) => c.measured === true && c.protected !== true)?.id ?? firstCategory;
      assert.equal(view3.categories.some((c) => c.id === dryRunCategory), true);
      await page.selectOption('#sa-category', dryRunCategory);
      await page.fill('#sa-bytes', '1024');
      await sleep(700);
      assert.equal(uiHits().length, 3, 'select/type update the draft only — no request');
      assert.equal(pageStorageRequests().length, 3, 'select/type add no page request');
      await page.locator('#sa-check').click();
      const dryQuery = `?category=${encodeURIComponent(dryRunCategory)}&bytes=1024`;
      await waitFor(() => uiHits().length >= 4, 'dry-run storage GET');
      await page.waitForSelector('#v3-storage-admission [data-sa-preview="1"]', { state: 'attached', timeout: 15000 });
      await page.waitForFunction(() => document.querySelector('#sa-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      await sleep(700);
      assert.equal(uiHits().length, 4, 'explicit Check adds exactly one GET');
      assert.equal(pageStorageRequests().length, 4);
      const fourthHit = uiHits()[3];
      assertFreshAdmissionHit(fourthHit, { probe: false, query: dryQuery });
      const view4 = JSON.parse(bodyTexts[fourthHit.bodyIndex]);
      const admission = view4.admission;
      assert.ok(admission && typeof admission === 'object', 'dry-run response carries an admission verdict');
      assert.equal(admission.category, dryRunCategory);
      assert.equal(admission.requestedBytes, 1024);
      assert.equal(admission.dryRun, true);
      assert.equal(admission.sideEffects, false);
      assert.equal(admission.applied, false);
      assert.equal(admission.blocked, !admission.allowed);
      const dryCategoryRow = view4.categories.find((c) => c.id === dryRunCategory);
      assert.ok(dryCategoryRow, 'dry-run category exists in the response');
      const normalizedDryDevice = normalizePolicy(policy).devices[policy.defaultDevice];
      const expectedDryAdmission = evaluateAdmission({
        device: normalizedDryDevice,
        snapshot: { totalBytes: view4.snapshot.totalBytes, freeBytes: view4.snapshot.freeBytes },
        category: dryRunCategory,
        bytes: 1024,
        categoryUsedBytes: dryCategoryRow.measured ? dryCategoryRow.usedBytes : null,
      });
      assert.equal(admission.categoryUsageMeasured, dryCategoryRow.measured,
        'dry-run measured flag equals the measured state of its category row');
      if (dryCategoryRow.measured) {
        assert.equal(admission.categoryUsedBytes, dryCategoryRow.usedBytes,
          'measured dry-run reports the scanned used bytes');
        assert.ok(Number.isFinite(admission.projectedCategoryBytes));
        assert.equal(admission.allowed, expectedDryAdmission.allowed,
          'measured dry-run verdict equals independent evaluateAdmission');
        assert.deepEqual(admission.reasons, expectedDryAdmission.reasons,
          'measured dry-run reasons equal independent evaluateAdmission reasons');
        assert.equal(admission.blocked, !expectedDryAdmission.allowed);
        assert.equal(admission.projectedCategoryBytes, expectedDryAdmission.projectedCategoryBytes);
        assert.equal(admission.projectedFreeBytes, expectedDryAdmission.projectedFreeBytes);
        assert.equal(admission.projectedDeviceUsedBytes, expectedDryAdmission.projectedDeviceUsedBytes);
        assert.equal(admission.headroom.categoryCapHeadroomBytes,
          expectedDryAdmission.capBytes - expectedDryAdmission.projectedCategoryBytes);
      } else {
        assert.equal(admission.categoryUsedBytes, null, 'unmeasured dry-run never reports a fake category-used zero');
        assert.equal(admission.projectedCategoryBytes, null);
        assert.ok(admission.reasons.includes('category-usage-unmeasured'),
          `real fail-closed reason present: ${admission.reasons.join(',')}`);
        assert.ok(admission.reasons.includes('invalid-category-usage'), 'evaluateAdmission fail-closed reason present');
        assert.equal(admission.allowed, false, 'unmeasured dry-run is fail-closed blocked');
        assert.equal(admission.blocked, true);
        assert.equal(admission.headroom.categoryCapHeadroomBytes, null);
      }
      assert.equal(admission.pressure, view4.pressure.level);
      assert.equal(admission.minFreeBytes, view4.device.minFreeBytes);
      assert.equal(admission.capBytes, dryCategoryRow.capBytes);
      assert.equal(admission.admissionBlockAtOrAbove, dryCategoryRow.admissionBlockAtOrAbove);
      assert.equal(admission.projectedFreeBytes, view4.snapshot.freeBytes - 1024);
      assert.equal(admission.projectedDeviceUsedBytes, view4.snapshot.usedBytes + 1024);
      assert.equal(admission.headroom.freeBytesAfterRequest, admission.projectedFreeBytes);
      assert.equal(admission.headroom.minFreeFloorBytes, view4.device.minFreeBytes);
      assert.equal(admission.headroom.freeBytesAboveMinFreeFloor, admission.projectedFreeBytes - view4.device.minFreeBytes);
      assert.equal(admission.headroom.deviceBudgetHeadroomBytes, view4.device.budgetBytes - admission.projectedDeviceUsedBytes);

      const snap4 = await page.evaluate(SNAP_FN);
      assert.equal(snap4.hasView, true, 'status view remains beside the preview');
      assertPreviewMatchesAdmission(snap4.preview, admission, view4, { locale: 'en' });
      evidence.checks.dryRun = {
        request: fourthHit.query, requestsAfter: uiHits().length,
        defaultFirstCategory: firstCategory, category: admission.category, requestedBytes: admission.requestedBytes,
        allowed: admission.allowed, blocked: admission.blocked, applied: admission.applied,
        reasons: admission.reasons, categoryUsageMeasured: admission.categoryUsageMeasured,
        categoryUsedBytes: admission.categoryUsedBytes, projectedCategoryBytes: admission.projectedCategoryBytes,
        projectedFreeBytes: admission.projectedFreeBytes, minFreeFloorBytes: admission.headroom.minFreeFloorBytes,
        freeBytesAboveMinFreeFloor: admission.headroom.freeBytesAboveMinFreeFloor,
        categoryCapHeadroomBytes: admission.headroom.categoryCapHeadroomBytes,
        deviceBudgetHeadroomBytes: admission.headroom.deviceBudgetHeadroomBytes,
        verdictLabel: snap4.preview.label, uiReasons: snap4.preview.reasons,
        uiHeadroomText: snap4.preview.headroom, unmeasuredNote: snap4.preview.unmeasuredNote,
      };
      await shot(page, 'desktop-1440-storage-admission-live-real-dry-run-en.png', '#v3-storage-admission [data-sa-preview="1"]');
      await sleep(800);
      assert.equal(uiHits().length, 4, 'dry-run does not retry automatically');
      const afterDry = await page.evaluate(() => ({
        preview: Boolean(document.querySelector('#v3-storage-admission [data-sa-preview="1"]')),
        verdict: document.querySelector('#v3-storage-admission [data-sa-preview="1"]')?.getAttribute('data-sa-verdict') || null,
      }));
      assert.equal(afterDry.preview, true);
      assert.equal(afterDry.verdict, admission.allowed ? 'allowed' : 'blocked',
        'rendered dry-run verdict equals the real admission allowed/blocked decision');

      // ---------- 6. Arabic RTL reload ----------
      await page.evaluate(() => localStorage.setItem('shall.v3.locale', 'ar'));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#v3-storage-admission [data-sa="view"]', { state: 'attached', timeout: 30000 });
      await waitFor(() => uiHits().length >= 5, 'Arabic reload storage GET');
      await page.waitForFunction(() => document.querySelector('#sa-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      await sleep(900);
      assert.equal(uiHits().length, 5, 'Arabic reload sends exactly one storage GET');
      const fifthHit = uiHits()[4];
      assertFreshAdmissionHit(fifthHit, { probe: false, query: '' });
      const view5 = JSON.parse(bodyTexts[fifthHit.bodyIndex]);
      assert.equal(view5.admission, null);
      assert.equal(view5.categories.length, 11);
      assertDefaultScannerInventory(view5, policyDevice, { expectedCacheHit: true });
      assert.deepEqual(view5.categories, view.categories, 'Arabic reload reuses the same in-memory scanned inventory');
      const snapAr = await page.evaluate(SNAP_FN);
      assert.equal(snapAr.htmlDir, 'rtl');
      const cmpAr = assertSnapMatchesView(snapAr, view5, { locale: 'ar' });
      // Language-invariant values must be identical to the EN snapshot; the
      // snapshot bytes are a live statfs read and move between reloads.
      assert.deepEqual(snapAr.categories.map((c) => c.id), snapEn.categories.map((c) => c.id));
      assert.deepEqual(snapAr.categories.map((c) => c.used), snapEn.categories.map((c) => c.used),
        'same cached scanner usage is language-invariant across EN -> AR reloads');
      assert.deepEqual(snapAr.categories.map((c) => c.status), snapEn.categories.map((c) => c.status));
      assert.deepEqual(snapAr.flags, snapEn.flags);
      assert.equal(snapAr.device.thresholds.warnFreeBytes, snapEn.device.thresholds.warnFreeBytes);
      assert.equal(snapAr.device.thresholds.criticalFreeBytes, snapEn.device.thresholds.criticalFreeBytes);
      assert.equal(snapAr.device.thresholds.emergencyFreeBytes, snapEn.device.thresholds.emergencyFreeBytes);
      assert.equal(snapAr.device.thresholds.warnUsedRatio, labelsFor('ar').notSet);
      assert.equal(snapAr.device.thresholds.criticalUsedRatio, labelsFor('ar').notSet);
      assert.equal(snapAr.device.thresholds.emergencyUsedRatio, labelsFor('ar').notSet);
      assert.equal(snapAr.device.budget, snapEn.device.budget);
      assert.equal(snapAr.device.minFree, snapEn.device.minFree);
      assert.equal(snapAr.quota.cap, snapEn.quota.cap);
      assert.equal(snapAr.quota.reserved, snapEn.quota.reserved);
      assert.equal(snapAr.pressure.level, snapEn.pressure.level);
      assert.deepEqual(snapAr.pressure.reasons, snapEn.pressure.reasons);
      assert.equal(snapAr.snapshot.capturedAt, snapEn.snapshot.capturedAt, 'fixed-clock UTC instant is equal EN->AR and kept dir=ltr');
      assert.equal(snapAr.snapshot.capturedDir, 'ltr');
      assert.equal(snapAr.snapshot.total, snapEn.snapshot.total);
      const usedRatioDelta = Number(snapAr.snapshot.usedRatio) - Number(snapEn.snapshot.usedRatio);
      assert.ok(Number.isFinite(usedRatioDelta), 'AR used ratio is numeric');
      assert.equal(snapAr.form.options.length, 11);
      assert.equal(snapAr.unmeasuredCount, snapEn.unmeasuredCount,
        'same cached scanner inventory keeps the unmeasured row count equal EN -> AR');
      assert.equal(snapAr.form.selected, firstCategory);
      assert.equal(snapAr.form.bytes, '');
      evidence.uiViewEquality.ar = cmpAr;
      evidence.checks.arabic = {
        htmlDir: snapAr.htmlDir, lang: snapAr.lang, dir: snapAr.dir,
        title: snapAr.title, pressureLabel: snapAr.pressure.label,
        refreshText: snapAr.refreshButton.text, checkText: snapAr.checkButton.text,
        timeDir: snapAr.snapshot.capturedDir, timeValue: snapAr.snapshot.capturedAt,
        timeValueEqualEn: snapAr.snapshot.capturedAt === snapEn.snapshot.capturedAt,
        pathDir: snapAr.snapshot.pathDir,
        categoriesEqualEn: snapAr.categories.length === snapEn.categories.length,
        flagsEqualEn: true, thresholdsEqualEn: true,
        snapshotTotalEqualEn: snapAr.snapshot.total === snapEn.snapshot.total,
        snapshotFreeEqualEn: snapAr.snapshot.free === snapEn.snapshot.free,
        snapshotUsedEqualEn: snapAr.snapshot.used === snapEn.snapshot.used,
        usedRatioEqualEn: snapAr.snapshot.usedRatio === snapEn.snapshot.usedRatio,
        usedRatioDelta,
        snapshotFreeEn: snapEn.snapshot.free, snapshotFreeAr: snapAr.snapshot.free,
        snapshotFreeDeltaBytes: Number(snapAr.snapshot.free) - Number(snapEn.snapshot.free),
        snapshotUsedDeltaBytes: Number(snapAr.snapshot.used) - Number(snapEn.snapshot.used),
        liveStatfsNote: 'snapshot bytes are a point-in-time live fs.statfs read; other host work moves free/used/ratio between the EN and AR requests. AR is compared exactly to its own response; time and all language-invariant policy/flag/budget/cap values are equal to EN.',
        overflow: snapAr.overflow,
      };
      await shot(page, 'desktop-1440-storage-admission-live-real-ar.png');

      // ---------- 7. Mobile 390x844: zero overflow ----------
      await page.setViewportSize({ width: 390, height: 844 });
      await sleep(500);
      const mobile = await page.evaluate(() => {
        const section = document.querySelector('#v3-storage-admission');
        const button = section.querySelector('#sa-check');
        const select = section.querySelector('#sa-category');
        const input = section.querySelector('#sa-bytes');
        const b = section.getBoundingClientRect();
        const k = section.querySelector('.sa-kpis');
        return {
          width: window.innerWidth,
          sectionScroll: section.scrollWidth - section.clientWidth,
          docScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          left: b.left, right: b.right,
          buttonVisible: Boolean(button) && button.getBoundingClientRect().width > 0,
          buttonHeight: button ? Math.round(button.getBoundingClientRect().height) : 0,
          selectWidth: select ? Math.round(select.getBoundingClientRect().width) : 0,
          inputWidth: input ? Math.round(input.getBoundingClientRect().width) : 0,
          kpiColumns: k ? getComputedStyle(k).gridTemplateColumns.split(' ').length : 0,
          categories: section.querySelectorAll('[data-sa-cat]').length,
        };
      });
      evidence.checks.mobile390 = mobile;
      assert.equal(mobile.width, 390);
      assert.equal(mobile.sectionScroll <= 1, true, 'section has no horizontal scroll at 390px');
      assert.equal(mobile.docScroll <= 1, true, 'document has no horizontal scroll at 390px');
      assert.equal(mobile.left >= -1, true, 'section starts inside the 390px viewport');
      assert.equal(mobile.right <= mobile.width + 1, true, 'section stays inside the 390px viewport');
      assert.equal(mobile.buttonVisible, true, 'Check stays visible on mobile');
      assert.equal(mobile.buttonHeight >= 36, true, 'Check keeps a usable touch target');
      assert.equal(mobile.selectWidth <= 390, true);
      assert.equal(mobile.inputWidth <= 390, true);
      assert.equal(mobile.kpiColumns <= 2, true, 'KPI grid collapses at phone width');
      assert.equal(mobile.categories, 11);
      await shot(page, 'mobile-390-storage-admission-live-real-ar.png');
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => localStorage.setItem('shall.v3.locale', 'en'));
      await sleep(500);
      assert.equal(uiHits().length, 5, 'viewport change/locale storage adds no storage GET');

      // ---------- final request invariants on the main window ----------
      const windowRequests = log.requests.slice(observationStart);
      const nonGet = windowRequests.filter((r) => !['GET', 'HEAD', 'OPTIONS'].includes(r.method));
      assert.equal(nonGet.length, 0, `signed-in window has zero mutation requests: ${nonGet.map((r) => r.method + ' ' + r.path).join(', ')}`);
      assert.equal(windowRequests.filter((r) => r.path === ROUTE && r.method !== 'GET').length, 0, 'storage admission route only GET');
      assert.equal(pageStorageRequests().length, 5, 'five page storage GETs: open + Refresh click + Refresh Enter + dry-run + Arabic reload');
      assert.equal(uiHits().length, 5, 'total UI storage GETs equal 5');
      assert.deepEqual(pageStorageRequests().map((r) => r.search), ['', '', '', dryQuery, '']);
      assert.equal(uiHits().every((h) => h.method === 'GET' && h.status === 200 && h.cacheControl === 'no-store' && h.hasSessionCookie), true);
      evidence.checks.noPollingAndNoMutation = {
        signedInWindowRequests: windowRequests.length,
        methods: [...new Set(windowRequests.map((r) => r.method))].sort(),
        pageStorageRequests: pageStorageRequests().length,
        storageUiGets: uiHits().length,
        mutationRequests: nonGet.length,
        getsWithQuery: pageStorageRequests().filter((r) => r.search !== '').length,
        dryRunGets: pageStorageRequests().filter((r) => r.search === dryQuery).length,
        idleWindowMs: 16500,
      };

      // ---------- 8. signed-in non-owner: UI blocked, zero storage GETs; direct 403 ----------
      const nonOwner = createNonOwnerSession(runtime);
      const nonOwnerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await nonOwnerContext.addCookies([{
        name: 'shall_web_session', value: nonOwner.token, url: base, httpOnly: true, sameSite: 'Lax',
      }]);
      const nonOwnerPage = await nonOwnerContext.newPage();
      const nonOwnerLog = emptyLog();
      attachPageObservers(nonOwnerPage, base, nonOwnerLog);
      await nonOwnerPage.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
      await nonOwnerPage.waitForSelector('#v3-account-button', { timeout: 30000 });
      await nonOwnerPage.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), NON_OWNER_NAME, { timeout: 30000 });
      const nonOwnerHitsBefore = uiHits().length;
      await nonOwnerPage.goto(settingsUrl(base, workspaceId, PROJECT_ID), { waitUntil: 'domcontentloaded' });
      await nonOwnerPage.waitForSelector('[data-v7-owner-only-blocked="1"]', { state: 'attached', timeout: 30000 });
      await sleep(1000);
      const nonOwnerDom = await nonOwnerPage.evaluate(() => ({
        hasStorageSection: Boolean(document.querySelector('#v3-storage-admission')),
        ownerOnlyBlocked: Boolean(document.querySelector('[data-v7-owner-only-blocked="1"]')),
        blockedText: (document.querySelector('[data-v7-owner-only-blocked="1"]')?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 300),
        hasView: Boolean(document.querySelector('#v3-storage-admission [data-sa="view"]')),
      }));
      const nonOwnerStorageRequests = nonOwnerLog.requests.filter((r) => r.path === ROUTE).length;
      assert.equal(nonOwnerStorageRequests, 0, 'non-owner session sends zero storage-admission GETs');
      assert.equal(uiHits().length, nonOwnerHitsBefore, 'non-owner session adds zero storage server hits');
      assert.equal(nonOwnerDom.hasStorageSection, false, 'non-owner never gets the storage admission section');
      assert.equal(nonOwnerDom.hasView, false);
      assert.equal(nonOwnerDom.ownerOnlyBlocked, true, 'non-owner sees the existing V7 owner-only blocked note');
      await nonOwnerContext.close();

      const nonOwnerProbe = await fetch(`${base}${ROUTE}`, {
        headers: { cookie: nonOwner.cookie, accept: 'application/json', 'x-w850-probe': '1' },
      });
      const nonOwnerProbeText = await nonOwnerProbe.text();
      const nonOwnerProbeJson = JSON.parse(nonOwnerProbeText);
      assert.equal(nonOwnerProbe.status, 403, `signed-in non-owner direct route answer is 403: ${nonOwnerProbe.status}`);
      assert.equal(nonOwnerProbeJson.code, 'authz/route-not-wired');
      assert.equal(nonOwnerProbe.headers.get('cache-control'), 'no-store');
      assert.equal(typeof nonOwnerProbeJson.snapshot, 'undefined', 'non-owner 403 carries no snapshot');
      assert.equal(nonOwnerProbeText.includes('totalBytes') || nonOwnerProbeText.includes('usedBytes'), false, 'no storage number leak in 403');

      // ---------- 9. signed-out: direct 401 + UI sign-in landing, zero GETs ----------
      const signedOutProbe = await fetch(`${base}${ROUTE}`, {
        headers: { accept: 'application/json', 'x-w850-probe': '1' },
      });
      const signedOutProbeText = await signedOutProbe.text();
      const signedOutProbeJson = JSON.parse(signedOutProbeText);
      assert.equal(signedOutProbe.status, 401);
      assert.equal(signedOutProbeJson.code, 'auth/not-signed-in');
      assert.equal(signedOutProbe.headers.get('cache-control'), 'no-store');
      assert.equal(typeof signedOutProbeJson.snapshot, 'undefined', 'signed-out 401 carries no snapshot');

      const signedOutContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const signedOutPage = await signedOutContext.newPage();
      const signedOutLog = emptyLog();
      attachPageObservers(signedOutPage, base, signedOutLog);
      await signedOutPage.goto(settingsUrl(base, workspaceId, PROJECT_ID), { waitUntil: 'domcontentloaded' });
      await signedOutPage.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
      await sleep(700);
      const signedOutStorageRequests = signedOutLog.requests.filter((r) => r.path === ROUTE).length;
      assert.equal(signedOutStorageRequests, 0, 'signed-out page sends zero storage-admission GETs');
      assert.equal(await signedOutPage.locator('#v3-storage-admission').count(), 0, 'signed-out page has no storage admission section');
      await signedOutContext.close();

      evidence.authGate = {
        nonOwner: {
          signedIn: true, uiStorageRequests: nonOwnerStorageRequests,
          serverHitsDuringNonOwnerSession: uiHits().length - nonOwnerHitsBefore,
          hasStorageSection: nonOwnerDom.hasStorageSection,
          ownerOnlyBlocked: nonOwnerDom.ownerOnlyBlocked, blockedText: nonOwnerDom.blockedText,
          directProbeStatus: nonOwnerProbe.status, directProbeCode: nonOwnerProbeJson.code,
          directProbeCacheControl: nonOwnerProbe.headers.get('cache-control'),
          directProbeHasSnapshot: typeof nonOwnerProbeJson.snapshot !== 'undefined',
        },
        signedOut: {
          uiStorageRequests: signedOutStorageRequests,
          directProbeStatus: signedOutProbe.status, directProbeCode: signedOutProbeJson.code,
          directProbeCacheControl: signedOutProbe.headers.get('cache-control'),
          directProbeHasSnapshot: typeof signedOutProbeJson.snapshot !== 'undefined',
        },
      };

      assert.equal(uiHits().length, 5, 'gates added no UI storage hits');
      assert.equal(serverHits.filter((h) => !h.probe).length, 5, 'server UI hits total 5');
      evidence.requests.pageStorage = pageStorageRequests().map((r) => ({
        method: r.method, path: r.path, search: r.search, sameOrigin: r.sameOrigin, accept: r.accept,
      }));
      evidence.requests.serverHits = serverHits.map((h, i) => ({
        i, at: h.at, method: h.method, path: h.path, query: h.query, probe: h.probe,
        hasSessionCookie: h.hasSessionCookie, accept: h.accept, status: h.status,
        cacheControl: h.cacheControl, contentType: h.contentType, bytes: h.bytes,
        bodySha256: h.bodySha256, bodyIndex: h.bodyIndex,
        statfsCalls: h.statfsCalls ?? 0,
      }));
      evidence.requests.counts = {
        pageStorageRequests: pageStorageRequests().length,
        serverHitsTotal: serverHits.length,
        uiServerHits: uiHits().length,
        probeHits: probeHits().length,
        pageEqualsServerUi: pageStorageRequests().length === uiHits().length,
        nonProbeServerHits: serverHits.filter((h) => !h.probe).length,
      };
      evidence.pageErrors = log.pageErrors;
      evidence.consoleErrors = log.consoleErrors;
      evidence.serverErrors = log.serverErrors;
      evidence.requestFailures = log.requestFailures;
      classifyMainErrors(log, evidence);
      evidence.ok = true;
      writeEvidence();
    });
  } finally {
    try { if (browser) await browser.close(); } catch { /* ignore */ }
    writeEvidence();
  }
  assert.equal(evidence.ok, true, 'W850 main evidence run completed');
  assert.equal(evidence.screenshots.length >= 4, true, 'screenshots written (EN, dry-run, AR, mobile)');
});

// ───────────────────────────────────────────────────────────────────────────
// 2. NEGATIVE CONTROL — separate runtime, server-level 404 on the storage
//    admission route only (observed wrapper, no Playwright route); then the
//    simulation is disabled and Refresh recovers against the real default
//    route (shipped policy + real fs.statfsSync on the temp dataDir).
// ───────────────────────────────────────────────────────────────────────────
test('W850 negative control: a server-level 404 on the default storage admission route is section-local; Refresh recovers against the real route', { skip: SKIP, timeout: 180000 }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW ? resolve(process.cwd(), SCREENSHOT_DIR_RAW) : null;
  const evidencePath = NEGATIVE_EVIDENCE_RAW ? resolve(process.cwd(), NEGATIVE_EVIDENCE_RAW) : null;
  const negativePolicy = JSON.parse(readFileSync(STORAGE_ADMISSION_DEFAULT_POLICY_PATH, 'utf8'));
  const negativePolicyDevice = negativePolicy.devices[negativePolicy.defaultDevice];
  const evidence = {
    kind: 'w850-storage-admission-ui-live-real-negative-control-404',
    startedAt, finishedAt: null, ok: false,
    branch: process.env.SHALL_W850_BRANCH || gitLine(['branch', '--show-current']),
    head: process.env.SHALL_W850_HEAD || gitLine(['rev-parse', 'HEAD']),
    mode: 'SEPARATE temp runtime with a server-level 404 simulation on the storage admission route only (observed server fetch wrapper, no Playwright route); then simulation disabled -> Refresh reaches the real default W845 route with shipped policy + real fs.statfsSync + W853 bounded default scanner; not part of main evidence',
    route: ROUTE, simulatedStatus: 404, simulatedCode: 'w850/negative-control-404',
    requests: [], serverHits: [], screenshots: [], screenshotDigests: {},
    pageErrors: [], consoleErrors: [], serverErrors: [], requestFailures: [],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  let browser = null;
  const negative404 = { active: true };
  try {
    await withLiveStack({ label: 'negative-404', negative404 }, async ({ base, port, dataDir, workspaceId, serverHits, bodyTexts }) => {
      evidence.runtime = { port, dataDir, schedulerStarted: false, auth: 'loopback test IdP signed-in owner' };
      const uiHits = () => serverHits.filter((h) => !h.probe);
      browser = await chromium.launch({ headless: true });
      evidence.browser = browser.version();
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const log = emptyLog();
      attachPageObservers(page, base, log);
      await signInOwner(page, base);
      await page.goto(settingsUrl(base, workspaceId, PROJECT_ID), { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#v3-storage-admission [data-sa-error="1"][data-sa-error-status="404"]', { state: 'attached', timeout: 30000 });
      await sleep(700);
      assert.equal(uiHits().length, 1, 'exactly one simulated server-level 404 hit');
      assert.equal(uiHits()[0].status, 404);
      assert.equal(uiHits()[0].simulated.startsWith('server-level 404'), true);
      assert.equal(uiHits()[0].hasSessionCookie, true, 'the 404 was for the signed-in owner request');
      assert.equal(uiHits()[0].query, '');

      const snap = await page.evaluate(SNAP_FN);
      assert.ok(snap.error, 'section-local error rendered');
      assert.equal(snap.error.status, '404');
      assert.equal(snap.error.code, 'w850/negative-control-404');
      assert.ok(snap.error.text.includes('Storage admission is unavailable on this runtime (HTTP 404)'));
      assert.ok(snap.error.text.includes('Other V7 Controls sections are unaffected'));
      assert.equal(snap.hasView, false, 'no numbers shown for the server-level 404');
      assert.equal(snap.categoryCount, 0);
      assert.equal(snap.inV7Budget, true, 'error stays inside the existing V7 budget section');

      const sectionCtx = await page.evaluate(() => {
        const v7 = document.querySelector('[data-v7-section="budget"]');
        const fc = document.querySelector('#v3-storage-admission');
        return {
          v7Present: Boolean(v7),
          v7Text: (v7?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 600),
          siblings: fc && fc.parentElement ? fc.parentElement.children.length : 0,
          settingsViewPresent: Boolean(document.querySelector('#v3-view')),
        };
      });
      assert.equal(sectionCtx.v7Present, true);
      assert.ok(sectionCtx.v7Text.includes('Budget & hard limits'), 'budget ledger heading still rendered');
      assert.ok(sectionCtx.v7Text.length > 150, 'other budget ledger content still rendered');
      assert.equal(sectionCtx.settingsViewPresent, true);

      if (screenshotDir) {
        mkdirSync(screenshotDir, { recursive: true });
        await scrollStorageTop(page, '#v3-storage-admission [data-sa-error="1"]');
        const name = 'desktop-1440-storage-admission-live-real-negative-404.png';
        await page.screenshot({ path: join(screenshotDir, name), fullPage: false });
        evidence.screenshots.push(name);
        readScreenshotDigest(evidence, name, screenshotDir);
      }

      // Disable the server-level simulation; an explicit Refresh must recover
      // with the real default route + real statfs.
      negative404.active = false;
      await page.locator('#sa-refresh').click();
      await waitFor(() => uiHits().length >= 2, 'real recovery GET after Refresh');
      await page.waitForSelector('#v3-storage-admission [data-sa="view"]', { state: 'attached', timeout: 30000 });
      await page.waitForFunction(() => document.querySelector('#sa-body')?.getAttribute('aria-busy') === 'false', null, { timeout: 15000 });
      await sleep(700);
      assert.equal(uiHits().length, 2, 'Refresh recovery adds exactly one GET');
      const recovery = uiHits()[1];
      assert.equal(recovery.status, 200, 'recovery used the real default route');
      assert.equal(recovery.cacheControl, 'no-store');
      assert.equal(recovery.probe, false);
      assert.equal(recovery.query, '');
      assert.equal(recovery.hasSessionCookie, true);
      const view = JSON.parse(bodyTexts[recovery.bodyIndex]);
      assert.equal(view.schema, SCHEMA);
      assert.equal(view.snapshot.path, dataDir);
      assert.equal(view.categories.length, 11);
      const recoveryScan = assertDefaultScannerInventory(view, negativePolicyDevice, { expectedCacheHit: false });
      assert.equal(recovery.statfsCalls, 1, 'recovery real GET called fs.statfsSync once on the runtime dataDir');
      const snapAfter = await page.evaluate(SNAP_FN);
      assert.equal(snapAfter.hasError, false, 'error cleared after recovery');
      assert.equal(snapAfter.hasView, true);
      assertSnapMatchesView(snapAfter, view, { locale: 'en' });
      assert.equal(snapAfter.snapshot.total, String(view.snapshot.totalBytes));

      evidence.serverHits = serverHits.map((h, i) => ({
        i, at: h.at, method: h.method, path: h.path, query: h.query, probe: h.probe,
        hasSessionCookie: h.hasSessionCookie, status: h.status, cacheControl: h.cacheControl,
        contentType: h.contentType, bytes: h.bytes, bodySha256: h.bodySha256,
        simulated: h.simulated || null, statfsCalls: h.statfsCalls ?? 0,
      }));
      evidence.recovery = {
        afterSimulationDisabled: true, refreshEnabled: true, uiHits: uiHits().length,
        recoveryStatus: recovery.status, recoveryQuery: recovery.query,
        recoverySnapshotTotalBytes: view.snapshot.totalBytes,
        recoverySnapshotFreeBytes: view.snapshot.freeBytes,
        recoverySnapshotUsedBytes: view.snapshot.usedBytes,
        recoveryPressure: view.pressure.level,
        recoveryCategories: view.categories.length,
        recoveryInventorySupplied: view.inventory.supplied,
        recoveryInventorySource: view.inventory.source,
        recoveryMeasuredCategories: view.inventory.measuredCategories,
        recoveryMeasuredIds: recoveryScan.measuredIds,
        recoveryTruncatedIds: recoveryScan.truncatedIds,
        recoveryScannerDurationMs: recoveryScan.meta.durationMs,
        recoveryScannerEntries: recoveryScan.meta.entries,
      };
      evidence.sectionLocal = {
        errorStatus: snap.error.status, errorCode: snap.error.code,
        errorText: snap.error.text.slice(0, 400), hasView: snap.hasView, categoryCount: snap.categoryCount,
        inV7Budget: snap.inV7Budget, budgetSectionStillRendered: sectionCtx.v7Text.length > 150,
        budgetSectionHeading: 'Budget & hard limits', siblingBlocks: sectionCtx.siblings,
      };
      evidence.mainOkAssertionWouldFail = {
        wouldPass: snap.hasView === true && snap.categoryCount === 11 && snap.error === null,
        because: 'server-level 404 -> section error, no [data-sa="view"], 0 category rows',
      };
      evidence.requests = log.requests.filter((r) => r.path === ROUTE).map((r) => ({
        method: r.method, path: r.path, search: r.search, sameOrigin: r.sameOrigin, accept: r.accept,
      }));
      evidence.pageErrors = log.pageErrors;
      evidence.consoleErrors = log.consoleErrors;
      evidence.serverErrors = log.serverErrors;
      evidence.requestFailures = log.requestFailures;
      const unexpectedServer = log.serverErrors.filter((line) => !line.includes(ROUTE) && !/^503 .*\/api\/v1\/updates\/status$/.test(line));
      assert.equal(log.pageErrors.length, 0, 'no page errors in negative control');
      assert.equal(unexpectedServer.length, 0, `no unexpected server errors: ${unexpectedServer.join('; ')}`);
      assert.equal(log.serverErrors.filter((line) => line.includes(ROUTE)).length, 1, 'only the intended simulated 404 on the route');
      assert.equal(log.requests.some((r) => r.path === ROUTE && r.method !== 'GET'), false, 'only GET requests on the storage admission route');
      evidence.ok = true;
      writeEvidence();
    });
  } finally {
    try { if (browser) await browser.close(); } catch { /* ignore */ }
    writeEvidence();
  }
  assert.equal(evidence.ok, true, 'W850 negative-control run completed');
});
