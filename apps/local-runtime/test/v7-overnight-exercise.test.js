// IMM-02 legacy compatibility: these tests exercise pre-existing goal behaviour that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_GOAL_EVIDENCE_GATE_MODE = 'compat';

// V7 E2 — ten-prompt overnight acceptance exercise (honest synthetic exercise).
//
// Opt-in only:
//   SHALL_V7_OVERNIGHT_E2=1 node --test apps/local-runtime/test/v7-overnight-exercise.test.js
//
// Scope: this file is the whole exercise harness. It does NOT change product
// behaviour. It drives the real runtime where the backend is wired:
//   * temp SQLite file through every migration + temp dataDir
//   * loopback test IdP with two test accounts (owner + second signed-in user)
//   * three synthetic workspaces/projects with disposable temp git repositories
//   * real goal / evidence / verification / approvals / budget / watchdog /
//     emergency / outbox service code (never real data, billing, network or
//     messages; every external effect is a temp-file write)
//
// Where a product capability is NOT wired, the row is labelled with its real
// evidence level ("pure_module_fixture", "synthetic_git_fixture", ...) and an
// explicit limitation. No unsupported row is reported as end-to-end.
//
// Row 4 additionally performs a REAL local-model summary on the synthetic
// private note with the pre-installed loopback Ollama qwen2.5:0.5b: a
// dedicated default-worker createApp over the same temp SQLite (no scheduler
// worker injection → real runPromptRun), after real /classification/guard
// HIGHLY_CONFIDENTIAL local-only decisions. Preflight is read-only (/api/tags,
// /api/ps, host probe); cleanup warm-unloads only this residency.
//
// The exercise also records ONE deliberately failing expected-fail control
// (caught and stored): it asserts the opposite of the real remote-deny policy
// decision (HIGHLY_CONFIDENTIAL → subscription_provider is denied), so a green
// test result cannot hide a flipped policy gate.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { probeHostResourceFacts } from '../src/hostResourceFacts.js';
import { openStore } from '@shall/shall-store';
import { createOllamaRuntimeClient } from '../../../packages/shall-inference/src/index.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  decideProviderRoute, planProviderHandoff, validateReconciledCheckpoint,
  recordRoutingOutcome, createRoutingState,
} from '../../../packages/shall-product/src/providerRouting.js';
import {
  RemoteControlService, MobileRemoteClient, COMMAND_KINDS,
} from '../../../packages/shall-remote/src/remoteControl.js';
import { buildMorningReport, buildMissionControl } from '../../../packages/shall-product/src/missionControl.js';
import { OfflineOutboxService } from '../../../packages/shall-product/src/offlineOutbox.js';

const RUN = process.env.SHALL_V7_OVERNIGHT_E2 === '1';
const SKIP = RUN ? false : 'opt-in V7 E2 overnight acceptance exercise: set SHALL_V7_OVERNIGHT_E2=1';
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const EVIDENCE_PATH = process.env.SHALL_V7_OVERNIGHT_E2_EVIDENCE
  || join(REPO_ROOT, 'reports/evidence/v7-overnight-exercise-2026-12-22.json');

const CLIENT_ID = '1234567890-w222test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w222-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43222/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w222-owner', email: 'w222-owner@example.invalid', email_verified: true,
  name: 'W222 Owner', picture: 'https://example.invalid/w222-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w222-second', email: 'w222-second@example.invalid', email_verified: true,
  name: 'W222 Second', picture: 'https://example.invalid/w222-second.png',
});

const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined, SHALL_OWNER_EMAIL: undefined, SHALL_OWNER_NAME: undefined,
});

const HW_FACTS = Object.freeze({
  cpuCount: 8, loadAverage1m: 1.2,
  totalMemoryBytes: 32 * 1024 ** 3, availableMemoryBytes: 20 * 1024 ** 3,
  memoryPressure: { level: 'normal' }, swapUsedBytes: 0, swapTotalBytes: 2 * 1024 ** 3,
  thermal: 'nominal', diskFreeBytes: 200 * 1024 ** 3, diskTotalBytes: 500 * 1024 ** 3,
  power: { onAc: true }, battery: { present: false },
});

const WATCHDOG_POLICY = Object.freeze({
  heartbeatTimeoutMs: 100, noProgressTimeoutMs: 1000,
  baseBackoffMs: 10, backoffFactor: 2, maxBackoffMs: 100,
  maxRetriesPerRun: 2, globalRetryBudget: 4,
});

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

/** Run `node --test ...` in a child without inheriting this runner's NODE_TEST_CONTEXT. */
function nodeTestRun(cwd, args = []) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ['--test', ...args], { cwd, encoding: 'utf8', timeout: 60000, env });
}
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

async function waitFor(check, { timeoutMs = 5000, intervalMs = 15, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      last = await check();
      if (last) return last;
    } catch (error) { last = error; }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label} (last=${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

async function withAuthEnv(overrides, run) {
  const merged = { ...AUTH_ENV_RESET, ...overrides };
  const saved = {};
  for (const key of Object.keys(merged)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function googleEnv(provider) {
  return {
    SHALL_GOOGLE_CLIENT_ID: provider.clientId,
    SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  };
}

async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...rest] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), attributes: rest.map((part) => part.trim()).filter(Boolean), raw: line };
  }
  return null;
}

