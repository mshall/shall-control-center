// V7 B2 — read-only provider-updates plan/eligibility explanation API tests.
//
// Synthetic fixtures only: temp SQLite through the normal migrations, temp
// dataDir, fixed injected clock and (for the auth case) the loopback test IdP.
// No real provider update, artifact, network, spend, credential or owner data
// is touched. The GET query is owner-supplied observation data: this endpoint
// never probes providers or persists anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  PROVIDER_UPDATES_PLAN_EXPLANATION_SCHEMA, UPDATE_PLAN_LIMITS, UPDATE_PLAN_QUERY_FIELDS,
  UPDATE_PLAN_BLOCKER_EXPLANATIONS, ProviderUpdatesPlanError,
  parseUpdatePlanQuery, explainProviderUpdatesPlan, explainProviderUpdatesPlanFromUrl,
} from '../src/providerUpdatesPlan.js';
import {
  ELIGIBILITY_BLOCKER_CODES, PROVIDER_UPDATES_PLAN_SCHEMA,
  checkProviderUpdates, planProviderUpdate,
} from '../../../packages/shall-product/src/providerUpdates.js';
import { V7_ROUTING_STATE_KEY } from '../src/v7RoutingTeamRuntime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const T = Date.parse('2026-12-22T10:00:00.000Z');
const NOW = '2026-12-22T10:00:00.000Z';
const iso = (ms) => new Date(ms).toISOString();
const D_A = `sha256:${'a'.repeat(64)}`;
const D_B = `sha256:${'b'.repeat(64)}`;
const D_C = `sha256:${'c'.repeat(64)}`;
const D_D = `sha256:${'d'.repeat(64)}`;
const CHECKSUM = `sha256:${'e'.repeat(64)}`;
const FREE = 100_000_000;
const IDLE = Object.freeze({ activeRuns: 0, activeModels: [] });
const SECRET = 'sentinel-private-w728-not-a-credential';
const SECRET_KEY_FIELD = 'sk-w728-synthetic-not-real';

function installed(overrides = {}) {
  return {
    id: 'acme-runtime', provider: 'Acme', component: 'runtime', version: '1.2.0', digest: D_A,
    ...overrides,
  };
}

function runtimeOffer(overrides = {}) {
  return {
    id: 'acme-runtime-1.3.0', componentId: 'acme-runtime', provider: 'Acme', component: 'runtime',
    fromVersion: '1.2.0', toVersion: '1.3.0', fromDigest: D_A, toDigest: D_B,
    checksum: CHECKSUM, downloadBytes: 5_000_000, diskRequiredBytes: 12_000_000,
    // These free-form/input strings are deliberately secret-like and must never
    // be copied into the projected explanation.
    releaseNotes: SECRET,
    license: { name: SECRET, version: '2026-12', acceptanceRequired: true },
    compatibility: { compatible: true, notes: SECRET },
    ...overrides,
  };
}

function cliOffer(overrides = {}) {
  return {
    id: 'acme-cli-1.1.0', componentId: 'acme-cli', provider: 'Acme', component: 'cli',
    fromVersion: '1.0.0', toVersion: '1.1.0', fromDigest: D_C, toDigest: D_D,
    checksum: CHECKSUM, downloadBytes: 1_000, diskRequiredBytes: 900_000_000,
    releaseNotes: SECRET,
    license: { name: SECRET, version: '1', acceptanceRequired: true },
    compatibility: { compatible: false, notes: SECRET },
    ...overrides,
  };
}

function ghostOffer() {
  return {
    id: 'ghost-1.1.0', componentId: 'ghost', provider: 'Ghost', component: 'ghost',
    fromVersion: '1.0.0', toVersion: '1.1.0', fromDigest: D_A, toDigest: D_B,
    checksum: CHECKSUM, downloadBytes: 10, diskRequiredBytes: 20,
    license: { name: 'Ghost license', version: '1', acceptanceRequired: false },
    compatibility: true,
  };
}

function inventoryFixture() {
  return [
    installed(),
    installed({ id: 'acme-cli', component: 'cli', version: '1.0.0', digest: D_C }),
    installed({ id: 'acme-idle', component: 'idle', version: '1.0.0', digest: D_D }),
  ];
}

function offersFixture() {
  return [runtimeOffer(), cliOffer(), ghostOffer()];
}

function validInput(overrides = {}) {
  return {
    inventory: inventoryFixture(),
    offers: offersFixture(),
    authorized: true,
    activity: { ...IDLE },
    diskFreeBytes: FREE,
    licenseAccepted: true,
    now: NOW,
    ...overrides,
  };
}

function planQuery(input) {
  const params = new URLSearchParams();
  const keys = ['inventory', 'offers', 'activity'];
  for (const key of keys) {
    if (input[key] !== undefined) params.set(key, JSON.stringify(input[key]));
  }
  for (const key of ['authorized', 'licenseAccepted']) {
    if (input[key] !== undefined) params.set(key, input[key] ? '1' : '0');
  }
  if (input.diskFreeBytes !== undefined) params.set('diskFreeBytes', String(input.diskFreeBytes));
  if (input.now !== undefined && input.now !== null) params.set('now', String(input.now));
  return `?${params.toString()}`;
}

