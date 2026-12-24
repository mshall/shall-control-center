// V7.1 P1-08 — SW-462/P1-08/R05 independent validation of the w455 fixes for
// the w447 project health route findings F1-F4.
//
// VALIDATION ONLY: this file adds no source change and makes no source edit.
// It independently exercises the real route handler, real DB-membership
// authorizer and real SQLite adapter against a freshly migrated 70-migration
// temp SQLite database with synthetic rows. Auth contexts are frozen fake
// verified-session objects; there is no network, cookie/session lifecycle or
// owner data involved.
//
// Coverage:
//   F1: recomputed report digest rejects tampered status and nested content.
//   F2: real other-project bundle and missing/mismatched report/provenance
//       project ids are rejected 500 invalid_reader_result without echo.
//   F3: out-of-range, infinite and NaN numeric clocks are 500
//       invalid_configuration with zero reader calls.
//   F4: /workspace, D:/, D:\, ~/, ~\, file:/ and file:// paths are withheld.
//   Preserved: real 70-migration temp SQLite valid 200, 401/405 ordering and
//   Allow: GET, directory hashes unchanged (no writes).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { migrate } from '../../../packages/shall-store/src/migrate.js';
import { digestProjectHealth } from '../../../packages/shall-product/src/projectHealth.js';
import {
  assessProjectHealthFromSqlite,
} from '../src/projectHealthAdapter.js';
import {
  PROJECT_HEALTH_ROUTE_ERROR_CODES as CODES,
  createProjectHealthRouteHandler,
  createProjectMembershipAuthorizer,
} from '../src/projectHealthRoute.js';

const MIGRATION_COUNT = 70;
const NOW_MS = Date.parse('2026-12-23T11:30:00.000Z');
const NOW_ISO = new Date(NOW_MS).toISOString();
const SEEDED_AT = '2026-12-01T00:00:00.000Z';
const HEX_DIGEST = /^[0-9a-f]{64}$/;
const TAMPER_SENTINEL = 'W462_TAMPERED_NESTED_REASON';
const PATH_SENTINEL = 'w462-private';

const TENANT_ID = 'tenant-w462-audit';
const ORG_ID = 'org-w462-audit';
const WORKSPACE_ID = 'ws-w462-audit';
const USER_ID = 'user-w462-audit';
const ACCOUNT_ID = 'acct-w462-audit';
const PROJECT_ID = 'p-health-w462-audit';
const OTHER_PROJECT_ID = 'p-other-w462-audit';

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

const AUTH_CONTEXT = deepFreeze({
  kind: 'session',
  principal: {
    userId: USER_ID,
    accountId: ACCOUNT_ID,
    tenantId: TENANT_ID,
    status: 'active',
    displayName: 'W462 Audit Owner',
    email: 'w462-audit@example.invalid',
  },
  session: {
    id: 'sess-w462-audit',
    accountId: ACCOUNT_ID,
    revokedAt: null,
  },
});

const sha256File = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

function snapshotDir(dir) {
  const files = readdirSync(dir).sort();
  const hashes = {};
  for (const name of files) hashes[name] = sha256File(join(dir, name));
  return { files, hashes };
}

function makeFixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w462-health-fixes-audit-'));
  const path = join(dir, 'health.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    migrate(db);
    db.exec('PRAGMA journal_mode = DELETE');
    db.exec('PRAGMA foreign_keys = ON');
    seedFixture(db, options);
  } finally {
    db.close();
  }
  return { dir, path };
}

