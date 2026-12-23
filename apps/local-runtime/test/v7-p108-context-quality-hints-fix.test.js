// V7.1 P1-08 / SW-407 — route-hint quality fixes for the read-only
// ContextManager state -> contextQualityAdapter path (w396 findings F2-F5).
//
// Each test boots a temp runtime with a temp SQLite DB/dataDir, a loopback test
// IdP and the real owner sign-in path, creates state only through real HTTP
// routes, then executes every emitted, executable hint through its real owner
// route and checks the stored result. No provider/model, external network or
// browser is used; every credential/id is synthetic (*.example.invalid /
// w407-test-only-*).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { CONTEXT_TRUST_LEVELS } from '../../../packages/shall-product/src/contextManager.js';
import { ownerCorrectionDescriptor } from '../../../packages/shall-product/src/contextQuality.js';
import { V7_CONTEXT_STATE_KEY } from '../src/v7ContextBackup.js';
import {
  CONTEXT_QUALITY_ADAPTER_ROUTE_HINT_SCHEMA,
  CONTEXT_QUALITY_API_BASE,
  CONTEXT_QUALITY_API_TRUST_LEVELS,
  assessContextQualityFromSqlite,
  contextQualityCorrectionRouteHint,
} from '../src/contextQualityAdapter.js';
import {
  PROMPT_CONTEXT_SCHEMA,
  buildPromptContext,
  loadPromptContext,
  promptContextScope,
  promptCurrentRequirements,
} from '../src/contextPrompt.js';

const DAY = 24 * 60 * 60 * 1000;
const CONTEXT_BASE = CONTEXT_QUALITY_API_BASE;
const iso = (ms) => new Date(ms).toISOString();

// Ambient SHALL_* switches can change createApp defaults; clear them for this
// file only and restore them in after().
const ENV_KEYS = [
  'SHALL_V7_HARDWARE_ENFORCEMENT', 'SHALL_V7_BUDGET_ENFORCEMENT', 'SHALL_V7_WATCHDOG_ADMISSION_BLOCK',
  'SHALL_NIGHT_SHIFT_EXECUTOR', 'SHALL_V7_HARDWARE_UNLOAD', 'SHALL_V7_EGRESS_ENFORCEMENT',
  'SHALL_V7_UNIFIED_SPENDING', 'SHALL_V7_HARDWARE_UNLOAD_TIMEOUT_MS', 'SHALL_V7_HARDWARE_PROFILE',
  'SHALL_SCHEDULE_EXECUTOR', 'SHALL_V7_WATCHDOG_TICK_MS', 'SHALL_V7_BUDGET_CURRENCY', 'SHALL_V7_BUDGET_TIMEZONE',
  'SHALL_V7_QUALIFICATION_TICK', 'SHALL_V7_QUALIFICATION_BUILD_ID', 'SHALL_V7_EXECUTION_POLICY',
  'SHALL_V7_BOUNDARY_FACADE', 'SHALL_V7_INTEGRATION_REQUIRE_APPROVAL',
];
const savedEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
for (const key of ENV_KEYS) delete process.env[key];
after(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv.get(key) === undefined) delete process.env[key];
    else process.env[key] = savedEnv.get(key);
  }
});

// ---------------------------------------------------------------------------
// Temp runtime + loopback IdP owner (same test-only auth pattern as w396).
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w407test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w407-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:44107/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER = Object.freeze({
  sub: 'google-sub-w407-owner', email: 'w407-owner@example.invalid', email_verified: true,
  name: 'W407 Owner', picture: 'https://example.invalid/w407-owner.png',
});
const SECOND = Object.freeze({
  sub: 'google-sub-w407-second', email: 'w407-second@example.invalid', email_verified: true,
  name: 'W407 Second', picture: 'https://example.invalid/w407-second.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
});

