// V7.1 P1-08 — SW-455/P1-08 regression tests for the w447 project health
// route findings F1-F4.
//
//   F1: the report digest is recomputed and must match the report content.
//   F2: report.project.id and provenance.projectId must equal the authorized
//       path projectId.
//   F3: an out-of-range numeric injected clock is invalid_configuration.
//   F4: /workspace, D:/, ~/ and file:/ path forms are withheld.
//
// Most cases use a small deterministic report produced by the real evaluator.
// One case uses the real adapter + real DB-membership authorizer against a
// migrated temp SQLite file to preserve the valid 200/read-only contract.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { migrate } from '../../../packages/shall-store/src/migrate.js';
import {
  digestProjectHealth,
  evaluateProjectHealth,
} from '../../../packages/shall-product/src/projectHealth.js';
import {
  PROJECT_HEALTH_ADAPTER_LIMITATIONS,
  PROJECT_HEALTH_ADAPTER_PROVENANCE_SCHEMA,
  PROJECT_HEALTH_ADAPTER_SCHEMA,
  PROJECT_HEALTH_ADAPTER_VERSION,
  assessProjectHealthFromSqlite,
} from '../src/projectHealthAdapter.js';
import {
  PROJECT_HEALTH_ROUTE_ERROR_CODES as CODES,
  createProjectHealthRouteHandler,
  createProjectMembershipAuthorizer,
} from '../src/projectHealthRoute.js';

const NOW_MS = Date.parse('2026-12-23T10:00:00.000Z');
const NOW_ISO = new Date(NOW_MS).toISOString();
const PROJECT_ID = 'p-health-w455';
const OTHER_PROJECT_ID = 'p-other-w455';
const USER_ID = 'user-w455';
const ACCOUNT_ID = 'acct-w455';

const AUTH_CONTEXT = Object.freeze({
  kind: 'session',
  principal: Object.freeze({
    userId: USER_ID,
    accountId: ACCOUNT_ID,
    tenantId: 'tenant-w455',
    status: 'active',
  }),
  session: Object.freeze({
    id: 'sess-w455',
    accountId: ACCOUNT_ID,
    revokedAt: null,
  }),
});

function buildBundle(projectId = PROJECT_ID, nowIso = NOW_ISO) {
  const report = evaluateProjectHealth(
    { project: { id: projectId, name: `Health ${projectId}` } },
    { now: nowIso },
  );
  return {
    schema: PROJECT_HEALTH_ADAPTER_SCHEMA,
    version: PROJECT_HEALTH_ADAPTER_VERSION,
    readOnly: true,
    report,
    provenance: {
      schema: PROJECT_HEALTH_ADAPTER_PROVENANCE_SCHEMA,
      version: 1,
      readOnly: true,
      projectId,
    },
    limitations: [...PROJECT_HEALTH_ADAPTER_LIMITATIONS],
  };
}

function makeHarness(bundle = buildBundle(), options = {}) {
  const calls = { authorize: 0, now: 0, read: 0 };
  const readProjectHealth = options.readProjectHealth ?? (() => bundle);
  const handler = createProjectHealthRouteHandler({
    authorizeProject: () => {
      calls.authorize += 1;
      return options.authorizeResult ?? { allowed: true, type: 'project', id: PROJECT_ID, action: 'read' };
    },
    readProjectHealth: (projectId, readOptions) => {
      calls.read += 1;
      return readProjectHealth(projectId, readOptions);
    },
    now: () => {
      calls.now += 1;
      return options.now ? options.now() : new Date(NOW_MS);
    },
  });
  return { handler, calls };
}

function get(handler, projectId = PROJECT_ID, extra = {}) {
  return handler({ method: 'GET', authContext: AUTH_CONTEXT, projectId, ...extra });
}

function assertRejected(outcome, code) {
  assert.equal(outcome.status, 500);
  assert.equal(outcome.body.code, code);
  assert.deepEqual(Object.keys(outcome.body).sort(), ['code', 'error']);
  assert.equal(outcome.headers['cache-control'], 'no-store');
  assert.equal('report' in outcome.body, false);
}

// ---------------------------------------------------------------------------
// F1 — report digest is recomputed
// ---------------------------------------------------------------------------