function seedFixture(db, options) {
  db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?, ?, ?)')
    .run(TENANT_ID, TENANT_ID, 'W462 Audit Tenant');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)')
    .run(ORG_ID, TENANT_ID, 'W462 Audit Org');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)')
    .run(WORKSPACE_ID, ORG_ID, 'W462 Audit Workspace');
  db.prepare(
    'INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(USER_ID, TENANT_ID, 'w462-audit@example.invalid', 'W462 Audit Owner', 'org_owner', 'active');
  db.prepare('INSERT INTO shall_accounts (id, user_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(ACCOUNT_ID, USER_ID, 'active', SEEDED_AT, SEEDED_AT);
  db.prepare(
    'INSERT INTO shall_account_memberships (id, account_id, organization_id, status, created_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?)',
  ).run('mem-w462-audit', ACCOUNT_ID, ORG_ID, 'active', SEEDED_AT, SEEDED_AT);
  db.prepare('INSERT INTO shall_account_membership_roles (membership_id, role, granted_at) VALUES (?, ?, ?)')
    .run('mem-w462-audit', 'org_owner', SEEDED_AT);
  db.prepare('INSERT INTO projects (id, workspace_id, name, kind) VALUES (?, ?, ?, ?)')
    .run(PROJECT_ID, WORKSPACE_ID, options.projectName ?? 'W462 Health Project', 'existing');
  db.prepare('INSERT INTO projects (id, workspace_id, name, kind) VALUES (?, ?, ?, ?)')
    .run(OTHER_PROJECT_ID, WORKSPACE_ID, 'W462 Other Health Project', 'existing');
}

/**
 * Real route handler with a real read-only DB handle, real DB membership
 * authorizer and the real SQLite reader. Dependency wrappers count calls and
 * record the authorize -> now -> read ordering.
 */
function makeHarness(t, path, options = {}) {
  const db = new DatabaseSync(path, { readOnly: true });
  t.after(() => { try { db.close(); } catch { /* already closed */ } });
  const membershipAuthorizer = createProjectMembershipAuthorizer({ db });
  const calls = { authorize: 0, now: 0, read: 0 };
  const events = [];
  const readImpl = options.readProjectHealth
    ?? ((projectId, opts) => assessProjectHealthFromSqlite(path, projectId, opts));
  const nowImpl = options.now ?? (() => new Date(NOW_MS));
  const handler = createProjectHealthRouteHandler({
    authorizeProject: (authContext, projectId) => {
      calls.authorize += 1;
      events.push('authorize');
      return membershipAuthorizer(authContext, projectId);
    },
    readProjectHealth: (projectId, opts) => {
      calls.read += 1;
      events.push('read');
      return readImpl(projectId, opts);
    },
    now: () => {
      calls.now += 1;
      events.push('now');
      return nowImpl();
    },
  });
  return { handler, calls, events, db };
}

function get(handler, overrides = {}) {
  return handler({
    method: 'GET',
    authContext: AUTH_CONTEXT,
    projectId: PROJECT_ID,
    ...overrides,
  });
}

function assertFixedError(outcome, status, code) {
  assert.equal(outcome.status, status);
  assert.equal(outcome.body.code, code);
  assert.deepEqual(Object.keys(outcome.body).sort(), ['code', 'error']);
  assert.equal(typeof outcome.body.error, 'string');
  assert.ok(outcome.body.error.length > 0);
  assert.equal(outcome.headers['cache-control'], 'no-store');
  assert.equal(Object.hasOwn(outcome.body, 'report'), false);
  assert.equal(Object.hasOwn(outcome.body, 'provenance'), false);
}

// ---------------------------------------------------------------------------
// Preserved real contract
// ---------------------------------------------------------------------------

test('real contract: 70-migration temp SQLite + real authorizer/reader still returns 200; 401/405 ordering, Allow: GET and zero-write bytes are preserved', async (t) => {
  const { dir, path } = makeFixture(t);
  const before = snapshotDir(dir);
  assert.deepEqual(before.files, ['health.sqlite']);

  const h = makeHarness(t, path);
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, MIGRATION_COUNT);
  assert.equal(h.db.prepare('SELECT journal_mode AS mode FROM pragma_journal_mode').get().mode, 'delete');
  assert.deepEqual(h.db.prepare('PRAGMA foreign_key_check').all(), []);

  // The read-only authorizer/reader handle refuses a write.
  assert.throws(() => h.db.exec("UPDATE projects SET name = 'w462-changed' WHERE id = 'p-health-w462-audit'"));
  assert.deepEqual(snapshotDir(dir), before);

  const accepted = await get(h.handler);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers['cache-control'], 'no-store');
  assert.equal(accepted.body.readOnly, true);
  assert.equal(accepted.body.projectId, PROJECT_ID);
  assert.equal(accepted.body.actor.source, 'verified_session');
  assert.deepEqual(accepted.body.actor, {
    source: 'verified_session', userId: USER_ID, accountId: ACCOUNT_ID,
  });
  assert.equal(accepted.body.report.project.id, PROJECT_ID);
  assert.equal(accepted.body.provenance.projectId, PROJECT_ID);
  assert.equal(accepted.body.report.evaluatedAt, NOW_ISO);
  assert.match(accepted.body.report.digest, HEX_DIGEST);
  assert.equal(accepted.body.report.digest, digestProjectHealth(accepted.body.report));
  assert.deepEqual(h.calls, { authorize: 1, now: 1, read: 1 });
  assert.deepEqual(h.events, ['authorize', 'now', 'read']);

  // Missing auth: 401 before method/id/authorizer, clock and reader untouched.
  const missing = await get(h.handler, { authContext: null });
  assertFixedError(missing, 401, CODES.authRequired);
  assert.equal(missing.headers.allow, undefined);
  assert.deepEqual(h.calls, { authorize: 1, now: 1, read: 1 });
  assert.deepEqual(h.events, ['authorize', 'now', 'read']);

  // Missing auth + POST stays 401 (auth beats method).
  const unauthPost = await get(h.handler, { authContext: null, method: 'POST' });
  assertFixedError(unauthPost, 401, CODES.authRequired);

  // Malformed auth context is 401 and never reaches the authorizer.
  const badAuth = await get(h.handler, { authContext: { ...AUTH_CONTEXT, kind: 'legacy-bootstrap' } });
  assertFixedError(badAuth, 401, CODES.authInvalid);

  // Authenticated POST with an invalid id stays 405 (method before id/authorizer).
  const post = await get(h.handler, { method: 'POST', projectId: '../invalid' });
  assertFixedError(post, 405, CODES.methodNotAllowed);
  assert.equal(post.headers.allow, 'GET');

  assert.deepEqual(h.calls, { authorize: 1, now: 1, read: 1 });
  assert.deepEqual(h.events, ['authorize', 'now', 'read']);

  // A second valid read is still 200 and leaves every byte untouched.
  assert.equal((await get(h.handler)).status, 200);
  assert.equal(h.calls.read, 2);
  assert.equal(h.calls.now, 2);
  assert.equal(h.calls.authorize, 2);
  assert.deepEqual(snapshotDir(dir), before);
});