async function withAuthEnv(overrides, run) {
  const merged = { ...AUTH_ENV_RESET, ...overrides };
  const saved = {};
  for (const key of Object.keys(merged)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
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

function requestWithCookie(app, method, path, { body, cookie } = {}) {
  const init = { method, headers: {} };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  return app.request(`http://localhost${path}`, init);
}

async function signIn(app, { params = {} } = {}) {
  const startRes = await requestWithCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `test IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w407-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w407-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w407-test-verified-identity' },
  });
}

function bootRuntime({ clockStart, ...extra } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w407-context-hints-'));
  const dbPath = join(dir, 'context-hints.db');
  const clock = { now: clockStart ?? Date.now() };
  const runtime = createApp({
    dbPath, dataDir: dir, autoStartScheduler: false, v7WatchdogTickMs: 0,
    v7Now: () => clock.now, ...extra,
  });
  return { runtime, dir, dbPath, clock };
}

function stopRuntime(ctx) {
  try { if (ctx?.runtime?.scheduleTickTimer) clearInterval(ctx.runtime.scheduleTickTimer); } catch { /* ignore */ }
  try { ctx?.runtime?.scheduler?.stop?.(); } catch { /* ignore */ }
  try { ctx?.runtime?.db?.close(); } catch { /* already closed */ }
}

function closeRuntime(ctx) {
  stopRuntime(ctx);
  try { if (ctx?.dir) rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

async function withOwnerRuntime(run, { clockStart = Date.now(), ...extra } = {}) {
  const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider = null;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER, SECOND], issuer: ISSUER,
    });
  } finally {
    if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
  }
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const ctx = bootRuntime({ clockStart, authTestIdp: provider, ...extra });
      try {
        await linkIdentity(ctx.runtime, { subject: OWNER.sub });
        const owner = await signIn(ctx.runtime.app);
        return await run({ ...ctx, owner, provider });
      } finally {
        closeRuntime(ctx);
      }
    });
  } finally {
    try { await provider?.close(); } catch { /* best effort */ }
  }
}

// ---------------------------------------------------------------------------
// HTTP + state helpers
// ---------------------------------------------------------------------------
async function req(app, method, path, body, cookie) {
  const init = { method, headers: {} };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, body: json, text };
}

function ok(response, label = 'request') {
  assert.ok(response.status >= 200 && response.status < 300,
    `${label}: expected 2xx, got ${response.status} ${String(response.text).slice(0, 700)}`);
  return response.body;
}

function entryBody(projectId, over = {}) {
  return {
    layer: 'project_knowledge', category: 'decision', scope: { projectId },
    approved: true, pinned: false, ...over,
  };
}

async function createProject(runtime, cookie, name = 'W407 context hints fix project') {
  return ok(await req(runtime.app, 'POST', '/api/v1/projects', {
    workspaceId: runtime.bootstrap.workspaceId, name,
  }, cookie), 'create project').project;
}

async function createEntry(app, cookie, projectId, over) {
  const result = ok(await req(app, 'POST', `${CONTEXT_BASE}/entries`, entryBody(projectId, over), cookie),
    `create context entry ${over.id}`);
  assert.equal(result.entry.id, over.id);
  return result.entry;
}

function rawStateRow(runtime) {
  const row = runtime.db.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?').get(V7_CONTEXT_STATE_KEY);
  assert.ok(row, 'persisted v7.context.state.v1 row exists');
  return { valueJson: row.value_json, updatedAt: row.updated_at };
}

function assertHintShape(hint) {
  assert.equal(hint.schema, CONTEXT_QUALITY_ADAPTER_ROUTE_HINT_SCHEMA);
  assert.equal(hint.requiresOwnerAction, true);
  assert.equal(hint.autoApply, false);
  assert.equal(Object.isFrozen(hint), true);
}

// ===========================================================================
// F2 — edit {reviewAt:null} must not be advertised as a complete route
// ===========================================================================
test('F2 fixed: edit reviewAt:null is unsupported/omitted; partial edits send only accepted fields; supported edit hints execute 2xx', async () => {
  await withOwnerRuntime(async ({ runtime, owner, clock }) => {
    const { app } = runtime;
    const project = await createProject(runtime, owner.cookie, 'W407 F2 project');
    const T0 = clock.now;
    const created = await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-f2', topic: 'f2-topic', title: 'W407_F2_TITLE', content: 'W407_F2_BODY',
      reviewIntervalDays: 30, reviewAt: iso(T0 + 30 * DAY),
    });
    assert.equal(created.reviewAt, iso(T0 + 30 * DAY));

    // Clearing the review date is core-valid but the existing edit route
    // rejects reviewAt:null. The hint must not emit an executable request.
    const nullOnly = contextQualityCorrectionRouteHint(ownerCorrectionDescriptor({
      action: 'edit', entryId: 'ctx-f2', patch: { reviewAt: null },
    }));
    assertHintShape(nullOnly);
    assert.equal(nullOnly.supported, false);
    assert.equal(nullOnly.complete, false);
    assert.equal(nullOnly.method, null);
    assert.equal(nullOnly.path, null);
    assert.equal(nullOnly.body, null);
    assert.deepEqual(nullOnly.unmappedFields, ['reviewAt']);
    assert.ok(nullOnly.notes.some((note) => note.includes('rejects reviewAt:null')));
    assert.equal(JSON.stringify(nullOnly).includes('"body":{"reviewAt":null}'), false);

    // The route's limitation is real and unchanged: a raw null request is 400.
    const rawNull = await req(app, 'POST', `${CONTEXT_BASE}/entries/ctx-f2/edit`, { reviewAt: null }, owner.cookie);
    assert.equal(rawNull.status, 400, JSON.stringify(rawNull.body));
    assert.equal(rawNull.body.code, 'context/invalid-argument');
    assert.match(rawNull.body.error, /reviewAt must be an ISO timestamp/);
    const unchanged = ok(await req(app, 'GET', `${CONTEXT_BASE}/entries/ctx-f2`, undefined, owner.cookie), 'get unchanged entry');
    assert.equal(unchanged.entry.reviewAt, iso(T0 + 30 * DAY));
    assert.equal(unchanged.entry.topic, 'f2-topic');

    // Mixed patch: only the accepted fields are sent; the null reviewAt is
    // reported as unmapped and the hint stays incomplete because of it.
    const mixed = contextQualityCorrectionRouteHint(ownerCorrectionDescriptor({
      action: 'edit', entryId: 'ctx-f2',
      patch: { topic: 'f2-topic-new', reviewAt: null, expiresAt: null },
    }));
    assertHintShape(mixed);
    assert.equal(mixed.supported, true);
    assert.equal(mixed.complete, false);
    assert.equal(mixed.method, 'POST');
    assert.equal(mixed.path, `${CONTEXT_BASE}/entries/ctx-f2/edit`);
    assert.deepEqual(mixed.body, { topic: 'f2-topic-new', expiresAt: null });
    assert.equal('reviewAt' in mixed.body, false);
    assert.deepEqual(mixed.unmappedFields, ['reviewAt']);
    const mixedRes = await req(app, mixed.method, mixed.path, mixed.body, owner.cookie);
    assert.equal(mixedRes.status, 200, JSON.stringify(mixedRes.body));
    assert.equal(mixedRes.body.entry.topic, 'f2-topic-new');
    assert.equal(mixedRes.body.entry.expiresAt, null);
    assert.equal(mixedRes.body.entry.reviewAt, iso(T0 + 30 * DAY), 'reviewAt was not touched by the partial edit');

    // A non-null reviewAt is accepted by the route: that hint is complete and
    // executes 2xx through the real owner route.
    const valid = contextQualityCorrectionRouteHint(ownerCorrectionDescriptor({
      action: 'edit', entryId: 'ctx-f2', patch: { reviewAt: iso(T0 + 45 * DAY), reviewIntervalDays: 45 },
    }));
    assertHintShape(valid);
    assert.equal(valid.supported, true);
    assert.equal(valid.complete, true);
    assert.deepEqual(valid.unmappedFields, []);
    assert.deepEqual(valid.body, { reviewAt: iso(T0 + 45 * DAY), reviewIntervalDays: 45 });
    const validRes = await req(app, valid.method, valid.path, valid.body, owner.cookie);
    assert.equal(validRes.status, 200, JSON.stringify(validRes.body));
    assert.equal(validRes.body.entry.reviewAt, iso(T0 + 45 * DAY));
    assert.equal(validRes.body.entry.reviewIntervalDays, 45);
  });
});

// ===========================================================================
// F3 — set_trust must only send the approve route's accepted vocabulary
// ===========================================================================
test('F3 fixed: every core trust level maps to an accepted trustLevel; low maps to untrusted with the mapping recorded; real approve responses match', async () => {
  await withOwnerRuntime(async ({ runtime, owner }) => {
    const { app } = runtime;
    const project = await createProject(runtime, owner.cookie, 'W407 F3 project');

    assert.deepEqual([...CONTEXT_QUALITY_API_TRUST_LEVELS], [...CONTEXT_TRUST_LEVELS],
      'the adapter trust vocabulary must equal the persisted ContextManager vocabulary');
    assert.deepEqual([...CONTEXT_QUALITY_API_TRUST_LEVELS], ['untrusted', 'reviewed', 'trusted']);

    const expected = { untrusted: 'untrusted', low: 'untrusted', reviewed: 'reviewed', trusted: 'trusted' };
    for (const trust of ['untrusted', 'low', 'reviewed', 'trusted']) {
      const entryId = `ctx-trust-${trust}`;
      await createEntry(app, owner.cookie, project.id, {
        id: entryId, approved: false, topic: `trust-${trust}`,
        title: `W407_TRUST_${trust.toUpperCase()}_TITLE`, content: `W407_TRUST_${trust.toUpperCase()}_BODY`,
      });
      const hint = contextQualityCorrectionRouteHint(ownerCorrectionDescriptor({
        action: 'set_trust', entryId, trust,
      }));
      assertHintShape(hint);
      assert.equal(hint.supported, true, trust);
      assert.equal(hint.complete, false, `${trust}: precondition keeps the hint incomplete`);
      assert.equal(hint.precondition, "entry.status === 'proposed'");
      assert.equal(hint.method, 'POST');
      assert.equal(hint.path, `${CONTEXT_BASE}/entries/${entryId}/approve`);
      assert.equal(CONTEXT_QUALITY_API_TRUST_LEVELS.includes(hint.body.trustLevel), true,
        `${trust}: emitted trustLevel must be accepted by the route`);
      assert.equal(hint.body.trustLevel, expected[trust]);
      assert.deepEqual(hint.acceptedTrustLevels, ['untrusted', 'reviewed', 'trusted']);
      if (trust === 'low') {
        assert.deepEqual(hint.mappedFields, { trustLevel: { requested: 'low', sent: 'untrusted' } });
        assert.ok(hint.notes.some((note) => note.includes('downgrade, not an exact equivalent')));
      } else {
        assert.equal(hint.mappedFields, null);
      }
      const res = await req(app, hint.method, hint.path, hint.body, owner.cookie);
      assert.equal(res.status, 200, `${trust}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.entry.status, 'approved');
      assert.equal(res.body.entry.trustLevel, expected[trust]);
    }

    // A valid set_trust on an already-approved entry keeps the documented
    // 409 precondition; the hint is already complete:false with that warning.
    const alreadyApproved = contextQualityCorrectionRouteHint(ownerCorrectionDescriptor({
      action: 'set_trust', entryId: 'ctx-trust-trusted', trust: 'reviewed',
    }));
    assert.equal(alreadyApproved.complete, false);
    assert.equal(alreadyApproved.precondition, "entry.status === 'proposed'");
    const conflict = await req(app, alreadyApproved.method, alreadyApproved.path, alreadyApproved.body, owner.cookie);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, 'context/invalid-transition');
  });
});