function allKeys(value, out = []) {
  if (Array.isArray(value)) for (const item of value) allKeys(item, out);
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) { out.push(key); allKeys(child, out); }
  }
  return out;
}

function secretLikeKeys(value) {
  return allKeys(value).filter((key) => (
    /api[_-]?key|token(?!s)|secret|password|passwd|credential|authorization|cookie|private[_-]?key/i.test(key)
  ));
}

function expectPlanError(fn, code, forbidden = null) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof ProviderUpdatesPlanError, `expected ProviderUpdatesPlanError, got ${error?.name}`);
    assert.equal(error.name, 'ProviderUpdatesPlanError');
    assert.equal(error.code, code);
    assert.equal(error.status, 400);
    if (forbidden !== null) assert.equal(error.message.includes(forbidden), false, 'error must not echo input');
    return true;
  });
}

async function request(app, method, path, body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { res, status: res.status, body: json };
}

function makeRuntime() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v7upd-'));
  const clock = { now: T };
  const runtime = createApp({
    dbPath: join(dir, 'v7upd.db'), dataDir: dir, autoStartScheduler: false,
    v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
  });
  return { runtime, dir, clock };
}

function closeRuntime(ctx) {
  try { ctx.runtime?.db?.close(); } catch { /* already closed */ }
  try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

function stateJson(db, key) {
  const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(key);
  return row ? row.value_json : null;
}

function stateSnapshot(db) {
  const settings = db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  const counts = {};
  for (const table of tables) {
    counts[table.name] = db.prepare(`SELECT COUNT(*) AS c FROM "${table.name}"`).get().c;
  }
  return JSON.stringify({ settings, counts });
}

// ---------------------------------------------------------------------------
// 1. Query parser — allow-list, strict JSON shapes and tight bounds
// ---------------------------------------------------------------------------

test('update plan query parser: allow-listed fields map to explicit inputs; unknown, repeated, malformed or over-bound input is a content-free 400', () => {
  assert.deepEqual(parseUpdatePlanQuery(''), {
    inventory: [], offers: [], authorized: false, activity: undefined,
    diskFreeBytes: undefined, licenseAccepted: false, now: null,
  });
  assert.deepEqual(parseUpdatePlanQuery(new URLSearchParams()), parseUpdatePlanQuery(''));
  assert.deepEqual(
    UPDATE_PLAN_QUERY_FIELDS,
    ['inventory', 'offers', 'authorized', 'activity', 'diskFreeBytes', 'licenseAccepted', 'now'],
  );

  const inventory = [installed()];
  const offers = [runtimeOffer()];
  const params = new URLSearchParams({
    inventory: JSON.stringify(inventory),
    offers: JSON.stringify(offers),
    activity: JSON.stringify(IDLE),
    authorized: 'true',
    licenseAccepted: '1',
    diskFreeBytes: String(FREE),
    now: NOW,
  });
  const parsed = parseUpdatePlanQuery(params);
  assert.deepEqual(parsed.inventory, inventory);
  assert.deepEqual(parsed.offers, offers);
  assert.deepEqual(parsed.activity, IDLE);
  assert.equal(parsed.authorized, true);
  assert.equal(parsed.licenseAccepted, true);
  assert.equal(parsed.diskFreeBytes, FREE);
  assert.equal(parsed.now, NOW);

  // Boolean shorthand, epoch now and a zoned ISO timestamp.
  const alternate = parseUpdatePlanQuery(
    `?authorized=0&licenseAccepted=false&now=${T}`,
  );
  assert.equal(alternate.authorized, false);
  assert.equal(alternate.licenseAccepted, false);
  assert.equal(alternate.now, T);
  assert.equal(parseUpdatePlanQuery('?now=2026-12-22T10:00:00%2B04:00').now, '2026-12-22T10:00:00+04:00');
  assert.equal(parseUpdatePlanQuery('?diskFreeBytes=0').diskFreeBytes, 0);

  // Boundary acceptance: 32 inventory entries / offers / active models.
  assert.equal(parseUpdatePlanQuery(`?inventory=${encodeURIComponent(JSON.stringify(
    Array.from({ length: UPDATE_PLAN_LIMITS.maxInventoryEntries }, (_, i) => installed({ id: `item-${i}` })),
  ))}`).inventory.length, 32);
  assert.equal(parseUpdatePlanQuery(`?offers=${encodeURIComponent(JSON.stringify(
    Array.from({ length: UPDATE_PLAN_LIMITS.maxOffers }, () => ({})),
  ))}`).offers.length, 32);
  assert.equal(parseUpdatePlanQuery(`?activity=${encodeURIComponent(JSON.stringify({
    activeRuns: 0, activeModels: Array.from({ length: UPDATE_PLAN_LIMITS.maxActivityModels }, (_, i) => `m${i}`),
  }))}`).activity.activeModels.length, 32);

  const invalidQueries = [
    [`?apiKey=${encodeURIComponent(SECRET_KEY_FIELD)}`, 'provider_updates_plan/unknown_query_field'],
    ['?ownerId=owner', 'provider_updates_plan/unknown_query_field'],
    ['?authorized=1&authorized=0', 'provider_updates_plan/duplicate_query_field'],
    ['?authorized=maybe', 'provider_updates_plan/invalid_boolean'],
    ['?licenseAccepted=2', 'provider_updates_plan/invalid_boolean'],
    ['?diskFreeBytes=-1', 'provider_updates_plan/invalid_integer'],
    ['?diskFreeBytes=1.5', 'provider_updates_plan/invalid_integer'],
    ['?diskFreeBytes=9007199254740992', 'provider_updates_plan/value_out_of_bounds'],
    ['?now=not-a-time', 'provider_updates_plan/invalid_now'],
    ['?now=', 'provider_updates_plan/empty_value'],
    ['?inventory=', 'provider_updates_plan/empty_value'],
    ['?inventory=not-json', 'provider_updates_plan/invalid_json'],
    [`?inventory=${encodeURIComponent('{}')}`, 'provider_updates_plan/invalid_inventory'],
    [`?inventory=${encodeURIComponent(JSON.stringify([{ ...installed(), apiKey: SECRET_KEY_FIELD }]))}`,
      'provider_updates_plan/unknown_field'],
    [`?offers=${encodeURIComponent('{}')}`, 'provider_updates_plan/invalid_offers'],
    [`?offers=${encodeURIComponent('[5]')}`, 'provider_updates_plan/invalid_offers'],
    [`?offers=${encodeURIComponent(JSON.stringify([{ ...runtimeOffer(), apiKey: SECRET_KEY_FIELD }]))}`,
      'provider_updates_plan/unknown_field'],
    [`?offers=${encodeURIComponent(JSON.stringify([
      runtimeOffer({ license: { name: 'x', acceptanceRequired: true, secret: SECRET } }),
    ]))}`, 'provider_updates_plan/unknown_field'],
    [`?offers=${encodeURIComponent(JSON.stringify([
      runtimeOffer({ compatibility: { compatible: true, notes: SECRET, extra: SECRET } }),
    ]))}`, 'provider_updates_plan/unknown_field'],
    [`?activity=${encodeURIComponent('[]')}`, 'provider_updates_plan/invalid_activity'],
    [`?activity=${encodeURIComponent(JSON.stringify({ activeRuns: 0, activeModels: [], owner: SECRET }))}`,
      'provider_updates_plan/unknown_field'],
    [`?activity=${encodeURIComponent(JSON.stringify({ activeRuns: 0, activeModels: 'none' }))}`,
      'provider_updates_plan/invalid_activity'],
    [`?activity=${encodeURIComponent(JSON.stringify({
      activeRuns: 0, activeModels: Array.from({ length: 33 }, (_, i) => `m${i}`),
    }))}`, 'provider_updates_plan/too_many_entries'],
    [`?inventory=${encodeURIComponent(JSON.stringify(
      Array.from({ length: 33 }, (_, i) => installed({ id: `item-${i}` })),
    ))}`, 'provider_updates_plan/too_many_entries'],
    [`?offers=${encodeURIComponent(JSON.stringify(Array.from({ length: 33 }, () => ({}))))}`,
      'provider_updates_plan/too_many_entries'],
    [`?activity=${encodeURIComponent(JSON.stringify({
      activeRuns: 0, activeModels: JSON.parse('['.repeat(10) + ']'.repeat(10)),
    }))}`, 'provider_updates_plan/json_too_deep'],
    [`?activity=${encodeURIComponent(JSON.stringify({
      activeRuns: 0, activeModels: Array.from({ length: 32 }, () => Array.from({ length: 130 }, () => 1)),
    }))}`, 'provider_updates_plan/json_too_large'],
    [`?x=${'a'.repeat(UPDATE_PLAN_LIMITS.maxQueryLength)}`, 'provider_updates_plan/query_too_large'],
    [`?${Array.from({ length: 9 }, () => 'authorized=1').join('&')}`, 'provider_updates_plan/query_too_large'],
  ];
  for (const [query, code] of invalidQueries) {
    expectPlanError(() => parseUpdatePlanQuery(query), code, SECRET_KEY_FIELD);
    expectPlanError(() => parseUpdatePlanQuery(query), code, SECRET);
  }
  expectPlanError(() => parseUpdatePlanQuery(42), 'provider_updates_plan/invalid_query');
  expectPlanError(() => explainProviderUpdatesPlanFromUrl('not a url'), 'provider_updates_plan/invalid_url');

  // Pure provider updates validation errors are re-labelled with a fixed,
  // content-free message (the pure error can otherwise embed supplied ids).
  expectPlanError(
    () => explainProviderUpdatesPlanFromUrl(
      `http://localhost${planQuery(validInput({ inventory: [{ ...installed(), provider: undefined }] }))}`,
    ),
    'provider_updates/invalid_inventory',
    SECRET,
  );
  const duplicateId = `${SECRET}-id`;
  expectPlanError(
    () => explainProviderUpdatesPlan(validInput({ offers: [runtimeOffer({ id: duplicateId }), runtimeOffer({ id: duplicateId })] })),
    'provider_updates/invalid_offer',
    SECRET,
  );
  expectPlanError(
    () => explainProviderUpdatesPlan(validInput({ inventory: [installed({ id: duplicateId }), installed({ id: duplicateId })] })),
    'provider_updates/invalid_inventory',
    SECRET,
  );
  expectPlanError(
    () => explainProviderUpdatesPlan(validInput({ activity: { activeRuns: -1, activeModels: [] } })),
    'provider_updates/invalid_activity',
    SECRET,
  );
  expectPlanError(
    () => explainProviderUpdatesPlan(validInput({ now: undefined })),
    'provider_updates_plan/missing_clock',
    SECRET,
  );
  expectPlanError(
    () => explainProviderUpdatesPlan(validInput({ authorized: 'yes' })),
    'provider_updates_plan/invalid_boolean',
    SECRET,
  );
});

// ---------------------------------------------------------------------------
// 2. Pure plan projection — deterministic, frozen, non-mutating, no echo
// ---------------------------------------------------------------------------

test('update plan projection: eligible plan and explicit exclusions match the pure providerUpdates result, stay deterministic/frozen/non-mutating, and never copy free-form input', () => {
  const input = validInput();
  const inputJson = JSON.stringify(input);
  const view = explainProviderUpdatesPlan(input);

  assert.equal(JSON.stringify(input), inputJson, 'inputs must not be mutated');
  assert.equal(view.schema, PROVIDER_UPDATES_PLAN_EXPLANATION_SCHEMA);
  assert.equal(view.evaluatedAt, NOW);
  assert.equal(view.observationSource, 'owner_supplied_query');
  assert.equal(view.liveInventoryObserved, false);
  assert.equal(view.advisoryOnly, true);
  assert.equal(view.readOnly, true);

  // Cross-check the component status list and unmatched offers with the pure check.
  const pureCheck = checkProviderUpdates({
    inventory: input.inventory, offers: input.offers, now: NOW, diskFreeBytes: FREE,
  });
  assert.deepEqual(view.inventoryStatus, pureCheck.entries.map((entry) => ({
    componentId: entry.componentId,
    provider: entry.provider,
    component: entry.component,
    installedVersion: entry.installed.version,
    status: entry.status,
    latestVersion: entry.latestVersion,
  })));
  assert.deepEqual(view.unmatchedOffers, pureCheck.unmatchedOffers.map((offer) => ({
    offerId: offer.id,
    componentId: offer.componentId,
    provider: offer.provider,
    component: offer.component,
    toVersion: offer.toVersion,
  })));
  assert.deepEqual(view.counts, {
    inventory: 3, offers: 3, eligible: 1, excluded: 2, unmatchedOffers: 1,
    current: 0, updateAvailable: 2, ahead: 0, noOffer: 1,
  });
  const statusById = Object.fromEntries(view.inventoryStatus.map((entry) => [entry.componentId, entry]));
  assert.equal(statusById['acme-runtime'].status, 'update_available');
  assert.equal(statusById['acme-runtime'].latestVersion, '1.3.0');
  assert.equal(statusById['acme-cli'].status, 'update_available');
  assert.equal(statusById['acme-idle'].status, 'no_offer');
  assert.equal(statusById['acme-idle'].latestVersion, null);

  // Eligible plan matches the pure plan's identity, disk, stages and invariants.
  const purePlan = planProviderUpdate({
    offer: input.offers[0], inventory: input.inventory, authorization: true,
    activity: IDLE, diskFreeBytes: FREE, licenseAccepted: true, now: NOW,
  });
  assert.equal(purePlan.eligible, true, JSON.stringify(purePlan.blockers));
  assert.equal(view.plans.length, 1);
  const plan = view.plans[0];
  assert.equal(plan.schema, PROVIDER_UPDATES_PLAN_SCHEMA);
  assert.equal(plan.planId, purePlan.plan.planId);
  assert.equal(plan.offerId, purePlan.plan.offerId);
  assert.equal(plan.componentId, purePlan.plan.componentId);
  assert.deepEqual(plan.from, purePlan.plan.from);
  assert.deepEqual(plan.to, purePlan.plan.to);
  assert.equal(plan.checksumSha256, purePlan.plan.checksumSha256);
  assert.equal(plan.downloadBytes, purePlan.plan.downloadBytes);
  assert.deepEqual(plan.disk, purePlan.plan.disk);
  assert.equal(plan.disk.freeBytes, FREE);
  assert.equal(plan.disk.projectedFreeBytes, FREE - 12_000_000);
  assert.deepEqual(plan.license, { acceptanceRequired: true, accepted: true });
  assert.deepEqual(plan.compatibility, { compatible: true, checkedAt: null });
  assert.equal(plan.rollbackOption.available, true);
  assert.equal(plan.rollbackOption.targetVersion, '1.2.0');
  assert.equal(plan.rollbackOption.targetDigest, D_A);
  assert.equal(plan.rollbackOption.retention, 'until_success');
  assert.equal(plan.createdAt, iso(T));
  assert.deepEqual(plan.stages, purePlan.plan.stages);
  assert.deepEqual(plan.invariants, purePlan.plan.invariants);
  assert.deepEqual(plan.stages.map((stage) => stage.id), [
    'stage', 'verify_checksum', 'smoke_test', 'switch_active', 'commit',
  ]);
  assert.equal(plan.stages.filter((stage) => stage.mutatesActive).length, 1);
  assert.equal(plan.stages.at(-1).mutatesActive, false);

  // Ineligible offer: same primary + ordered blocker codes as the pure result,
  // with fixed explanation text and structured safe checks.
  const pureCli = planProviderUpdate({
    offer: input.offers[1], inventory: input.inventory, authorization: true,
    activity: IDLE, diskFreeBytes: FREE, licenseAccepted: true, now: NOW,
  });
  assert.equal(pureCli.eligible, false);
  assert.deepEqual(pureCli.plan, null);
  assert.equal(view.excluded.length, 2);
  const excluded = view.excluded[0];
  assert.equal(excluded.eligible, false);
  assert.equal(excluded.offerId, 'acme-cli-1.1.0');
  assert.equal(excluded.componentId, 'acme-cli');
  assert.equal(excluded.fromVersion, '1.0.0');
  assert.equal(excluded.toVersion, '1.1.0');
  assert.deepEqual(excluded.blockers.map((blocker) => blocker.code), pureCli.blockers.map((blocker) => blocker.code));
  assert.deepEqual(excluded.blockers.map((blocker) => blocker.code), ['incompatible', 'disk_insufficient']);
  for (const blocker of excluded.blockers) {
    assert.equal(blocker.message, UPDATE_PLAN_BLOCKER_EXPLANATIONS[blocker.code]);
  }
  for (const code of ELIGIBILITY_BLOCKER_CODES) {
    assert.equal(typeof UPDATE_PLAN_BLOCKER_EXPLANATIONS[code], 'string', `missing explanation for ${code}`);
  }
  assert.deepEqual(excluded.checks, {
    authorized: true,
    compatibility: { compatible: false },
    activity: { known: true, idle: true, activeRuns: 0, activeModelCount: 0 },
    disk: { downloadBytes: 1_000, requiredBytes: 900_000_000, freeBytes: FREE, sufficient: false, shortfallBytes: 800_000_000 },
    license: { acceptanceRequired: true, accepted: true },
    checksum: { status: 'valid' },
    baseline: {
      installedVersion: '1.0.0', offerFromVersion: '1.0.0', toVersion: '1.1.0',
      versionMatches: true, digestMatches: true, newer: true,
    },
  });
  assert.deepEqual(excluded.checks.disk, pureCli.eligibility.checks.disk);
  assert.equal(excluded.checks.authorized, pureCli.eligibility.checks.authorization.authorized);
  assert.equal(excluded.checks.activity.idle, pureCli.eligibility.checks.activity.idle);

  // The unmatched ghost offer is both listed in unmatchedOffers and excluded.
  assert.equal(view.excluded[1].offerId, 'ghost-1.1.0');
  assert.deepEqual(view.excluded[1].blockers.map((blocker) => blocker.code), ['not_installed']);
  assert.equal(view.unmatchedOffers[0].offerId, 'ghost-1.1.0');

  // No raw input object, no free-form input strings, no secret-like response keys.
  assert.equal('inventory' in view, false);
  assert.equal('offers' in view, false);
  const keys = allKeys(view);
  for (const forbidden of ['releaseNotes', 'notes', 'checksumError', 'offer', 'activeModels', 'actor', 'licenseName']) {
    assert.equal(keys.includes(forbidden), false, `response must not expose ${forbidden}`);
  }
  assert.deepEqual(secretLikeKeys(view), []);
  const json = JSON.stringify(view);
  assert.equal(json.includes(SECRET), false);
  assert.equal(json.includes(SECRET_KEY_FIELD), false);
  assert.equal(json.includes('"activeModels"'), false);

  // Deterministic byte-identical repeat and input-order independence.
  assert.equal(JSON.stringify(explainProviderUpdatesPlan(validInput())), json);
  assert.equal(
    JSON.stringify(explainProviderUpdatesPlan(validInput({
      inventory: [...input.inventory].reverse(),
      offers: [...input.offers].reverse(),
    }))),
    json,
    'inventory/offer input order must not change the view',
  );
  // Deep-frozen result (cannot be mutated through the returned view).
  assert.equal(Object.isFrozen(view), true);
  assert.equal(Object.isFrozen(view.plans[0]), true);
  assert.equal(Object.isFrozen(view.excluded[0].blockers[0]), true);
  assert.equal(Object.isFrozen(view.inventoryStatus[0]), true);

  // Empty observations are a valid, explicit empty explanation (no fake data).
  const empty = explainProviderUpdatesPlan({ now: NOW });
  assert.deepEqual(empty.counts, {
    inventory: 0, offers: 0, eligible: 0, excluded: 0, unmatchedOffers: 0,
    current: 0, updateAvailable: 0, ahead: 0, noOffer: 0,
  });
  assert.deepEqual(empty.inventoryStatus, []);
  assert.deepEqual(empty.unmatchedOffers, []);
  assert.deepEqual(empty.plans, []);
  assert.deepEqual(empty.excluded, []);
  assert.equal(empty.evaluatedAt, NOW);

  // Default-deny: omitted authorization/activity/license/free disk makes an
  // otherwise eligible offer explicit-blocked instead of producing a plan.
  const blocked = explainProviderUpdatesPlan({
    inventory: input.inventory, offers: [runtimeOffer()], now: NOW,
  });
  assert.equal(blocked.plans.length, 0);
  assert.equal(blocked.excluded.length, 1);
  const codes = blocked.excluded[0].blockers.map((blocker) => blocker.code);
  for (const code of ['unauthorized', 'activity_unknown', 'license_not_accepted', 'disk_free_unknown']) {
    assert.ok(codes.includes(code), `expected blocker ${code} in ${JSON.stringify(codes)}`);
  }
  assert.equal(JSON.stringify(blocked).includes(SECRET), false);
});

// ---------------------------------------------------------------------------
// 3. HTTP route — bounded GET-only read-only surface over owner query data
// ---------------------------------------------------------------------------

test('GET /api/v1/v7/routing/updates/plan: validated query 400s, deterministic explanation from owner-supplied observations, no network/dispatch/DB mutation, no secret echo', async () => {
  const ctx = makeRuntime();
  try {
    const { runtime, clock } = ctx;
    const { app, db } = runtime;
    const before = stateSnapshot(db);

    // Any network attempt while handling the route would fail this test hard.
    let fetchCalls = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => { fetchCalls += 1; throw new Error('network is forbidden in the updates-plan test'); };
    try {
      // No query => an explicit empty explanation using the injected clock.
      let r = await request(app, 'GET', '/api/v1/v7/routing/updates/plan');
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.schema, PROVIDER_UPDATES_PLAN_EXPLANATION_SCHEMA);
      assert.equal(r.body.evaluatedAt, iso(T));
      assert.equal(r.body.observationSource, 'owner_supplied_query');
      assert.equal(r.body.liveInventoryObserved, false);
      assert.equal(r.body.advisoryOnly, true);
      assert.equal(r.body.readOnly, true);
      assert.equal(r.body.counts.offers, 0);
      assert.deepEqual(r.body.plans, []);
      assert.deepEqual(r.body.excluded, []);

      // Valid owner-supplied synthetic observations produce the deterministic view.
      const path = `/api/v1/v7/routing/updates/plan${planQuery(validInput())}`;
      r = await request(app, 'GET', path);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.counts.eligible, 1);
      assert.equal(r.body.counts.excluded, 2);
      assert.equal(r.body.plans[0].planId, explainProviderUpdatesPlan(validInput()).plans[0].planId);
      assert.equal(r.body.excluded[0].offerId, 'acme-cli-1.1.0');
      const first = JSON.stringify(r.body);
      assert.equal(first.includes(SECRET), false);
      assert.equal(first.includes(SECRET_KEY_FIELD), false);
      assert.deepEqual(secretLikeKeys(r.body), []);
      for (const key of ['inventory', 'offers', 'actor', 'authorization', 'activeModels']) {
        assert.equal(key in r.body, false, `response must not expose ${key}`);
      }

      // Same query + same frozen clock => byte-identical response.
      r = await request(app, 'GET', path);
      assert.equal(r.status, 200);
      assert.equal(JSON.stringify(r.body), first);

      // Omitted `now` uses the runtime's injected clock.
      clock.now = T + 60_000;
      r = await request(app, 'GET', `/api/v1/v7/routing/updates/plan${planQuery(validInput({ now: undefined }))}`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.evaluatedAt, iso(T + 60_000));
      assert.equal(r.body.plans[0].createdAt, iso(T + 60_000));
      clock.now = T;

      // Explicit query `now` (ISO with zone) overrides the injected clock only
      // for this projection and never writes state.
      r = await request(app, 'GET', `/api/v1/v7/routing/updates/plan${planQuery(validInput({ now: '2026-06-01T00:00:00.000Z' }))}`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.evaluatedAt, '2026-06-01T00:00:00.000Z');
      r = await request(app, 'GET', `/api/v1/v7/routing/updates/plan${planQuery(validInput({ now: T }))}`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.evaluatedAt, iso(T));
      assert.equal(JSON.stringify(r.body), first);

      // 400 family: parser/transport errors and wrapped pure-validation errors,
      // all with fixed content-free messages and no sentinel echo.
      const invalidQueries = [
        [`?apiKey=${encodeURIComponent(SECRET_KEY_FIELD)}`, 'provider_updates_plan/unknown_query_field'],
        [`?ownerId=${encodeURIComponent(SECRET)}`, 'provider_updates_plan/unknown_query_field'],
        ['?authorized=true&authorized=false', 'provider_updates_plan/duplicate_query_field'],
        ['?authorized=maybe', 'provider_updates_plan/invalid_boolean'],
        ['?licenseAccepted=2', 'provider_updates_plan/invalid_boolean'],
        ['?diskFreeBytes=-1', 'provider_updates_plan/invalid_integer'],
        ['?diskFreeBytes=9007199254740992', 'provider_updates_plan/value_out_of_bounds'],
        ['?now=nope', 'provider_updates_plan/invalid_now'],
        ['?inventory=broken', 'provider_updates_plan/invalid_json'],
        [`?inventory=${encodeURIComponent(JSON.stringify([{ ...installed(), apiKey: SECRET_KEY_FIELD }]))}`,
          'provider_updates_plan/unknown_field'],
        [`?offers=${encodeURIComponent(JSON.stringify([{ ...runtimeOffer(), apiKey: SECRET_KEY_FIELD }]))}`,
          'provider_updates_plan/unknown_field'],
        [`?offers=${encodeURIComponent(JSON.stringify([
          runtimeOffer({ compatibility: { compatible: true, notes: SECRET, extra: SECRET } }),
        ]))}`, 'provider_updates_plan/unknown_field'],
        [planQuery(validInput({ inventory: [{ ...installed(), provider: undefined }] })),
          'provider_updates/invalid_inventory'],
        [planQuery(validInput({ offers: [{ ...runtimeOffer(), provider: undefined }] })),
          'provider_updates/invalid_offer'],
        [planQuery(validInput({ offers: [runtimeOffer({ id: `${SECRET}-dup` }), runtimeOffer({ id: `${SECRET}-dup` })] })),
          'provider_updates/invalid_offer'],
        [planQuery(validInput({ inventory: [installed({ id: `${SECRET}-dup` }), installed({ id: `${SECRET}-dup` })] })),
          'provider_updates/invalid_inventory'],
        [planQuery(validInput({ activity: { activeRuns: -1, activeModels: [] } })),
          'provider_updates/invalid_activity'],
        [planQuery(validInput({ offers: Array.from({ length: 33 }, () => ({})) })),
          'provider_updates_plan/too_many_entries'],
        [`?x=${'a'.repeat(UPDATE_PLAN_LIMITS.maxQueryLength)}`, 'provider_updates_plan/query_too_large'],
      ];
      for (const [query, code] of invalidQueries) {
        const bad = await request(app, 'GET', `/api/v1/v7/routing/updates/plan${query}`);
        assert.equal(bad.status, 400, `${query} status: ${JSON.stringify(bad.body)}`);
        assert.equal(bad.body.code, code, `${query} code`);
        const text = JSON.stringify(bad.body);
        assert.equal(text.includes(SECRET), false, `${query} echoed SECRET`);
        assert.equal(text.includes(SECRET_KEY_FIELD), false, `${query} echoed SECRET_KEY_FIELD`);
      }

      // GET-only: no write method reaches an updates-plan handler.
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const res = await request(app, method, '/api/v1/v7/routing/updates/plan', method === 'DELETE' ? undefined : {});
        assert.equal(res.status, 404, `${method} must not be routed`);
        assert.equal(res.res.headers.get('allow'), null);
      }
      const postWithQuery = await request(app, 'POST',
        `/api/v1/v7/routing/updates/plan${planQuery(validInput())}`, {});
      assert.equal(postWithQuery.status, 404, 'POST with a valid-looking query is still not routed');

      assert.equal(fetchCalls, 0, 'no network call was attempted');
    } finally {
      globalThis.fetch = originalFetch;
    }

    // No mutation, no dispatch, no clock move: every table count, all
    // workforce_settings rows and the routing state row are unchanged.
    assert.equal(stateSnapshot(db), before);
    assert.equal(stateJson(db, V7_ROUTING_STATE_KEY) === null || JSON.parse(stateJson(db, V7_ROUTING_STATE_KEY)).revision >= 1, true);
    assert.equal(clock.now, T);
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 4. Static security contract — no network/filesystem/clock/db in the module
// ---------------------------------------------------------------------------

test('update plan module static contract: only the pure providerUpdates import, no network/fs/db/env/wall-clock/random/child-process tokens, one additive app.js registration', () => {
  const source = readFileSync(new URL('../src/providerUpdatesPlan.js', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/^import\s+([\s\S]*?)\s+from\s+'([^']+)';/gm)];
  assert.equal(imports.length, 1);
  assert.equal(imports[0][2], '../../../packages/shall-product/src/providerUpdates.js');
  assert.ok(!/from\s+'(?:node:http|node:https|node:net|node:tls|node:dns|node:child_process|node:fs|hono|.*v3-client)/.test(source));
  assert.ok(!/\b(?:fetch|XMLHttpRequest|WebSocket)\s*\(/.test(source));
  assert.ok(!/\b(?:Date\.now|Math\.random|setTimeout|setInterval|process\.env|eval|require)\b/.test(source));
  assert.ok(!/\b(?:db\.prepare|\.run\(|writeFileSync|appendFileSync)\b/.test(source));
  for (const fn of ['buildUpdateInventory', 'normalizeUpdateOffer', 'checkProviderUpdates', 'planProviderUpdate']) {
    assert.ok(source.includes(fn), `new module must use pure ${fn}`);
  }
  assert.ok(source.includes('provider_updates_plan/invalid_url'));
  assert.ok(source.includes('advisoryOnly: true') && source.includes('liveInventoryObserved: false'));

  const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const routeSource = readFileSync(new URL('../src/v7RoutingTeamRoutes.js', import.meta.url), 'utf8');
  const registrations = routeSource.match(/app\.get\('\/api\/v1\/v7\/routing\/updates\/plan'/g) ?? [];
  assert.equal(registrations.length, 1, 'the updates-plan route is registered exactly once');
  assert.ok(routeSource.includes(
    "app.get('/api/v1/v7/routing/updates/plan', (c) => v7RtGet(c, () => v7RoutingTeam.explainUpdatePlan(c.req.url)));",
  ));
  assert.equal((routeSource.match(/explainUpdatePlan/g) ?? []).length, 1);
  assert.equal((appSource.match(/explainUpdatePlan/g) ?? []).length, 0);
  assert.equal((appSource.match(/\bregisterV7RoutingTeamRoutes\(app, \{ v7RoutingTeam, v7JsonBody, v7BadBody \}\);/g) ?? []).length, 1);
  // APPJS-EXTRACTION-5 moved the gate body to requestAuthGate.js.
  const gateSource = readFileSync(new URL('../src/requestAuthGate.js', import.meta.url), 'utf8');
  assert.ok(gateSource.includes(
    "authGateDeny(c, 403, 'authz/route-not-wired', 'this route is restricted to the instance owner until per-principal authorization is wired')",
  ));

  const runtimeSource = readFileSync(new URL('../src/v7RoutingTeamRuntime.js', import.meta.url), 'utf8');
  assert.ok(runtimeSource.includes(
    'const explainUpdatePlan = (rawUrl) => explainProviderUpdatesPlanFromUrl(rawUrl, { now: nowIso() });',
  ));
  assert.ok(runtimeSource.includes('explainRoute, explainUpdatePlan, validateCheckpoint, planProviderHandoff,'));
  assert.ok(runtimeSource.includes(
    "if (error instanceof ProviderUpdatesPlanError || error?.name === 'ProviderUpdatesPlanError') return 400;",
  ));
  assert.ok(runtimeSource.includes(
    "if (error instanceof ProviderUpdatesError || error?.name === 'ProviderUpdatesError') return 400;",
  ));
});

// ---------------------------------------------------------------------------
// 5. Auth via loopback IdP — signed-out 401 / non-owner 403 / owner 200
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w728test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w728-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43168/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-7281', email: 'w728-owner@example.invalid', email_verified: true,
  name: 'W728 Owner', picture: 'https://example.invalid/w728-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-7282', email: 'w728-second@example.invalid', email_verified: true,
  name: 'W728 Second', picture: 'https://example.invalid/w728-second.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined,
});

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

function requestWithCookie(app, method, path, { body, cookie, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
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
  return { cookie: `shall_web_session=${session.value}`, session };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w728-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w728-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w728-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w728_second';
  const userId = 'u_w728_second_owner';
  const workspaceId = 'w_w728_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W728 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w728-second@example.invalid', 'W728 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W728 Second Workspace');
  return { orgId, userId, workspaceId };
}

test('updates-plan route with loopback IdP: signed-out 401, non-owner 403, owner 200; denied/forged attempts change nothing and owner POST is not routed', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-v7upd-auth-'));
      const clock = { now: T };
      const runtime = createApp({
        dbPath: join(dir, 'v7upd-auth.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      });
      try {
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(runtime.app);
        const other = await signIn(runtime.app, { params: { test_user: '1' } });

        const before = stateSnapshot(runtime.db);
        const promptsBefore = runtime.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c;
        const query = planQuery(validInput());

        // Signed-out: 401 with and without a valid observation query.
        for (const path of [
          '/api/v1/v7/routing/updates/plan',
          `/api/v1/v7/routing/updates/plan${query}`,
        ]) {
          const res = await runtime.app.request(`http://localhost${path}`);
          assert.equal(res.status, 401, `signed-out GET ${path}`);
          assert.equal((await res.json()).code, 'auth/not-signed-in');
        }

        // Second signed-in account: 403 everywhere, including forged owner fields.
        for (const path of [
          '/api/v1/v7/routing/updates/plan',
          `/api/v1/v7/routing/updates/plan${query}`,
          `/api/v1/v7/routing/updates/plan?ownerId=${encodeURIComponent(runtime.bootstrap.owner.id)}`,
        ]) {
          const res = await requestWithCookie(runtime.app, 'GET', path, { cookie: other.cookie });
          assert.equal(res.status, 403, `non-owner GET ${path}`);
          assert.equal((await res.json()).code, 'authz/route-not-wired');
        }
        let res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/routing/updates/plan', {
          cookie: other.cookie, body: { authorized: true },
        });
        assert.equal(res.status, 403, 'non-owner POST updates-plan');
        assert.equal((await res.json()).code, 'authz/route-not-wired');

        // Owner is admitted; the response is the validated explanation view.
        res = await requestWithCookie(runtime.app, 'GET',
          `/api/v1/v7/routing/updates/plan${query}`, { cookie: owner.cookie });
        assert.equal(res.status, 200, await res.clone().text());
        const body = await res.json();
        assert.equal(body.schema, PROVIDER_UPDATES_PLAN_EXPLANATION_SCHEMA);
        assert.equal(body.counts.eligible, 1);
        assert.equal(body.counts.excluded, 2);
        assert.equal(body.plans.length, 1);
        assert.equal(body.excluded[0].offerId, 'acme-cli-1.1.0');
        assert.equal(JSON.stringify(body).includes(SECRET), false);

        // Owner cannot smuggle authority through a query field outside the allow-list.
        res = await requestWithCookie(runtime.app, 'GET',
          `/api/v1/v7/routing/updates/plan?ownerId=${encodeURIComponent(runtime.bootstrap.owner.id)}`,
          { cookie: owner.cookie });
        assert.equal(res.status, 400);
        assert.equal((await res.json()).code, 'provider_updates_plan/unknown_query_field');

        // POST is not registered for the updates-plan path (read-only GET only).
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/routing/updates/plan', {
          cookie: owner.cookie, body: { authorized: true },
        });
        assert.equal(res.status, 404, 'owner POST updates-plan is not routed');

        // Nothing was created or mutated by any denied/allowed call.
        assert.equal(stateSnapshot(runtime.db), before);
        assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c, promptsBefore);
        assert.equal(clock.now, T);
      } finally {
        try { runtime.db.close(); } catch { /* closed */ }
        rmSync(dir, { recursive: true, force: true });
      }
    });
  } finally {
    await provider.close();
  }
});