// ---------------------------------------------------------------------------
// F1 — report digest is recomputed
// ---------------------------------------------------------------------------

test('F1: tampered status and nested report content with the original 64-hex digest are 500 invalid_reader_result; recomputed digest is required', async (t) => {
  const { path } = makeFixture(t);
  const goodBundle = assessProjectHealthFromSqlite(path, PROJECT_ID, { now: NOW_ISO });
  assert.match(goodBundle.report.digest, HEX_DIGEST);
  assert.equal(digestProjectHealth(goodBundle.report), goodBundle.report.digest);
  assert.ok(goodBundle.report.reasons.length > 0);

  let currentBundle = goodBundle;
  const h = makeHarness(t, path, { readProjectHealth: () => structuredClone(currentBundle) });

  const accepted = await get(h.handler);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.report.digest, digestProjectHealth(accepted.body.report));

  const mutations = [
    {
      name: 'status',
      mutate: (bundle) => {
        bundle.report.status = bundle.report.status === 'healthy' ? 'unhealthy' : 'healthy';
      },
    },
    {
      name: 'nested summary.reasonCount',
      mutate: (bundle) => { bundle.report.summary.reasonCount += 1; },
    },
    {
      name: 'nested reasons[0].message',
      mutate: (bundle) => { bundle.report.reasons[0].message = TAMPER_SENTINEL; },
    },
    {
      name: 'nested dimensions.coverage.status',
      mutate: (bundle) => {
        bundle.report.dimensions.coverage.status
          = bundle.report.dimensions.coverage.status === 'unknown' ? 'healthy' : 'unknown';
      },
    },
    {
      name: 'nested policy.staleAfterHours',
      mutate: (bundle) => { bundle.report.policy.staleAfterHours += 1; },
    },
    {
      name: 'digest-only last-character flip',
      mutate: (bundle) => {
        const last = bundle.report.digest.endsWith('0') ? '1' : '0';
        bundle.report.digest = bundle.report.digest.slice(0, 63) + last;
      },
    },
  ];

  for (const { name, mutate } of mutations) {
    const tampered = structuredClone(goodBundle);
    const originalDigest = tampered.report.digest;
    mutate(tampered);

    // Pre-fix sensitivity: every tampered report still carries a
    // format-valid lowercase 64-hex digest. The old gate checked only this
    // shape (w447 F1), so it could not reject these cases; the recomputed
    // digest now differs from the retained digest.
    assert.match(tampered.report.digest, HEX_DIGEST, name);
    assert.notEqual(digestProjectHealth(tampered.report), tampered.report.digest, name);
    if (name === 'digest-only last-character flip') {
      assert.equal(digestProjectHealth(tampered.report), originalDigest, name);
    }

    currentBundle = tampered;
    const readBefore = h.calls.read;
    const outcome = await get(h.handler);
    assertFixedError(outcome, 500, CODES.invalidReaderResult);
    assert.equal(JSON.stringify(outcome.body).includes(TAMPER_SENTINEL), false, name);
    assert.equal(h.calls.read, readBefore + 1, name);
  }

  // Boundary: digest binding, not semantic re-evaluation. Recomputing the
  // digest for the same tampered contents is accepted again (documented limit).
  const rehashed = structuredClone(goodBundle);
  rehashed.report.status = rehashed.report.status === 'healthy' ? 'unhealthy' : 'healthy';
  rehashed.report.digest = digestProjectHealth(rehashed.report);
  currentBundle = rehashed;
  const rehashedOutcome = await get(h.handler);
  assert.equal(rehashedOutcome.status, 200);
  assert.equal(rehashedOutcome.body.report.status, rehashed.report.status);
  assert.equal(rehashedOutcome.body.report.digest, rehashed.report.digest);
  assert.equal(rehashedOutcome.body.report.digest, digestProjectHealth(rehashedOutcome.body.report));
});