// ===========================================================================
// F4 — overridden_by_current_requirement: no false review remediation
// ===========================================================================
test('F4 fixed: the overridden_by_current_requirement review hint is unsupported with an accurate explanation; only an explicit owner resolution clears the conflict', async () => {
  await withOwnerRuntime(async ({ runtime, owner, clock, dbPath }) => {
    const { app, bootstrap } = runtime;
    const project = await createProject(runtime, owner.cookie, 'W407 F4 project');
    const BLUE = 'Use the blue deployment window W407_BLUE_CONFLICT for production releases.';
    const GREEN = 'Use the green deployment window W407_GREEN_REQUIREMENT for production releases.';
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-conflict', topic: 'R1', title: 'W407_CONFLICT_TITLE', content: BLUE,
    });
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-other', topic: 'unrelated-topic', title: 'W407_OTHER_TITLE', content: 'W407_OTHER_MEMORY unconnected note',
    });

    const prompt = ok(await req(app, 'POST', '/api/v1/prompts', {
      projectId: project.id, promptText: 'W407 current requirement conflict validation', mode: 'plan',
    }, owner.cookie), 'create prompt');
    const added = await req(app, 'POST', `/api/v1/prompts/${prompt.id}/requirements`, {
      projectId: project.id, requirements: [{ key: 'R1', wording: GREEN }],
    }, owner.cookie);
    assert.equal(added.status, 201, JSON.stringify(added.body));
    const requirementId = added.body.requirements[0].id;
    const current = promptCurrentRequirements(runtime.db, {
      promptRunId: prompt.id, projectId: project.id, nowIso: iso(clock.now), authorized: true,
    });
    assert.equal(current.length, 1);
    assert.equal(current[0].topic, 'R1');

    const stateBefore = rawStateRow(runtime);
    const bundle = assessContextQualityFromSqlite(dbPath, { currentRequirements: current }, { now: clock.now });
    const stateAfter = rawStateRow(runtime);
    assert.equal(stateAfter.valueJson, stateBefore.valueJson, 'mapping/assessment never mutates context state');
    assert.equal(stateAfter.updatedAt, stateBefore.updatedAt);

    assert.equal(bundle.report.contradictions.length, 1);
    const correction = bundle.report.corrections.find((item) =>
      item.entryId === 'ctx-conflict' && item.reason === 'overridden_by_current_requirement');
    assert.ok(correction);
    assert.equal(correction.action, 'review');
    assert.equal(correction.applied, false);
    assert.equal(correction.autoApply, false);
    const hint = bundle.correctionRoutes.find((item) => item.correctionId === correction.correctionId);
    assertHintShape(hint);
    assert.equal(hint.reason, 'overridden_by_current_requirement');
    assert.equal(hint.supported, false);
    assert.equal(hint.complete, false);
    assert.equal(hint.method, null);
    assert.equal(hint.path, null);
    assert.equal(hint.body, null);
    assert.equal(hint.unsupportedReason, 'overridden_by_current_requirement_not_resolved_by_review');
    assert.ok(hint.notes.some((note) => note.includes('No existing context route resolves it directly')));
    assert.ok(hint.notes.some((note) => note.includes('change or withdraw the current requirement')));
    assert.ok(hint.notes.some((note) => note.includes('edit/revoke/delete/expire the overridden memory')));
    assert.equal(bundle.autoApply, false);

    // The conflict still exists before any owner action (nothing auto-applied).
    const stillThere = assessContextQualityFromSqlite(dbPath, { currentRequirements: current }, { now: clock.now });
    assert.equal(stillThere.report.contradictions.length, 1);
    assert.ok(stillThere.report.corrections.some((item) =>
      item.entryId === 'ctx-conflict' && item.reason === 'overridden_by_current_requirement'));

    // An ordinary review with no overridden reason still maps to the real
    // review route and succeeds (the review route itself was not broken).
    const normalReview = contextQualityCorrectionRouteHint(ownerCorrectionDescriptor({
      action: 'review', entryId: 'ctx-other', reviewIntervalDays: 10,
    }));
    assertHintShape(normalReview);
    assert.equal(normalReview.supported, true);
    assert.equal(normalReview.complete, true);
    const normalRes = await req(app, normalReview.method, normalReview.path, normalReview.body, owner.cookie);
    assert.equal(normalRes.status, 200, JSON.stringify(normalRes.body));
    assert.equal(normalRes.body.entry.lastReviewedAt, iso(clock.now));

    // The accurate owner resolution: explicitly delete the overridden memory
    // through its own supported hint, then re-assess with the same requirement.
    const resolve = contextQualityCorrectionRouteHint(ownerCorrectionDescriptor({
      action: 'delete', entryId: 'ctx-conflict',
    }));
    assertHintShape(resolve);
    assert.equal(resolve.supported, true);
    assert.equal(resolve.complete, true);
    const resolved = await req(app, resolve.method, resolve.path, resolve.body, owner.cookie);
    assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
    assert.equal(resolved.body.entry.status, 'deleted');
    clock.now += 60 * 1000;
    const after = assessContextQualityFromSqlite(dbPath, { currentRequirements: current }, { now: clock.now });
    assert.equal(after.report.contradictions.length, 0);
    assert.equal(after.report.corrections.length, 0, JSON.stringify(after.report.corrections));
    assert.equal(after.report.retrievedScopeSummary.totals.retrievals, 0);
  });
});