test('F1: a valid report digest is accepted; tampered status or nested content keeping the old digest is rejected invalid_reader_result', async () => {
  const valid = buildBundle();
  assert.equal(digestProjectHealth(valid.report), valid.report.digest);

  const good = makeHarness(valid);
  const accepted = await get(good.handler);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.projectId, PROJECT_ID);
  assert.equal(accepted.body.report.project.id, PROJECT_ID);
  assert.equal(accepted.body.provenance.projectId, PROJECT_ID);
  assert.equal(accepted.body.report.digest, digestProjectHealth(accepted.body.report));
  assert.equal(good.calls.authorize, 1);
  assert.equal(good.calls.now, 1);
  assert.equal(good.calls.read, 1);

  const tamperedStatus = structuredClone(valid);
  tamperedStatus.report.status = tamperedStatus.report.status === 'healthy' ? 'unhealthy' : 'healthy';
  assert.notEqual(digestProjectHealth(tamperedStatus.report), tamperedStatus.report.digest);
  const statusRun = makeHarness(tamperedStatus);
  const statusOutcome = await get(statusRun.handler);
  assertRejected(statusOutcome, CODES.invalidReaderResult);
  assert.equal(statusRun.calls.read, 1);

  const tamperedNested = structuredClone(valid);
  tamperedNested.report.summary.reasonCount += 1;
  assert.notEqual(digestProjectHealth(tamperedNested.report), tamperedNested.report.digest);
  const nestedRun = makeHarness(tamperedNested);
  const nestedOutcome = await get(nestedRun.handler);
  assertRejected(nestedOutcome, CODES.invalidReaderResult);

  // The check is digest binding, not a semantic re-evaluation: once the digest
  // is recomputed for the same bytes the bundle is accepted again.
  const rehashed = structuredClone(tamperedStatus);
  rehashed.report.digest = digestProjectHealth(rehashed.report);
  const rehashedRun = makeHarness(rehashed);
  const rehashedOutcome = await get(rehashedRun.handler);
  assert.equal(rehashedOutcome.status, 200);
  assert.equal(rehashedOutcome.body.report.digest, rehashed.report.digest);
});

// ---------------------------------------------------------------------------
// F2 — bundle is bound to the authorized path projectId
// ---------------------------------------------------------------------------

test('F2: another project bundle, report/provenance id mismatches and missing ids are rejected invalid_reader_result', async () => {
  const valid = buildBundle();

  const otherRun = makeHarness(buildBundle(OTHER_PROJECT_ID));
  const otherOutcome = await get(otherRun.handler);
  assertRejected(otherOutcome, CODES.invalidReaderResult);
  assert.equal(JSON.stringify(otherOutcome.body).includes(OTHER_PROJECT_ID), false);

  const reportMismatch = structuredClone(valid);
  reportMismatch.report.project.id = OTHER_PROJECT_ID;
  reportMismatch.report.digest = digestProjectHealth(reportMismatch.report);
  assert.equal(reportMismatch.report.digest, digestProjectHealth(reportMismatch.report));
  const reportRun = makeHarness(reportMismatch);
  assertRejected(await get(reportRun.handler), CODES.invalidReaderResult);

  const provenanceMismatch = structuredClone(valid);
  provenanceMismatch.provenance.projectId = OTHER_PROJECT_ID;
  assert.equal(provenanceMismatch.report.digest, digestProjectHealth(provenanceMismatch.report));
  const provenanceRun = makeHarness(provenanceMismatch);
  assertRejected(await get(provenanceRun.handler), CODES.invalidReaderResult);

  const missingReportId = structuredClone(valid);
  delete missingReportId.report.project.id;
  missingReportId.report.digest = digestProjectHealth(missingReportId.report);
  const missingReportRun = makeHarness(missingReportId);
  assertRejected(await get(missingReportRun.handler), CODES.invalidReaderResult);

  const missingProvenanceId = structuredClone(valid);
  delete missingProvenanceId.provenance.projectId;
  const missingProvenanceRun = makeHarness(missingProvenanceId);
  assertRejected(await get(missingProvenanceRun.handler), CODES.invalidReaderResult);

  // Positive control: the matching path id is still accepted.
  const good = makeHarness();
  const accepted = await get(good.handler);
  assert.equal(accepted.status, 200);
});

// ---------------------------------------------------------------------------
// F3 — out-of-range numeric clock is invalid_configuration
// ---------------------------------------------------------------------------

test('F3: finite numeric clocks outside the Date range and non-finite numbers are 500 invalid_configuration with no reader call', async () => {
  for (const value of [
    8640000000000001,
    1e20,
    -8640000000000001,
    -1e20,
    Number.POSITIVE_INFINITY,
    Number.NaN,
  ]) {
    const run = makeHarness(buildBundle(), { now: () => value });
    const outcome = await get(run.handler);
    assertRejected(outcome, CODES.invalidConfiguration);
    assert.equal(run.calls.authorize, 1, String(value));
    assert.equal(run.calls.now, 1, String(value));
    assert.equal(run.calls.read, 0, String(value));
  }

  // In-range epoch milliseconds still normalize to the injected instant.
  const good = makeHarness(buildBundle(), { now: () => NOW_MS });
  const accepted = await get(good.handler);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.report.evaluatedAt, NOW_ISO);
  assert.equal(good.calls.read, 1);
});

// ---------------------------------------------------------------------------
// F4 — wider unsafe-path patterns
// ---------------------------------------------------------------------------