// ---------------------------------------------------------------------------
// F2 — bundle bound to the authorized path projectId
// ---------------------------------------------------------------------------

test('F2: real other-project bundle and missing/mismatched report.project.id or provenance.projectId are 500 invalid_reader_result with no id echo', async (t) => {
  const { path } = makeFixture(t);
  const goodBundle = assessProjectHealthFromSqlite(path, PROJECT_ID, { now: NOW_ISO });
  const otherBundle = assessProjectHealthFromSqlite(path, OTHER_PROJECT_ID, { now: NOW_ISO });

  assert.equal(otherBundle.report.project.id, OTHER_PROJECT_ID);
  assert.equal(otherBundle.provenance.projectId, OTHER_PROJECT_ID);
  assert.equal(digestProjectHealth(otherBundle.report), otherBundle.report.digest);
  assert.match(otherBundle.report.digest, HEX_DIGEST);

  // The other-project bundle is a legitimate real reader result for its own
  // path: the same owner is authorized there and gets 200 with matching ids.
  const legit = makeHarness(t, path);
  const otherPathOutcome = await get(legit.handler, { projectId: OTHER_PROJECT_ID });
  assert.equal(otherPathOutcome.status, 200);
  assert.equal(otherPathOutcome.body.projectId, OTHER_PROJECT_ID);
  assert.equal(otherPathOutcome.body.report.project.id, OTHER_PROJECT_ID);
  assert.equal(otherPathOutcome.body.provenance.projectId, OTHER_PROJECT_ID);

  let currentBundle = structuredClone(otherBundle);
  const h = makeHarness(t, path, { readProjectHealth: () => structuredClone(currentBundle) });

  // Serving the real other-project bundle under the authorized PROJECT_ID path.
  const otherOutcome = await get(h.handler);
  assertFixedError(otherOutcome, 500, CODES.invalidReaderResult);
  let serialized = JSON.stringify(otherOutcome.body);
  assert.equal(serialized.includes(OTHER_PROJECT_ID), false);
  assert.equal(serialized.includes(PROJECT_ID), false);
  assert.equal(JSON.stringify(otherOutcome.headers).includes(OTHER_PROJECT_ID), false);
  assert.equal(h.calls.read, 1);
  assert.equal(h.calls.authorize, 1);

  const idCases = [
    {
      name: 'missing report.project.id',
      mutate: (bundle) => {
        delete bundle.report.project.id;
        bundle.report.digest = digestProjectHealth(bundle.report);
      },
    },
    {
      name: 'mismatched report.project.id',
      mutate: (bundle) => {
        bundle.report.project.id = OTHER_PROJECT_ID;
        bundle.report.digest = digestProjectHealth(bundle.report);
      },
    },
    {
      name: 'missing provenance.projectId',
      mutate: (bundle) => { delete bundle.provenance.projectId; },
    },
    {
      name: 'mismatched provenance.projectId',
      mutate: (bundle) => { bundle.provenance.projectId = OTHER_PROJECT_ID; },
    },
  ];

  for (const { name, mutate } of idCases) {
    const mutated = structuredClone(goodBundle);
    mutate(mutated);

    // Each mutated bundle still has a matching real report digest; the
    // rejection therefore comes from the project binding check, not F1.
    assert.equal(digestProjectHealth(mutated.report), mutated.report.digest, name);

    currentBundle = mutated;
    const readBefore = h.calls.read;
    const outcome = await get(h.handler);
    assertFixedError(outcome, 500, CODES.invalidReaderResult);
    serialized = JSON.stringify(outcome.body);
    assert.equal(serialized.includes(OTHER_PROJECT_ID), false, name);
    assert.equal(serialized.includes(PROJECT_ID), false, name);
    assert.equal(h.calls.read, readBefore + 1, name);
  }

  // Positive control: the authorized project's own real bundle still passes.
  currentBundle = structuredClone(goodBundle);
  const goodOutcome = await get(h.handler);
  assert.equal(goodOutcome.status, 200);
  assert.equal(goodOutcome.body.report.project.id, PROJECT_ID);
  assert.equal(goodOutcome.body.provenance.projectId, PROJECT_ID);
});