// ===========================================================================
// F5 — preserve the scope fields prompt metadata actually records
// ===========================================================================
test('F5 fixed: prompt metadata promptId becomes runId in the reported retrieval scope; ownerId is never invented; an explicit full scope is honoured', async () => {
  await withOwnerRuntime(async ({ runtime, owner, clock, dbPath }) => {
    const { app, bootstrap } = runtime;
    const project = await createProject(runtime, owner.cookie, 'W407 F5 project');
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-scope-a', topic: 'scope-topic-a', title: 'W407_SCOPE_A_TITLE', content: 'W407_SCOPE_A_BODY',
    });
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-scope-b', topic: 'scope-topic-b', title: 'W407_SCOPE_B_TITLE', content: 'W407_SCOPE_B_BODY',
    });
    const runId = 'prun_w407_scope';
    const realScope = promptContextScope(
      { workspaceId: bootstrap.workspaceId, projectId: project.id },
      { initiatingUserId: bootstrap.owner.id, ownerUserId: bootstrap.owner.id, promptRunId: runId },
    );
    assert.deepEqual(Object.keys(realScope).sort(), ['ownerId', 'projectId', 'runId', 'workspaceId']);
    assert.equal(realScope.runId, runId);

    const retrieved = loadPromptContext(runtime.db, {
      scope: realScope, providerDestination: 'local', now: () => clock.now,
    });
    assert.equal(retrieved.allowed, true);
    assert.equal(retrieved.items.length, 2);
    assert.deepEqual(retrieved.scope, realScope, 'the real retrieve result carries the full scope');
    const built = buildPromptContext(retrieved, {
      promptRunId: runId, projectId: project.id, workspaceId: bootstrap.workspaceId,
      providerDestination: 'local', nowIso: iso(clock.now),
    });
    assert.ok(built);
    const metadata = JSON.parse(JSON.stringify(built.metadata));
    assert.equal(metadata.schema, PROMPT_CONTEXT_SCHEMA);
    assert.equal(metadata.promptId, runId, 'prompt metadata stores the run id as promptId');
    assert.equal('ownerId' in metadata, false);
    assert.equal('runId' in metadata, false);
    assert.equal('scope' in metadata, false);
    // The metadata does contain per-entry owner fields; those describe entry
    // ownership, not the retrieval scope and must not be treated as scope.ownerId.
    assert.ok(metadata.provenance.every((entry) => entry.owner === bootstrap.owner.id));

    const bundle = assessContextQualityFromSqlite(dbPath, { retrievalMetadata: [metadata] }, { now: clock.now });
    const scope = bundle.report.retrievedScopeSummary.retrievalScopes[0].scope;
    assert.deepEqual({ ...scope }, {
      workspaceId: bootstrap.workspaceId, projectId: project.id, runId,
    });
    assert.equal('ownerId' in scope, false, 'ownerId is not recorded and must not be inferred from entry owners');
    assert.equal(bundle.report.retrievedScopeSummary.totals.retrievals, 1);
    assert.equal(bundle.provenance.retrievals.promptContextMetadataAdapted, 1);
    assert.ok(bundle.provenance.notes.some((note) => note.includes('does not record the retrieval scope ownerId')));
    assert.ok(bundle.provenance.notes.some((note) => note.includes('never infers ownerId')));

    // A caller that has the full derived scope attaches it; the adapter honours
    // it exactly (ownerId included) with no data loss.
    const scopeAware = assessContextQualityFromSqlite(dbPath, {
      retrievalMetadata: [{ ...metadata, scope: realScope }],
    }, { now: clock.now });
    assert.deepEqual({ ...scopeAware.report.retrievedScopeSummary.retrievalScopes[0].scope }, { ...realScope });

    // Without promptId the scope is only workspace/project (no runId invented).
    const withoutPrompt = { ...metadata };
    delete withoutPrompt.promptId;
    const noPrompt = assessContextQualityFromSqlite(dbPath, { retrievalMetadata: [withoutPrompt] }, { now: clock.now });
    assert.deepEqual({ ...noPrompt.report.retrievedScopeSummary.retrievalScopes[0].scope }, {
      workspaceId: bootstrap.workspaceId, projectId: project.id,
    });

    // An explicitly attached metadata.ownerId is preserved (it is available input).
    const withOwner = assessContextQualityFromSqlite(dbPath, {
      retrievalMetadata: [{ ...metadata, ownerId: bootstrap.owner.id }],
    }, { now: clock.now });
    assert.equal(withOwner.report.retrievedScopeSummary.retrievalScopes[0].scope.ownerId, bootstrap.owner.id);
    assert.equal(withOwner.report.retrievedScopeSummary.retrievalScopes[0].scope.runId, runId);
  });
});