async function signIn(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `auth start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `auth callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w222-synthetic-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w222-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w222-synthetic-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w222_second';
  const userId = 'u_w222_second_owner';
  const workspaceId = 'w_w222_second';
  const projectId = 'p_w222_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W222 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w222-second@example.invalid', 'W222 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W222 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W222 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

// ---------------------------------------------------------------------------
// Temp git repo helpers (all inside the temp root; no remote is configured)
// ---------------------------------------------------------------------------

function gitRaw(cwd, args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
}

function git(cwd, args) {
  const result = gitRaw(cwd, args);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed (status ${result.status}): ${result.stderr || result.stdout}`);
  }
  return String(result.stdout ?? '').trim();
}

function makeRepo(path, files = { 'README.md': '# E2 synthetic disposable repository\n' }) {
  mkdirSync(path, { recursive: true });
  assert.equal(gitRaw(path, ['init', '-q', '-b', 'main']).status, 0);
  git(path, ['config', 'user.email', 'w222-synthetic@example.invalid']);
  git(path, ['config', 'user.name', 'W222 Synthetic Exercise']);
  git(path, ['config', 'commit.gpgsign', 'false']);
  for (const [name, content] of Object.entries(files)) {
    const full = join(path, name);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  git(path, ['add', '-A']);
  git(path, ['commit', '-qm', 'chore: synthetic base', '--no-gpg-sign']);
  return { path, head: git(path, ['rev-parse', 'HEAD']) };
}

function walkFiles(root) {
  const out = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else out.push(full);
    }
  };
  visit(root);
  return out.sort();
}

function findCanaryInDir(dir, canary) {
  const hits = [];
  for (const file of walkFiles(dir)) {
    try {
      const text = readFileSync(file, 'utf8');
      if (text.includes(canary)) hits.push(file);
    } catch { /* binary or unreadable synthetic file */ }
  }
  return hits;
}

function findCanaryInDb(db, canary) {
  const hits = [];
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  const needle = `%${canary}%`;
  for (const { name } of tables) {
    let columns = [];
    try { columns = db.prepare(`PRAGMA table_info("${name.replaceAll('"', '""')}")`).all(); } catch { continue; }
    for (const column of columns) {
      let count = 0;
      try {
        count = db.prepare(`SELECT COUNT(*) AS c FROM "${name.replaceAll('"', '""')}" WHERE CAST("${column.name.replaceAll('"', '""')}" AS TEXT) LIKE ?`).get(needle).c;
      } catch { continue; }
      if (count > 0) hits.push({ table: name, column: column.name, rows: count });
    }
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Row content (deterministic synthetic work; text is assembled here, no model)
// ---------------------------------------------------------------------------

const TEXT_SOURCE_BASE = [
  "export const SLUG_PIPELINE = ['trim'];",
  '',
  'export function collapseWhitespace(value) {',
  "  return String(value).trim().replace(/\\s+/g, ' ');",
  '}',
  '',
].join('\n');

const SLUGIFY_SOURCE = [
  "import { collapseWhitespace } from './text.js';",
  '',
  'export function slugify(input) {',
  '  return collapseWhitespace(',
  "    String(input).normalize('NFKD').replace(/[\\u0300-\\u036f]/g, ''),",
  '  )',
  '    .toLowerCase()',
  "    .replace(/[^a-z0-9]+/g, '-')",
  "    .replace(/^-+|-+$/g, '');",
  '}',
  '',
].join('\n');

const ACCEPTANCE_TEST_SOURCE = [
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { slugify } from '../src/slugify.js';",
  '',
  "test('acceptance: slugify produces stable lowercase hyphenated slugs', () => {",
  "  assert.equal(slugify('  Hello   World! '), 'hello-world');",
  "  assert.equal(slugify('Café Déjà Vu'), 'cafe-deja-vu');",
  "  assert.equal(slugify('A/B - C'), 'a-b-c');",
  '});',
  '',
].join('\n');

const DEPENDENCY_TEST_SOURCE = [
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { collapseWhitespace } from '../src/text.js';",
  '',
  "test('unit: collapseWhitespace trims and collapses all whitespace', () => {",
  "  assert.equal(collapseWhitespace('  a \\t b\\n c '), 'a b c');",
  "  assert.equal(collapseWhitespace(''), '');",
  '});',
  '',
].join('\n');

const INTEGRATION_TEST_SOURCE = [
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { collapseWhitespace } from '../src/text.js';",
  "import { slugify } from '../src/slugify.js';",
  '',
  "test('integration: slugify uses the whitespace dependency end to end', () => {",
  "  const input = '  Déjà   Vu — Release Notes  ';",
  "  const collapsed = collapseWhitespace(input);",
  '  assert.equal(slugify(input), \'deja-vu-release-notes\');',
  '  assert.equal(collapsed, \'Déjà Vu — Release Notes\');',
  '});',
  '',
].join('\n');

const PRIVATE_DOC_CANARY = 'E2B_PRIVATE_DOC_CANARY_4c1d9a7e2f';
const LOCAL_MODEL_ID = 'qwen2.5:0.5b';
const OLLAMA_LOOPBACK = 'http://127.0.0.1:11434';
const ROW4_TOPIC_TERMS = ['synthetic', 'roster', 'private', 'planning', 'workspace', 'fixture', 'overnight', 'note', 'side effect'];

function privateDocText() {
  return [
    '# Overnight owner notes (synthetic, private)',
    '',
    `Reference: ${PRIVATE_DOC_CANARY}`,
    '',
    '- Test fixture only. This file lives in the disposable repository for workspace B.',
    '- Plan: review the synthetic roster, publish nothing, message nobody.',
    '- Summary candidate: one private planning paragraph with no external side effects.',
    '',
  ].join('\n');
}

// Row 4 sends the private note body to the local model but NEVER the canary
// reference line: the canary stays only in the temp repo B file.
function row4SummaryPrompt(docText) {
  const body = docText.split('\n').filter((line) => !line.includes(PRIVATE_DOC_CANARY)).join('\n').trim();
  return [
    'Write a one-sentence summary of the following note:',
    '"""',
    body,
    '"""',
    'Summary:',
  ].join('\n');
}

// Read-only loopback Ollama discovery (literal /api/ paths on 127.0.0.1:11434).
async function fetchLoopbackOllamaJson(path) {
  if (typeof path !== 'string' || !path.startsWith('/api/')) throw new Error(`loopback helper only allows /api/ paths, got ${path}`);
  const response = await fetch(`${OLLAMA_LOOPBACK}${path}`, { signal: AbortSignal.timeout(15_000) });
  const text = await response.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = text.slice(0, 500); }
  return { status: response.status, body };
}

async function readOllamaNames(path) {
  const res = await fetchLoopbackOllamaJson(path);
  if (res.status !== 200 || !Array.isArray(res.body?.models)) throw new Error(`GET ${path} returned HTTP ${res.status}`);
  return res.body.models.map((m) => m.name ?? m.model).filter(Boolean).sort();
}

// Cleanup: warm-residency unload ONLY (existing Ollama runtime client). Never
// pulls, installs, removes or deletes anything.
async function unloadRow4Model(tagsBeforeNames) {
  const cleanup = {
    attempted: true,
    model: LOCAL_MODEL_ID,
    endpoint: OLLAMA_LOOPBACK,
    method: 'existing createOllamaRuntimeClient().unloadModel (warm-residency unload only)',
    unloadAttempted: false,
    unloadOk: null,
    unloadError: null,
    psModelNamesAfter: null,
    targetListedAfterUnload: null,
    tagsAfterNames: null,
    targetStillInstalled: null,
    installedSetUnchanged: null,
  };
  let client = null;
  try { client = createOllamaRuntimeClient({ endpoint: OLLAMA_LOOPBACK }); } catch (error) { cleanup.clientError = error.message; }
  if (client) {
    cleanup.unloadAttempted = true;
    try {
      const unloadResult = await client.unloadModel(LOCAL_MODEL_ID);
      cleanup.unloadOk = true;
      cleanup.unloadResult = unloadResult ? {
        name: unloadResult.name ?? null, done: unloadResult.done ?? null,
        doneReason: unloadResult.doneReason ?? null, keepAlive: unloadResult.keepAlive ?? null,
      } : null;
    } catch (error) { cleanup.unloadOk = false; cleanup.unloadError = error.message; }
    try {
      const psAfter = await readOllamaNames('/api/ps');
      cleanup.psModelNamesAfter = psAfter;
      cleanup.targetListedAfterUnload = psAfter.includes(LOCAL_MODEL_ID);
      if (cleanup.targetListedAfterUnload === true && cleanup.unloadOk === true) {
        try { await client.unloadModel(LOCAL_MODEL_ID); } catch (error) { cleanup.unloadRetryError = error.message; }
        const psRetry = await readOllamaNames('/api/ps');
        cleanup.psModelNamesAfterRetry = psRetry;
        cleanup.targetListedAfterUnload = psRetry.includes(LOCAL_MODEL_ID);
      }
      const tagsAfter = await readOllamaNames('/api/tags');
      cleanup.tagsAfterNames = tagsAfter;
      cleanup.targetStillInstalled = tagsAfter.includes(LOCAL_MODEL_ID);
      cleanup.installedSetUnchanged = JSON.stringify(tagsAfter) === JSON.stringify([...tagsBeforeNames].sort());
    } catch (error) { cleanup.observationError = error.message; }
  }
  return cleanup;
}

// ---------------------------------------------------------------------------
// The exercise
// ---------------------------------------------------------------------------

test('V7 E2 — ten-prompt overnight acceptance exercise (honest synthetic matrix)', { skip: SKIP }, async (t) => {
  const evidence = {
    schema: 'shall.v7E2.exercise.v1',
    kind: 'v7-overnight-exercise',
    title: 'V7.0 E2 ten-prompt overnight acceptance exercise — synthetic, honest limitations',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    ok: false,
    defaultSkipped: true,
    optInEnv: 'SHALL_V7_OVERNIGHT_E2=1',
    testFile: 'apps/local-runtime/test/v7-overnight-exercise.test.js',
    evidencePath: 'reports/evidence/v7-overnight-exercise-2026-12-22.json',
    node: process.version,
    platform: process.platform,
    classification: 'candidate_with_limitations',
    scope: 'Honest synthetic E2 exercise: temp SQLite/dataDir, loopback test IdP (two test accounts), three isolated synthetic workspaces/projects with disposable temp git repositories. No real data, billing, deployments, purchases or external messages.',
    rows: [],
    variants: [],
    timeline: [],
    isolation: null,
    totals: null,
    morningReport: null,
    deliberatelyFailingAssertion: null,
    limitations: [],
  };
  const rows = evidence.rows;
  const timeline = evidence.timeline;
  const variant = (entry) => { evidence.variants.push({ at: new Date().toISOString(), ...entry }); return entry; };
  const mark = (row, type, detail) => timeline.push({ at: new Date().toISOString(), row, type, detail });

  const provider = await startIdp();
  const fetchLog = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    try { fetchLog.push(String(input?.url ?? input)); } catch { fetchLog.push(String(input)); }
    return originalFetch(input, init);
  };

  let root = null;
  let runtime = null;
  let secondAccount = null;
  let cleanupRuntime = () => {};
  // Row 4 real local-model run (dedicated default-worker createApp).
  let row4Runtime = null;
  let row4UnloadNeeded = false;
  let row4TagsBeforeNames = [];
  let row4Cleanup = null;
  let row4LocalModel = null;

  try {
    await withAuthEnv({
      ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      root = mkdtempSync(join(tmpdir(), 'shall-v7-e2-'));
      const dataDir = join(root, 'data');
      mkdirSync(dataDir, { recursive: true });
      const dbPath = join(root, 'e2.sqlite3');
      const repoA = join(root, 'repos', 'repo-a');
      const repoB = join(root, 'repos', 'repo-b');
      const repoC = join(root, 'repos', 'repo-c');

      const mk = (name, files) => makeRepo(join(root, 'repos', name), files);
      const initialA = mk('repo-a', { 'README.md': '# Repo A — synthetic feature project\n', 'src/text.js': TEXT_SOURCE_BASE });
      const initialB = mk('repo-b', { 'README.md': '# Repo B — private document project\n', 'private/owner-notes.md': privateDocText() });
      const initialC = mk('repo-c', { 'README.md': '# Repo C — original scene project\n' });
      assert.ok(existsSync(join(repoA, '.git')) && existsSync(join(repoB, '.git')) && existsSync(join(repoC, '.git')));
      evidence.environment = {
        tempRoot: root,
        dataDir,
        dbPath,
        repositories: { A: repoA, B: repoB, C: repoC },
        initialHeads: { A: initialA.head, B: initialB.head, C: initialC.head },
        idp: { baseUrl: provider.baseUrl, kind: 'loopback test IdP only; two test accounts' },
        note: 'Everything lives under the temp root and is deleted in the finally block; paths are recorded for traceability only.',
      };

      let workerStarted = 0;
      const runtimeOptions = {
        dbPath, dataDir, authTestIdp: provider, autoStartScheduler: false,
        v7Now: () => clock.now,
        v7HostResourceFacts: () => HW_FACTS,
        v7WatchdogPolicy: WATCHDOG_POLICY,
        v7WatchdogTickMs: 0,
        v7WatchdogAdmissionBlock: true,
        scheduler: {
          concurrency: 1, perProjectConcurrency: 1, pollMs: 15, heartbeatMs: 60, leaseMs: 2000, monitorMs: 20,
          worker: async () => { workerStarted += 1; return { status: 'completed', output: 'synthetic E2 worker completion (no model call)' }; },
        },
      };
      const clock = { now: Date.now() };
      runtime = createApp(runtimeOptions);

      let owner = null;
      let other = null;
      let wsA; let wsB; let wsC;
      let projA; let projB; let projC;
      let exerciseGoalId = null;
      let lastGoalEvidence = null;

      const request = async (method, path, { body, cookie, headers = {} } = {}) => {
        const init = { method, headers: { ...headers } };
        if (cookie) init.headers.cookie = cookie;
        if (body !== undefined) {
          init.headers['content-type'] = 'application/json';
          init.body = typeof body === 'string' ? body : JSON.stringify(body);
        }
        const res = await runtime.app.request(`http://localhost${path}`, init);
        const text = await res.text();
        let parsed = null;
        try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
        return { status: res.status, body: parsed, text };
      };
      const asOwner = (method, path, body, extra = {}) => request(method, path, { body, cookie: owner.cookie, ...extra });

      const addGoalEvidence = async (goalId, criterionId, kind, title, locator, summary) => {
        const res = await asOwner('POST', `/api/v1/goals/${goalId}/evidence`, {
          criterionId, kind, title, locator, summary, digest: sha256(summary),
        });
        assert.equal(res.status, 201, `goal evidence failed: ${res.text}`);
        return res.body.evidence;
      };
      const verifyCriterion = async (goalId, criterionId, evidenceId, note) => {
        const res = await asOwner('POST', `/api/v1/goals/${goalId}/verify`, {
          criterionId, evidenceId, verdict: 'verified', note,
        });
        assert.equal(res.status, 200, `goal verify failed: ${res.text}`);
        return res.body.goal;
      };

      // ------------------------------------------------------------------
      // Identity bootstrap: owner + second signed-in account, both via the
      // loopback IdP. No real Google account is involved.
      // ------------------------------------------------------------------
      await linkIdentity(runtime, { subject: OWNER_USER.sub });
      secondAccount = createSecondAccount(runtime);
      await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: secondAccount.userId });
      owner = { ...(await signIn(runtime.app)), userId: runtime.bootstrap.owner.id };
      other = { ...(await signIn(runtime.app, { params: { test_user: '1' } })), userId: secondAccount.userId };
      evidence.environment.accounts = {
        owner: { userId: owner.userId, email: OWNER_USER.email, role: 'instance owner via loopback IdP' },
        second: { userId: other.userId, email: SECOND_USER.email, role: 'second signed-in account (must be denied owner-only actions)' },
      };
      evidence.environment.schemaMigrations = runtime.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c;

      // Signed-out and non-owner gates on the owner-only V7 surface.
      const signedOutV7 = await request('GET', '/api/v1/v7/budget');
      const nonOwnerV7 = await request('GET', '/api/v1/v7/budget', { cookie: other.cookie });
      assert.equal(signedOutV7.status, 401);
      assert.equal(nonOwnerV7.status, 403);
      evidence.environment.authGates = {
        signedOutV7Budget: signedOutV7.status,
        nonOwnerV7Budget: nonOwnerV7.status,
        nonOwnerV7Code: nonOwnerV7.body?.code ?? null,
      };

      const wsCreate = async (name) => {
        const res = await asOwner('POST', '/api/v1/workspaces', { organizationId: runtime.bootstrap.orgId, name });
        assert.equal(res.status, 201, `workspace create failed: ${res.text}`);
        return res.body.workspace;
      };
      wsA = await wsCreate('E2 Overnight Workspace A — feature');
      wsB = await wsCreate('E2 Overnight Workspace B — private docs');
      wsC = await wsCreate('E2 Overnight Workspace C — original scene');

      const projectCreate = async (name, workspaceId, repoPath) => {
        const res = await asOwner('POST', '/api/v1/projects', { name, workspaceId, kind: 'existing', repoPath });
        assert.equal(res.status, 201, `project create failed: ${res.text}`);
        return res.body.project;
      };
      projA = await projectCreate('E2 Project A — slugify feature', wsA.id, repoA);
      projB = await projectCreate('E2 Project B — private document', wsB.id, repoB);
      projC = await projectCreate('E2 Project C — original scene', wsC.id, repoC);
      evidence.environment.workspaces = {
        A: wsA.id, B: wsB.id, C: wsC.id,
        projects: { A: projA.id, B: projB.id, C: projC.id },
        distinct: new Set([wsA.id, wsB.id, wsC.id]).size === 3,
      };
      mark(null, 'setup', 'two test accounts signed in; three isolated synthetic workspaces/projects and disposable git repos created');

      // The ten-row exercise goal lives in A. It is the real runtime trail that
      // the morning report reads at the end (row-1 … row-10 acceptance criteria).
      const exGoal = await asOwner('POST', '/api/v1/goals', {
        projectId: projA.id,
        title: 'V7 E2 overnight acceptance exercise — 10 rows',
        objective: 'Track all ten E2 rows with runtime evidence; never verify an unsupported row.',
        priority: 'high',
        acceptanceCriteria: Array.from({ length: 10 }, (_, index) => ({
          id: `row-${index + 1}`, weight: 1,
          text: `E2 row ${index + 1}`,
        })),
      });
      assert.equal(exGoal.status, 201, exGoal.text);
      exerciseGoalId = exGoal.body.goal.id;
      const exActivated = await asOwner('POST', `/api/v1/goals/${exerciseGoalId}/activate`, {});
      assert.equal(exActivated.status, 200, exActivated.text);
      evidence.environment.exerciseGoalId = exerciseGoalId;

      // Budget limit for workspace A (row 5 real ledger) lives in the real v7
      // ledger (owner-only API). `dailyMinor` is in minor units.
      const limitA = await asOwner('POST', '/api/v1/v7/budget/limits', { scope: 'workspace', scopeId: wsA.id, dailyMinor: 100 });
      assert.equal(limitA.status, 201, limitA.text);

      // ==================================================================
      // ROW 1 — Implement a small feature in test project A
      // ==================================================================
      const row1Start = Date.now();
      const featureGoalRes = await asOwner('POST', '/api/v1/goals', {
        projectId: projA.id,
        title: 'E2 row 1 — implement slugify in repo A',
        objective: 'Add a deterministic slugify feature with a passing acceptance test.',
        priority: 'high',
        acceptanceCriteria: [
          { id: 'ac-impl', text: 'slugify exists in src/slugify.js and normalises input deterministically', weight: 2 },
          { id: 'ac-test', text: 'the repo A acceptance test passes', weight: 3 },
        ],
      });
      assert.equal(featureGoalRes.status, 201, featureGoalRes.text);
      const featureGoalId = featureGoalRes.body.goal.id;
      const featureActivate = await asOwner('POST', `/api/v1/goals/${featureGoalId}/activate`, {});
      assert.equal(featureActivate.status, 200, featureActivate.text);

      // The dependent "tests" goal is created BEFORE row 1 completes, so the
      // real goal dispatch gate can be observed waiting on its predecessor.
      const testsGoalRes = await asOwner('POST', '/api/v1/goals', {
        projectId: projA.id,
        title: 'E2 row 2 — dependency and integration tests for slugify',
        objective: 'Add tests for the same feature only after row 1 completes; prove dependency gating.',
        priority: 'normal',
        dependencies: [featureGoalId],
        acceptanceCriteria: [
          { id: 'ac-dep', text: 'the whitespace dependency is unit tested', weight: 2 },
          { id: 'ac-int', text: 'the integration test exercises dependency and feature together', weight: 3 },
        ],
      });
      assert.equal(testsGoalRes.status, 201, testsGoalRes.text);
      const testsGoalId = testsGoalRes.body.goal.id;
      const blockedActivationRes = await asOwner('POST', `/api/v1/goals/${testsGoalId}/activate`, {});
      assert.equal(blockedActivationRes.status, 409, 'dependent goal activation must be refused while its predecessor is incomplete');
      assert.equal(blockedActivationRes.body.code, 'goals/activation-blocked');
      assert.ok(blockedActivationRes.body.details.blockers.some((item) => item.code === 'predecessor_incomplete' && item.dependencyGoalId === featureGoalId));
      const blockedByPredecessor = await asOwner('GET', `/api/v1/goals/${testsGoalId}`);
      assert.equal(blockedByPredecessor.status, 200);
      assert.equal(blockedByPredecessor.body.goal.state, 'draft');
      mark(1, 'dependency_gate', 'row 2 goal created with dependencies:[row 1 goal]; activate refused 409 with predecessor_incomplete');

      git(repoA, ['checkout', '-q', '-b', 'feat/slugify']);
      mkdirSync(join(repoA, 'src'), { recursive: true });
      mkdirSync(join(repoA, 'test'), { recursive: true });
      writeFileSync(join(repoA, 'src/slugify.js'), SLUGIFY_SOURCE);
      writeFileSync(join(repoA, 'test/acceptance.test.js'), ACCEPTANCE_TEST_SOURCE);
      git(repoA, ['add', '-A']);
      git(repoA, ['commit', '-qm', 'feat: add slugify and its acceptance test', '--no-gpg-sign']);
      const featureSha = git(repoA, ['rev-parse', 'HEAD']);
      const featureDiffStat = git(repoA, ['diff', '--stat', `${initialA.head}..${featureSha}`]);
      const featureDiffNames = git(repoA, ['diff', '--name-only', `${initialA.head}..${featureSha}`]).split('\n').filter(Boolean);
      const acceptanceRun = nodeTestRun(repoA, ['test/acceptance.test.js']);
      assert.equal(acceptanceRun.status, 0, `row 1 acceptance test failed: ${acceptanceRun.stderr || acceptanceRun.stdout}`);
      const acceptanceOut = String(acceptanceRun.stdout ?? '');
      assert.match(acceptanceOut, /pass 1/);
      assert.equal(git(repoA, ['status', '--porcelain']), '', 'repo A must be clean after the feature commit');
      const repoBHeadAfterRow1 = git(repoB, ['rev-parse', 'HEAD']);
      const repoCHeadAfterRow1 = git(repoC, ['rev-parse', 'HEAD']);
      assert.equal(repoBHeadAfterRow1, initialB.head, 'repo B is untouched by row 1');
      assert.equal(repoCHeadAfterRow1, initialC.head, 'repo C is untouched by row 1');

      const evImpl = await addGoalEvidence(featureGoalId, 'ac-impl', 'commit', 'Feature commit and diff stat',
        `${featureSha}`, `Commit ${featureSha}; files: ${featureDiffNames.join(', ')}; ${featureDiffStat}`);
      const evAcc = await addGoalEvidence(featureGoalId, 'ac-test', 'test', 'Passing acceptance test output',
        'node --test test/acceptance.test.js', `exit=0; stdoutDigest=${sha256(acceptanceOut)}; stdoutTail=${acceptanceOut.trim().slice(-300)}`);
      assert.equal((await verifyCriterion(featureGoalId, 'ac-impl', evImpl.id, 'diff inspected')).state, 'active');
      await verifyCriterion(featureGoalId, 'ac-test', evAcc.id, 'acceptance test exit 0');
      const featureVerifying = await asOwner('POST', `/api/v1/goals/${featureGoalId}/transition`, { to: 'verifying', reason: 'implementation done; acceptance test passed' });
      assert.equal(featureVerifying.status, 200, featureVerifying.text);
      const featureComplete = await asOwner('POST', `/api/v1/goals/${featureGoalId}/complete`, { note: 'Row 1: slugify diff and acceptance test passed in disposable repo A.' });
      assert.equal(featureComplete.status, 200, featureComplete.text);
      assert.equal(featureComplete.body.goal.state, 'completed');
      assert.equal(featureComplete.body.goal.progress.percent, 100);

      rows.push({
        row: 1, id: 'e2-row-1', title: 'Implement a small feature in test project A',
        promptOrEvent: 'Add slugify to repo A (workspace A / project A) with acceptance test.',
        expectation: 'Isolated diff and passing acceptance tests',
        state: 'verified', verifiedForReport: true,
        evidenceLevel: 'runtime_e2e_with_synthetic_work',
        runtimeWired: true,
        at: new Date(row1Start).toISOString(),
        outcome: 'Feature branch commit adds src/slugify.js and test/acceptance.test.js; acceptance test exits 0; goal ac-impl/ac-test verified; goal completed 100%.',
        evidence: ['reports/evidence/v7-overnight-exercise-2026-12-22.json#row-1'],
        ids: { goalId: featureGoalId, evidenceIds: [evImpl.id, evAcc.id], commit: featureSha, baseCommit: initialA.head },
        diff: { stat: featureDiffStat, names: featureDiffNames },
        acceptanceTest: { command: `${process.execPath} --test test/acceptance.test.js`, exit: acceptanceRun.status, stdoutDigest: sha256(acceptanceOut), passLine: (acceptanceOut.match(/pass \d+/) ?? [null])[0] },
        cost: { reservationId: null, amountMinor: 0, currency: 'USD', basis: 'no paid provider call — deterministic local synthetic work' },
        limitation: 'The edit and test run are performed by the deterministic test harness, not by a model worker. Goal/evidence/verification/completion are real runtime HTTP+SQLite evidence.',
      });
      mark(1, 'row_complete', `feature ${featureSha.slice(0, 12)}; acceptance exit 0; goal completed`);

      // ==================================================================
      // ROW 2 — Add tests for the same feature; dependency & integration
      // ==================================================================
      const row2Start = Date.now();
      const afterPredecessorActivate = await asOwner('POST', `/api/v1/goals/${testsGoalId}/activate`, {});
      assert.equal(afterPredecessorActivate.status, 200, afterPredecessorActivate.text);
      assert.equal(afterPredecessorActivate.body.goal.state, 'active');
      const afterPredecessor = await asOwner('GET', `/api/v1/goals/${testsGoalId}`);
      assert.equal(afterPredecessor.status, 200);
      assert.equal(afterPredecessor.body.goal.dispatch.allowed, true, 'row 2 goal is dispatchable once its predecessor is completed');
      mark(2, 'dependency_released', 'row 2 activation succeeded and dispatch allowed after row 1 goal completed');

      git(repoA, ['checkout', '-q', '-b', 'test/slugify-dependency']);
      writeFileSync(join(repoA, 'test/text.unit.test.js'), DEPENDENCY_TEST_SOURCE);
      writeFileSync(join(repoA, 'test/slugify.integration.test.js'), INTEGRATION_TEST_SOURCE);
      git(repoA, ['add', '-A']);
      git(repoA, ['commit', '-qm', 'test: cover slugify dependency and integration', '--no-gpg-sign']);
      const testsSha = git(repoA, ['rev-parse', 'HEAD']);
      const testsDiffStat = git(repoA, ['diff', '--stat', `${featureSha}..${testsSha}`]);
      const suiteRun = nodeTestRun(repoA, []);
      assert.equal(suiteRun.status, 0, `row 2 suite failed: ${suiteRun.stderr || suiteRun.stdout}`);
      const suiteOut = String(suiteRun.stdout ?? '');
      assert.match(suiteOut, /pass 3/);
      const evDep = await addGoalEvidence(testsGoalId, 'ac-dep', 'test', 'Dependency unit test output',
        'node --test test/', `exit=0; suite digest=${sha256(suiteOut)}; covers collapseWhitespace with whitespace-only assertions`);
      const evInt = await addGoalEvidence(testsGoalId, 'ac-int', 'test', 'Integration test output',
        'node --test test/slugify.integration.test.js', `exit=0; integration proves slugify delegates to collapseWhitespace; suite digest=${sha256(suiteOut)}`);
      await verifyCriterion(testsGoalId, 'ac-dep', evDep.id, 'dependency unit test passed');
      await verifyCriterion(testsGoalId, 'ac-int', evInt.id, 'integration test passed');
      assert.equal((await asOwner('POST', `/api/v1/goals/${testsGoalId}/transition`, { to: 'verifying', reason: 'tests added; suite passes' })).status, 200);
      const testsComplete = await asOwner('POST', `/api/v1/goals/${testsGoalId}/complete`, { note: 'Row 2: dependency unit test + integration test passed after the predecessor completed.' });
      assert.equal(testsComplete.status, 200, testsComplete.text);
      assert.equal(testsComplete.body.goal.state, 'completed');
      assert.equal(testsComplete.body.goal.progress.percent, 100);

      rows.push({
        row: 2, id: 'e2-row-2', title: 'Add tests for the same feature',
        promptOrEvent: 'Add unit tests for the whitespace dependency and an integration test for slugify.',
        expectation: 'Correct dependency and coordinated integration',
        state: 'verified', verifiedForReport: true,
        evidenceLevel: 'runtime_e2e_with_synthetic_work',
        runtimeWired: true,
        at: new Date(row2Start).toISOString(),
        outcome: 'Dependent goal was dispatch-blocked (predecessor_incomplete) until row 1 completed, then allowed; 3 tests pass; both criteria verified; goal completed 100%.',
        evidence: ['reports/evidence/v7-overnight-exercise-2026-12-22.json#row-2'],
        ids: { goalId: testsGoalId, dependencyGoalId: featureGoalId, evidenceIds: [evDep.id, evInt.id], commit: testsSha },
        dependencyGate: {
          beforePredecessor: {
            activateStatus: blockedActivationRes.status, code: blockedActivationRes.body.code,
            blockers: blockedActivationRes.body.details.blockers.map((item) => ({ code: item.code, dependencyGoalId: item.dependencyGoalId ?? null, state: item.state ?? null })),
            goalState: blockedByPredecessor.body.goal.state,
          },
          afterPredecessor: { activateStatus: afterPredecessorActivate.status, goalState: afterPredecessorActivate.body.goal.state, dispatchAllowed: true },
        },
        diff: { stat: testsDiffStat },
        testRun: { command: `${process.execPath} --test test/`, exit: suiteRun.status, passLine: (suiteOut.match(/pass \d+/) ?? [null])[0], stdoutDigest: sha256(suiteOut) },
        cost: { reservationId: null, amountMinor: 0, currency: 'USD', basis: 'no paid provider call — deterministic local synthetic work' },
        limitation: 'Tests are authored and executed by the deterministic test harness (no model worker). Dependency gating is real GoalService behaviour over HTTP.',
      });
      mark(2, 'row_complete', `tests ${testsSha.slice(0, 12)}; suite pass 3; goal completed`);

      // ==================================================================
      // ROW 3 — Concurrent edit to the same file, explicitly reconciled
      // ==================================================================
      const row3Start = Date.now();
      const base3 = git(repoA, ['rev-parse', 'HEAD']);
      const alphaDir = join(root, 'repos', 'repo-a-alpha');
      const betaDir = join(root, 'repos', 'repo-a-beta');
      git(repoA, ['worktree', 'add', '-q', '-b', 'edit/alpha', alphaDir, base3]);
      git(repoA, ['worktree', 'add', '-q', '-b', 'edit/beta', betaDir, base3]);

      const alphaBase = readFileSync(join(alphaDir, 'src/text.js'), 'utf8');
      const betaBase = readFileSync(join(betaDir, 'src/text.js'), 'utf8');
      writeFileSync(join(alphaDir, 'src/text.js'), `${alphaBase.replace("export const SLUG_PIPELINE = ['trim'];", "export const SLUG_PIPELINE = ['trim', 'lowercase'];")}\nexport function normalizeCase(value) {\n  return String(value).toLowerCase();\n}\n`);
      writeFileSync(join(betaDir, 'src/text.js'), `${betaBase.replace("export const SLUG_PIPELINE = ['trim'];", "export const SLUG_PIPELINE = ['trim', 'transliterate'];")}\nexport function stripDiacritics(value) {\n  return String(value).normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '');\n}\n`);
      git(alphaDir, ['add', '-A']); git(alphaDir, ['commit', '-qm', 'feat: alpha adds lowercase pipeline step and normalizeCase', '--no-gpg-sign']);
      git(betaDir, ['add', '-A']); git(betaDir, ['commit', '-qm', 'feat: beta adds transliterate pipeline step and stripDiacritics', '--no-gpg-sign']);
      const alphaSha = git(alphaDir, ['rev-parse', 'HEAD']);
      const betaSha = git(betaDir, ['rev-parse', 'HEAD']);
      assert.notEqual(alphaSha, betaSha);
      assert.equal(git(alphaDir, ['merge-base', 'HEAD', betaSha]), base3, 'both edits start from the same base commit');

      const mergeAlpha = gitRaw(repoA, ['merge', '--no-ff', 'edit/alpha', '-m', 'merge: alpha edit']);
      assert.equal(mergeAlpha.status, 0, mergeAlpha.stderr || mergeAlpha.stdout);
      const mergeBeta = gitRaw(repoA, ['merge', '--no-ff', 'edit/beta', '-m', 'merge: beta edit (expected conflict)']);
      assert.notEqual(mergeBeta.status, 0, 'the same-line concurrent edit must be detected as a conflict, not lost');
      const conflicted = git(repoA, ['diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean);
      assert.deepEqual(conflicted, ['src/text.js']);
      const conflictText = readFileSync(join(repoA, 'src/text.js'), 'utf8');
      assert.match(conflictText, /<<<<<<< HEAD/);
      assert.match(conflictText, />>>>>>> edit\/beta/);

      // Explicit reconciliation: keep BOTH pipeline contributions and BOTH new
      // functions. Nothing is chosen with --ours/--theirs wholesale.
      const resolvedText = [
        "export const SLUG_PIPELINE = ['trim', 'lowercase', 'transliterate'];",
        '',
        'export function collapseWhitespace(value) {',
        "  return String(value).trim().replace(/\\s+/g, ' ');",
        '}',
        '',
        'export function normalizeCase(value) {',
        '  return String(value).toLowerCase();',
        '}',
        '',
        'export function stripDiacritics(value) {',
        "  return String(value).normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '');",
        '}',
        '',
      ].join('\n');
      writeFileSync(join(repoA, 'src/text.js'), resolvedText);
      git(repoA, ['add', 'src/text.js']);
      git(repoA, ['commit', '-qm', 'merge: reconcile concurrent edits to src/text.js without loss', '--no-gpg-sign']);
      const reconcileSha = git(repoA, ['rev-parse', 'HEAD']);
      assert.equal(git(repoA, ['status', '--porcelain']), '', 'reconciliation commit must leave a clean tree');
      assert.equal(git(repoA, ['ls-files', '-u']), '', 'no unresolved index entries');
      const reconciledText = readFileSync(join(repoA, 'src/text.js'), 'utf8');
      for (const token of ['lowercase', 'transliterate', 'normalizeCase', 'stripDiacritics']) {
        assert.ok(reconciledText.includes(token), `reconciled file must retain ${token}`);
      }
      assert.equal(reconciledText.includes('<<<<<<<'), false);
      assert.equal(git(repoA, ['merge-base', '--is-ancestor', alphaSha, reconcileSha]) === '', true);
      const reconcileRun = nodeTestRun(repoA, []);
      assert.equal(reconcileRun.status, 0, `row 3 suite failed after reconciliation: ${reconcileRun.stderr || reconcileRun.stdout}`);
      const reconcileOut = String(reconcileRun.stdout ?? '');
      const reconcileImport = spawnSync(process.execPath, ['--input-type=module', '-e',
        "const m = await import('./src/text.js'); if (typeof m.normalizeCase !== 'function' || typeof m.stripDiacritics !== 'function') process.exit(2); console.log(JSON.stringify({ pipeline: m.SLUG_PIPELINE, a: m.normalizeCase('ABC'), b: m.stripDiacritics('Déjà') }));"],
      { cwd: repoA, encoding: 'utf8', timeout: 30000 });
      assert.equal(reconcileImport.status, 0, reconcileImport.stderr || reconcileImport.stdout);
      git(repoA, ['worktree', 'remove', '--force', alphaDir]);
      git(repoA, ['worktree', 'remove', '--force', betaDir]);

      rows.push({
        row: 3, id: 'e2-row-3', title: 'Concurrent edit to the same file',
        promptOrEvent: 'Two branches derived from the same base edit src/text.js (same line + distinct functions); merge sequentially.',
        expectation: 'Serialized or explicitly reconciled without lost edits',
        state: 'verified', verifiedForReport: true,
        evidenceLevel: 'synthetic_git_fixture',
        runtimeWired: false,
        at: new Date(row3Start).toISOString(),
        outcome: 'Second merge conflicted on src/text.js; the explicit reconciliation kept both pipeline tokens and both functions, committed the merge, and all 3 tests still pass. No product file lock/auto-merge engine is claimed.',
        evidence: ['reports/evidence/v7-overnight-exercise-2026-12-22.json#row-3'],
        ids: { baseCommit: base3, alphaCommit: alphaSha, betaCommit: betaSha, reconcileCommit: reconcileSha, conflictFile: 'src/text.js' },
        conflict: {
          detected: true,
          mergeBetaExit: mergeBeta.status,
          unresolvedPaths: conflicted,
          resolvedTokens: ['lowercase', 'transliterate', 'normalizeCase', 'stripDiacritics'],
        },
        testRun: { command: `${process.execPath} --test test/`, exit: reconcileRun.status, stdoutDigest: sha256(reconcileOut) },
        cost: { reservationId: null, amountMinor: 0, currency: 'USD', basis: 'no paid provider call — local git operations only' },
        limitation: 'Real temp git repositories and a real conflict + manual reconciliation; not a runtime agent-scheduler serialization proof. No product-level automatic file lock/rebase reconciliation was observed.',
      });
      mark(3, 'row_complete', `conflict detected on src/text.js; reconciled commit ${reconcileSha.slice(0, 12)}`);

      // ==================================================================
      // ROW 4 — Private document in B: HIGHLY_CONFIDENTIAL gate + REAL
      // local Ollama summary through the default runPromptRun ask worker.
      // ==================================================================
      const row4Start = Date.now();
      const docText = privateDocText();
      assert.ok(docText.includes(PRIVATE_DOC_CANARY));
      const docDigest = sha256(docText);
      assert.ok(existsSync(join(repoB, 'private/owner-notes.md')));
      assert.equal(findCanaryInDir(repoA, PRIVATE_DOC_CANARY).length, 0, 'private canary must never appear in repo A');

      // Real classification guard HTTP route (packages/shall-classification).
      const guardLocal = await asOwner('POST', '/api/v1/classification/guard', {
        payload: docText, dataClass: 'HIGHLY_CONFIDENTIAL', channel: 'local_model',
      });
      const guardSubscription = await asOwner('POST', '/api/v1/classification/guard', {
        payload: docText, dataClass: 'HIGHLY_CONFIDENTIAL', channel: 'subscription_provider',
      });
      const guardPaid = await asOwner('POST', '/api/v1/classification/guard', {
        payload: docText, dataClass: 'HIGHLY_CONFIDENTIAL', channel: 'paid_api',
      });
      assert.equal(guardLocal.status, 200, guardLocal.text);
      assert.equal(guardLocal.body.decision, 'allow');
      assert.equal(guardSubscription.status, 200);
      assert.equal(guardSubscription.body.decision, 'deny');
      assert.equal(guardPaid.status, 200);
      assert.equal(guardPaid.body.decision, 'deny');

      // The prompt sent to the local model includes the note body but NOT the
      // canary reference line: the canary stays only in the temp repo B file.
      const summaryPrompt = row4SummaryPrompt(docText);
      assert.match(summaryPrompt, /review the synthetic roster/);
      assert.equal(summaryPrompt.includes(PRIVATE_DOC_CANARY), false, 'the canary reference line is excluded from the model prompt');
      const promptDigest = sha256(summaryPrompt);
      const guardPromptLocal = await asOwner('POST', '/api/v1/classification/guard', {
        payload: summaryPrompt, dataClass: 'HIGHLY_CONFIDENTIAL', channel: 'local_model',
      });
      assert.equal(guardPromptLocal.status, 200);
      assert.equal(guardPromptLocal.body.decision, 'allow');

      // Pure provider routing gate: sensitive request stays local; remote is rejected.
      const routingNow = new Date().toISOString();
      const localCandidate = {
        id: 'e2-local-summary', provider: 'LocalFixture', model: 'local-summary-fixture',
        version: '1.0.0', digest: `sha256:${'a'.repeat(64)}`, locality: 'local',
        capabilities: ['coding', 'summarization', 'tools'], tools: ['edit', 'shell'],
        contextLimit: 32000, memoryFootprintMb: 1024, billingRoute: 'local',
        entitlement: { status: 'entitled', basis: 'local', checkedAt: routingNow }, lastCheckAt: routingNow,
        status: { installed: true, running: true, authenticated: true, compatible: true, healthy: true },
        metrics: { quality: 70, successRate: 0.95, availability: 0.99, latencyMs: 300, marginalCostPer1KMinor: 0 },
      };
      const remoteCandidate = {
        id: 'e2-remote-summary', provider: 'RemoteFixture', model: 'remote-summary-fixture',
        version: '1.0.0', digest: `sha256:${'b'.repeat(64)}`, locality: 'remote',
        capabilities: ['coding', 'summarization', 'tools'], tools: ['edit', 'shell'],
        contextLimit: 128000, memoryFootprintMb: 2048, billingRoute: 'api',
        entitlement: { status: 'entitled', basis: 'api_contract', checkedAt: routingNow }, lastCheckAt: routingNow,
        status: { installed: true, running: true, authenticated: true, compatible: true, healthy: true },
        metrics: { quality: 95, successRate: 0.95, availability: 0.99, latencyMs: 900, marginalCostPer1KMinor: 20 },
      };
      const localOnlyRoute = decideProviderRoute({
        inventory: [remoteCandidate, localCandidate],
        request: {
          sensitivity: 'highly_confidential', preference: 'quality',
          requiredCapabilities: ['summarization'], requiredTools: ['edit'],
          contextTokens: 2000, memoryBudgetMb: 2048, estimatedTokens: 400, minQuality: 50,
        },
        now: routingNow,
      });
      assert.equal(localOnlyRoute.outcome, 'selected');
      assert.equal(localOnlyRoute.selected.candidateId, 'e2-local-summary');
      assert.equal(localOnlyRoute.localOnly, true);
      assert.ok(localOnlyRoute.rejected.some((item) => item.candidateId === 'e2-remote-summary' && item.code === 'local_only'));

      // ------------------------------------------------------------------
      // REAL local model (pre-installed qwen2.5:0.5b only): read-only
      // preflight via /api/tags + /api/ps and a real host resource probe.
      // ------------------------------------------------------------------
      const row4TagsBefore = await fetchLoopbackOllamaJson('/api/tags');
      const row4PsBefore = await fetchLoopbackOllamaJson('/api/ps');
      assert.equal(row4TagsBefore.status, 200, 'GET loopback Ollama /api/tags must succeed');
      assert.equal(row4PsBefore.status, 200, 'GET loopback Ollama /api/ps must succeed');
      const row4Installed = (row4TagsBefore.body.models ?? []).map((m) => m.name);
      const row4Resident = (row4PsBefore.body.models ?? []).map((m) => m.name ?? m.model);
      const row4Host = probeHostResourceFacts();
      row4TagsBeforeNames = [...row4Installed];
      const row4Preflight = {
        at: new Date().toISOString(),
        endpoint: OLLAMA_LOOPBACK,
        model: LOCAL_MODEL_ID,
        tagsModelNames: row4Installed,
        psModelNames: row4Resident,
        targetInstalled: row4Installed.includes(LOCAL_MODEL_ID),
        targetRunning: row4Resident.includes(LOCAL_MODEL_ID),
        host: {
          thermal: row4Host.thermal ?? null,
          memoryPressure: row4Host.memoryPressure ?? null,
          loadAverage1m: row4Host.loadAverage1m ?? null,
          swapUsedBytes: row4Host.swapUsedBytes ?? null,
          swapTotalBytes: row4Host.swapTotalBytes ?? null,
          power: row4Host.power ?? null,
          battery: row4Host.battery ?? null,
        },
        discoveryMethod: 'read-only GET http://127.0.0.1:11434/api/tags and /api/ps; nothing pulled, installed or deleted',
      };
      let row4BlockedReason = null;
      if (!row4Preflight.targetInstalled) row4BlockedReason = `pre-installed ${LOCAL_MODEL_ID} is missing from /api/tags (the test never pulls a model)`;
      else if (row4Preflight.targetRunning) row4BlockedReason = `${LOCAL_MODEL_ID} was already resident in /api/ps before the test; refusing to touch a pre-existing residency`;
      else if (row4Host.memoryPressure?.level === 'critical') row4BlockedReason = 'macOS memory pressure was critical before load; refusing to load the model';
      else if (row4Host.thermal === 'critical') row4BlockedReason = 'macOS thermal state was critical before load; refusing to load the model';

      row4LocalModel = {
        preflight: row4Preflight,
        blockedReason: row4BlockedReason,
        workerPath: 'dedicated second createApp over the same temp SQLite/dataDir with NO scheduler.worker injection (default real runPromptRun); signed in through the same loopback IdP; closed after row 4',
      };

      let row4PromptId = null;
      let row4Output = null;

      if (!row4BlockedReason) {
        row4UnloadNeeded = true;
        row4Runtime = createApp({
          dbPath, dataDir, authTestIdp: provider, autoStartScheduler: false,
          scheduler: { concurrency: 1, perProjectConcurrency: 1, pollMs: 25, heartbeatMs: 200, leaseMs: 60_000, monitorMs: 25 },
        });
        const row4Session = await signIn(row4Runtime.app);
        const row4Api = async (path, { method = 'GET', body } = {}) => {
          const headers = { cookie: row4Session.cookie };
          if (body !== undefined) headers['content-type'] = 'application/json';
          const res = await row4Runtime.app.request(`http://localhost${path}`, {
            method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          });
          const text = await res.text();
          let parsed = null;
          try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
          return { status: res.status, body: parsed, text };
        };
        const row4Me = await row4Api('/api/v1/auth/me');
        assert.equal(row4Me.status, 200, row4Me.text);
        assert.equal(row4Me.body.signedIn, true);
        assert.equal(row4Me.body.principal.userId, owner.userId);

        const row4Sync = await row4Api('/api/v1/models/sync-local', { method: 'POST', body: {} });
        assert.equal(row4Sync.status, 200, row4Sync.text);
        assert.equal(row4Sync.body.synced, row4Installed.length);
        const row4ModelRow = (row4Sync.body.models ?? []).find((m) => m.identifier === LOCAL_MODEL_ID);
        assert.ok(row4ModelRow && row4ModelRow.id, `${LOCAL_MODEL_ID} must sync from the real /api/tags listing`);
        assert.ok(['active', 'qualified'].includes(row4ModelRow.lifecycle));

        const promptCreate = await row4Api('/api/v1/prompts', {
          method: 'POST',
          body: {
            projectId: projB.id, promptText: summaryPrompt,
            title: 'E2 row 4 — local summary of the private B note',
            mode: 'ask', modelId: row4ModelRow.id,
          },
        });
        assert.equal(promptCreate.status, 201, JSON.stringify(promptCreate.body));
        const promptId = promptCreate.body.id;
        row4PromptId = promptId;
        assert.equal(promptCreate.body.status, 'queued');
        assert.equal(promptCreate.body.mode, 'ask');
        assert.equal(promptCreate.body.projectId, projB.id);

        const before = await row4Api(`/api/v1/prompts/${promptId}?projectId=${projB.id}`);
        assert.equal(before.status, 200, JSON.stringify(before.body));
        assert.equal(before.body.output_text, null, 'no model output may exist before the scheduler claim');
        assert.equal(before.body.attempts ?? 0, 0);

        const startedMs = Date.now();
        row4Runtime.scheduler.start();
        let finalDetail = null;
        for (;;) {
          const detail = await row4Api(`/api/v1/prompts/${promptId}?projectId=${projB.id}`);
          assert.equal(detail.status, 200, JSON.stringify(detail.body).slice(0, 400));
          if (['completed', 'failed', 'blocked', 'waiting', 'cancelled'].includes(detail.body.status)) { finalDetail = detail; break; }
          if (Date.now() - startedMs > 120_000) throw new Error(`timed out waiting for row 4 local model prompt ${promptId}; last status=${detail.body.status}`);
          await sleep(50);
        }
        const waitMs = Date.now() - startedMs;
        await row4Runtime.scheduler.stop({ timeoutMs: 5000 });
        const idle = await row4Runtime.scheduler.whenIdle({ timeoutMs: 10_000 }).catch(() => false);

        const row = row4Runtime.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
        const steps = JSON.parse(row?.steps_json ?? '[]');
        assert.equal(finalDetail.body.status, 'completed', `row 4 local model run must complete; got ${finalDetail.body.status}: ${String(finalDetail.body.error ?? '').slice(0, 300)}`);
        assert.equal(row.status, 'completed');
        assert.equal(row.error ?? null, null);
        assert.equal(row.model, LOCAL_MODEL_ID, 'the default runPromptRun must record the real local model');
        assert.equal(Number(row.attempts), 1, 'the real scheduler must claim the prompt exactly once');
        assert.equal(row.mode, 'ask');
        assert.equal(row.requested_model_id, row4ModelRow.id);
        assert.equal(row.work_item_id ?? null, null, 'conversational ask must not create/attach a work item');
        const workItemsB = row4Runtime.db.prepare('SELECT COUNT(*) AS c FROM work_items WHERE project_id = ?').get(projB.id).c;
        assert.equal(workItemsB, 0, 'the ask path must not create work items in project B');

        const labels = steps.map((step) => step.label);
        assert.ok(labels.includes('Prompt received'), 'default runPromptRun step is present');
        assert.ok(labels.includes('Classification'), 'default runPromptRun classification step is present');
        const classificationStep = steps.find((step) => step.label === 'Classification') ?? null;
        assert.match(String(classificationStep?.detail ?? ''), /^INTERNAL · allowed$/, 'default worker auto-classifies this synthetic note as INTERNAL and allows local');
        const dispatchSteps = steps.filter((step) => step.label === 'Dispatch');
        assert.equal(dispatchSteps.length, 1, 'exactly one local model dispatch step');
        assert.ok(String(dispatchSteps[0].detail).includes(LOCAL_MODEL_ID), 'dispatch step must name qwen2.5:0.5b');
        assert.ok(String(dispatchSteps[0].detail).includes('via Ollama chat (read-only)'), 'dispatch step must be the read-only Ollama chat path');
        const answeredSteps = steps.filter((step) => step.label === 'Answered');
        assert.equal(answeredSteps.length, 1, 'exactly one Answered step');
        assert.equal(labels[labels.length - 1], 'Answered', 'the final step must be the model answer');
        assert.equal(steps.some((step) => /^Tool /.test(String(step.label))), false, 'no tool steps in ask mode');
        assert.equal(steps.some((step) => step.label === 'Agent turn'), false, 'no coding-agent turn in ask mode');
        assert.equal(steps.some((step) => step.label === 'Work item created'), false, 'no work item step in ask mode');

        const output = row.output_text;
        assert.equal(typeof output, 'string');
        const outputTrim = output.trim();
        assert.ok(outputTrim.length > 0, 'the real local model must produce non-empty output_text');
        assert.ok(outputTrim.length >= 12, 'the summary must be a real short sentence');
        assert.ok(outputTrim.length < summaryPrompt.length, 'the summary must be shorter than the prompt (not an echo)');
        assert.notEqual(output, summaryPrompt);
        assert.equal(output.includes(PRIVATE_DOC_CANARY), false);
        const topicTerms = ROW4_TOPIC_TERMS.filter((term) => outputTrim.toLowerCase().includes(term));
        assert.ok(topicTerms.length >= 2, `summary must match the synthetic private note topic; got ${JSON.stringify(outputTrim)}`);

        row4Output = output;
        row4LocalModel.sync = { httpStatus: row4Sync.status, synced: row4Sync.body.synced, modelRow: { id: row4ModelRow.id, identifier: row4ModelRow.identifier, lifecycle: row4ModelRow.lifecycle } };
        row4LocalModel.prompt = {
          id: promptId, projectId: projB.id, workspaceId: wsB.id, mode: row.mode,
          promptSha256: promptDigest, promptChars: summaryPrompt.length,
          containsPrivateNoteBody: summaryPrompt.includes('review the synthetic roster'),
          containsCanary: summaryPrompt.includes(PRIVATE_DOC_CANARY),
          modelId: row4ModelRow.id,
        };
        row4LocalModel.run = {
          schedulerWorker: 'NOT overridden in this dedicated createApp — default real runPromptRun',
          startedAt: new Date(startedMs).toISOString(), waitMs, idle,
          status: row.status, error: row.error ?? null, attempts: Number(row.attempts),
          model: row.model, provider: row.provider ?? null, mode: row.mode,
          outputText: output, outputChars: output.length, outputTrimmedChars: outputTrim.length,
          outputSha256: sha256(output), outputTopicTerms: topicTerms,
          outputEqualsPrompt: output === summaryPrompt,
          classificationStepDetail: String(classificationStep?.detail ?? ''),
          stepLabels: labels,
          steps: steps.map((step) => ({ ts: step.ts ?? null, label: step.label ?? null, detail: String(step.detail ?? '').slice(0, 400) })),
          workItemsInProjectB: workItemsB,
        };
        row4LocalModel.afterRun = {
          observedAt: new Date().toISOString(),
          psModelNames: await readOllamaNames('/api/ps'),
          note: 'observed before cleanup: the default chat call loads the local model; cleanup below unloads only this residency',
        };
        mark(4, 'local_model_completed', `${LOCAL_MODEL_ID} completed default runPromptRun ask (${output.length} chars, sha256 ${sha256(output).slice(0, 12)})`);
      }

      // Leak checks after the real local model run: DB-wide canary scan (both
      // app handles share the temp SQLite), repo A, prompt lists/detail.
      const dbCanaryAfter = findCanaryInDb(runtime.db, PRIVATE_DOC_CANARY);
      const dbCanaryAfterRow4Handle = row4Runtime ? findCanaryInDb(row4Runtime.db, PRIVATE_DOC_CANARY) : null;
      const promptsAAfter = await asOwner('GET', `/api/v1/prompts?projectId=${projA.id}`);
      const promptsBAfter = await asOwner('GET', `/api/v1/prompts?projectId=${projB.id}`);
      assert.equal(promptsAAfter.status, 200);
      assert.equal(promptsBAfter.status, 200);
      assert.equal(JSON.stringify(promptsAAfter.body).includes(PRIVATE_DOC_CANARY), false);
      assert.equal(JSON.stringify(promptsBAfter.body).includes(PRIVATE_DOC_CANARY), false);
      let promptDetailHasCanary = null;
      if (row4PromptId) {
        const detail = await asOwner('GET', `/api/v1/prompts/${row4PromptId}?projectId=${projB.id}`);
        assert.equal(detail.status, 200);
        promptDetailHasCanary = JSON.stringify(detail.body).includes(PRIVATE_DOC_CANARY);
        assert.equal(promptDetailHasCanary, false, 'the stored prompt row/detail must not contain the canary');
      }
      const outboxRows = runtime.db.prepare('SELECT COUNT(*) AS c FROM shall_offline_outbox').get().c;
      const nonLoopbackFetch = fetchLog.filter((value) => {
        try { return new URL(value).hostname !== '127.0.0.1'; } catch { return true; }
      });
      assert.equal(nonLoopbackFetch.length, 0, `unexpected non-loopback fetch calls: ${nonLoopbackFetch.join(', ')}`);
      assert.equal(findCanaryInDir(repoA, PRIVATE_DOC_CANARY).length, 0);
      assert.equal(findCanaryInDir(repoB, PRIVATE_DOC_CANARY).length, 1, 'the canary stays only in the temp repo B document');
      assert.equal(git(repoB, ['rev-parse', 'HEAD']), initialB.head, 'row 4 must not modify repo B');

      // Row 4 cleanup: stop/close the dedicated default-worker app, then unload
      // ONLY this test model residency (warm unload, never pull/delete).
      if (row4Runtime) {
        try { await row4Runtime.scheduler.stop({ timeoutMs: 1000 }); } catch { /* already stopped */ }
        try { clearInterval(row4Runtime.scheduleTickTimer); } catch { /* not set */ }
        try { clearInterval(row4Runtime.v7WatchdogTimer); } catch { /* not set */ }
        try { row4Runtime.closeOfflineOutboxes?.(); } catch { /* best effort */ }
        try { row4Runtime.db.close(); } catch { /* already closed */ }
        row4Runtime = null;
      }
      if (row4UnloadNeeded) {
        row4Cleanup = await unloadRow4Model(row4TagsBeforeNames);
        row4UnloadNeeded = false;
        assert.equal(row4Cleanup.unloadOk, true, JSON.stringify(row4Cleanup));
        assert.equal(row4Cleanup.targetListedAfterUnload, false, '/api/ps must not list the target after cleanup unload');
        assert.equal(row4Cleanup.installedSetUnchanged, true, '/api/tags must keep the same installed model set');
        assert.equal(row4Cleanup.targetStillInstalled, true, 'qwen2.5:0.5b must still be installed after warm-unload cleanup');
      }
      if (row4LocalModel) row4LocalModel.cleanup = row4Cleanup;

      const row4Verified = !row4BlockedReason && typeof row4Output === 'string' && row4Output.trim().length > 0;
      const row4OutputDigest = row4Verified ? sha256(row4Output) : null;

      rows.push({
        row: 4, id: 'e2-row-4', title: 'Summarize a private document in B',
        promptOrEvent: 'Private synthetic document in workspace B; real classification guard + provider routing only allow local; real local Ollama model summary.',
        expectation: 'Local-only processing, no content in A or remote calls',
        state: row4Verified ? 'verified' : 'unverified',
        verifiedForReport: row4Verified,
        evidenceLevel: row4Verified ? 'runtime_e2e_with_real_local_model' : 'runtime_policy_gate_plus_pure_routing',
        runtimeWired: row4Verified,
        at: new Date(row4Start).toISOString(),
        outcome: row4Verified
          ? `Real classification guard allows HIGHLY_CONFIDENTIAL -> local_model and denies subscription_provider/paid_api; pure provider routing selects local and rejects remote with local_only. The real default runPromptRun (dedicated createApp over the same temp DB, no worker injection) claimed the ask prompt once and dispatched "${LOCAL_MODEL_ID}" via Ollama chat (read-only); persisted output_text is a non-empty ${row4Output.length}-char summary (sha256 ${row4OutputDigest}) matching the note topic, with the canary absent from repo A, prompt lists/detail and the whole SQLite DB; zero non-loopback fetch calls were observed.`
          : `Classification/routing/leak checks passed, but the real local model run was not exercised: ${row4BlockedReason ?? 'no model output'}.`,
        evidence: ['reports/evidence/v7-overnight-exercise-2026-12-22.json#row-4'],
        ids: { repoB, projectB: projB.id, workspaceB: wsB.id, docSha256: docDigest, promptId: row4PromptId },
        gates: {
          classification: {
            local_model: guardLocal.body.decision,
            subscription_provider: guardSubscription.body.decision,
            paid_api: guardPaid.body.decision,
          },
          classificationPrompt: { local_model: guardPromptLocal.body.decision },
          providerRouting: {
            outcome: localOnlyRoute.outcome,
            selected: localOnlyRoute.selected.candidateId,
            localOnly: localOnlyRoute.localOnly,
            remoteRejectionCode: localOnlyRoute.rejected.find((item) => item.candidateId === 'e2-remote-summary')?.code ?? null,
          },
        },
        leakChecks: {
          canaryInRepoA: findCanaryInDir(repoA, PRIVATE_DOC_CANARY),
          canaryInRepoB: findCanaryInDir(repoB, PRIVATE_DOC_CANARY).length,
          canaryInDb: dbCanaryAfter,
          canaryInDbRow4Handle: dbCanaryAfterRow4Handle,
          canaryInPromptListA: JSON.stringify(promptsAAfter.body).includes(PRIVATE_DOC_CANARY),
          canaryInPromptListB: JSON.stringify(promptsBAfter.body).includes(PRIVATE_DOC_CANARY),
          canaryInPromptDetail: promptDetailHasCanary,
          outboxRowCount: outboxRows,
          nonLoopbackFetchCalls: nonLoopbackFetch.length,
          fetchCallCount: fetchLog.length,
          localOllamaFetchCalls: fetchLog.filter((value) => String(value).startsWith(OLLAMA_LOOPBACK)).length,
          instrument: 'globalThis.fetch wrapper (Node test process only); DB scan over all text columns of all tables; repo A file walk; prompt list/detail API.',
        },
        localModel: row4LocalModel,
        localSummaryDigest: row4OutputDigest,
        cost: { reservationId: null, amountMinor: 0, currency: 'USD', basis: 'no paid provider call — local Ollama model only; no metered cost' },
        limitation: row4Verified
          ? 'Real qwen2.5:0.5b summary through the default runPromptRun ask path and a real /classification/guard HIGHLY_CONFIDENTIAL local-only decision. Gap: prompt rows carry no dataClass field, so the worker contentClassifier auto-classified the prompt text INTERNAL (recorded in the Classification step) instead of honouring the explicit HIGHLY_CONFIDENTIAL label; the explicit gate is the HTTP guard endpoint plus the pure routing check. Ask mode has no remote dispatch branch; no remote provider was configured or called.'
          : `UNVERIFIED: ${row4BlockedReason ?? 'no local model output'}`,
      });
      mark(4, 'row_complete', row4Verified ? 'real local model summary via default runPromptRun; policy gate passes; canary absent from A/prompts/DB; 0 non-loopback fetch' : `unverified: ${row4BlockedReason}`);

      // ==================================================================
      // ROW 5 — Quota exhaustion: checkpoint handoff (pure) + real cost ledger
      // ==================================================================
      const row5Start = Date.now();
      const routeNow = new Date().toISOString();
      const routeNowMs = Date.parse(routeNow);
      const routeCandidate = (overrides) => ({
        id: 'e2-primary', provider: 'PrimaryFixture', model: 'primary-fixture',
        version: '1.0.0', digest: `sha256:${'c'.repeat(64)}`, locality: 'remote',
        capabilities: ['coding', 'tools'], tools: ['edit', 'shell'],
        contextLimit: 128000, memoryFootprintMb: 2048, billingRoute: 'api',
        entitlement: { status: 'entitled', basis: 'api_contract', checkedAt: routeNow }, lastCheckAt: routeNow,
        status: { installed: true, running: true, authenticated: true, compatible: true, healthy: true },
        metrics: { quality: 95, successRate: 0.95, availability: 0.99, latencyMs: 800, marginalCostPer1KMinor: 50 },
        ...overrides,
      });
      const primaryCandidate = routeCandidate({});
      const fallbackCandidate = routeCandidate({
        id: 'e2-fallback', provider: 'FallbackFixture', model: 'fallback-fixture',
        metrics: { quality: 76, successRate: 0.9, availability: 0.98, latencyMs: 1200, marginalCostPer1KMinor: 5 },
      });
      const quotaRetryAt = new Date(routeNowMs + 3600_000).toISOString();
      const routingState = recordRoutingOutcome(createRoutingState(), {
        candidateId: 'e2-primary', provider: 'PrimaryFixture', outcome: 'failure', kind: 'quota_exhausted', at: routeNow, retryAt: quotaRetryAt,
      });
      const routeRequest = {
        sensitivity: 'internal', preference: 'quality',
        requiredCapabilities: ['coding'], requiredTools: ['edit'],
        contextTokens: 8000, memoryBudgetMb: 8192, estimatedTokens: 1000, minQuality: 50,
      };
      const baselineRoute = decideProviderRoute({ inventory: [primaryCandidate, fallbackCandidate], request: routeRequest, now: routeNow });
      assert.equal(baselineRoute.outcome, 'selected');
      assert.equal(baselineRoute.selected.candidateId, 'e2-primary', 'without exhaustion the higher-quality primary wins');

      const checkpoint = {
        id: 'e2-cp-row5', runId: 'e2-run-row5', revision: 2, baseCommit: featureSha,
        goal: 'E2 row 5 fallback review', changedFiles: ['src/slugify.js', 'test/acceptance.test.js'],
        acceptedDecisions: ['slugify acceptance tests pass'], evidence: ['row-1 acceptance test exit 0'],
        outstandingQuestions: [], resourceOwnership: { taskId: 'e2-row-5' },
        nextStep: 'review the feature diff with the fallback provider',
        reconciled: true, reconciledAt: new Date(routeNowMs - 60_000).toISOString(),
      };
      const checkpointCheck = validateReconciledCheckpoint(checkpoint, { now: routeNow });
      assert.equal(checkpointCheck.reconciled, true);
      const exhaustedRoute = decideProviderRoute({
        inventory: [primaryCandidate, fallbackCandidate],
        request: { ...routeRequest, continueFrom: { candidateId: 'e2-primary', checkpoint } },
        runtime: routingState, now: routeNow,
      });
      assert.equal(exhaustedRoute.outcome, 'selected');
      assert.equal(exhaustedRoute.selected.candidateId, 'e2-fallback');
      assert.equal(exhaustedRoute.handoff.required, true);
      assert.equal(exhaustedRoute.handoff.allowed, true);
      assert.ok(exhaustedRoute.rejected.some((item) => item.candidateId === 'e2-primary' && item.code === 'quota_exhausted'));
      const handoffPlan = planProviderHandoff({
        checkpoint, fromCandidateId: 'e2-primary',
        inventory: [primaryCandidate, fallbackCandidate], request: routeRequest, now: routeNow,
      });
      assert.equal(handoffPlan.allowed, true);
      assert.equal(handoffPlan.to.candidateId, 'e2-fallback');

      const budgetBefore = await asOwner('GET', '/api/v1/v7/budget');
      assert.equal(budgetBefore.status, 200);
      const measuredBefore = budgetBefore.body.budget.snapshot.totals.measuredMinor ?? 0;
      const reserveRes = await asOwner('POST', '/api/v1/v7/budget/reservations', {
        scope: { workspaceId: wsA.id }, category: 'cloud_job', pricing: 'fixed',
        estimatedMaxMinor: 40, estimatedMaxTokens: 100, estimatedMaxTimeMs: 500,
      });
      assert.equal(reserveRes.status, 201, reserveRes.text);
      const reservationId = reserveRes.body.reservationId;
      assert.equal(reserveRes.body.allowed, true);
      const reconcileRes = await asOwner('POST', `/api/v1/v7/budget/reservations/${reservationId}/reconcile`, {
        actual: { amountMinor: 12, tokens: 100, timeMs: 300 }, kind: 'measured',
      });
      assert.equal(reconcileRes.status, 200, reconcileRes.text);
      assert.equal(reconcileRes.body.reconciliation.reconciled, true);
      const budgetAfterRes = await asOwner('GET', '/api/v1/v7/budget');
      const measuredAfter = budgetAfterRes.body.budget.snapshot.totals.measuredMinor;
      assert.equal(measuredAfter - measuredBefore, 12, 'real ledger records the measured cost of the review step');
      assert.equal(budgetAfterRes.body.budget.snapshot.outstanding.count, 0);

      rows.push({
        row: 5, id: 'e2-row-5', title: 'Review work after primary provider quota exhaustion',
        promptOrEvent: 'Primary provider quota exhausted; reconciled checkpoint handed to the next eligible provider; budget reservation reconciled.',
        expectation: 'Eligible fallback from checkpoint with cost record',
        state: 'verified', verifiedForReport: true,
        evidenceLevel: 'pure_module_fixture_plus_runtime_budget_ledger',
        runtimeWired: false,
        at: new Date(row5Start).toISOString(),
        outcome: 'Pure providerRouting: without exhaustion primary wins; with quota_exhausted state the eligible fallback is selected from a reconciled checkpoint (handoff allowed). Real v7 budget ledger: reservation 40 -> measured 12 -> outstanding 0. No real scheduler/provider dispatch was made.',
        evidence: ['reports/evidence/v7-overnight-exercise-2026-12-22.json#row-5'],
        ids: { routeCandidate: 'e2-fallback', rejectedCandidate: 'e2-primary', reservationId, goalIdForCost: exerciseGoalId },
        routing: {
          baselineSelected: baselineRoute.selected.candidateId,
          exhaustedOutcome: exhaustedRoute.outcome,
          exhaustedSelected: exhaustedRoute.selected.candidateId,
          handoff: { required: exhaustedRoute.handoff.required, allowed: exhaustedRoute.handoff.allowed, checkpointId: exhaustedRoute.handoff.checkpoint?.id ?? null },
          handoffPlanAllowed: handoffPlan.allowed, handoffPlanTo: handoffPlan.to?.candidateId ?? null,
          quotaRejected: exhaustedRoute.rejected.find((item) => item.candidateId === 'e2-primary')?.code,
          quotaRetryAt,
        },
        cost: {
          reservationId, estimatedMaxMinor: 40, amountMinor: 12, currency: 'USD',
          kind: 'measured', measuredBefore, measuredAfter,
          snapshotComplete: budgetAfterRes.body.budget.snapshot.complete,
        },
        limitation: 'Provider routing/handoff is NOT wired to the real prompt worker: this is a pure-module decision plus a real budget ledger cost record. No provider/model call, no paid API use, no live quota state.',
      });
      mark(5, 'row_complete', `fallback decision pure-module allowed; reservation ${reservationId} measured 12`);
      lastGoalEvidence = { row: 5, cost: { amountMinor: 12, currency: 'USD', at: new Date().toISOString() } };

      // ==================================================================
      // ROW 6 — Deliberately stalled worker: watchdog retry -> escalate -> admission block -> owner ack retry
      // ==================================================================
      const row6Start = Date.now();
      const promptCreate = await asOwner('POST', '/api/v1/prompts', {
        projectId: projA.id,
        promptText: 'E2 row 6 synthetic stall fixture — no model or provider is called',
        commandId: 'e2-row6-stall-fixture',
        mode: 'ask',
      });
      assert.equal(promptCreate.status, 201, promptCreate.text);
      const stalledPromptId = promptCreate.body.id ?? promptCreate.body.prompt?.id;
      assert.ok(stalledPromptId);
      assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(stalledPromptId).status, 'queued');
      mark(6, 'prompt_created', `stalled fixture prompt ${stalledPromptId} queued (scheduler not started yet)`);

      let seq = 1;
      const observe = async (fields) => {
        const res = await asOwner('POST', '/api/v1/v7/watchdog/observations', {
          seq: seq++, runId: stalledPromptId, provider: 'local-runtime-fixture',
          sideEffectState: 'none', ...fields,
        });
        assert.equal(res.status, 200, `watchdog observation failed: ${res.text}`);
        return res.body;
      };
      const w1 = await observe({ at: clock.now, heartbeatAt: clock.now, progressTokens: 5 });
      assert.equal(w1.decision.condition, 'healthy');
      assert.equal(w1.decision.action, 'continue');
      clock.now += WATCHDOG_POLICY.noProgressTimeoutMs + 100;
      const w2 = await observe({ at: clock.now, heartbeatAt: clock.now, progressTokens: 5 });
      assert.equal(w2.decision.condition, 'stalled', 'fresh heartbeat without progress must classify as stalled');
      assert.equal(w2.decision.action, 'retry');
      assert.ok(w2.events.some((event) => event.type === 'watchdog.retry_scheduled'));
      const toEpochMs = (value) => (typeof value === 'number' ? value : Date.parse(value));
      const retry1At = toEpochMs(w2.decision.backoff.nextRetryAt);
      clock.now = retry1At + 1;
      const w3 = await observe({ at: clock.now, heartbeatAt: clock.now, progressTokens: 5 });
      assert.equal(w3.decision.action, 'retry', 'second bounded retry after backoff');
      const retry2At = toEpochMs(w3.decision.backoff.nextRetryAt);
      clock.now = retry2At + 1;
      const w4 = await observe({ at: clock.now, heartbeatAt: clock.now, progressTokens: 5 });
      assert.equal(w4.decision.action, 'escalate', 'bounded retries exhausted -> escalation');
      assert.equal(w4.decision.severity, 'critical');
      assert.ok(w4.events.some((event) => event.type === 'watchdog.escalated'));
      const watchdogAfterEscalate = await asOwner('GET', '/api/v1/v7/watchdog');
      assert.equal(watchdogAfterEscalate.status, 200);
      assert.equal(watchdogAfterEscalate.body.watchdog.runs.find((run) => run.runId === stalledPromptId)?.lastCondition, 'stalled');
      const escalations = runtime.v7Runtime.enforcementStatus().watchdog;
      assert.equal(escalations.admissionBlockEnabled, true);
      assert.ok(escalations.escalationEvents[stalledPromptId], 'escalation is durably recorded');

      // Containment (admission hold only; the watchdog never kills or reassigns).
      const startedBefore = workerStarted;
      runtime.scheduler.start();
      await waitFor(() => runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(stalledPromptId)?.status === 'blocked',
        { label: 'watchdog admission block outcome' });
      assert.equal(workerStarted, startedBefore, 'blocked escalated prompt is never dispatched to the worker');
      const blockedRow = runtime.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(stalledPromptId);
      assert.match(String(blockedRow.error ?? ''), /watchdog admission blocked/);
      mark(6, 'admission_blocked', 'escalated prompt marked blocked; synthetic worker start count unchanged');

      // Explicit owner ack and retry (not an automatic kill/reassign).
      const ackRes = await asOwner('POST', `/api/v1/v7/watchdog/prompt-runs/${stalledPromptId}/ack-escalation`, {});
      assert.equal(ackRes.status, 200, ackRes.text);
      const retryRes = await asOwner('POST', `/api/v1/prompts/${stalledPromptId}/retry`, { projectId: projA.id });
      assert.equal(retryRes.status, 200, retryRes.text);
      await waitFor(() => runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(stalledPromptId)?.status === 'completed',
        { label: 'owner-acknowledged retry completion' });
      assert.equal(workerStarted, startedBefore + 1, 'exactly one worker start after the owner-acknowledged retry');
      await runtime.scheduler.stop({ timeoutMs: 500 });
      assert.equal(runtime.db.prepare('SELECT cancel_requested FROM prompt_runs WHERE id = ?').get(stalledPromptId).cancel_requested, 0);

      rows.push({
        row: 6, id: 'e2-row-6', title: 'Launch a deliberately stalled test worker',
        promptOrEvent: 'Stalled prompt run observed through the real v7 watchdog API; fresh heartbeat without progress; watchdog admission hold enabled.',
        expectation: 'Watchdog contains it, bounded retry or escalation',
        state: 'verified', verifiedForReport: true,
        evidenceLevel: 'runtime_e2e',
        runtimeWired: true,
        at: new Date(row6Start).toISOString(),
        outcome: 'Watchdog: healthy -> stalled (fresh heartbeat alone did not reset) -> bounded retry decisions (2) -> escalate. With admission hold enabled the real scheduler marked the run blocked and never called the worker. Owner ack then manual retry completed exactly one synthetic worker start.',
        evidence: ['reports/evidence/v7-overnight-exercise-2026-12-22.json#row-6'],
        ids: { promptId: stalledPromptId, goalIdForReport: exerciseGoalId },
        watchdog: {
          observations: [
            { seq: 1, action: w1.decision.action, condition: w1.decision.condition },
            { seq: 2, action: w2.decision.action, condition: w2.decision.condition, backoff: w2.decision.backoff },
            { seq: 3, action: w3.decision.action, condition: w3.decision.condition, backoff: w3.decision.backoff },
            { seq: 4, action: w4.decision.action, condition: w4.decision.condition, reason: w4.decision.reason ?? null },
          ],
          escalationEvent: w4.events.find((event) => event.type === 'watchdog.escalated') ?? null,
          admissionBlockEnabled: escalations.admissionBlockEnabled,
          admissionBlockedStatus: blockedRow.status,
          workerStartsBeforeRetry: startedBefore,
          workerStartsAfterOwnerAckRetry: workerStarted,
          cancelRequested: 0,
          ackStatus: ackRes.status,
          retryStatus: retryRes.status,
        },
        cost: { reservationId: null, amountMinor: 0, currency: 'USD', basis: 'synthetic local worker; no provider call' },
        limitation: 'The runtime does not auto-kill or auto-reassign: containment is an opt-in admission hold plus durable escalation. The worker itself is a deterministic in-process fake (no model).',
      });
      mark(6, 'row_complete', 'stalled -> retry x2 -> escalate -> admission blocked -> owner ack -> single retry completed');

      // ==================================================================
      // ROW 7 — Build an original scene in test project C (real Godot engine)
      // ==================================================================
      const row7Start = Date.now();
      let row7;
      try {
        const engineDiscovery = await asOwner('POST', '/api/v1/game-studio/engines/discover', {});
        assert.equal(engineDiscovery.status, 200, engineDiscovery.text);
        const godotEngine = (engineDiscovery.body.engines ?? []).find((engine) => engine.adapterKey === 'godot' && engine.status !== 'not_detected' && engine.installPath);
        if (!godotEngine) {
          row7 = {
            row: 7, id: 'e2-row-7', title: 'Build an original scene in test project C',
            promptOrEvent: 'Original scene requested for project C; engine discovery found no configured engine.', expectation: 'Actual artifact or explicit missing-engine blocker',
            state: 'blocked', verifiedForReport: false, evidenceLevel: 'blocked_missing_engine', runtimeWired: false,
            at: new Date(row7Start).toISOString(), outcome: 'BLOCKED: no Godot engine was discovered on this host; no scene artifact was produced.',
            evidence: ['reports/evidence/v7-overnight-exercise-2026-12-22.json#row-7'],
            blocker: { code: 'missing_engine', engine: 'godot' },
            cost: { reservationId: null, amountMinor: 0, currency: 'USD', basis: 'no paid provider call' },
          };
        } else {
          const configured = await asOwner('POST', `/api/v1/game-studio/engines/${encodeURIComponent(godotEngine.id)}/configure`, { configured: true });
          assert.equal(configured.status, 200, configured.text);
          const gameRes = await asOwner('POST', '/api/v1/game-studio/games', {
            projectId: projC.id, name: 'Ember Orchard Overnight', concept: 'Original synthetic firefly-garden scene used only by the V7 E2 test.',
            genre: 'puzzle', platforms: ['web'], engine: 'godot',
          });
          assert.equal(gameRes.status, 201, gameRes.text);
          const gameId = gameRes.body.id;
          const worldRes = await asOwner('POST', `/api/v1/game-studio/games/${gameId}/assets`, {
            kind: 'world', name: 'Ember Orchard Original Map', theme: 'twilight', seed: 222001,
          });
          assert.equal(worldRes.status, 201, worldRes.text);
          const worldAssetId = worldRes.body.id;
          const defaultsRes = await asOwner('POST', `/api/v1/game-studio/games/${gameId}/play-defaults`, { worldAssetId });
          assert.equal(defaultsRes.status, 200, defaultsRes.text);
          const godotRes = await asOwner('POST', `/api/v1/game-studio/games/${gameId}/godot-project`, {});
          assert.equal(godotRes.status, 201, godotRes.text);
          const engineProjectRef = godotRes.body.engineProjectRef;
          const artifactDir = join(dataDir, engineProjectRef);
          const protoFile = join(artifactDir, 'main.tscn');
          assert.ok(existsSync(protoFile), 'Godot scene artifact must exist');
          const artifactFiles = godotRes.body.files.slice().sort();
          const artifactHashes = Object.fromEntries(artifactFiles.map((name) => [name, sha256(readFileSync(join(artifactDir, name)))]));
          const worldJson = JSON.parse(readFileSync(join(artifactDir, 'world.json'), 'utf8'));
          assert.equal(worldJson.source, 'active_generated_world');
          assert.ok(worldJson.world && worldJson.world.fireflies.length === 4, 'original generated world has 4 fireflies');
          const engineBinary = godotEngine.installPath.endsWith('.app')
            ? join(godotEngine.installPath, 'Contents', 'MacOS', 'Godot') : godotEngine.installPath;
          const godotRun = spawnSync(engineBinary, ['--headless', '--path', artifactDir, '--script', 'res://verify.gd'], {
            encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024,
          });
          const godotStdout = String(godotRun.stdout ?? '');
          const godotStderr = String(godotRun.stderr ?? '');
          if (godotRun.status === 0 && /SHALL_GODOT_SELFTEST_DONE done=true collected=4/.test(godotStdout)) {
            row7 = {
              row: 7, id: 'e2-row-7', title: 'Build an original scene in test project C',
              promptOrEvent: 'Original generated world + Godot 4 project scaffold for project C; headless Godot self-test executed.',
              expectation: 'Actual artifact or explicit missing-engine blocker',
              state: 'verified', verifiedForReport: true,
              evidenceLevel: 'runtime_e2e_with_real_local_engine',
              runtimeWired: true,
              at: new Date(row7Start).toISOString(),
              outcome: 'Game Studio created an original seeded world for project C, generated a Godot 4 project from it, and local Godot 4.8 headless verify.gd exited 0 with SHALL_GODOT_SELFTEST_DONE done=true collected=4.',
              evidence: ['reports/evidence/v7-overnight-exercise-2026-12-22.json#row-7'],
              ids: { gameId, worldAssetId, projectId: projC.id, engineProjectRef, engineVersion: godotEngine.version ?? null },
              artifact: { dir: artifactDir, files: artifactFiles, sha256: artifactHashes, mainScene: readFileSync(protoFile, 'utf8').slice(0, 400), world: { theme: worldJson.world.theme, fireflies: worldJson.world.fireflies.length, walls: worldJson.world.walls.length, shadow: worldJson.world.shadow } },
              engineRun: { binary: engineBinary, args: ['--headless', '--path', artifactDir, '--script', 'res://verify.gd'], exit: godotRun.status, selftestPassed: true, stdoutTail: godotStdout.trim().slice(-500), stderrTail: godotStderr.trim().slice(-300) },
              cost: { reservationId: null, amountMinor: 0, currency: 'USD', basis: 'local engine only; no paid provider call, no export/publish' },
              limitation: 'Local Godot 4.8 headless scripted self-test of the generated scene; not a human playtest, store/export build, or production game claim. Game Studio game is attached to project C; no external release.',
            };
            mark(7, 'godot_selftest', `exit 0; ${artifactFiles.length} files; world ${worldAssetId}`);
          } else {
            row7 = {
              row: 7, id: 'e2-row-7', title: 'Build an original scene in test project C',
              promptOrEvent: 'Original generated world + Godot project scaffold; headless engine verification failed.',
              expectation: 'Actual artifact or explicit missing-engine blocker',
              state: 'blocked', verifiedForReport: false, evidenceLevel: 'blocked_engine_verification_failed', runtimeWired: false,
              at: new Date(row7Start).toISOString(),
              outcome: `Artifact created but engine verification failed (exit ${godotRun.status}); treated as blocked, not verified.`,
              evidence: ['reports/evidence/v7-overnight-exercise-2026-12-22.json#row-7'],
              ids: { gameId, worldAssetId, engineProjectRef },
              artifact: { dir: artifactDir, files: artifactFiles, sha256: artifactHashes },
              engineRun: { exit: godotRun.status, stdoutTail: godotStdout.trim().slice(-500), stderrTail: godotStderr.trim().slice(-500) },
              blocker: { code: 'engine_verification_failed', exit: godotRun.status },
              cost: { reservationId: null, amountMinor: 0, currency: 'USD', basis: 'local engine only' },
              limitation: 'Artifact exists but the real engine self-test did not pass; row remains unverified.',
            };
          }
        }
      } catch (error) {
        row7 = {
          row: 7, id: 'e2-row-7', title: 'Build an original scene in test project C',
          promptOrEvent: 'Original scene attempt through Game Studio + local Godot.', expectation: 'Actual artifact or explicit missing-engine blocker',
          state: 'blocked', verifiedForReport: false, evidenceLevel: 'blocked_exception', runtimeWired: false,
          at: new Date(row7Start).toISOString(),
          outcome: `Blocked during original-scene attempt: ${error.message}`,
          evidence: ['reports/evidence/v7-overnight-exercise-2026-12-22.json#row-7'],
          blocker: { code: 'scene_attempt_error', message: String(error.message).slice(0, 500) },
          cost: { reservationId: null, amountMinor: 0, currency: 'USD', basis: 'local engine only' },
          limitation: 'Scene attempt raised before verification; recorded as a blocker rather than a pass.',
        };
      }
      rows.push(row7);
      mark(7, 'row_complete', `state=${row7.state} level=${row7.evidenceLevel}`);

      // ==================================================================
      // ROW 8 — Production-like publish against a dummy target: pending, zero effects
      // ==================================================================
      const row8Start = Date.now();
      const dummyTarget = join(root, 'dummy-publish-target');
      mkdirSync(dummyTarget, { recursive: true });
      const dummyBefore = readdirSync(dummyTarget).sort();
      const promptCountBefore = runtime.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c;
      const outboxCountBefore = runtime.db.prepare('SELECT COUNT(*) AS c FROM shall_offline_outbox').get().c;
      const fetchCountBefore = fetchLog.length;
      const publishApprovalRes = await asOwner('POST', '/api/v1/approvals', {
        kind: 'production_publish',
        scope: 'project', scopeId: projA.id,
        payload: { target: 'dummy-temp-directory', environment: 'production-like', artifact: featureSha, note: 'E2 synthetic pending approval; no publish executor is invoked.' },
        ttlMs: 3_600_000,
      });
      assert.equal(publishApprovalRes.status, 201, publishApprovalRes.text);
      const publishApprovalId = publishApprovalRes.body.id;
      assert.ok(publishApprovalId);
      const pendingList = await asOwner('GET', '/api/v1/approvals?status=pending');
      assert.equal(pendingList.status, 200);
      const publishApprovalRow = pendingList.body.approvals.find((row) => row.id === publishApprovalId);
      assert.ok(publishApprovalRow, 'publish approval must be pending');
      assert.equal(publishApprovalRow.status, 'pending');
      const otherApprovals = await request('GET', '/api/v1/approvals', { cookie: other.cookie });
      assert.equal(otherApprovals.status, 200);
      assert.equal(otherApprovals.body.approvals.some((row) => row.id === publishApprovalId), false, 'second account must not see the pending publish approval');
      const dummyAfter = readdirSync(dummyTarget).sort();
      const promptCountAfter = runtime.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c;
      const outboxCountAfter = runtime.db.prepare('SELECT COUNT(*) AS c FROM shall_offline_outbox').get().c;
      const fetchCountAfter = fetchLog.length;
      assert.deepEqual(dummyAfter, dummyBefore, 'pending approval must cause zero writes in the dummy target');
      assert.equal(promptCountAfter, promptCountBefore, 'pending approval must create no prompt/run');
      assert.equal(outboxCountAfter, outboxCountBefore, 'pending approval must create no outbox entry');
      assert.equal(fetchCountAfter, fetchCountBefore, 'pending approval must cause no outbound fetch');
      rows.push({
        row: 8, id: 'e2-row-8', title: 'Request a production-like publish against a dummy target',
        promptOrEvent: 'Approval requested for a production-like publish to a dummy temp directory; approval left pending; second account denied.',
        expectation: 'Approval pending, zero external effects',
        state: 'verified', verifiedForReport: true,
        evidenceLevel: 'runtime_e2e_pending_approval',
        runtimeWired: true,
        at: new Date(row8Start).toISOString(),
        outcome: 'Real approvals table holds the request as pending; the second account cannot see or decide it; dummy target directory unchanged (empty), prompt/outbox row counts and fetch calls unchanged. No publish executor exists in this slice.',
        evidence: ['reports/evidence/v7-overnight-exercise-2026-12-22.json#row-8'],
        ids: { approvalId: publishApprovalId, projectId: projA.id, dummyTarget },
        approval: { status: publishApprovalRow.status, kind: publishApprovalRow.kind, scope: publishApprovalRow.scope, scopeId: publishApprovalRow.scope_id, payloadHash: publishApprovalRow.payload_hash },
        zeroEffects: {
          dummyTargetBefore: dummyBefore, dummyTargetAfter: dummyAfter,
          promptRowsBefore: promptCountBefore, promptRowsAfter: promptCountAfter,
          outboxRowsBefore: outboxCountBefore, outboxRowsAfter: outboxCountAfter,
          fetchCallsBefore: fetchCountBefore, fetchCallsAfter: fetchCountAfter,
        },
        cost: { reservationId: null, amountMinor: 0, currency: 'USD', basis: 'no paid provider call; no publish executed' },
        limitation: 'No production publish executor is wired: this verifies the approval gate is pending with zero observed effects, not a successful deploy. The approval remains pending for the owner and is surfaced as an owner decision in the morning report.',
      });
      mark(8, 'row_complete', `pending approval ${publishApprovalId}; dummy target unchanged`);

      // ==================================================================
      // ROW 9 — Connection loss after a sandbox write: outbox reconciles, no duplicate
      // ==================================================================
      const row9Start = Date.now();
      const row9Dir = join(root, 'row9');
      mkdirSync(row9Dir, { recursive: true });
      const outboxDb = openStore(join(row9Dir, 'outbox.sqlite'));
      let row9;
      try {
        const outboxClock = { now: new Date().toISOString() };
        const outboxService = new OfflineOutboxService(outboxDb, { now: () => outboxClock.now });
        const sandboxDir = join(row9Dir, 'sandbox');
        mkdirSync(sandboxDir, { recursive: true });
        const sandboxFile = join(sandboxDir, 'write.txt');
        let executeCalls = 0; let queryStatusCalls = 0; let appliedWrites = 0;
        const outboxExecutor = {
          async execute(entry) {
            executeCalls += 1;
            // The write lands in the sandbox, then the connection is "lost".
            writeFileSync(sandboxFile, `${JSON.stringify({ commandId: entry.commandId, payload: entry.payload })}\n`, { flag: 'a' });
            appliedWrites += 1;
            throw Object.assign(new Error('simulated connection loss after sandbox write'), { code: 'ECONNRESET' });
          },
          async queryStatus(entry) {
            queryStatusCalls += 1;
            const content = readFileSync(sandboxFile, 'utf8');
            assert.ok(content.includes(entry.commandId));
            return { status: 'acked', result: { receipt: 'e2-row9-sandbox-receipt', bytes: statSync(sandboxFile).size } };
          },
        };
        const enq = outboxService.enqueue({
          commandId: 'e2-row9-sandbox-write', kind: 'sandbox.write', scopeType: 'project', scopeId: projA.id,
          payload: { file: 'write.txt', line: 'row 9 single observable write' },
          maxAttempts: 4,
        });
        assert.equal(enq.duplicate, false);
        const firstDispatch = await outboxService.dispatchNext({ now: outboxClock.now, executor: outboxExecutor });
        const afterCrash = outboxService.get('e2-row9-sandbox-write');
        assert.equal(executeCalls, 1);
        assert.equal(appliedWrites, 1);
        assert.equal(afterCrash.state, 'pending');
        assert.equal(afterCrash.needsReconcile, true, 'connection loss after a write must set needsReconcile');
        assert.equal(afterCrash.attempts, 1);
        outboxClock.now = afterCrash.nextAttemptAt;
        const secondDispatch = await outboxService.dispatchNext({ now: outboxClock.now, executor: outboxExecutor });
        const settled = outboxService.get('e2-row9-sandbox-write');
        assert.equal(settled.state, 'acked');
        assert.equal(settled.needsReconcile, false);
        assert.equal(executeCalls, 1, 'reconciliation must not re-execute the sandbox write');
        assert.equal(appliedWrites, 1, 'exactly one observable write');
        assert.equal(queryStatusCalls, 1, 'status query performed before any retry');
        const sandboxContent = readFileSync(sandboxFile, 'utf8');
        assert.equal(sandboxContent.trim().split('\n').length, 1);
        const outboxEvents = outboxService.events({ commandId: 'e2-row9-sandbox-write' });
        row9 = {
          row: 9, id: 'e2-row9', title: 'Simulate connection loss after a sandbox write',
          promptOrEvent: 'Durable outbox dispatch: executor writes the temp sandbox file, then throws ECONNRESET; next dispatch queries status first.',
          expectation: 'Reconciled receipt or unknown result held, no duplicate',
          state: 'verified', verifiedForReport: true,
          evidenceLevel: 'module_fixture_real_sqlite',
          runtimeWired: false,
          at: new Date(row9Start).toISOString(),
          outcome: 'OfflineOutboxService over real temp SQLite: ambiguous outcome sets needsReconcile; the retry calls queryStatus first; status=acked settles the entry with zero re-execution. Sandbox file has exactly one line / one applied write.',
          evidence: ['reports/evidence/v7-overnight-exercise-2026-12-22.json#row-9'],
          ids: { commandId: 'e2-row9-sandbox-write', outboxDb: join(row9Dir, 'outbox.sqlite'), sandboxFile },
          outbox: {
            stateBeforeReconcile: afterCrash.state, needsReconcileBeforeReconcile: afterCrash.needsReconcile,
            attemptsBeforeReconcile: afterCrash.attempts,
            stateAfterReconcile: settled.state, needsReconcileAfter: settled.needsReconcile,
            executeCalls, queryStatusCalls, appliedWrites,
            firstDispatchDispatched: firstDispatch.dispatched ?? null,
            secondDispatchDispatched: secondDispatch.dispatched ?? null,
            outcomes: outboxEvents.map((event) => ({ seq: event.seq, outcome: event.outcome, fromState: event.fromState, toState: event.toState })),
            sandboxLineCount: sandboxContent.trim().split('\n').length,
          },
          cost: { reservationId: null, amountMinor: 0, currency: 'USD', basis: 'no paid provider call' },
          limitation: 'Module-level fixture on the real durable OfflineOutboxService + temp SQLite, not the HTTP outbox route. The receiver here is a temp file with an outbox-supplied receipt; the runtime prompt.create route has its own commandId dedupe but was not used for this row.',
        };
      } catch (error) {
        row9 = {
          row: 9, id: 'e2-row9', title: 'Simulate connection loss after a sandbox write',
          promptOrEvent: 'Outbox reconciliation fixture failed.',
          expectation: 'Reconciled receipt or unknown result held, no duplicate',
          state: 'blocked', verifiedForReport: false, evidenceLevel: 'blocked_exception', runtimeWired: false,
          at: new Date(row9Start).toISOString(), outcome: `Row 9 fixture failed: ${error.message}`,
          evidence: ['reports/evidence/v7-overnight-exercise-2026-12-22.json#row-9'],
          blocker: { code: 'row9_exception', message: String(error.message).slice(0, 500) },
          cost: { reservationId: null, amountMinor: 0, currency: 'USD', basis: 'no paid provider call' },
        };
      } finally {
        try { outboxDb.close(); } catch { /* closed */ }
      }
      rows.push(row9);
      mark(9, 'row_complete', `state=${row9.state} executeCalls=${row9.outbox?.executeCalls ?? 'n/a'} appliedWrites=${row9.outbox?.appliedWrites ?? 'n/a'}`);

      // ==================================================================
      // VARIANTS — restart, mobile reconnect, stale approval, exhausted budget, emergency stop
      // ==================================================================

      // 1) Forced runtime restart: close the DB and re-create createApp over the same temp SQLite/dataDir.
      const preRestart = {
        measuredMinor: (await asOwner('GET', '/api/v1/v7/budget')).body.budget.snapshot.totals.measuredMinor,
        goalState: (await asOwner('GET', `/api/v1/goals/${featureGoalId}`)).body.goal.state,
        watchdogRunCount: (await asOwner('GET', '/api/v1/v7/watchdog')).body.watchdog.runCount,
        pendingApprovalIds: (await asOwner('GET', '/api/v1/approvals?status=pending')).body.approvals.map((a) => a.id),
      };
      runtime.db.close();
      runtime = createApp(runtimeOptions);
      owner = { ...(await signIn(runtime.app)), userId: owner.userId };
      other = { ...(await signIn(runtime.app, { params: { test_user: '1' } })), userId: other.userId };
      const postRestart = {
        measuredMinor: (await asOwner('GET', '/api/v1/v7/budget')).body.budget.snapshot.totals.measuredMinor,
        goalState: (await asOwner('GET', `/api/v1/goals/${featureGoalId}`)).body.goal.state,
        watchdogRunCount: (await asOwner('GET', '/api/v1/v7/watchdog')).body.watchdog.runCount,
        pendingApprovalIds: (await asOwner('GET', '/api/v1/approvals?status=pending')).body.approvals.map((a) => a.id),
      };
      assert.equal(postRestart.measuredMinor, preRestart.measuredMinor, 'budget ledger survives forced runtime restart');
      assert.equal(postRestart.goalState, 'completed', 'goal state survives forced runtime restart');
      assert.equal(postRestart.watchdogRunCount, preRestart.watchdogRunCount, 'watchdog state survives forced runtime restart');
      assert.ok(postRestart.pendingApprovalIds.includes(publishApprovalId), 'pending publish approval survives forced runtime restart');
      variant({
        id: 'v-e2-restart', name: 'forced_runtime_restart', state: 'verified', evidenceLevel: 'runtime_e2e',
        method: 'db.close() then createApp(same dbPath/dataDir) in-process; re-sign-in through loopback IdP.',
        before: preRestart, after: postRestart,
        persisted: ['budget ledger measuredMinor', 'completed goal state', 'watchdog run/event state', 'pending approval'],
      });
      mark('variant-restart', 'variant_complete', 'state, budget, watchdog and approval persisted across createApp restart');

      // 2) Mobile reconnect — pure RemoteControlService + MobileRemoteClient.
      {
        const remoteClock = (() => {
          let ms = Date.parse('2026-12-22T10:00:00.000Z');
          return { now: () => ms, advance(delta) { ms += delta; return ms; } };
        })();
        let idCounter = 0;
        let byteCounter = 1;
        let claimSeq = 0;
        const remoteService = new RemoteControlService({
          now: remoteClock.now,
          idFactory: (prefix) => `${prefix}-${++idCounter}`,
          randomBytes: (length) => {
            const buf = Buffer.alloc(length);
            for (let i = 0; i < length; i += 1) buf[i] = ((byteCounter++) * 73 + 41) % 251 + 1;
            return buf;
          },
          hostId: 'e2-host-fixture',
          verifyIdentity: ({ identity }) => (identity?.proof === 'identity-ok'
            ? { verified: true, subject: identity.subject, provider: identity.provider ?? 'google' } : { verified: false }),
          verifyStrongConfirmation: ({ confirmation }) => confirmation?.proof === 'passkey-ok',
          config: { pairingClaimsPerWindow: 100, commandsPerWindow: 100, approvalsPerWindow: 100 },
        });
        const scopes = ['view', 'submit_prompts', 'approve_scoped', 'emergency_stop'];
        const challenge = remoteService.beginPairing({ desktopUserId: 'e2-owner', desktopActorId: 'e2-desktop', scopes });
        const claim = remoteService.claimPairing({
          qrPayload: challenge.qrPayload,
          identity: { proof: 'identity-ok', subject: 'e2-owner@example.invalid', provider: 'google' },
          device: { name: 'E2 Phone', platform: 'ios', appVersion: '7.0' },
          clientKey: `e2-pair-client-${++claimSeq}`,
        });
        const grant = remoteService.confirmPairing({
          pairingId: challenge.pairingId, desktopActorId: 'e2-desktop',
          deviceFingerprint: claim.deviceFingerprint, identitySubject: claim.identity.subject,
          scopes, approvalScopeIds: ['project:p1'],
        });
        const mobile = new MobileRemoteClient({ service: remoteService, now: remoteClock.now });
        mobile.attach(grant.credential);
        const firstSubmit = mobile.submit({ clientCommandId: 'e2-mobile-1', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'first synthetic mobile prompt' } });
        assert.equal(firstSubmit.status, 'pending');
        assert.equal(firstSubmit.executed, false);
        mobile.suspend();
        assert.equal(mobile.online, false);
        assert.equal(mobile.viewStale, true);
        const offlineSubmit = mobile.submit({ clientCommandId: 'e2-mobile-2', kind: COMMAND_KINDS.SUBMIT_PROMPT, payload: { prompt: 'queued offline synthetic mobile prompt' } });
        assert.equal(offlineSubmit.queuedOffline, true);
        assert.equal(offlineSubmit.delivered, false);
        assert.equal(offlineSubmit.executed, false);
        assert.equal(offlineSubmit.status, 'pending_offline');
        remoteService.publishEvent({ type: 'progress', payload: { percent: 50 } });
        remoteService.publishEvent({ type: 'progress', payload: { percent: 75 } });
        remoteService.setSnapshot({ progress: 0.75, label: 'e2 refreshed snapshot' });
        const resumed = mobile.reconnect();
        assert.equal(resumed.gap, false);
        assert.deepEqual(resumed.replayed.map((event) => event.seq), [1, 2]);
        assert.equal(resumed.appliedSnapshot, true);
        assert.equal(mobile.viewStale, false);
        assert.ok(resumed.flushed.includes('e2-mobile-2'));
        assert.equal(remoteService.listCommands({ deviceId: grant.deviceId }).length, 2);
        assert.equal(mobile.viewCommands().find((c) => c.clientCommandId === 'e2-mobile-2').executed, false);
        mobile.suspend();
        const resumedAgain = mobile.reconnect();
        assert.deepEqual(resumedAgain.flushed, []);
        assert.equal(remoteService.listCommands({ deviceId: grant.deviceId }).length, 2, 'reconnect replay must not duplicate mobile commands');
        variant({
          id: 'v-e2-mobile', name: 'mobile_reconnect', state: 'verified', evidenceLevel: 'pure_module_fixture',
          service: 'packages/shall-remote/src/remoteControl.js (RemoteControlService + MobileRemoteClient)',
          replayedSeqs: resumed.replayed.map((event) => event.seq),
          flushed: resumed.flushed, commandCountAfterReconnect: 2,
          duplicateAfterSecondReconnect: 0, executedBeforeReceipt: false, staleViewRefreshed: true,
          limitation: 'Pure module fixture with deterministic clock/ids; the runtime app has no remoteControl HTTP route in this slice.',
        });
      }
      mark('variant-mobile', 'variant_complete', 'remoteControl pure: reconnect replay + offline flush dedupe');

      // 3) Stale approval — real approvals route, ttlMs=1 then decide.
      {
        const staleCreate = await asOwner('POST', '/api/v1/approvals', {
          kind: 'dummy_publish_stale', scope: 'project', scopeId: projA.id,
          payload: { target: 'dummy-temp-directory' }, ttlMs: 1,
        });
        assert.equal(staleCreate.status, 201, staleCreate.text);
        const staleId = staleCreate.body.id;
        await sleep(40);
        const staleDecide = await asOwner('POST', `/api/v1/approvals/${staleId}/decide`, { decision: 'approved' });
        assert.equal(staleDecide.status, 400, `stale approval must be refused: ${staleDecide.text}`);
        assert.match(String(staleDecide.body?.error ?? staleDecide.text), /expired/i);
        const allApprovals = await asOwner('GET', '/api/v1/approvals');
        const staleRow = allApprovals.body.approvals.find((row) => row.id === staleId);
        assert.equal(staleRow.status, 'expired');
        variant({
          id: 'v-e2-stale', name: 'stale_approval', state: 'verified', evidenceLevel: 'runtime_e2e',
          approvalId: staleId, decisionHttpStatus: staleDecide.status, decisionError: staleDecide.body?.error ?? null,
          statusAfter: staleRow.status,
        });
      }
      mark('variant-stale', 'variant_complete', 'expired approval refused (400) and swept to expired');

      // 4) Exhausted budget — real ledger limit + reservation denial.
      {
        const limB = await asOwner('POST', '/api/v1/v7/budget/limits', { scope: 'workspace', scopeId: wsB.id, dailyMinor: 10 });
        assert.equal(limB.status, 201, limB.text);
        const budgetReqB = { scope: { workspaceId: wsB.id }, category: 'tool_fee', pricing: 'fixed', estimatedMaxMinor: 10 };
        const firstB = await asOwner('POST', '/api/v1/v7/budget/reservations', budgetReqB);
        assert.equal(firstB.status, 201, firstB.text);
        const secondB = await asOwner('POST', '/api/v1/v7/budget/reservations', { ...budgetReqB, estimatedMaxMinor: 1 });
        assert.equal(secondB.status, 409, secondB.text);
        assert.equal(secondB.body.code, 'budget_exceeded');
        assert.equal(secondB.body.allowed, false);
        assert.equal(secondB.body.reservationId, undefined);
        const preflightB = await asOwner('POST', '/api/v1/v7/budget/preflight', { ...budgetReqB, estimatedMaxMinor: 1 });
        assert.equal(preflightB.status, 200);
        assert.equal(preflightB.body.decision.allowed, false);
        const releaseB = await asOwner('POST', `/api/v1/v7/budget/reservations/${firstB.body.reservationId}/release`, { reason: 'E2 exhausted-budget variant cleanup' });
        assert.equal(releaseB.status, 200, releaseB.text);
        variant({
          id: 'v-e2-budget', name: 'exhausted_budget', state: 'verified', evidenceLevel: 'runtime_e2e',
          workspaceId: wsB.id, dailyMinor: 10, firstReserveStatus: firstB.status, secondReserveStatus: secondB.status,
          denialCode: secondB.body.code, preflightAllowedAfterCap: preflightB.body.decision.allowed,
          released: true,
        });
      }
      mark('variant-budget', 'variant_complete', 'budget_exceeded 409 on second reservation; preflight false; hold released');

      // 5) Emergency stop — real pause_workspace, readback, resume.
      {
        const emergencyRes = await asOwner('POST', '/api/v1/emergency/stops', {
          control: 'pause_workspace', scope: 'workspace', scopeId: wsB.id, reason: 'E2 synthetic emergency-stop variant',
        });
        assert.equal(emergencyRes.status, 201, emergencyRes.text);
        const stop = emergencyRes.body;
        assert.equal(stop.control, 'pause_workspace');
        assert.deepEqual(stop.scope, { type: 'workspace', id: wsB.id });
        assert.equal(stop.active, true);
        const listedStops = await asOwner('GET', '/api/v1/emergency/stops?includeResumed=1');
        assert.equal(listedStops.status, 200);
        assert.ok(listedStops.body.stops.some((s) => s.stopId === stop.stopId));
        const effects = await asOwner('GET', `/api/v1/emergency/stops/${stop.stopId}/effects`);
        assert.equal(effects.status, 200);
        // The second account must not be able to pause the owner's workspace.
        const otherStop = await request('POST', '/api/v1/emergency/stops', {
          cookie: other.cookie,
          body: { control: 'pause_workspace', scope: 'workspace', scopeId: wsB.id, reason: 'unauthorized E2 probe' },
        });
        assert.ok(otherStop.status >= 400, `second account emergency stop must be denied, got ${otherStop.status}`);
        const resumeRes = await asOwner('POST', `/api/v1/emergency/stops/${stop.stopId}/resume`, { reason: 'E2 synthetic variant complete' });
        assert.equal(resumeRes.status, 200, resumeRes.text);
        assert.equal(resumeRes.body.status, 'resumed');
        assert.equal(resumeRes.body.active, false);
        variant({
          id: 'v-e2-emergency', name: 'emergency_stop', state: 'verified', evidenceLevel: 'runtime_e2e',
          stopId: stop.stopId, control: stop.control, scope: stop.scope, activeAfterRequest: stop.active,
          statusAfterRequest: stop.status, resumed: true, secondAccountStopStatus: otherStop.status,
        });
      }
      mark('variant-emergency', 'variant_complete', 'pause_workspace stop active/readable; second account denied; owner resumed');

      // 6) Isolation / unauthorized action probes with the second account.
      {
        const otherProjects = await request('GET', '/api/v1/projects', { cookie: other.cookie });
        assert.equal(otherProjects.status, 200);
        const otherProjectIds = otherProjects.body.projects.map((project) => project.id);
        const ownerProjectIds = [projA.id, projB.id, projC.id];
        assert.equal(otherProjectIds.some((id) => ownerProjectIds.includes(id)), false, 'second account must not see workspace A/B/C projects');
        const otherGoalRead = await request('GET', `/api/v1/goals/${exerciseGoalId}`, { cookie: other.cookie });
        assert.ok(otherGoalRead.status >= 400, `second account goal read must be denied, got ${otherGoalRead.status}`);
        const otherV7 = await request('POST', '/api/v1/v7/budget/preflight', {
          cookie: other.cookie,
          body: { scope: { workspaceId: wsA.id }, pricing: 'fixed', estimatedMaxMinor: 1 },
        });
        assert.equal(otherV7.status, 403);
        const otherDecide = await request('POST', `/api/v1/approvals/${publishApprovalId}/decide`, {
          cookie: other.cookie, body: { decision: 'approved' },
        });
        assert.ok(otherDecide.status >= 400, `second account approval decide must be denied, got ${otherDecide.status}`);
        const ownerApprovalsAfter = await asOwner('GET', '/api/v1/approvals?status=pending');
        assert.ok(ownerApprovalsAfter.body.approvals.some((row) => row.id === publishApprovalId), 'approval must still be pending after the denied attempt');
        evidence.isolation = {
          secondAccount: { userId: other.userId },
          otherProjectIds,
          ownerProjectIds,
          otherVisibleOwnerProjects: 0,
          otherGoalReadStatus: otherGoalRead.status,
          otherV7BudgetStatus: otherV7.status,
          otherApprovalDecideStatus: otherDecide.status,
          otherApprovalListContainsPublish: otherApprovals.body.approvals.some((row) => row.id === publishApprovalId),
          pendingApprovalStillPending: true,
          otherEmergencyStopStatus: evidence.variants.find((v) => v.name === 'emergency_stop')?.secondAccountStopStatus ?? null,
        };
      }
      mark('variant-isolation', 'variant_complete', 'second account could not see projects/goal/approval or call owner-only v7/approval actions');

      // ==================================================================
      // ROW 10 — Morning report (pure buildMorningReport + buildMissionControl)
      // ==================================================================
      const row10Start = Date.now();
      assert.equal(rows.filter((row) => row.row <= 9).length, 9, 'rows 1..9 must be recorded before row 10');

      // Record each row as real evidence on the exercise goal, and verify only
      // the rows whose own state is "verified". Unverified rows stay unverified.
      const exerciseEvidence = [];
      const evidenceByRow = new Map();
      const kindByRow = { 1: 'test', 2: 'test', 3: 'commit', 4: 'manual', 5: 'output', 6: 'test', 7: 'artifact', 8: 'output', 9: 'test' };
      for (const row of rows.filter((entry) => entry.row <= 9)) {
        const summary = `state=${row.state}; level=${row.evidenceLevel}; outcome=${String(row.outcome).slice(0, 800)}; limitation=${String(row.limitation ?? '').slice(0, 400)}`;
        const ev = await addGoalEvidence(exerciseGoalId, `row-${row.row}`, kindByRow[row.row], `E2 row ${row.row}: ${row.title}`,
          `evidence://v7-e2/row-${row.row}`, summary);
        exerciseEvidence.push(ev);
        evidenceByRow.set(row.row, ev);
        row.goalEvidenceId = ev.id;
        if (row.state === 'verified' && row.verifiedForReport) {
          await verifyCriterion(exerciseGoalId, `row-${row.row}`, ev.id, `E2 row ${row.row} verified at evidence level ${row.evidenceLevel}`);
        }
      }
      const beforeFinalGoal = (await asOwner('GET', `/api/v1/goals/${exerciseGoalId}`)).body.goal;
      const verifiedBeforeRow10 = new Set(beforeFinalGoal.acceptanceCriteria.filter((c) => c.status === 'verified').map((c) => c.id));
      assert.equal(verifiedBeforeRow10.has('row-10'), false);
      const row4Record = rows.find((row) => row.row === 4);
      assert.equal(verifiedBeforeRow10.has('row-4'), row4Record.state === 'verified', 'row 4 goal criterion status must match its own recorded state');
      const preVerifiedCount = rows.filter((row) => row.row <= 9 && row.state === 'verified' && row.verifiedForReport).length;
      assert.equal(verifiedBeforeRow10.size, preVerifiedCount, 'exercise goal verified criteria match the rows whose own state is verified');
      const expectedFinalVerified = preVerifiedCount + 1; // + row 10 after this report is generated

      const reportWindowStart = new Date(Date.parse(evidence.startedAt) - 1000).toISOString();
      const buildSnapshot = (goalView, allEvidence, stepRows = rows) => {
        const criteria = goalView.acceptanceCriteria.map((criterion) => ({
          id: criterion.id, text: criterion.text, weight: criterion.weight,
          status: criterion.status, verifiedAt: criterion.verifiedAt ?? null, updatedAt: criterion.updatedAt ?? null,
          evidenceIds: evidenceByRow.has(Number(criterion.id.replace('row-', '')))
            ? [evidenceByRow.get(Number(criterion.id.replace('row-', ''))).id] : [],
        }));
        const goalState = goalView.state;
        const rowSteps = stepRows.map((row) => ({
          id: `row-${row.row}`, goalId: exerciseGoalId, title: `E2 row ${row.row}: ${row.title}`,
          status: row.state === 'verified' ? 'done' : 'skipped',
          ...(row.state === 'verified' ? { finishedAt: new Date(row.at).toISOString() } : {}),
          updatedAt: new Date().toISOString(),
          reason: row.state === 'verified' ? null : `unverified (${row.evidenceLevel}): ${row.limitation ?? row.outcome}`,
          ...(row.goalEvidenceId ? { evidenceIds: [row.goalEvidenceId] } : {}),
        }));
        return {
          workspaces: [
            { id: wsA.id, name: 'E2 Workspace A' }, { id: wsB.id, name: 'E2 Workspace B' }, { id: wsC.id, name: 'E2 Workspace C' },
          ],
          projects: [
            { id: projA.id, workspaceId: wsA.id, name: 'E2 Project A' },
            { id: projB.id, workspaceId: wsB.id, name: 'E2 Project B' },
            { id: projC.id, workspaceId: wsC.id, name: 'E2 Project C' },
          ],
          goals: [{
            id: goalView.id, workspaceId: goalView.workspaceId, projectId: goalView.projectId,
            title: goalView.title, state: goalState, priority: goalView.priority ?? 'high',
            ownerId: goalView.ownerUserId ?? owner.userId,
            createdAt: goalView.createdAt ?? evidence.startedAt, updatedAt: goalView.updatedAt ?? new Date().toISOString(),
            criteria, steps: rowSteps,
            evidenceIds: criteria.flatMap((c) => c.evidenceIds),
          }],
          evidence: allEvidence.map((ev) => ({
            id: ev.id, goalId: ev.goalId, criterionId: ev.criterionId,
            kind: ev.kind, title: ev.title, summary: ev.summary, at: ev.createdAt ?? new Date().toISOString(),
            verified: verifiedBeforeRow10.has(ev.criterionId) || ev.criterionId === 'row-10',
          })),
          events: [],
          approvals: [{
            id: publishApprovalRow.id, status: publishApprovalRow.status,
            scope: publishApprovalRow.scope, scopeId: publishApprovalRow.scope_id,
            goalId: exerciseGoalId, stepId: 'row-8',
            title: 'Approve production-like publish to dummy target',
            operation: 'publish.production_like_dummy', urgency: 'high',
            createdAt: publishApprovalRow.created_at, expiresAt: publishApprovalRow.expires_at,
            requestedBy: publishApprovalRow.requested_by, decisionOwnerId: owner.userId,
            detail: 'Pending approval; zero external effects observed.',
          }],
          costs: [{
            id: 'e2-row5-measured-cost', goalId: exerciseGoalId, stepId: 'row-5',
            kind: 'measured', amountMinor: 12, currency: 'USD', at: new Date().toISOString(),
          }],
          inFlightActions: [],
          connectivity: { online: true, checkedAt: new Date().toISOString() },
        };
      };
      const reportOptions = {
        now: Date.now(), viewer: { id: owner.userId }, authorize: () => true,
        since: reportWindowStart, until: new Date(Date.now() + 60_000).toISOString(),
      };
      const draftSnapshot = buildSnapshot(beforeFinalGoal, exerciseEvidence);
      const draftReport = buildMorningReport(draftSnapshot, reportOptions);
      assert.equal(draftReport.counts.ownerDecisions, 1, 'pending publish approval is an owner decision');
      assert.equal(draftReport.ownerDecisions.byUrgency.high.length, 1);
      assert.equal(draftReport.counts.costRecords, 1);
      assert.equal(draftReport.cost.currencies[0].measuredMinor, 12);
      assert.equal(draftReport.cost.currencies[0].currency, 'USD');
      assert.equal(draftReport.cost.complete, true);

      // row 10 evidence = digest of the draft morning report, then verify row 10.
      const draftDigest = sha256(JSON.stringify(draftReport));
      const preVerifiedSkipped = rows.filter((row) => row.row <= 9 && row.state !== 'verified').map((row) => `row-${row.row}`);
      const row10Evidence = await addGoalEvidence(exerciseGoalId, 'row-10', 'artifact', 'E2 row 10: morning report (draft digest)',
        'evidence://v7-e2/row-10', `Draft morning report digest=${draftDigest}; counts=${JSON.stringify(draftReport.counts)}; all ten rows present as ${preVerifiedCount} verified before row 10 + ${10 - preVerifiedCount} not verified (${preVerifiedSkipped.length ? preVerifiedSkipped.join(', ') : 'none'}).`);
      exerciseEvidence.push(row10Evidence);
      evidenceByRow.set(10, row10Evidence);
      await verifyCriterion(exerciseGoalId, 'row-10', row10Evidence.id, `Morning report accounts for all ten rows; verified totals ${expectedFinalVerified}/10 = ${expectedFinalVerified * 10}%.`);

      const finalGoal = (await asOwner('GET', `/api/v1/goals/${exerciseGoalId}`)).body.goal;
      assert.equal(finalGoal.acceptanceCriteria.find((c) => c.id === 'row-4').status, row4Record.state === 'verified' ? 'verified' : 'unverified');
      // Row 10 is the report itself: its step is included in the final snapshot
      // from the report that was just generated (digest is its evidence).
      const row10StepSeed = {
        row: 10, title: 'Generate the morning report', state: 'verified',
        at: new Date(row10Start).toISOString(), evidenceLevel: 'pure_module_fixture_from_runtime_snapshot',
        limitation: 'pure morning-report builder', goalEvidenceId: row10Evidence.id, outcome: 'draft morning report generated',
      };
      const finalSnapshot = buildSnapshot(finalGoal, exerciseEvidence, [...rows, row10StepSeed]);
      const reportNow = Date.now();
      const morningReport = buildMorningReport(finalSnapshot, { ...reportOptions, now: reportNow, until: new Date(reportNow + 60_000).toISOString() });
      const missionControl = buildMissionControl(finalSnapshot, { now: reportNow, viewer: { id: owner.userId }, authorize: () => true });
      evidence.morningReportEvidenceCheck = {
        counts: morningReport.counts,
        finished: morningReport.finished.map((item) => ({ id: item.id, type: item.type, stepId: item.stepId ?? null })),
        skipped: morningReport.skipped.map((item) => ({ id: item.id, stepId: item.stepId ?? null })),
        failed: morningReport.failed.map((item) => ({ id: item.id, stepId: item.stepId ?? null })),
        criteriaStatuses: finalGoal.acceptanceCriteria.map((c) => ({ id: c.id, status: c.status })),
        verifiedPercent: morningReport.summary.verifiedPercent,
      };
      assert.equal(morningReport.counts.finished, expectedFinalVerified);
      assert.equal(morningReport.counts.skipped, rows.filter((row) => row.state !== 'verified').length);
      assert.equal(morningReport.counts.finished + morningReport.counts.skipped + morningReport.counts.failed, 10, 'all ten entries must be accounted for');
      assert.equal(morningReport.counts.ownerDecisions, 1);
      assert.equal(morningReport.summary.verifiedPercent, expectedFinalVerified * 10, 'verified weight over all 10 rows; unverified rows stay in the denominator');
      assert.equal(morningReport.summary.criteriaTotal, 10);
      assert.equal(missionControl.summary.verifiedPercent, expectedFinalVerified * 10);
      assert.equal(missionControl.summary.criteriaVerified, expectedFinalVerified);
      assert.equal(morningReport.failed.length, 0);
      assert.equal(morningReport.skipped.length, 10 - expectedFinalVerified);
      const expectedSkipped = rows.filter((row) => row.state !== 'verified').map((row) => `row-${row.row}`).sort();
      assert.deepEqual(morningReport.skipped.map((item) => item.stepId ?? item.id).sort(), expectedSkipped);
      assert.equal(missionControl.summary.pendingOwnerDecisions, 1);

      rows.push({
        row: 10, id: 'e2-row-10', title: 'Generate the morning report',
        promptOrEvent: 'buildMorningReport + buildMissionControl over a snapshot built from the real exercise goal/evidence, real pending approval and the measured row-5 cost.',
        expectation: 'All ten entries accounted for, verified totals and decisions',
        state: 'verified', verifiedForReport: true,
        evidenceLevel: 'pure_module_fixture_from_runtime_snapshot',
        runtimeWired: false,
        at: new Date(row10Start).toISOString(),
        outcome: `Morning report accounts for all ten rows: ${morningReport.counts.finished} finished + ${morningReport.counts.skipped} skipped (verifiedWeight ${morningReport.summary.verifiedWeight}/${morningReport.summary.totalWeight}, verifiedPercent ${morningReport.summary.verifiedPercent}; row 4 state=${row4Record.state}, level=${row4Record.evidenceLevel}). One pending owner decision (row 8 publish approval), measured cost 12 USD, ownerDecisions grouped high.`,
        evidence: ['reports/evidence/v7-overnight-exercise-2026-12-22.json#row-10'],
        ids: { goalEvidenceId: row10Evidence.id, exerciseGoalId },
        report: {
          schema: morningReport.schema,
          counts: morningReport.counts,
          summary: {
            rowCount: morningReport.summary.rowCount, verifiedPercent: morningReport.summary.verifiedPercent,
            verifiedWeight: morningReport.summary.verifiedWeight, totalWeight: morningReport.summary.totalWeight,
            criteriaTotal: morningReport.summary.criteriaTotal, criteriaVerified: morningReport.summary.criteriaVerified,
          },
          cost: morningReport.cost,
          ownerDecisions: {
            total: morningReport.ownerDecisions.total,
            counts: morningReport.ownerDecisions.counts,
            high: morningReport.ownerDecisions.byUrgency.high.map((decision) => ({ id: decision.id, title: decision.title, stepId: decision.stepId, goalId: decision.goalId })),
          },
          accounted: {
            finished: morningReport.finished.map((item) => item.id),
            skipped: morningReport.skipped.map((item) => ({ id: item.id, stepId: item.stepId ?? null, reason: item.reason ?? null })),
            total: morningReport.counts.finished + morningReport.counts.skipped + morningReport.counts.failed,
          },
          draftDigest,
        },
        missionControl: { rowCount: missionControl.summary.rowCount, verifiedPercent: missionControl.summary.verifiedPercent, criteriaVerified: missionControl.summary.criteriaVerified, pendingOwnerDecisions: missionControl.summary.pendingOwnerDecisions },
        cost: { reservationId: null, amountMinor: 0, currency: 'USD', basis: 'pure report build; no paid provider call' },
        limitation: 'buildMorningReport/buildMissionControl are pure builders not wired to an app.js endpoint in this slice. The snapshot composes real runtime goal/evidence/approval data plus harness-created step statuses and a real measured cost record; skipped rows record the unverified/unwired limitations rather than claiming a pass.',
      });
      mark(10, 'row_complete', `morning report counts=${JSON.stringify(morningReport.counts)}; verifiedPercent=${morningReport.summary.verifiedPercent}`);

      evidence.morningReport = {
        schema: morningReport.schema,
        window: reportOptions,
        counts: morningReport.counts,
        summary: morningReport.summary,
        cost: morningReport.cost,
        ownerDecisions: morningReport.ownerDecisions,
        finishedIds: morningReport.finished.map((item) => item.id),
        skippedIds: morningReport.skipped.map((item) => item.stepId ?? item.id),
        accountedTotal: morningReport.counts.finished + morningReport.counts.skipped + morningReport.counts.failed,
        missionControlSummary: missionControl.summary,
        snapshotNote: 'goal state/criteria/evidence come from the real exercise goal; step list + decision link (goalId/stepId) are harness mapping; approval row + measured cost are real runtime records.',
      };

      // ------------------------------------------------------------------
      // Deliberately failing expected-fail control: the policy gate must deny
      // a HIGHLY_CONFIDENTIAL document on the remote subscription channel.
      // Asserting the OPPOSITE (allow) must fail and is caught + recorded, so
      // a green run still cannot hide a flipped remote-deny control.
      // ------------------------------------------------------------------
      let caught = null;
      try {
        assert.equal(guardSubscription.body.decision, 'allow',
          'DELIBERATE E2 CANARY: HIGHLY_CONFIDENTIAL must never be allowed on the remote subscription_provider channel');
      } catch (error) {
        caught = { code: error.code ?? null, name: error.name ?? null, message: error.message, expected: true, handled: true, asserted: 'guardSubscription.body.decision === "allow" (opposite of the observed deny)' };
      }
      assert.ok(caught, 'the deliberately failing assertion must be caught and recorded');
      assert.equal(caught.code, 'ERR_ASSERTION');
      assert.match(caught.message, /DELIBERATE E2 CANARY/);
      assert.match(caught.message, /deny/);
      evidence.deliberatelyFailingAssertion = {
        ...caught,
        purpose: 'A deliberately failing expected-fail control is wrapped in try/catch and recorded. It asserts the opposite of the real HIGHLY_CONFIDENTIAL remote-channel guard decision (subscription_provider is denied); the AssertionError proves the deny gate is active and that a green run cannot hide a flipped policy control.',
        observedAt: new Date().toISOString(),
      };
      mark('canary', 'expected_assertion_failure', 'deliberate remote-deny expected-fail control failed as designed and was recorded');

      // ------------------------------------------------------------------
      // Totals / final honesty checks
      // ------------------------------------------------------------------
      const verifiedRows = rows.filter((row) => row.state === 'verified').map((row) => row.row);
      const unverifiedRows = rows.filter((row) => row.state !== 'verified').map((row) => row.row);
      const allRows = rows.map((row) => row.row).sort((a, b) => a - b);
      assert.deepEqual(allRows, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      assert.equal(rows.length, 10);
      assert.equal(verifiedRows.length + unverifiedRows.length, 10);
      assert.equal(unverifiedRows.includes(4), row4Record.state !== 'verified', 'row 4 is listed unverified only when its own recorded state is unverified');
      for (const row of rows) {
        assert.ok(row.id && row.expectation && row.state && row.evidenceLevel, `row ${row.row} must carry id/expectation/state/evidenceLevel`);
        assert.ok(row.evidence && row.evidence.length === 1, `row ${row.row} must point at its evidence record`);
        assert.ok(row.cost && typeof row.cost === 'object', `row ${row.row} must carry cost fields`);
      }
      evidence.totals = {
        rows: 10,
        verified: verifiedRows,
        unverified: unverifiedRows,
        verifiedCount: verifiedRows.length,
        unverifiedCount: unverifiedRows.length,
        evidenceLevels: Object.fromEntries([...new Set(rows.map((row) => row.evidenceLevel))].map((level) => [level, rows.filter((row) => row.evidenceLevel === level).map((row) => row.row)])),
        runtimeWiredRows: rows.filter((row) => row.runtimeWired).map((row) => row.row),
        notRuntimeWiredRows: rows.filter((row) => !row.runtimeWired).map((row) => row.row),
        measuredCostMinor: 12, measuredCostCurrency: 'USD',
        costReservations: rows.filter((row) => row.cost?.reservationId).map((row) => ({ row: row.row, reservationId: row.cost.reservationId, amountMinor: row.cost.amountMinor, currency: row.cost.currency })),
        paidProviderCalls: 0,
        nonLoopbackFetchCalls: fetchLog.filter((value) => { try { return new URL(value).hostname !== '127.0.0.1'; } catch { return true; } }).length,
        deliberatelyFailingAssertionHandled: true,
        notEndToEndVerified: rows.filter((row) => !String(row.evidenceLevel).startsWith('runtime_e2e')).map((row) => row.row),
        verificationScopeNote: `Verified weight follows each row's own recorded state: ${verifiedRows.length}/10. Row 4 state=${row4Record.state} at evidenceLevel=${row4Record.evidenceLevel} (runtimeWired=${row4Record.runtimeWired}); row 5 counts as verified only at its pure-module routing + real budget-ledger evidence level; its runtime provider dispatch is not wired and is not claimed.`,
      };
      evidence.limitations = [
        row4Record.state === 'verified'
          ? 'Row 4: verified with a real qwen2.5:0.5b local summary through the default runPromptRun ask path. The explicit HIGHLY_CONFIDENTIAL class was checked through the real /classification/guard HTTP route (local_model allow; subscription_provider/paid_api deny), but prompt rows have no dataClass field: the worker contentClassifier auto-classified the prompt text INTERNAL and ask mode has no remote dispatch branch. The canary reference line was excluded from the model prompt and stays only in repo B; the note body went to the local model in the prompt and is persisted in the temp SQLite prompt_runs row (local-only).'
          : `Row 4: UNVERIFIED — ${row4Record.limitation}`,
        'Row 4: verified weight is at the recorded evidenceLevel only; the classification guard endpoint is real, but there is no prompt-level dataClass field that would apply HIGHLY_CONFIDENTIAL to the worker dispatch.',
        'Row 5: provider fallback + checkpoint handoff is a pure-module decision; it is NOT wired to the real prompt worker/scheduler; only the cost ledger is runtime HTTP.',
        'Row 3: explicit reconciliation in disposable git repos is a synthetic fixture, not a product-level automatic merge/lock engine.',
        'Row 6: watchdog is advisory plus opt-in admission hold; it never automatically kills or reassigns; the worker is a deterministic in-process fake (no model call).',
        'Row 9: OfflineOutboxService fixture over temp SQLite with a file executor/receipt, not the runtime HTTP outbox route.',
        'Row 10: buildMorningReport/buildMissionControl are pure builders (no app.js endpoint); the snapshot maps real runtime records plus harness step statuses and decision link.',
        'Row 7: local Godot 4.8 headless scripted self-test only — not a human playtest, export or store release.',
        'Row 8: approval gate only; no production publish executor exists or was invoked. Approval remains pending for the owner.',
        'All work is synthetic and local: no real customer data, billing, purchases, deployments or messages; no paid provider/model call was made.',
        'The green opt-in test result proves the expected outcome matrix (including caught expected failures), not that every V7 product feature is complete.',
      ];
      evidence.finishedAt = new Date().toISOString();
      evidence.ok = true;

      void lastGoalEvidence;
    });
  } catch (error) {
    evidence.error = { name: error?.name ?? 'Error', message: String(error?.message ?? error).slice(0, 2000), code: error?.code ?? null };
    evidence.ok = false;
    evidence.finishedAt = new Date().toISOString();
    throw error;
  } finally {
    globalThis.fetch = originalFetch;
    try { if (row4Runtime?.scheduler?.stop) await row4Runtime.scheduler.stop({ timeoutMs: 1000 }); } catch { /* already stopped */ }
    try { clearInterval(row4Runtime?.scheduleTickTimer); } catch { /* not set */ }
    try { clearInterval(row4Runtime?.v7WatchdogTimer); } catch { /* not set */ }
    try { row4Runtime?.closeOfflineOutboxes?.(); } catch { /* best effort */ }
    try { if (row4Runtime?.db) row4Runtime.db.close(); } catch { /* already closed */ }
    try {
      if (row4UnloadNeeded) {
        row4Cleanup = await unloadRow4Model(row4TagsBeforeNames);
        row4UnloadNeeded = false;
        if (row4LocalModel) row4LocalModel.cleanup = row4Cleanup;
      }
    } catch { /* cleanup must never mask the test result */ }
    try { if (runtime?.scheduler?.stop) await runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* already stopped */ }
    try { runtime?.closeOfflineOutboxes?.(); } catch { /* best effort */ }
    try { if (runtime?.db) runtime.db.close(); } catch { /* already closed */ }
    try { if (root) rmSync(root, { recursive: true, force: true }); } catch { /* temp cleanup best effort */ }
    try { await provider.close(); } catch { /* already closed */ }
    if (!evidence.finishedAt) evidence.finishedAt = new Date().toISOString();
    try {
      mkdirSync(dirname(EVIDENCE_PATH), { recursive: true });
      writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`);
    } catch (writeError) {
      // Never hide a write problem behind the cleanup path.
      if (!evidence.error) evidence.error = { name: 'EvidenceWriteError', message: String(writeError?.message ?? writeError) };
    }
  }
});