// ---------------------------------------------------------------------------
// F3 — out-of-range numeric clock
// ---------------------------------------------------------------------------

test('F3: out-of-range finite, infinite and NaN numeric clocks are 500 invalid_configuration with zero reader calls; in-range control stays 200', async (t) => {
  const { path } = makeFixture(t);
  const clocks = [
    ['Date range +1 ms', 8640000000000001],
    ['Date range -1 ms', -8640000000000001],
    ['1e20', 1e20],
    ['-1e20', -1e20],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['NaN', Number.NaN],
    ['Number.MAX_VALUE', Number.MAX_VALUE],
  ];

  for (const [name, value] of clocks) {
    const h = makeHarness(t, path, { now: () => value });
    const outcome = await get(h.handler);
    assertFixedError(outcome, 500, CODES.invalidConfiguration);
    assert.equal(JSON.stringify(outcome.body).includes('RangeError'), false, name);
    assert.deepEqual(h.calls, { authorize: 1, now: 1, read: 0 }, name);
    assert.deepEqual(h.events, ['authorize', 'now'], name);
  }

  // In-range epoch milliseconds still normalize to the canonical instant.
  const good = makeHarness(t, path, { now: () => NOW_MS });
  const accepted = await get(good.handler);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.report.evaluatedAt, NOW_ISO);
  assert.deepEqual(good.calls, { authorize: 1, now: 1, read: 1 });
  assert.deepEqual(good.events, ['authorize', 'now', 'read']);

  // Auth still precedes clock validation: unauthenticated + Infinity -> 401.
  const noAuth = makeHarness(t, path, { now: () => Number.POSITIVE_INFINITY });
  const unauth = await get(noAuth.handler, { authContext: null });
  assertFixedError(unauth, 401, CODES.authRequired);
  assert.deepEqual(noAuth.calls, { authorize: 0, now: 0, read: 0 });
  assert.deepEqual(noAuth.events, []);
});