// ===========================================================================
// Sweep — every emitted executable hint works through its real route; the
// only unsupported report hint is the overridden-requirement review.
// ===========================================================================
test('sweep: every emitted executable report hint returns 2xx through the real owner route; only the overridden-requirement review is unsupported and unexecuted', async () => {
  await withOwnerRuntime(async ({ runtime, owner, clock, dbPath }) => {
    const { app } = runtime;
    const project = await createProject(runtime, owner.cookie, 'W407 hint sweep project');
    const T0 = clock.now;
    const BLUE = 'Use the blue deployment window W407_SWEEP_BLUE for production releases.';
    const GREEN = 'Use the green deployment window W407_SWEEP_GREEN for production releases.';

    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-overdue', topic: 'sweep-overdue', title: 'W407_OVERDUE_TITLE',
      content: 'W407_OVERDUE_BODY review overdue', reviewAt: iso(T0 - 2 * DAY), reviewIntervalDays: 30,
    });
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-missing', title: 'W407_MISSING_TITLE', content: 'W407_MISSING_BODY no topic yet',
    });
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-dup-a', topic: 'sweep-dup', title: 'W407_DUP_A_TITLE', content: 'W407_DUP_BODY exact duplicate',
    });
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-dup-b', topic: 'sweep-dup', title: 'W407_DUP_B_TITLE', content: 'W407_DUP_BODY exact duplicate',
    });
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-revoked', topic: 'sweep-revoked', title: 'W407_REVOKED_TITLE', content: 'W407_REVOKED_BODY',
    });
    assert.equal((await req(app, 'POST', `${CONTEXT_BASE}/entries/ctx-revoked/revoke`, {}, owner.cookie)).status, 200);
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-expired', topic: 'sweep-expired', title: 'W407_EXPIRED_TITLE', content: 'W407_EXPIRED_BODY',
    });
    assert.equal((await req(app, 'POST', `${CONTEXT_BASE}/entries/ctx-expired/expire`, {}, owner.cookie)).status, 200);
    await createEntry(app, owner.cookie, project.id, {
      id: 'ctx-conflict', topic: 'R1', title: 'W407_CONFLICT_TITLE', content: BLUE,
    });

    const prompt = ok(await req(app, 'POST', '/api/v1/prompts', {
      projectId: project.id, promptText: 'W407 hint sweep current requirement', mode: 'plan',
    }, owner.cookie), 'create prompt');
    const added = await req(app, 'POST', `/api/v1/prompts/${prompt.id}/requirements`, {
      projectId: project.id, requirements: [{ key: 'R1', wording: GREEN }],
    }, owner.cookie);
    assert.equal(added.status, 201, JSON.stringify(added.body));
    const current = promptCurrentRequirements(runtime.db, {
      promptRunId: prompt.id, projectId: project.id, nowIso: iso(T0), authorized: true,
    });
    assert.equal(current.length, 1);

    const bundle = assessContextQualityFromSqlite(dbPath, { currentRequirements: current }, { now: T0 });
    assert.equal(bundle.correctionRoutes.length, bundle.report.corrections.length);
    assert.ok(bundle.report.corrections.length > 0);

    const executed = [];
    const skippedUnsupported = [];
    const skippedNeedsOwnerValues = [];
    for (let index = 0; index < bundle.correctionRoutes.length; index += 1) {
      const hint = bundle.correctionRoutes[index];
      const correction = bundle.report.corrections[index];
      assertHintShape(hint);
      assert.equal(hint.correctionId, correction.correctionId);
      assert.equal(hint.action, correction.action);
      assert.equal(hint.entryId, correction.entryId);

      if (!hint.supported) {
        assert.equal(hint.complete, false, `${hint.action} ${hint.reason}`);
        assert.equal(hint.method, null);
        assert.equal(hint.path, null);
        assert.equal(hint.body, null);
        skippedUnsupported.push(hint);
        continue;
      }
      assert.equal(hint.method, 'POST');
      assert.equal(hint.path.startsWith(CONTEXT_BASE), true);
      if (hint.needsOwnerValues) {
        assert.equal(hint.body, null, 'needsOwnerValues hints do not send a body');
        skippedNeedsOwnerValues.push(hint);
        continue;
      }
      assert.notEqual(hint.body, null, `${hint.action} ${hint.reason} must have an executable body`);
      const res = await req(app, hint.method, hint.path, hint.body, owner.cookie);
      assert.equal(res.status, 200,
        `${hint.action} ${hint.reason} ${hint.entryId}: ${JSON.stringify(res.body)}`);
      executed.push(hint);
      if (hint.reason === 'review_overdue') {
        assert.equal(res.body.entry.lastReviewedAt, iso(T0), 'review stamps the server clock');
        assert.equal(res.body.entry.reviewAt, iso(T0 + 30 * DAY));
      }
    }

    // Only the overridden-requirement review is unsupported; the needs-owner
    // hint is the missing-topic edit; every other emitted hint executed 2xx.
    assert.equal(skippedUnsupported.length, 1);
    assert.equal(skippedUnsupported[0].action, 'review');
    assert.equal(skippedUnsupported[0].entryId, 'ctx-conflict');
    assert.equal(skippedUnsupported[0].reason, 'overridden_by_current_requirement');
    assert.equal(skippedUnsupported[0].unsupportedReason, 'overridden_by_current_requirement_not_resolved_by_review');
    assert.ok(skippedNeedsOwnerValues.length >= 1);
    assert.ok(skippedNeedsOwnerValues.every((hint) => hint.action === 'edit' && hint.reason === 'missing_topic'));
    assert.ok(executed.some((hint) => hint.action === 'review' && hint.reason === 'review_overdue'));
    assert.ok(executed.some((hint) => hint.action === 'delete' && hint.reason === 'exact_duplicate'));
    assert.ok(executed.some((hint) => hint.action === 'delete' && hint.reason === 'revoked_entry_retained'));
    assert.ok(executed.some((hint) => hint.action === 'delete' && hint.reason === 'expired_status_entry_retained'));

    // The owner supplies values for the needs-owner edit hint and it executes.
    for (const hint of skippedNeedsOwnerValues) {
      assert.deepEqual(hint.suggestedFields, ['topic']);
      assert.equal(hint.complete, false);
      const res = await req(app, hint.method, hint.path, { topic: `w407-owner-topic-${hint.entryId}` }, owner.cookie);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.entry.topic, `w407-owner-topic-${hint.entryId}`);
    }

    // After every supported/executable hint the only remaining finding is the
    // unsupported current-requirement override (no false green report).
    const after = assessContextQualityFromSqlite(dbPath, { currentRequirements: current }, { now: T0 });
    assert.equal(after.report.contradictions.length, 1);
    assert.equal(after.report.contradictions[0].winnerId, current[0].id);
    assert.equal(after.report.corrections.length, 1, JSON.stringify(after.report.corrections));
    assert.equal(after.report.corrections[0].entryId, 'ctx-conflict');
    assert.equal(after.report.corrections[0].reason, 'overridden_by_current_requirement');
    assert.equal(after.correctionRoutes[0].supported, false);
    assert.equal(after.correctionRoutes[0].complete, false);
    assert.equal(after.correctionRoutes.every((hint) => hint.autoApply === false), true);
    for (const hint of executed) assert.equal(bundle.correctionRoutes.includes(hint), true);

    // Explicit owner resolution of the remaining override still works and
    // produces a clean report.
    const resolveHint = contextQualityCorrectionRouteHint(ownerCorrectionDescriptor({
      action: 'delete', entryId: 'ctx-conflict',
    }));
    assert.equal(resolveHint.supported, true);
    assert.equal(resolveHint.complete, true);
    const resolved = await req(app, resolveHint.method, resolveHint.path, resolveHint.body, owner.cookie);
    assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
    const clean = assessContextQualityFromSqlite(dbPath, { currentRequirements: current }, { now: T0 });
    assert.equal(clean.report.contradictions.length, 0);
    assert.equal(clean.report.corrections.length, 0, JSON.stringify(clean.report.corrections));
  });
});