test('F4: /workspace, D:/ and D:\\, ~/, file:/ and file:// paths are withheld 500 unsafe_response even with a valid digest', async () => {
  const valid = buildBundle();
  const probes = [
    '/workspace/w455-private/leak',
    'D:/data/w455-private/leak',
    'd:\\data\\w455-private\\leak',
    '~/private-folder/w455-private',
    '~\\private-folder\\w455-private',
    'file:/w455-private/leak',
    'FILE:///w455-private/leak',
  ];
  for (const probe of probes) {
    const bundle = structuredClone(valid);
    bundle.report.project.name = probe;
    bundle.report.digest = digestProjectHealth(bundle.report);
    const run = makeHarness(bundle);
    const outcome = await get(run.handler);
    assertRejected(outcome, CODES.unsafeResponse);
    assert.equal(JSON.stringify(outcome.body).includes('w455-private'), false, probe);
    assert.equal(run.calls.read, 1, probe);
  }

  // Positive control: a benign label is still accepted.
  const good = makeHarness();
  assert.equal((await get(good.handler)).status, 200);
});

// ---------------------------------------------------------------------------
// Preserved contract — auth, method order, real SQLite valid 200, no writes
// ---------------------------------------------------------------------------

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function snapshotDir(dir) {
  const files = readdirSync(dir).sort();
  return { files, hashes: files.map((name) => sha256File(join(dir, name))) };
}

function makeRealFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w455-project-health-fixes-'));
  const path = join(dir, 'health.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    migrate(db);
    db.exec('PRAGMA journal_mode = DELETE');
    const seededAt = '2026-12-01T00:00:00.000Z';
    db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?, ?, ?)').run('tenant-w455', 'tenant-w455', 'W455 Tenant');
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run('org-w455', 'tenant-w455', 'W455 Org');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)').run('ws-w455', 'org-w455', 'W455 Workspace');
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?, ?, ?, ?, ?, ?)')
      .run(USER_ID, 'tenant-w455', 'user-w455@example.invalid', 'W455 Owner', 'org_owner', 'active');
    db.prepare('INSERT INTO shall_accounts (id, user_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(ACCOUNT_ID, USER_ID, 'active', seededAt, seededAt);
    db.prepare(
      'INSERT INTO shall_account_memberships (id, account_id, organization_id, status, created_at, updated_at) '
      + 'VALUES (?, ?, ?, ?, ?, ?)',
    ).run('mem-w455', ACCOUNT_ID, 'org-w455', 'active', seededAt, seededAt);
    db.prepare('INSERT INTO shall_account_membership_roles (membership_id, role, granted_at) VALUES (?, ?, ?)')
      .run('mem-w455', 'org_owner', seededAt);
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind) VALUES (?, ?, ?, ?)')
      .run(PROJECT_ID, 'ws-w455', 'W455 Health Project', 'existing');
  } finally {
    db.close();
  }
  return { dir, path };
}

test('preserved contract: real SQLite valid 200 with matching ids/digest, auth/method unchanged, reader/clock not called on 401/405, directory bytes unchanged', async (t) => {
  const { dir, path } = makeRealFixture(t);
  const before = snapshotDir(dir);
  const db = new DatabaseSync(path, { readOnly: true });
  t.after(() => { try { db.close(); } catch { /* already closed */ } });
  const authorizeProject = createProjectMembershipAuthorizer({ db });
  const calls = { authorize: 0, now: 0, read: 0 };
  const handler = createProjectHealthRouteHandler({
    authorizeProject: (ctx, id) => {
      calls.authorize += 1;
      return authorizeProject(ctx, id);
    },
    readProjectHealth: (id, opts) => {
      calls.read += 1;
      return assessProjectHealthFromSqlite(path, id, opts);
    },
    now: () => {
      calls.now += 1;
      return new Date(NOW_MS);
    },
  });

  const accepted = await get(handler);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers['cache-control'], 'no-store');
  assert.equal(accepted.body.projectId, PROJECT_ID);
  assert.equal(accepted.body.report.project.id, PROJECT_ID);
  assert.equal(accepted.body.provenance.projectId, PROJECT_ID);
  assert.equal(accepted.body.report.evaluatedAt, NOW_ISO);
  assert.equal(accepted.body.report.digest, digestProjectHealth(accepted.body.report));
  assert.equal(accepted.body.readOnly, true);
  assert.equal(calls.authorize, 1);
  assert.equal(calls.now, 1);
  assert.equal(calls.read, 1);

  const missingAuth = await handler({ method: 'GET', authContext: null, projectId: PROJECT_ID });
  assert.equal(missingAuth.status, 401);
  assert.equal(missingAuth.body.code, CODES.authRequired);
  const post = await handler({ method: 'POST', authContext: AUTH_CONTEXT, projectId: PROJECT_ID });
  assert.equal(post.status, 405);
  assert.equal(post.body.code, CODES.methodNotAllowed);
  assert.equal(post.headers.allow, 'GET');
  assert.equal(calls.authorize, 1);
  assert.equal(calls.now, 1);
  assert.equal(calls.read, 1);

  // Valid read did not write: directory listing and file hashes are identical.
  assert.deepEqual(snapshotDir(dir), before);
});