// ---------------------------------------------------------------------------
// F4 — wider unsafe-path patterns
// ---------------------------------------------------------------------------

test('F4: /workspace, D:/, D:\\, ~/, ~\\, file:/ and file:// paths are 500 unsafe_response with a valid recomputed digest; benign control stays 200', async (t) => {
  const { path } = makeFixture(t);
  const goodBundle = assessProjectHealthFromSqlite(path, PROJECT_ID, { now: NOW_ISO });

  const probes = [
    '/workspace/w462-private/leak',
    'D:/data/w462-private/leak',
    'D:\\data\\w462-private\\leak',
    '~/private-folder/w462-private',
    '~\\private-folder\\w462-private',
    'file:/w462-private/leak',
    'file://w462-private/leak',
    'file:///w462-private/leak',
  ];

  let currentBundle = goodBundle;
  const h = makeHarness(t, path, { readProjectHealth: () => structuredClone(currentBundle) });

  for (const probe of probes) {
    const tampered = structuredClone(goodBundle);
    tampered.report.project.name = probe;
    tampered.report.digest = digestProjectHealth(tampered.report);
    assert.equal(digestProjectHealth(tampered.report), tampered.report.digest, probe);
    assert.match(tampered.report.digest, HEX_DIGEST, probe);

    currentBundle = tampered;
    const readBefore = h.calls.read;
    const outcome = await get(h.handler);
    assertFixedError(outcome, 500, CODES.unsafeResponse);
    assert.equal(JSON.stringify(outcome.body).includes(PATH_SENTINEL), false, probe);
    assert.equal(h.calls.read, readBefore + 1, probe);
  }

  // Path in a nested allowlisted report field (not only the project name).
  const nested = structuredClone(goodBundle);
  nested.report.reasons[0].message = '/workspace/w462-private/nested-leak';
  nested.report.digest = digestProjectHealth(nested.report);
  currentBundle = nested;
  const nestedOutcome = await get(h.handler);
  assertFixedError(nestedOutcome, 500, CODES.unsafeResponse);
  assert.equal(JSON.stringify(nestedOutcome.body).includes(PATH_SENTINEL), false);

  // Negative control: a benign label and a benign https URL are not withheld.
  for (const label of ['W462 Health Project', 'https://example.invalid/w462-public-docs']) {
    const benign = structuredClone(goodBundle);
    benign.report.project.name = label;
    benign.report.digest = digestProjectHealth(benign.report);
    currentBundle = benign;
    const outcome = await get(h.handler);
    assert.equal(outcome.status, 200, label);
    assert.equal(outcome.body.report.project.name, label);
  }

  // End-to-end persisted label through the real reader: the adapter echoes the
  // project name, and the route's content safety net must withhold it.
  const persistedProbe = '/workspace/w462-private/persisted-label';
  const persisted = makeFixture(t, { projectName: persistedProbe });
  const persistedBundle = assessProjectHealthFromSqlite(persisted.path, PROJECT_ID, { now: NOW_ISO });
  assert.equal(persistedBundle.report.project.name, persistedProbe);
  assert.equal(digestProjectHealth(persistedBundle.report), persistedBundle.report.digest);
  const persistedHarness = makeHarness(t, persisted.path);
  const persistedOutcome = await get(persistedHarness.handler);
  assertFixedError(persistedOutcome, 500, CODES.unsafeResponse);
  assert.equal(JSON.stringify(persistedOutcome.body).includes(PATH_SENTINEL), false);
  assert.deepEqual(persistedHarness.calls, { authorize: 1, now: 1, read: 1 });
});
