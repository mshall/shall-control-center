// W863 — outcome-economics reader resilience for already-poisoned legacy
// resource_usage rows. W860 made writes safe and hardened the token-accounting
// reader; the raw listUsage readers behind /usage, /analytics and /joins could
// still throw on a pre-existing tokens_input=2^53 (or huge REAL / malformed
// numeric) row. These tests use synthetic in-memory SQLite only: no network,
// provider, spend, credentials, real ledger or production data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { OutcomeEconomicsService } from '../../../packages/shall-product/src/outcomeEconomics.js';

function addProject(runtime, id) {
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, runtime.bootstrap.workspaceId, `W863 ${id}`, 'greenfield', 'active');
  return id;
}

async function request(runtime, path, { method = 'GET', body } = {}) {
  const res = await runtime.app.request(`http://localhost${path}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = null; }
  return { status: res.status, body: parsed, text };
}

const INSERT_USAGE_SQL = `INSERT INTO resource_usage
  (id, project_id, prompt_id, agent, provider, model, role, task_type, cost_class, amount_usd,
   allocation_method, tokens_input, tokens_output, duration_ms, retry_count, evidence, recorded_at, created_by, created_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;

function insertLegacyUsage(runtime, overrides = {}) {
  const row = {
    id: 'ru_w863_legacy', projectId: 'p1', promptId: null,
    agent: 'legacy-poison-agent', provider: 'legacy-poison', model: 'legacy-poison-model',
    role: null, taskType: null, costClass: 'actual_billed', amountUsd: 0.01, allocationMethod: null,
    tokensInput: 0, tokensOutput: 0, durationMs: null, retryCount: 0,
    evidence: 'W863 legacy synthetic row', recordedAt: '2026-12-20T12:00:00.000Z',
    createdBy: 'owner', createdAt: '2026-12-20T12:00:00.000Z',
    ...overrides,
  };
  runtime.db.prepare(INSERT_USAGE_SQL).run(
    row.id, row.projectId, row.promptId, row.agent, row.provider, row.model, row.role, row.taskType,
    row.costClass, row.amountUsd, row.allocationMethod, row.tokensInput, row.tokensOutput,
    row.durationMs, row.retryCount, row.evidence, row.recordedAt, row.createdBy, row.createdAt,
  );
  return row;
}

function usageRowCount(runtime) {
  return runtime.db.prepare('SELECT count(*) AS n FROM resource_usage').get().n;
}

// ---------------------------------------------------------------------------
// 1. Service level: one unreadable legacy row never hides or corrupts the rest
// ---------------------------------------------------------------------------

test('W863-1 listUsage/listUsageWithCoverage: unsafe legacy rows are excluded per row, counted, and valid rows stay exact', () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  try {
    addProject(runtime, 'p1');
    addProject(runtime, 'p2');
    const svc = new OutcomeEconomicsService(runtime.db);

    const v1 = svc.recordUsage({
      projectId: 'p1', costClass: 'actual_billed', amountUsd: 1.25, tokensInput: 10, tokensOutput: 5,
      durationMs: 100, retryCount: 1, provider: 'valid-provider', model: 'valid-model', agent: 'valid-agent',
      evidence: 'W863 valid v1', recordedAt: '2026-12-20T10:00:00.000Z',
    });
    const v2 = svc.recordUsage({
      projectId: 'p1', costClass: 'incremental_spend', amountUsd: 0.5, tokensInput: 20, tokensOutput: 7,
      retryCount: 0, provider: 'valid-provider', model: 'valid-model', agent: 'valid-agent',
      evidence: 'W863 valid v2', recordedAt: '2026-12-20T11:00:00.000Z',
    });
    const other = svc.recordUsage({
      projectId: 'p2', costClass: 'actual_billed', amountUsd: 3, tokensInput: 100, tokensOutput: 40,
      retryCount: 0, evidence: 'W863 other project valid', recordedAt: '2026-12-20T10:30:00.000Z',
    });

    // Direct SQL inserts simulating rows written before the safe-integer guard
    // (or by hand): 2^53 INTEGER, huge REAL, TEXT, fractional, and an amount
    // whose micro-USD conversion overflows; one more outside the window used below.
    insertLegacyUsage(runtime, { id: 'ru_w863_int', tokensInput: 2 ** 53, recordedAt: '2026-12-20T12:00:00.000Z' });
    insertLegacyUsage(runtime, { id: 'ru_w863_real', tokensInput: 1e30, recordedAt: '2026-12-20T12:01:00.000Z' });
    insertLegacyUsage(runtime, { id: 'ru_w863_text', tokensInput: 'abc', recordedAt: '2026-12-20T12:02:00.000Z' });
    insertLegacyUsage(runtime, { id: 'ru_w863_fraction', tokensOutput: 1.5, recordedAt: '2026-12-20T12:03:00.000Z' });
    insertLegacyUsage(runtime, { id: 'ru_w863_amount', amountUsd: 1e308, recordedAt: '2026-12-20T12:04:00.000Z' });
    insertLegacyUsage(runtime, { id: 'ru_w863_outside', tokensInput: 2 ** 53, recordedAt: '2026-12-01T00:00:00.000Z' });

    const all = svc.listUsageWithCoverage({ projectId: 'p1' });
    assert.deepEqual(all.usage.map((u) => u.id), [v2.id, v1.id], 'only valid rows, newest first');
    assert.deepEqual(all.usageCoverage, {
      table: 'resource_usage',
      totalRows: 8,
      usableRows: 2,
      invalidRows: 6,
      includedRows: 2,
      maxRows: 1000,
      truncated: false,
      partial: true,
      warnings: all.usageCoverage.warnings,
      note: all.usageCoverage.note,
    });
    assert.equal(all.usageCoverage.warnings.length, 1);
    assert.match(all.usageCoverage.warnings[0], /^6 resource_usage row\(s\) matched this scope/);
    assert.match(all.usageCoverage.warnings[0], /partial/);
    assert.match(all.usageCoverage.note, /invalidRows/);
    assert.equal(JSON.stringify(all).includes('ru_w863_int'), false, 'dropped ids are not echoed');
    assert.equal(JSON.stringify(all).includes('9007199254740992'), false, 'raw unsafe value is never echoed');
    assert.equal(JSON.stringify(all).includes('legacy-poison'), false, 'dropped row attribution is not aggregated');

    // Valid rows keep their exact values and shape (same view as before).
    assert.equal(all.usage[0].tokensInput, 20);
    assert.equal(all.usage[0].tokensOutput, 7);
    assert.equal(all.usage[0].amountUsd, 0.5);
    assert.equal(all.usage[0].retryCount, 0);
    assert.equal(all.usage[0].provenance.mode, 'manual');
    assert.equal(all.usage[1].tokensInput, 10);
    assert.equal(all.usage[1].tokensOutput, 5);
    assert.equal(all.usage[1].durationMs, 100);
    assert.equal(all.usage[1].retryCount, 1);
    assert.equal(all.usage[1].amountUsd, 1.25);
    assert.equal(all.usage[1].provider, 'valid-provider');

    // Backwards-compatible listUsage returns the same valid array.
    assert.deepEqual(svc.listUsage({ projectId: 'p1' }), all.usage);

    // Project isolation: the other project keeps its valid row and never
    // inherits the invalid-row count from p1.
    const p2 = svc.listUsageWithCoverage({ projectId: 'p2' });
    assert.deepEqual(p2.usage.map((u) => u.id), [other.id]);
    assert.equal(p2.usage[0].tokensInput, 100);
    assert.equal(p2.usageCoverage.totalRows, 1);
    assert.equal(p2.usageCoverage.usableRows, 1);
    assert.equal(p2.usageCoverage.invalidRows, 0);
    assert.equal(p2.usageCoverage.partial, false);
    assert.deepEqual(p2.usageCoverage.warnings, []);

    // Window filter still applies to both valid and invalid rows: the 5 invalid
    // rows in 2026-12-20 are counted, the 2026-12-01 invalid row is not.
    const windowed = svc.listUsageWithCoverage({ projectId: 'p1', from: '2026-12-20T00:00:00.000Z', to: '2026-12-21T00:00:00.000Z' });
    assert.deepEqual(windowed.usage.map((u) => u.id), [v2.id, v1.id]);
    assert.equal(windowed.usageCoverage.totalRows, 7);
    assert.equal(windowed.usageCoverage.usableRows, 2);
    assert.equal(windowed.usageCoverage.invalidRows, 5);
    const narrow = svc.listUsageWithCoverage({ projectId: 'p1', from: '2026-12-20T10:30:00.000Z', to: '2026-12-20T23:00:00.000Z' });
    assert.deepEqual(narrow.usage.map((u) => u.id), [v2.id]);
    assert.equal(narrow.usageCoverage.invalidRows, 5);
    assert.equal(narrow.usageCoverage.totalRows, 6);
    assert.equal(narrow.usageCoverage.usableRows, 1);

    // costClass filter and createdBy filter apply to the coverage counts too.
    const billed = svc.listUsageWithCoverage({ projectId: 'p1', costClass: 'actual_billed' });
    assert.deepEqual(billed.usage.map((u) => u.id), [v1.id]);
    assert.equal(billed.usageCoverage.usableRows, 1);
    assert.equal(billed.usageCoverage.invalidRows, 6);
    assert.equal(billed.usageCoverage.totalRows, 7);
    const nobody = svc.listUsageWithCoverage({ projectId: 'p1', createdBy: 'nobody' });
    assert.deepEqual(nobody.usage, []);
    assert.equal(nobody.usageCoverage.totalRows, 0);
    assert.equal(nobody.usageCoverage.warnings.length, 0);

    // analytics / economicsJoins use the same tolerant read and expose coverage.
    const analytics = svc.analytics({ projectId: 'p1' });
    assert.equal(analytics.usage.records, 2);
    assert.equal(analytics.usage.tokensInput, 30);
    assert.equal(analytics.usage.tokensOutput, 12);
    assert.equal(analytics.usage.totalRetries, 1);
    assert.equal(analytics.usageCoverage.invalidRows, 6);
    assert.equal(analytics.joins.usageCoverage, undefined, 'joins coverage lives on the analytics envelope');
    assert.equal(analytics.dataLimitations.invalidUsageRows, 6);
    assert.match(analytics.dataLimitations.note, /6 resource_usage row\(s\) could not be normalized/);
    assert.match(analytics.dataLimitations.note, /partial/);
    const joins = svc.economicsJoins({ projectId: 'p1' });
    assert.equal(joins.usageCoverage.invalidRows, 6);
    assert.equal(joins.usageCoverage.usableRows, 2);
    assert.equal(joins.provenance.manualRecords, 2);
    assert.ok(joins.attribution.byModel.every((g) => g.provider === 'valid-provider'));
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 2. HTTP: /usage, /analytics, /joins all answer 200 with honest coverage
// ---------------------------------------------------------------------------

test('W863-2 HTTP /usage, /analytics, /joins: poisoned legacy rows no longer 500 and are excluded with coverage counts', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  try {
    addProject(runtime, 'p1');
    addProject(runtime, 'p2');

    const u1 = await request(runtime, '/api/v1/outcome-economics/usage', {
      method: 'POST',
      body: {
        projectId: 'p1', costClass: 'actual_billed', amountUsd: 2, tokensInput: 100, tokensOutput: 50,
        retryCount: 1, provider: 'valid-provider', model: 'valid-model', agent: 'valid-agent',
        evidence: 'W863 valid usage one', recordedAt: '2026-12-20T10:00:00.000Z',
      },
    });
    assert.equal(u1.status, 201, u1.text);
    const u2 = await request(runtime, '/api/v1/outcome-economics/usage', {
      method: 'POST',
      body: {
        projectId: 'p1', costClass: 'actual_billed', amountUsd: 1, tokensInput: 200, tokensOutput: 25,
        retryCount: 0, provider: 'valid-provider', model: 'valid-model', agent: 'valid-agent',
        evidence: 'W863 valid usage two', recordedAt: '2026-12-20T11:00:00.000Z',
      },
    });
    assert.equal(u2.status, 201, u2.text);
    const outcome = await request(runtime, '/api/v1/outcome-economics/outcomes', {
      method: 'POST',
      body: {
        projectId: 'p1', outcomeType: 'verified_feature', agent: 'valid-agent', provider: 'valid-provider',
        model: 'valid-model', evidence: 'W863 verified outcome evidence', verifiedBy: 'reviewer',
        occurredAt: '2026-12-20T09:00:00.000Z',
      },
    });
    assert.equal(outcome.status, 201, outcome.text);

    insertLegacyUsage(runtime, { id: 'ru_w863_http_int', tokensInput: 2 ** 53, recordedAt: '2026-12-20T12:00:00.000Z' });
    insertLegacyUsage(runtime, { id: 'ru_w863_http_real', tokensInput: 1e30, recordedAt: '2026-12-20T12:01:00.000Z' });
    insertLegacyUsage(runtime, { id: 'ru_w863_http_text', tokensInput: 'abc', recordedAt: '2026-12-20T12:02:00.000Z' });

    const before = usageRowCount(runtime);

    const usage = await request(runtime, '/api/v1/outcome-economics/usage?projectId=p1');
    assert.equal(usage.status, 200, usage.text);
    assert.equal(usage.body.projectId, 'p1');
    assert.deepEqual(usage.body.usage.map((u) => u.id), [u2.body.id, u1.body.id], 'poisoned rows are not returned');
    assert.equal(usage.body.usage[0].tokensInput, 200);
    assert.equal(usage.body.usage[1].tokensInput, 100);
    assert.equal(usage.body.usage[0].amountUsd, 1);
    assert.equal(usage.body.usage[1].amountUsd, 2);
    assert.deepEqual(Object.keys(usage.body.usageCoverage).sort(), [
      'includedRows', 'invalidRows', 'maxRows', 'note', 'partial', 'table', 'totalRows',
      'truncated', 'usableRows', 'warnings',
    ]);
    assert.equal(usage.body.usageCoverage.table, 'resource_usage');
    assert.equal(usage.body.usageCoverage.totalRows, 5);
    assert.equal(usage.body.usageCoverage.usableRows, 2);
    assert.equal(usage.body.usageCoverage.invalidRows, 3);
    assert.equal(usage.body.usageCoverage.includedRows, 2);
    assert.equal(usage.body.usageCoverage.maxRows, 1000);
    assert.equal(usage.body.usageCoverage.truncated, false);
    assert.equal(usage.body.usageCoverage.partial, true);
    assert.equal(usage.body.usageCoverage.warnings.length, 1);
    assert.match(usage.body.usageCoverage.warnings[0], /3 resource_usage row\(s\)/);
    assert.equal(usage.text.includes('9007199254740992'), false, 'unsafe integer is never echoed');
    assert.equal(usage.text.includes('1e+30'), false, 'huge REAL is never echoed');
    assert.equal(usage.text.includes('legacy-poison'), false, 'dropped row fields are never echoed');

    const analytics = await request(runtime, '/api/v1/outcome-economics/analytics?projectId=p1');
    assert.equal(analytics.status, 200, analytics.text);
    assert.equal(analytics.body.outcomes.totalVerified, 1);
    assert.equal(analytics.body.usage.records, 2, 'only valid usage is aggregated');
    assert.equal(analytics.body.usage.tokensInput, 300);
    assert.equal(analytics.body.usage.tokensOutput, 75);
    assert.equal(analytics.body.usage.totalRetries, 1);
    assert.equal(analytics.body.paidCostPerVerifiedOutcome, 3, 'paid cost uses valid rows only: (2 + 1) / 1');
    assert.deepEqual(analytics.body.usageCoverage, usage.body.usageCoverage);
    assert.equal(analytics.body.dataLimitations.invalidUsageRows, 3);
    assert.match(analytics.body.dataLimitations.note, /3 resource_usage row\(s\) could not be normalized/);
    assert.match(analytics.body.dataLimitations.note, /partial/);
    assert.equal(analytics.text.includes('9007199254740992'), false);
    assert.equal(analytics.text.includes('legacy-poison'), false, 'invalid row attribution never enters joins');
    const models = analytics.body.joins.attribution.byModel;
    assert.equal(models.length, 1);
    assert.equal(models[0].provider, 'valid-provider');
    assert.equal(models[0].usageRecords, 2);
    assert.equal(models[0].tokensInput, 300);
    assert.equal(models[0].paidCostUsd, 3);

    const joins = await request(runtime, '/api/v1/outcome-economics/joins?projectId=p1');
    assert.equal(joins.status, 200, joins.text);
    assert.deepEqual(joins.body.usageCoverage, usage.body.usageCoverage);
    assert.deepEqual(joins.body.attribution, analytics.body.joins.attribution);
    assert.deepEqual(joins.body.workflow, analytics.body.joins.workflow);
    assert.equal(joins.body.provenance.manualRecords, 2);
    assert.equal(joins.body.provenance.capturedRecords, 0);
    assert.equal(joins.text.includes('legacy-poison'), false);

    // Isolation: a clean project still reports zero invalid rows.
    const clean = await request(runtime, '/api/v1/outcome-economics/joins?projectId=p2');
    assert.equal(clean.status, 200, clean.text);
    assert.equal(clean.body.usageCoverage.totalRows, 0);
    assert.equal(clean.body.usageCoverage.invalidRows, 0);
    const cleanUsage = await request(runtime, '/api/v1/outcome-economics/usage?projectId=p2');
    assert.equal(cleanUsage.status, 200, cleanUsage.text);
    assert.deepEqual(cleanUsage.body.usage, []);
    assert.equal(cleanUsage.body.usageCoverage.partial, false);

    // Every read is idempotent and never writes.
    assert.equal(usageRowCount(runtime), before);
    const again = await request(runtime, '/api/v1/outcome-economics/usage?projectId=p1');
    assert.equal(again.status, 200, again.text);
    assert.deepEqual(again.body.usageCoverage, usage.body.usageCoverage);
    assert.equal(usageRowCount(runtime), before);
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 3. Empty / clean coverage is honest and clean rows keep invalidRows 0
// ---------------------------------------------------------------------------

test('W863-3 empty and clean projects report zero invalid rows and no partial warnings', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  try {
    addProject(runtime, 'p_empty');
    addProject(runtime, 'p_clean');

    const empty = await request(runtime, '/api/v1/outcome-economics/usage?projectId=p_empty');
    assert.equal(empty.status, 200, empty.text);
    assert.deepEqual(empty.body.usage, []);
    assert.deepEqual(empty.body.usageCoverage, {
      table: 'resource_usage', totalRows: 0, usableRows: 0, invalidRows: 0, includedRows: 0,
      maxRows: 1000, truncated: false, partial: false, warnings: [], note: empty.body.usageCoverage.note,
    });
    assert.equal(typeof empty.body.usageCoverage.note, 'string');

    const emptyAnalytics = await request(runtime, '/api/v1/outcome-economics/analytics?projectId=p_empty');
    assert.equal(emptyAnalytics.status, 200, emptyAnalytics.text);
    assert.equal(emptyAnalytics.body.usage.records, 0);
    assert.deepEqual(emptyAnalytics.body.usageCoverage, empty.body.usageCoverage);
    assert.equal(emptyAnalytics.body.dataLimitations.invalidUsageRows, 0);
    assert.equal(emptyAnalytics.body.dataLimitations.usageRowsTruncated, false);
    assert.equal(emptyAnalytics.body.dataLimitations.note.includes('partial'), false);

    const emptyJoins = await request(runtime, '/api/v1/outcome-economics/joins?projectId=p_empty');
    assert.equal(emptyJoins.status, 200, emptyJoins.text);
    assert.deepEqual(emptyJoins.body.usageCoverage, empty.body.usageCoverage);
    assert.deepEqual(emptyJoins.body.attribution.byModel, []);

    const a = await request(runtime, '/api/v1/outcome-economics/usage', {
      method: 'POST',
      body: {
        projectId: 'p_clean', costClass: 'actual_billed', amountUsd: 1, tokensInput: 11, tokensOutput: 3,
        evidence: 'W863 clean row a', recordedAt: '2026-12-20T10:00:00.000Z',
      },
    });
    assert.equal(a.status, 201, a.text);
    const b = await request(runtime, '/api/v1/outcome-economics/usage', {
      method: 'POST',
      body: {
        projectId: 'p_clean', costClass: 'local_estimated', amountUsd: 0.25, tokensInput: 5, tokensOutput: 2,
        evidence: 'W863 clean row b', recordedAt: '2026-12-20T11:00:00.000Z',
      },
    });
    assert.equal(b.status, 201, b.text);

    const clean = await request(runtime, '/api/v1/outcome-economics/usage?projectId=p_clean');
    assert.equal(clean.status, 200, clean.text);
    assert.equal(clean.body.usage.length, 2);
    assert.equal(clean.body.usageCoverage.totalRows, 2);
    assert.equal(clean.body.usageCoverage.usableRows, 2);
    assert.equal(clean.body.usageCoverage.invalidRows, 0);
    assert.equal(clean.body.usageCoverage.includedRows, 2);
    assert.equal(clean.body.usageCoverage.truncated, false);
    assert.equal(clean.body.usageCoverage.partial, false);
    assert.deepEqual(clean.body.usageCoverage.warnings, []);
    assert.equal(clean.body.usage[0].tokensInput, 5, 'the local_estimated row is newest');
    assert.equal(clean.body.usage[1].tokensInput, 11);

    // Filters narrow coverage as well as the usage array.
    const filtered = await request(runtime, '/api/v1/outcome-economics/usage?projectId=p_clean&costClass=local_estimated');
    assert.equal(filtered.status, 200, filtered.text);
    assert.deepEqual(filtered.body.usage.map((u) => u.id), [b.body.id]);
    assert.equal(filtered.body.usageCoverage.totalRows, 1);
    assert.equal(filtered.body.usageCoverage.usableRows, 1);
    assert.equal(filtered.body.usageCoverage.invalidRows, 0);
    const windowed = await request(runtime, `/api/v1/outcome-economics/usage?projectId=p_clean&from=${encodeURIComponent('2026-12-20T10:30:00.000Z')}`);
    assert.equal(windowed.status, 200, windowed.text);
    assert.deepEqual(windowed.body.usage.map((u) => u.id), [b.body.id]);
    assert.equal(windowed.body.usageCoverage.totalRows, 1);

    const cleanAnalytics = await request(runtime, '/api/v1/outcome-economics/analytics?projectId=p_clean');
    assert.equal(cleanAnalytics.status, 200, cleanAnalytics.text);
    assert.equal(cleanAnalytics.body.usageCoverage.invalidRows, 0);
    assert.equal(cleanAnalytics.body.usage.records, 2);
    assert.equal(cleanAnalytics.body.dataLimitations.invalidUsageRows, 0);
    assert.equal(cleanAnalytics.body.dataLimitations.note.includes('partial'), false);
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 4. The write guard still rejects 2^53 with no write; MAX_SAFE stays exact
// ---------------------------------------------------------------------------

test('W863-4 new POST 2^53 stays 400 with zero writes; MAX_SAFE is accepted and reads back exactly', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  try {
    addProject(runtime, 'p1');
    const rowsBefore = usageRowCount(runtime);
    const changesBefore = runtime.db.prepare('SELECT total_changes() AS n').get().n;

    for (const field of ['tokensInput', 'tokensOutput', 'durationMs', 'retryCount']) {
      const res = await request(runtime, '/api/v1/outcome-economics/usage', {
        method: 'POST',
        body: {
          projectId: 'p1', costClass: 'actual_billed', amountUsd: 0, tokensInput: 0, tokensOutput: 0,
          evidence: 'W863 rejected unsafe write', [field]: 2 ** 53,
        },
      });
      assert.equal(res.status, 400, `${field}: ${res.text}`);
      assert.equal(res.text.includes('9007199254740992'), false, `${field}: raw unsafe value never echoed`);
      assert.equal(usageRowCount(runtime), rowsBefore, `${field}: no row written`);
      assert.equal(runtime.db.prepare('SELECT total_changes() AS n').get().n, changesBefore, `${field}: no DB write`);
    }

    const accepted = await request(runtime, '/api/v1/outcome-economics/usage', {
      method: 'POST',
      body: {
        projectId: 'p1', costClass: 'actual_billed', amountUsd: 0,
        tokensInput: Number.MAX_SAFE_INTEGER, tokensOutput: 0,
        evidence: 'W863 max safe usage', recordedAt: '2026-12-20T00:00:00.000Z',
      },
    });
    assert.equal(accepted.status, 201, accepted.text);
    assert.equal(accepted.body.tokensInput, Number.MAX_SAFE_INTEGER);

    // Put one legacy poisoned row next to the valid MAX_SAFE row: reads still
    // answer 200 and the exact valid value survives (also through analytics).
    insertLegacyUsage(runtime, { id: 'ru_w863_after_max', tokensInput: 2 ** 53, recordedAt: '2026-12-21T00:00:00.000Z' });
    const usage = await request(runtime, '/api/v1/outcome-economics/usage?projectId=p1');
    assert.equal(usage.status, 200, usage.text);
    assert.equal(usage.body.usage.length, 1);
    assert.equal(usage.body.usage[0].tokensInput, Number.MAX_SAFE_INTEGER);
    assert.equal(usage.body.usageCoverage.invalidRows, 1);
    assert.equal(usage.body.usageCoverage.usableRows, 1);
    assert.equal(usage.body.usageCoverage.totalRows, 2);
    const analytics = await request(runtime, '/api/v1/outcome-economics/analytics?projectId=p1');
    assert.equal(analytics.status, 200, analytics.text);
    assert.equal(analytics.body.usage.tokensInput, Number.MAX_SAFE_INTEGER);
    assert.equal(analytics.body.usageCoverage.invalidRows, 1);
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 5. The 1000-row cap applies to usable rows; invalid rows never consume a slot
// ---------------------------------------------------------------------------

test('W863-5 1000-row cap covers usable rows only; truncated and partial coverage are reported', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  try {
    addProject(runtime, 'p1');
    const base = Date.parse('2026-12-20T00:00:00.000Z');
    const insert = runtime.db.prepare(INSERT_USAGE_SQL);
    runtime.db.exec('BEGIN');
    try {
      for (let i = 0; i < 1001; i += 1) {
        const at = new Date(base + i * 1000).toISOString();
        insert.run(
          `ru_w863_cap_${String(i).padStart(4, '0')}`, 'p1', null, 'cap-agent', 'cap-provider', 'cap-model',
          null, null, 'actual_billed', 0, null, i, 0, null, 0, `W863 cap valid ${i}`, at, 'owner', at,
        );
      }
      for (let i = 0; i < 3; i += 1) {
        const at = new Date(base + 2_000_000 + i * 1000).toISOString();
        insert.run(
          `ru_w863_cap_bad_${i}`, 'p1', null, 'legacy-poison-agent', 'legacy-poison', 'legacy-poison-model',
          null, null, 'actual_billed', 0, null, 2 ** 53, 0, null, 0, 'W863 cap invalid', at, 'owner', at,
        );
      }
      runtime.db.exec('COMMIT');
    } catch (error) { runtime.db.exec('ROLLBACK'); throw error; }

    const res = await request(runtime, '/api/v1/outcome-economics/usage?projectId=p1');
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.usage.length, 1000, 'cap is 1000 usable rows');
    assert.equal(res.body.usage[0].id, 'ru_w863_cap_1000', 'newest usable row is included');
    assert.equal(res.body.usage[999].id, 'ru_w863_cap_0001', 'oldest included usable row');
    assert.equal(res.body.usage.some((u) => u.id === 'ru_w863_cap_0000'), false, 'older usable row is capped out');
    assert.equal(res.body.usage.some((u) => u.id.startsWith('ru_w863_cap_bad_')), false);
    assert.equal(res.body.usageCoverage.totalRows, 1004);
    assert.equal(res.body.usageCoverage.usableRows, 1001);
    assert.equal(res.body.usageCoverage.invalidRows, 3);
    assert.equal(res.body.usageCoverage.includedRows, 1000);
    assert.equal(res.body.usageCoverage.maxRows, 1000);
    assert.equal(res.body.usageCoverage.truncated, true);
    assert.equal(res.body.usageCoverage.partial, true);
    assert.equal(res.body.usageCoverage.warnings.length, 2);
    assert.match(res.body.usageCoverage.warnings[0], /3 resource_usage row\(s\)/);
    assert.match(res.body.usageCoverage.warnings[1], /1001 usable resource_usage row\(s\).*latest 1000/);
    assert.equal(res.text.includes('9007199254740992'), false);

    const analytics = await request(runtime, '/api/v1/outcome-economics/analytics?projectId=p1');
    assert.equal(analytics.status, 200, analytics.text);
    assert.equal(analytics.body.usage.records, 1000);
    assert.equal(analytics.body.usageCoverage.truncated, true);
    assert.equal(analytics.body.usageCoverage.invalidRows, 3);
    assert.equal(analytics.body.dataLimitations.usageRowsTruncated, true);
    assert.match(analytics.body.dataLimitations.note, /latest 1000 of 1001 usable resource_usage row\(s\)/);
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 6. Capture replay against a poisoned deterministic id is a fixed 400 (never
//    500, never an overwrite); fresh captures still work.
// ---------------------------------------------------------------------------

test('W863-6 capture replay against a legacy-poisoned deterministic id returns a fixed conflict, no overwrite', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
  try {
    addProject(runtime, 'p1');
    const batch = {
      projectId: 'p1', sourceKind: 'provider_usage_export', sourceReference: 'W863-CAPTURE-REF',
      evidence: 'W863 capture batch evidence', currency: 'USD',
      rows: [{
        lineRef: 'L1', costClass: 'actual_billed', amount: 1, amountUsd: 1,
        tokensInput: 5, tokensOutput: 2, evidence: 'W863 captured row L1',
      }],
    };
    const first = await request(runtime, '/api/v1/outcome-economics/usage/capture', { method: 'POST', body: batch });
    assert.equal(first.status, 201, first.text);
    const capturedId = first.body.records[0].id;
    assert.equal(usageRowCount(runtime), 1);

    // Poison the stored captured row directly, bypassing recordUsage validation.
    runtime.db.prepare('UPDATE resource_usage SET tokens_input = ? WHERE id = ?').run(2 ** 53, capturedId);
    assert.equal(runtime.db.prepare('SELECT (tokens_input > 9007199254740991) AS tooBig FROM resource_usage WHERE id = ?').get(capturedId).tooBig, 1);

    const replay = await request(runtime, '/api/v1/outcome-economics/usage/capture', { method: 'POST', body: batch });
    assert.equal(replay.status, 400, replay.text);
    assert.match(replay.body.error, /capture line already recorded with unreadable legacy values/);
    assert.equal(replay.text.includes('9007199254740992'), false);
    assert.equal(usageRowCount(runtime), 1, 'no row added and the poisoned row was not overwritten');
    assert.equal(runtime.db.prepare('SELECT (tokens_input > 9007199254740991) AS tooBig FROM resource_usage WHERE id = ?').get(capturedId).tooBig, 1, 'stored value unchanged');

    const usage = await request(runtime, '/api/v1/outcome-economics/usage?projectId=p1');
    assert.equal(usage.status, 200, usage.text);
    assert.deepEqual(usage.body.usage, []);
    assert.equal(usage.body.usageCoverage.totalRows, 1);
    assert.equal(usage.body.usageCoverage.usableRows, 0);
    assert.equal(usage.body.usageCoverage.invalidRows, 1);
    assert.equal(usage.body.usageCoverage.partial, true);

    // A different capture line for the same source is unaffected by the poisoned row.
    const second = await request(runtime, '/api/v1/outcome-economics/usage/capture', {
      method: 'POST',
      body: { ...batch, rows: [{ ...batch.rows[0], lineRef: 'L2', tokensInput: 7, tokensOutput: 3 }] },
    });
    assert.equal(second.status, 201, second.text);
    const after = await request(runtime, '/api/v1/outcome-economics/usage?projectId=p1');
    assert.equal(after.status, 200, after.text);
    assert.equal(after.body.usage.length, 1);
    assert.equal(after.body.usage[0].id, second.body.records[0].id);
    assert.equal(after.body.usage[0].tokensInput, 7);
    assert.equal(after.body.usageCoverage.usableRows, 1);
    assert.equal(after.body.usageCoverage.invalidRows, 1);
    assert.equal(after.body.usageCoverage.totalRows, 2);
  } finally { runtime.db.close(); }
});
