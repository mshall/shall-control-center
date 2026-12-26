// W833 WIRE-TOKEN-ACCOUNTING-API — synthetic SQLite / loopback-IdP tests for
// GET /api/v1/outcome-economics/token-accounting.
//
// No provider/network call, no real DB, no DSH session log, no Kiosly or
// spend surface. The only network is the in-repo loopback test IdP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import {
  TOKEN_ACCOUNTING_API_SCHEMA,
  TOKEN_ACCOUNTING_ERROR_CODES,
  TOKEN_ACCOUNTING_ROUTE_PATH,
  parseTokenAccountingQuery,
  parseUntilTimestamp,
  resolveTokenAccountingWindow,
} from '../src/tokenAccountingApi.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const NOW_MS = Date.parse('2026-12-26T00:00:00.000Z');
const DAY_MS = 86_400_000;

function setupApp() {
  return createApp({ dbPath: ':memory:', autoStartScheduler: false, v7Now: () => NOW_MS });
}

async function request(runtime, path, { method = 'GET', body, cookie, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await runtime.app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed, text, headers: res.headers };
}

function addProject(runtime, id) {
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, runtime.bootstrap.workspaceId, `W833 ${id}`, 'greenfield', 'active');
  return id;
}

let usageSeq = 0;
function addUsage(runtime, overrides = {}) {
  usageSeq += 1;
  const row = {
    id: `ru_w833_${usageSeq}`,
    project_id: 'p_w833_owner',
    prompt_id: null,
    agent: null,
    provider: null,
    model: null,
    role: null,
    task_type: null,
    cost_class: 'actual_billed',
    amount_usd: 1,
    allocation_method: null,
    tokens_input: null,
    tokens_output: null,
    duration_ms: null,
    retry_count: 0,
    evidence: 'W833 synthetic usage fixture',
    recorded_at: '2026-12-20T00:00:00.000Z',
    created_by: 'owner',
    created_at: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
  runtime.db.prepare(`INSERT INTO resource_usage
    (id, project_id, prompt_id, agent, provider, model, role, task_type, cost_class, amount_usd,
     allocation_method, tokens_input, tokens_output, duration_ms, retry_count, evidence, recorded_at, created_by, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    row.id, row.project_id, row.prompt_id, row.agent, row.provider, row.model, row.role, row.task_type,
    row.cost_class, row.amount_usd, row.allocation_method, row.tokens_input, row.tokens_output,
    row.duration_ms, row.retry_count, row.evidence, row.recorded_at, row.created_by, row.created_at,
  );
  return row;
}

// ---------------------------------------------------------------------------
// 1. Pure query/window contract
// ---------------------------------------------------------------------------

test('W833 query parser: strict allowlist, integer windowDays 1..90 default 30, strict ISO until, fixed 400 bodies without raw echo', () => {
  const defaults = parseTokenAccountingQuery(new URLSearchParams('projectId=p_w833'));
  assert.equal(defaults.ok, true);
  assert.deepEqual(defaults.query, { projectId: 'p_w833', windowDays: 30, untilMs: null });
  assert.equal(parseTokenAccountingQuery(new URLSearchParams('projectId=p_w833&windowDays=1')).query.windowDays, 1);
  assert.equal(parseTokenAccountingQuery(new URLSearchParams('projectId=p_w833&windowDays=90')).query.windowDays, 90);

  const until = parseTokenAccountingQuery(new URLSearchParams('projectId=p_w833&until=2026-12-20T04:00:00%2B04:00'));
  assert.equal(until.ok, true);
  assert.equal(until.query.untilMs, Date.parse('2026-12-20T00:00:00.000Z'));
  assert.equal(parseUntilTimestamp('2026-12-20T00:00:00Z'), Date.parse('2026-12-20T00:00:00.000Z'));
  assert.equal(parseUntilTimestamp('2026-12-20T00:00:00.123Z'), Date.parse('2026-12-20T00:00:00.123Z'));
  for (const bad of ['2026-12-20', '2026-12-20T00:00:00', '2026-02-30T00:00:00Z', '2026-13-01T00:00:00Z',
    '2026-12-20T24:00:00Z', '2026-12-20T00:00:00.123456Z', 'not-a-date', ' 2026-12-20T00:00:00Z', '']) {
    assert.equal(parseUntilTimestamp(bad), null, `rejected until ${bad}`);
  }

  for (const bad of ['windowDays=0', 'windowDays=91', 'windowDays=030', 'windowDays=3.0', 'windowDays=',
    'windowDays=abc', 'windowDays=+3', 'windowDays=1e1', 'from=2026-12-01T00:00:00Z',
    'to=2026-12-21T00:00:00Z', 'cutoff=2026-12-21T00:00:00Z', 'limit=10', 'window_days=30',
    'windowDays=30&windowDays=30', 'projectId=p_w833&projectId=p_w833', 'until=2026-12-20T00:00:00Z&until=2026-12-20T00:00:00Z']) {
    const parsed = parseTokenAccountingQuery(new URLSearchParams(bad.startsWith('windowDays') || bad.startsWith('from=') || bad.startsWith('to=') || bad.startsWith('cutoff=') || bad.startsWith('limit=') || bad.startsWith('window_days') || bad.startsWith('until=') ? `projectId=p_w833&${bad}` : bad));
    assert.equal(parsed.ok, false, `rejected query ${bad}`);
    assert.equal(parsed.status, 400);
    assert.equal(parsed.code, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery);
    assert.deepEqual(parsed.body, { ok: false, error: 'invalid token accounting query', code: TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery });
  }

  const missing = parseTokenAccountingQuery(new URLSearchParams(''));
  assert.equal(missing.status, 400);
  assert.equal(missing.code, TOKEN_ACCOUNTING_ERROR_CODES.projectRequired);
  assert.equal(parseTokenAccountingQuery(new URLSearchParams('projectId=%20%20')).ok, false);
  assert.equal(parseTokenAccountingQuery(new URLSearchParams(`projectId=${'x'.repeat(201)}`)).ok, false);

  // No raw echo: values never appear in any fixed error body.
  for (const secretQuery of ['projectId=SECRET_VALUE&bogus=SECRET_VALUE', 'projectId=SECRET_VALUE&windowDays=SECRET_VALUE',
    'projectId=SECRET_VALUE&until=SECRET_VALUE', 'bogus=SECRET_VALUE', 'projectId=SECRET_VALUE&windowDays=30&windowDays=30']) {
    const parsed = parseTokenAccountingQuery(new URLSearchParams(secretQuery));
    assert.equal(parsed.ok, false);
    assert.equal(JSON.stringify(parsed).includes('SECRET_VALUE'), false, `fixed error body must not echo ${secretQuery}`);
  }
});

test('W833 window resolver: inclusive [from,to], until anchors the upper bound, default now anchors otherwise', () => {
  const oneDay = resolveTokenAccountingWindow({
    windowDays: 1, untilMs: Date.parse('2026-12-20T00:00:00.000Z'), nowMs: NOW_MS,
  });
  assert.deepEqual(oneDay, {
    from: '2026-12-19T00:00:00.000Z', to: '2026-12-20T00:00:00.000Z',
    field: 'recordedAt', bounds: 'inclusive', windowDays: 1,
  });
  const defaulted = resolveTokenAccountingWindow({ windowDays: 30, untilMs: null, nowMs: NOW_MS });
  assert.equal(defaulted.to, new Date(NOW_MS).toISOString());
  assert.equal(defaulted.from, new Date(NOW_MS - 30 * DAY_MS).toISOString());
  assert.equal(defaulted.field, 'recordedAt');
  assert.equal(defaulted.bounds, 'inclusive');
});

// ---------------------------------------------------------------------------
// 2. Real HTTP view over synthetic resource_usage rows
// ---------------------------------------------------------------------------

test('W833 HTTP: real resource_usage rows aggregate by provenance, inclusive UTC window boundaries, UTC day groups and honest unavailable fields', async () => {
  const runtime = setupApp();
  try {
    addProject(runtime, 'p_w833_owner');
    addProject(runtime, 'p_w833_other');
    // In-window records.
    addUsage(runtime, { id: 'ru_w833_a', recorded_at: '2026-11-26T00:00:00Z', provider: 'openai', model: 'gpt-x',
      tokens_input: 100, tokens_output: 50, evidence: 'W833_EVIDENCE_SECRET_MUST_NOT_BE_ECHOED' });
    addUsage(runtime, { id: 'ru_w833_b', recorded_at: '2026-12-26T00:00:00Z', provider: 'anthropic', model: 'claude-x',
      tokens_input: 10, tokens_output: 5, retry_count: 2 });
    addUsage(runtime, { id: 'ru_w833_c', recorded_at: '2026-12-20T10:00:00+04:00', provider: 'ollama', model: 'llama',
      cost_class: 'local_estimated', amount_usd: 0, tokens_input: 1000, tokens_output: 200 });
    addUsage(runtime, { id: 'ru_w833_d', recorded_at: '2026-12-21T12:00:00.000Z',
      cost_class: 'unavailable', amount_usd: null, tokens_input: null, tokens_output: null });
    // Out-of-window valid records (must be excluded and counted, not silently dropped).
    addUsage(runtime, { id: 'ru_w833_e', recorded_at: '2026-11-25T23:59:59.999Z', tokens_input: 9999, tokens_output: 1 });
    addUsage(runtime, { id: 'ru_w833_f', recorded_at: '2026-12-26T00:00:00.001Z', tokens_input: 8888, tokens_output: 1 });
    addUsage(runtime, { id: 'ru_w833_undated', recorded_at: '', tokens_input: 1, tokens_output: 1 });
    // Invalid rows: a time that cannot be normalized and a non-integer token value.
    addUsage(runtime, { id: 'ru_w833_invalid_time', recorded_at: 'not-a-timestamp', tokens_input: 5, tokens_output: 5 });
    addUsage(runtime, { id: 'ru_w833_invalid_tokens', recorded_at: '2026-12-22T00:00:00.000Z', tokens_input: 'abc', tokens_output: 1 });
    // Other project: must never contribute to the explicit project's view.
    addUsage(runtime, { id: 'ru_w833_other', project_id: 'p_w833_other', recorded_at: '2026-12-20T00:00:00.000Z',
      tokens_input: 7777, tokens_output: 111 });

    const res = await request(runtime, `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=p_w833_owner`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const { ok, schema, view } = res.body;
    assert.equal(ok, true);
    assert.equal(schema, TOKEN_ACCOUNTING_API_SCHEMA);
    assert.equal(view.schema, TOKEN_ACCOUNTING_API_SCHEMA);
    assert.equal(view.generatedAt, '2026-12-26T00:00:00.000Z');
    assert.deepEqual(view.scope, { projectId: 'p_w833_owner', workspaceId: runtime.bootstrap.workspaceId });
    assert.deepEqual(view.window, {
      from: '2026-11-26T00:00:00.000Z', to: '2026-12-26T00:00:00.000Z',
      field: 'recordedAt', bounds: 'inclusive', windowDays: 30,
    });

    assert.equal(view.source.table, 'resource_usage');
    assert.equal(view.source.totalRows, 9);
    assert.equal(view.source.usableRows, 7);
    assert.equal(view.source.invalidRows, 2);
    assert.equal(view.source.totalRowsInWindow, 4);
    assert.equal(view.source.includedRows, 4);
    assert.equal(view.source.truncated, false);
    assert.equal(view.source.rowsOutsideWindow, 3);
    assert.deepEqual(view.source.excluded, { beforeFrom: 1, afterTo: 1, afterCutoff: 0, undated: 1 });

    assert.equal(view.recordsWithCounts, 3);
    assert.equal(view.recordsWithoutTokenCounts, 1);
    assert.deepEqual(view.provenance, { measured: 2, estimated: 1, unavailable: 1 });
    assert.equal(view.provenanceSemantics.providerReported, false);
    assert.equal(view.provenanceSemantics.appRecorded, true);

    assert.equal(view.totals.records, 4);
    assert.deepEqual(view.totals.byProvenance, { measured: 2, estimated: 1, unavailable: 1 });
    assert.equal(view.totals.measured.records, 2);
    assert.equal(view.totals.measured.inputTokens, 110);
    assert.equal(view.totals.measured.outputTokens, 55);
    assert.equal(view.totals.measured.totalTokens, 165);
    assert.equal(view.totals.measured.expandedTotalTokens, 165);
    assert.equal(view.totals.measured.cachedInputTokens, null);
    assert.equal(view.totals.measured.cacheWriteInputTokens, null);
    assert.equal(view.totals.measured.reasoningTokens, null);
    assert.equal(view.totals.measured.recordsWithoutTokenCounts, 0);
    assert.equal(view.totals.measured.fieldCoverage.cachedInputTokens.recordsWithValue, 0);
    assert.equal(view.totals.measured.fieldCoverage.inputTokens.recordsWithValue, 2);
    assert.equal(view.totals.estimated.records, 1);
    assert.equal(view.totals.estimated.inputTokens, 1000);
    assert.equal(view.totals.estimated.outputTokens, 200);
    assert.equal(view.totals.estimated.totalTokens, 1200);
    assert.equal(view.totals.unavailable.records, 1);
    assert.equal(view.totals.unavailable.inputTokens, null, 'non-empty bucket without a recorded count is null, not 0');
    assert.equal(view.totals.unavailable.outputTokens, null);
    assert.equal(view.totals.unavailable.totalTokens, null);
    assert.equal(view.totals.unavailable.cachedInputTokens, null);
    assert.equal(view.totals.unavailable.recordsWithoutTokenCounts, 1);
    assert.equal(view.totals.combined.records, 4);
    assert.equal(view.totals.combined.inputTokens, 1110);
    assert.equal(view.totals.combined.outputTokens, 255);
    assert.equal(view.totals.combined.totalTokens, 1365);
    assert.equal(view.totals.combined.recordsWithoutTokenCounts, 1);
    assert.equal(view.totals.combined.cachedInputTokens, null);
    assert.equal(view.totals.combined.reasoningTokens, null);
    assert.equal(view.totals.combined.fieldCoverage.cachedInputTokens.recordsWithValue, 0);

    assert.equal(view.fieldCoverage.inputTokens.recordsWithValue, 3);
    assert.equal(view.fieldCoverage.inputTokens.recordsWithoutValue, 1);
    assert.equal(view.fieldCoverage.cachedInputTokens.recordsWithValue, 0);
    assert.equal(view.fieldCoverage.cachedInputTokens.available, false);
    assert.equal(view.fieldCoverage.reasoningTokens.recordsWithValue, 0);
    assert.equal(view.fieldCoverage.reasoningTokens.available, false);

    // Provider / model groups use the recorded columns; null -> unattributed.
    const providers = Object.fromEntries(view.groups.byProvider.map((bucket) => [bucket.key, bucket]));
    assert.deepEqual(Object.keys(providers).sort(), ['anthropic', 'ollama', 'openai', 'unattributed']);
    assert.equal(providers.openai.measured.inputTokens, 100);
    assert.equal(providers.openai.cachedInputTokens, null);
    assert.equal(providers.openai.fieldCoverage.cachedInputTokens.recordsWithValue, 0);
    assert.equal(providers.ollama.estimated.totalTokens, 1200);
    assert.equal(providers.ollama.measured.records, 0);
    assert.equal(providers.ollama.estimated.fieldCoverage.inputTokens.recordsWithValue, 1);
    assert.equal(providers.anthropic.measured.totalTokens, 15);
    assert.equal(providers.unattributed.unavailable.records, 1);
    assert.equal(providers.unattributed.unavailable.totalTokens, null);
    const models = Object.fromEntries(view.groups.byModel.map((bucket) => [bucket.key, bucket]));
    assert.equal(models['openai / gpt-x'].provider, 'openai');
    assert.equal(models['openai / gpt-x'].model, 'gpt-x');
    assert.equal(models['ollama / llama'].estimated.totalTokens, 1200);

    // Device/overhead are not recorded: unknown only, never inferred from provider/retry_count.
    assert.deepEqual(view.groups.byDevice.map((bucket) => bucket.key), ['unknown']);
    assert.equal(view.groups.byDevice[0].records, 4);
    assert.deepEqual(view.groups.byOverhead.map((bucket) => bucket.key), ['unknown']);
    assert.equal(view.groups.byOverhead[0].records, 4);

    // UTC day groups. 10:00+04:00 is 06:00Z on the same UTC day.
    assert.deepEqual(view.groups.byPeriod.map((bucket) => bucket.key), ['2026-11-26', '2026-12-20', '2026-12-21', '2026-12-26']);
    const byDay = Object.fromEntries(view.groups.byPeriod.map((bucket) => [bucket.key, bucket]));
    assert.equal(byDay['2026-11-26'].measured.totalTokens, 150);
    assert.equal(byDay['2026-12-20'].estimated.totalTokens, 1200);
    assert.equal(byDay['2026-12-21'].unavailable.totalTokens, null);
    assert.equal(byDay['2026-12-26'].measured.totalTokens, 15);

    assert.equal(view.tokensPerSuccessfulTask.status, 'insufficient_data');
    assert.equal(view.tokensPerSuccessfulTask.value, null);
    assert.ok(view.limitations.some((line) => /no provider API/i.test(line)));
    assert.ok(view.limitations.some((line) => /cachedInputTokens/.test(line)));
    assert.ok(view.limitations.some((line) => /DSH session usage/.test(line)));
    assert.ok(view.notes.some((line) => /3 of 4 included records carry recorded token counts/.test(line)));
    assert.ok(view.notes.some((line) => /2 resource_usage row\(s\).*could not be normalized/.test(line)));

    // No evidence contents and no other-project token total in the response.
    assert.equal(res.text.includes('W833_EVIDENCE_SECRET_MUST_NOT_BE_ECHOED'), false);
    assert.equal(res.text.includes('7777'), false);
    assert.equal(res.text.includes('9999'), false);
  } finally { runtime.db.close(); }
});

test('W833 HTTP: empty project returns 200 with zero totals, records 0 and explicit no-usage notes (no fake chart data)', async () => {
  const runtime = setupApp();
  try {
    addProject(runtime, 'p_w833_empty');
    const res = await request(runtime, `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=p_w833_empty`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const { view } = res.body;
    assert.equal(view.recordsWithCounts, 0);
    assert.equal(view.recordsWithoutTokenCounts, 0);
    assert.deepEqual(view.provenance, { measured: 0, estimated: 0, unavailable: 0 });
    assert.equal(view.totals.records, 0);
    assert.equal(view.totals.combined.inputTokens, 0);
    assert.equal(view.totals.combined.outputTokens, 0);
    assert.equal(view.totals.combined.totalTokens, 0);
    assert.equal(view.totals.combined.cachedInputTokens, null);
    assert.equal(view.totals.combined.reasoningTokens, null);
    assert.equal(view.totals.combined.fieldCoverage.cachedInputTokens.recordsWithValue, 0);
    assert.equal(view.source.totalRows, 0);
    assert.equal(view.source.totalRowsInWindow, 0);
    assert.equal(view.source.includedRows, 0);
    assert.equal(view.source.truncated, false);
    assert.equal(view.groups.byProvider.length, 0);
    assert.deepEqual(view.groups.byPeriod, []);
    assert.ok(view.notes.some((line) => line.includes('No provider token usage recorded')));
    assert.equal(view.notes.some((line) => /0 tokens as measured/.test(line)), false);
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 3. Query errors, GET-only, no writes, no raw echo
// ---------------------------------------------------------------------------

test('W833 HTTP: malformed/unknown/duplicate query -> fixed 400; GET-only; no-store; no writes; no secret echo', async () => {
  const runtime = setupApp();
  try {
    addProject(runtime, 'p_w833_owner');
    addUsage(runtime, { id: 'ru_w833_q1', recorded_at: '2026-12-20T00:00:00.000Z', tokens_input: 7, tokens_output: 3 });
    const countRows = () => ['resource_usage', 'outcome_events', 'projects', 'workforce_settings', 'audit_events']
      .map((table) => runtime.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n).join(',');
    const changesBefore = runtime.db.prepare('SELECT total_changes() AS n').get().n;
    const rowsBefore = countRows();

    const badQueries = [
      ['missing projectId', '', 400, TOKEN_ACCOUNTING_ERROR_CODES.projectRequired],
      ['blank projectId', 'projectId=%20', 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
      ['unknown param', 'projectId=p_w833_owner&foo=SECRET_ECHO_VALUE', 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
      ['from rejected', 'projectId=p_w833_owner&from=2026-12-01T00:00:00Z', 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
      ['to rejected', 'projectId=p_w833_owner&to=2026-12-01T00:00:00Z', 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
      ['cutoff rejected', 'projectId=p_w833_owner&cutoff=2026-12-01T00:00:00Z', 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
      ['limit rejected', 'projectId=p_w833_owner&limit=10', 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
      ['windowDays 0', 'projectId=p_w833_owner&windowDays=0', 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
      ['windowDays 91', 'projectId=p_w833_owner&windowDays=91', 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
      ['windowDays 030', 'projectId=p_w833_owner&windowDays=030', 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
      ['windowDays float', 'projectId=p_w833_owner&windowDays=3.0', 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
      ['windowDays secret', 'projectId=p_w833_owner&windowDays=SECRET_ECHO_VALUE', 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
      ['until malformed', 'projectId=p_w833_owner&until=SECRET_ECHO_VALUE', 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
      ['until bad calendar', 'projectId=p_w833_owner&until=2026-02-30T00:00:00Z', 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
      ['duplicate windowDays', 'projectId=p_w833_owner&windowDays=30&windowDays=30', 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
      ['duplicate projectId', 'projectId=p_w833_owner&projectId=p_w833_owner', 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
    ];
    for (const [label, query, status, code] of badQueries) {
      const res = await request(runtime, `${TOKEN_ACCOUNTING_ROUTE_PATH}?${query}`);
      assert.equal(res.status, status, `${label}: ${res.text}`);
      assert.equal(res.body.ok, false, label);
      assert.equal(res.body.code, code, label);
      assert.equal(res.headers.get('cache-control'), 'no-store', label);
      assert.equal(res.text.includes('SECRET_ECHO_VALUE'), false, `${label} must not echo the raw value`);
    }
    for (const secretProject of ['SECRET_MISSING_PROJECT', 'SECRET_ECHO_VALUE']) {
      const res = await request(runtime, `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=${secretProject}`);
      assert.equal(res.status, 404);
      assert.equal(res.body.code, TOKEN_ACCOUNTING_ERROR_CODES.projectNotFound);
      assert.equal(res.body.ok, false);
      assert.equal(res.text.includes(secretProject), false, 'unknown project id must not be echoed');
      assert.equal(res.headers.get('cache-control'), 'no-store');
    }

    // GET-only: no write-method route exists.
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await request(runtime, `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=p_w833_owner`, {
        method, body: { projectId: 'p_w833_owner' },
      });
      assert.equal(res.status, 404, `${method} must have no route (GET-only surface)`);
    }

    // A valid GET still succeeds after the rejected queries.
    const ok = await request(runtime, `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=p_w833_owner&windowDays=1&until=2026-12-20T04:00:00%2B04:00`);
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.equal(ok.body.view.window.from, '2026-12-19T00:00:00.000Z');
    assert.equal(ok.body.view.window.to, '2026-12-20T00:00:00.000Z');
    assert.equal(ok.body.view.window.windowDays, 1);
    assert.equal(ok.body.view.generatedAt, '2026-12-26T00:00:00.000Z');
    assert.equal(ok.body.view.totals.combined.totalTokens, 10);

    // No SELECT-only route wrote anything.
    const changesAfter = runtime.db.prepare('SELECT total_changes() AS n').get().n;
    assert.equal(changesAfter, changesBefore, 'GET token accounting must not change SQLite total_changes');
    assert.equal(countRows(), rowsBefore, 'GET token accounting must not change table row counts');
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 4. No silent LIMIT 1000 truncation
// ---------------------------------------------------------------------------

test('W833 HTTP: 1200 in-window rows are all included (dedicated SELECT, no LIMIT 1000, truncated false and honest counts)', async () => {
  const runtime = setupApp();
  try {
    addProject(runtime, 'p_w833_many');
    const base = Date.parse('2026-12-01T00:00:00.000Z');
    runtime.db.exec('BEGIN');
    for (let i = 0; i < 1200; i += 1) {
      addUsage(runtime, {
        id: `ru_w833_many_${i}`, project_id: 'p_w833_many',
        recorded_at: new Date(base + i * 1000).toISOString(),
        tokens_input: 1, tokens_output: 2, provider: i % 2 === 0 ? 'openai' : 'anthropic',
      });
    }
    runtime.db.exec('COMMIT');

    const res = await request(runtime, `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=p_w833_many`);
    assert.equal(res.status, 200, res.text);
    const { view } = res.body;
    assert.equal(view.source.totalRows, 1200);
    assert.equal(view.source.totalRowsInWindow, 1200);
    assert.equal(view.source.includedRows, 1200);
    assert.equal(view.source.truncated, false);
    assert.equal(view.recordsWithCounts, 1200);
    assert.equal(view.recordsWithoutTokenCounts, 0);
    assert.equal(view.totals.combined.inputTokens, 1200);
    assert.equal(view.totals.combined.outputTokens, 2400);
    assert.equal(view.totals.combined.totalTokens, 3600);
    assert.equal(view.totals.measured.records, 1200);
    assert.equal(view.groups.byProvider.find((bucket) => bucket.key === 'openai').records, 600);
    assert.equal(view.groups.byProvider.find((bucket) => bucket.key === 'anthropic').records, 600);
  } finally { runtime.db.close(); }
});

// ---------------------------------------------------------------------------
// 5. Auth-configured HTTP: 401 signed-out, 403 non-owner, owner-only 200
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w833test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w833-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43181/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w833-owner', email: 'w833-owner@example.invalid', email_verified: true,
  name: 'W833 Owner', picture: 'https://example.invalid/w833-owner.png',
});
const OTHER_USER = Object.freeze({
  sub: 'google-sub-w833-other', email: 'w833-other@example.invalid', email_verified: true,
  name: 'W833 Other', picture: 'https://example.invalid/w833-other.png',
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

async function startW833Idp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, OTHER_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim() };
  }
  return null;
}

async function signInW833(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `auth start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start sets the binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback sets the session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkW833Identity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w833-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w833-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w833-test-verified-identity' } });
}

function createW833SecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w833_second';
  const userId = 'u_w833_second_owner';
  const workspaceId = 'w_w833_second';
  const projectId = 'p_w833_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W833 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w833-other@example.invalid', 'W833 Other Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W833 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W833 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

test('W833 HTTP auth: signed-out 401, non-owner 403 route-not-wired, instance owner 200, foreign project denied, no-store', async () => {
  const provider = await startW833Idp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const runtime = createApp({
        dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider, v7Now: () => NOW_MS,
        pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
      });
      try {
        await linkW833Identity(runtime, { subject: OWNER_USER.sub });
        const second = createW833SecondAccount(runtime);
        await linkW833Identity(runtime, { subject: OTHER_USER.sub, ownerUserId: second.userId, key: 'w833-link-other' });
        const owner = await signInW833(runtime.app);
        const other = await signInW833(runtime.app, { params: { test_user: '1' } });

        addProject(runtime, 'p_w833_auth_owner');
        addUsage(runtime, { project_id: 'p_w833_auth_owner', recorded_at: '2026-12-20T00:00:00.000Z', tokens_input: 40, tokens_output: 2 });
        addUsage(runtime, { project_id: second.projectId, recorded_at: '2026-12-20T00:00:00.000Z', tokens_input: 500, tokens_output: 100 });

        const path = `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=p_w833_auth_owner`;
        const signedOut = await request(runtime, path);
        assert.equal(signedOut.status, 401);
        assert.equal(signedOut.body.code, 'auth/not-signed-in');
        assert.equal(signedOut.headers.get('cache-control'), 'no-store');
        assert.equal(typeof signedOut.body.view, 'undefined');

        const nonOwner = await request(runtime, path, { cookie: other.cookie });
        assert.equal(nonOwner.status, 403, nonOwner.text);
        assert.equal(nonOwner.body.code, 'authz/route-not-wired');
        assert.equal(nonOwner.body.error, 'this route is restricted to the instance owner until per-principal authorization is wired');
        assert.equal(nonOwner.headers.get('cache-control'), 'no-store');
        assert.equal(typeof nonOwner.body.view, 'undefined');
        assert.equal(nonOwner.text.includes('totalTokens'), false);

        const ownerRes = await request(runtime, path, { cookie: owner.cookie });
        assert.equal(ownerRes.status, 200, ownerRes.text);
        assert.equal(ownerRes.body.ok, true);
        assert.equal(ownerRes.body.view.recordsWithCounts, 1);
        assert.equal(ownerRes.body.view.totals.combined.totalTokens, 42);
        assert.equal(ownerRes.headers.get('cache-control'), 'no-store');

        // Adjacent-analytics cost predicate keeps other-org data out even for the owner session.
        const foreign = await request(runtime, `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=${second.projectId}`, { cookie: owner.cookie });
        assert.ok([403, 404].includes(foreign.status), `foreign project must stay denied: ${foreign.status} ${foreign.text}`);
        assert.match(String(foreign.body.code ?? ''), /^authz\//);
        assert.equal(typeof foreign.body.view, 'undefined', 'foreign token totals must not leak');
        assert.equal(foreign.text.includes('totalTokens'), false);

        // Owner + unknown project id is a fixed token-accounting 404, not an authz oracle.
        const unknown = await request(runtime, `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=p_w833_does_not_exist`, { cookie: owner.cookie });
        assert.equal(unknown.status, 404);
        assert.equal(unknown.body.code, TOKEN_ACCOUNTING_ERROR_CODES.projectNotFound);

        // Owner still gets strict query 400s and GET-only 404s through the gate.
        const badQuery = await request(runtime, `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=p_w833_auth_owner&from=2026-12-01T00:00:00Z`, { cookie: owner.cookie });
        assert.equal(badQuery.status, 400);
        assert.equal(badQuery.body.code, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery);
        const post = await request(runtime, `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=p_w833_auth_owner`, {
          method: 'POST', cookie: owner.cookie, body: {},
        });
        assert.equal(post.status, 404);
      } finally {
        try { runtime.db.close(); } catch { /* already closed */ }
      }
    });
  } finally { await provider.close(); }
});
