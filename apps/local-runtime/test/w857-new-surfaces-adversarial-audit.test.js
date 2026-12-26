// W857 — independent adversarial audit of the new owner surfaces that landed
// in rounds 233–245 (token accounting API/UI, budget forecast API/UI, storage
// admission API + read-only inventory scanner, Help review API/UI, packaged
// Help review store, Help review store promotion CLI).
//
// This file is AUDIT-ONLY: it adds tests/evidence and never edits product
// source. Synthetic temp dirs, an in-memory SQLite DB and the in-repo loopback
// IdP are the only fixtures; no real user data, Help source/store, network,
// credentials or spend is used or written.
//
// Passing checks in this file are invariants that hold today. Confirmed
// failures live in scripts/audit/w857-new-surfaces-adversarial-repro.mjs and
// the companion workstream report (F1..Fn).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../src/app.js';
import {
  TOKEN_ACCOUNTING_API_SCHEMA,
  TOKEN_ACCOUNTING_ERROR_CODES,
  TOKEN_ACCOUNTING_ROUTE_PATH,
  parseTokenAccountingQuery,
  parseUntilTimestamp,
  resolveTokenAccountingWindow,
} from '../src/tokenAccountingApi.js';
import {
  BUDGET_FORECAST_API_SCHEMA,
  BUDGET_FORECAST_ERROR_CODES,
  BUDGET_FORECAST_ROUTE_PATH,
  parseBudgetForecastQuery,
  resolveBudgetWindow,
  buildBudgetForecastView,
} from '../src/budgetForecastApi.js';
import { localBudgetWindowKeys } from '../../../packages/shall-product/src/budgetLedger.js';
import {
  STORAGE_ADMISSION_PATH,
  STORAGE_ADMISSION_ERROR_CODES,
  parseStorageAdmissionQuery,
  createStorageAdmissionHandler,
} from '../src/storageAdmissionApi.js';
import {
  scanStorageInventory,
  storageInventoryCacheKey,
} from '../src/storageInventoryScanner.js';
import { computeQuotas, normalizePolicy } from '../../../packages/shall-product/src/storageBudget.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import {
  loadHelpSource, recordDecision, recordComment,
} from '../../../scripts/help-review.mjs';
import {
  validateReviewStore, main as promoteMain,
} from '../../../scripts/help-review-promote.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const HELP_SOURCE_PATH = path.join(REPO_ROOT, 'docs/help/shall-help.v1.json');
const HELP_REVIEW_STORE_PATH = path.join(REPO_ROOT, 'docs/help/review/help-review-state.v1.json');

const NOW_MS = Date.parse('2026-12-26T00:00:00.000Z');
const GIB = 1024 ** 3;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function withTemp(label, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `shall-w857-${label}-`));
  try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

async function withTempAsync(label, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `shall-w857-${label}-`));
  try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

async function request(runtime, pathname, { method = 'GET', body, cookie, headers = {}, rawBody } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (rawBody !== undefined) init.body = rawBody;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await runtime.app.request(`http://localhost${pathname}`, init);
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed, text, headers: res.headers };
}

function addProject(runtime, id, workspaceId = runtime.bootstrap.workspaceId) {
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, workspaceId, `W857 ${id}`, 'greenfield', 'active');
  return id;
}

let usageSeq = 0;
function addUsage(runtime, overrides = {}) {
  usageSeq += 1;
  const row = {
    id: `ru_w857_${usageSeq}`,
    project_id: 'p_w857_owner',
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
    evidence: 'W857 synthetic usage fixture',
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

function copyHelpFixtures(base) {
  const sourcePath = path.join(base, 'help-source.json');
  const storePath = path.join(base, 'help-review-store.json');
  fs.copyFileSync(HELP_SOURCE_PATH, sourcePath);
  fs.copyFileSync(HELP_REVIEW_STORE_PATH, storePath);
  return { sourcePath, storePath };
}

function reviewRuntime(options = {}) {
  return createApp({
    dbPath: ':memory:', autoStartScheduler: false, v7Now: () => NOW_MS, ...options,
  });
}

function firstCriticalArticleId() {
  const source = JSON.parse(fs.readFileSync(HELP_SOURCE_PATH, 'utf8'));
  return source.articles.find((article) => article.criticalSafety === true).id;
}

// ===========================================================================
// A. TOKEN ACCOUNTING API (W833)
// ===========================================================================

test('W857-A1 token-accounting query parser rejects non-allowlisted, duplicate, prototype-shaped and non-canonical input with fixed bodies', () => {
  const def = parseTokenAccountingQuery(new URLSearchParams('projectId=p_w857'));
  assert.equal(def.ok, true);
  assert.deepEqual(def.query, { projectId: 'p_w857', windowDays: 30, untilMs: null });
  assert.equal(parseTokenAccountingQuery(new URLSearchParams('projectId=p_w857&windowDays=1')).query.windowDays, 1);
  assert.equal(parseTokenAccountingQuery(new URLSearchParams('projectId=p_w857&windowDays=90')).query.windowDays, 90);
  assert.equal(parseTokenAccountingQuery(new URLSearchParams('projectId=%20p_w857%20')).query.projectId, 'p_w857');

  const invalid = [
    'projectId=p_w857&__proto__=x', 'projectId=p_w857&__proto__[polluted]=1',
    'projectId=p_w857&constructor=1', 'projectId=p_w857&prototype=1',
    'projectId=p_w857&toString=1', 'projectId=p_w857&hasOwnProperty=1',
    'projectId=p_w857&from=2026-12-01T00:00:00Z', 'projectId=p_w857&to=2026-12-20T00:00:00Z',
    'projectId=p_w857&cutoff=2026-12-20T00:00:00Z', 'projectId=p_w857&limit=10',
    'projectId=p_w857&window_days=30', 'projectId=p_w857&projectId=p_w857',
    'projectId=p_w857&project%49d=p_w857', 'projectId=p_w857&windowDays=30&windowDays=30',
    'projectId=p_w857&windowDays=0', 'projectId=p_w857&windowDays=91',
    'projectId=p_w857&windowDays=030', 'projectId=p_w857&windowDays=03',
    'projectId=p_w857&windowDays=+3', 'projectId=p_w857&windowDays=3.0',
    'projectId=p_w857&windowDays=', 'projectId=p_w857&windowDays=1e1',
    'projectId=p_w857&windowDays=%D9%A3', 'projectId=p_w857&windowDays=%203',
    'projectId=p_w857&windowDays=-1',
    'projectId=p_w857&until=2026-12-20', 'projectId=p_w857&until=2026-12-20T00:00:00',
    'projectId=p_w857&until=2026-02-30T00:00:00Z', 'projectId=p_w857&until=2026-13-01T00:00:00Z',
    'projectId=p_w857&until=2026-12-20T24:00:00Z', 'projectId=p_w857&until=2026-12-20T00:00:60Z',
    'projectId=p_w857&until=2026-12-20T00:00:00.1234Z', 'projectId=p_w857&until=2026-12-20T00:00:00z',
    'projectId=p_w857&until=2026-12-20T00:00:00+24:00', 'projectId=p_w857&until=not-a-date',
    'projectId=', 'projectId=%20%20', `projectId=${'x'.repeat(201)}`,
  ];
  for (const query of invalid) {
    const parsed = parseTokenAccountingQuery(new URLSearchParams(query));
    assert.equal(parsed.ok, false, `rejected ${query}`);
    assert.equal(parsed.status, 400, query);
    assert.equal(parsed.code, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery, query);
    assert.deepEqual(parsed.body, {
      ok: false, error: 'invalid token accounting query', code: TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery,
    });
    assert.equal(JSON.stringify(parsed).includes('p_w857'), false, 'fixed error body must not echo request data');
  }

  const missing = parseTokenAccountingQuery(new URLSearchParams(''));
  assert.equal(missing.code, TOKEN_ACCOUNTING_ERROR_CODES.projectRequired);
  assert.equal(parseTokenAccountingQuery(new URLSearchParams('windowDays=1')).code, TOKEN_ACCOUNTING_ERROR_CODES.projectRequired);
  assert.equal(parseTokenAccountingQuery(new URLSearchParams('bogus=1')).code, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery);

  // Strict ISO timestamp: calendar-valid, explicit offset, 1–3 fractional digits.
  assert.equal(parseUntilTimestamp('2024-02-29T12:00:00Z'), Date.parse('2024-02-29T12:00:00Z'));
  assert.equal(parseUntilTimestamp('2025-02-29T12:00:00Z'), null);
  assert.equal(parseUntilTimestamp('2026-12-20T04:00:00+04:00'), Date.parse('2026-12-20T00:00:00.000Z'));
  assert.equal(parseUntilTimestamp('2026-12-20T00:00:00.5Z'), Date.parse('2026-12-20T00:00:00.500Z'));
  assert.equal(parseUntilTimestamp('2026-12-20T04:00:00+23:59'), Date.parse('2026-12-20T04:00:00+23:59'));
  assert.equal(parseUntilTimestamp('2026-12-20T04:00:00-00:00'), Date.parse('2026-12-20T04:00:00Z'));

  // No `from`/`to` selector exists; the window is always until-anchored.
  const oneDay = resolveTokenAccountingWindow({
    windowDays: 1, untilMs: Date.parse('2026-12-20T00:00:00.000Z'), nowMs: NOW_MS,
  });
  assert.deepEqual(oneDay, {
    from: '2026-12-19T00:00:00.000Z', to: '2026-12-20T00:00:00.000Z',
    field: 'recordedAt', bounds: 'inclusive', windowDays: 1,
  });
  assert.equal(resolveTokenAccountingWindow({ windowDays: 30, untilMs: null, nowMs: NOW_MS }).to, '2026-12-26T00:00:00.000Z');
});

test('W857-A2 token-accounting HTTP: inclusive window, UTC day grouping, honest invalid/unmeasured counts and strict project isolation', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, v7Now: () => NOW_MS });
  try {
    addProject(runtime, 'p_w857_token');
    addProject(runtime, 'p_w857_token_other');
    // from = NOW − 30d = 2026-11-26T00:00:00.000Z, to = NOW. Both inclusive.
    addUsage(runtime, { id: 't_from', project_id: 'p_w857_token', recorded_at: '2026-11-26T00:00:00Z',
      tokens_input: 10, tokens_output: 5, provider: 'openai', model: 'gpt-x', evidence: 'W857_SECRET_EVIDENCE' });
    addUsage(runtime, { id: 't_to', project_id: 'p_w857_token', recorded_at: '2026-12-26T00:00:00.000Z',
      tokens_input: 20, tokens_output: 10 });
    addUsage(runtime, { id: 't_before', project_id: 'p_w857_token', recorded_at: '2026-11-25T23:59:59.999Z',
      tokens_input: 9999, tokens_output: 1 });
    addUsage(runtime, { id: 't_after', project_id: 'p_w857_token', recorded_at: '2026-12-26T00:00:00.001Z',
      tokens_input: 8888, tokens_output: 1 });
    addUsage(runtime, { id: 't_est', project_id: 'p_w857_token', recorded_at: '2026-12-20T10:00:00+04:00',
      cost_class: 'local_estimated', amount_usd: 0, tokens_input: 1000, tokens_output: 200 });
    addUsage(runtime, { id: 't_unavail', project_id: 'p_w857_token', recorded_at: '2026-12-01T00:00:00.000Z',
      cost_class: 'unavailable', amount_usd: null, tokens_input: null, tokens_output: null });
    addUsage(runtime, { id: 't_zero', project_id: 'p_w857_token', recorded_at: '2026-12-10T00:00:00.000Z',
      tokens_input: 0, tokens_output: 0 });
    addUsage(runtime, { id: 't_undated', project_id: 'p_w857_token', recorded_at: '',
      tokens_input: 7, tokens_output: 3 });
    addUsage(runtime, { id: 't_bad_time', project_id: 'p_w857_token', recorded_at: 'not-a-timestamp',
      tokens_input: 5, tokens_output: 5 });
    addUsage(runtime, { id: 't_bad_tokens', project_id: 'p_w857_token', recorded_at: '2026-12-22T00:00:00.000Z',
      tokens_input: 'abc', tokens_output: 1 });
    addUsage(runtime, { id: 't_other_project', project_id: 'p_w857_token_other', recorded_at: '2026-12-20T00:00:00.000Z',
      tokens_input: 777, tokens_output: 111, evidence: 'W857_OTHER_SECRET' });

    const res = await request(runtime, `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=p_w857_token`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.ok, true);
    assert.equal(res.body.schema, TOKEN_ACCOUNTING_API_SCHEMA);
    const view = res.body.view;
    assert.equal(view.scope.projectId, 'p_w857_token');
    assert.equal(view.window.bounds, 'inclusive');
    assert.equal(view.window.windowDays, 30);
    assert.equal(view.window.from, '2026-11-26T00:00:00.000Z');
    assert.equal(view.window.to, '2026-12-26T00:00:00.000Z');

    // source accounting is internally consistent and counts every excluded class.
    assert.equal(view.source.totalRows, 10);
    assert.equal(view.source.usableRows, 8);
    assert.equal(view.source.invalidRows, 2);
    assert.equal(view.source.totalRowsInWindow, 5);
    assert.equal(view.source.includedRows, 5);
    assert.equal(view.source.rowsOutsideWindow, 3);
    assert.equal(view.source.truncated, false);
    assert.deepEqual(view.source.excluded, { beforeFrom: 1, afterTo: 1, afterCutoff: 0, undated: 1 });
    assert.equal(view.source.rowsOutsideWindow, view.source.usableRows - view.source.includedRows);

    assert.equal(view.totals.records, 5);
    assert.deepEqual(view.provenance, { measured: 3, estimated: 1, unavailable: 1 });
    assert.equal(view.recordsWithCounts, 4);
    assert.equal(view.recordsWithoutTokenCounts, 1);
    assert.equal(view.totals.measured.inputTokens, 30);
    assert.equal(view.totals.measured.outputTokens, 15);
    assert.equal(view.totals.measured.totalTokens, 45);
    assert.equal(view.totals.estimated.totalTokens, 1200);
    assert.equal(view.totals.combined.inputTokens, 1030);
    assert.equal(view.totals.combined.outputTokens, 215);
    assert.equal(view.totals.combined.totalTokens, 1245);
    // Zero is reported as a recorded value, not coerced to "not recorded".
    assert.equal(view.fieldCoverage.inputTokens.recordsWithValue, 4);
    assert.equal(view.fieldCoverage.inputTokens.recordsWithoutValue, 1);
    assert.equal(view.totals.unavailable.inputTokens, null);

    // Fields that the resource_usage schema does not carry stay null, never 0.
    for (const field of ['cachedInputTokens', 'cacheWriteInputTokens', 'reasoningTokens']) {
      assert.equal(view.fieldCoverage[field].recordsWithValue, 0, field);
      assert.equal(view.totals.combined[field], null, field);
    }
    assert.equal(view.fieldCoverage.cachedInputTokens.available, false);
    assert.equal(view.tokensPerSuccessfulTask.status, 'insufficient_data');

    // UTC day grouping (a +04:00 timestamp at local midnight belongs to the prior UTC day).
    const periodKeys = view.groups.byPeriod.map((bucket) => bucket.key).sort();
    assert.deepEqual(periodKeys, ['2026-11-26', '2026-12-01', '2026-12-10', '2026-12-20', '2026-12-26']);
    assert.equal(view.groups.byModel.find((bucket) => bucket.key === 'openai / gpt-x').records, 1);
    assert.equal(view.groups.byDevice.length, 1);
    assert.equal(view.groups.byDevice[0].key, 'unknown');
    assert.equal(view.groups.byOverhead.length, 1);
    assert.equal(view.groups.byOverhead[0].key, 'unknown');

    // No raw ledger value / other-project data / evidence text leaks through the view.
    assert.equal(res.text.includes('W857_SECRET_EVIDENCE'), false);
    assert.equal(res.text.includes('W857_OTHER_SECRET'), false);
    assert.equal(res.text.includes('p_w857_token_other'), false);
    assert.equal(res.text.includes('777'), false);

    // `until` anchors an inclusive 1-day window ending at the given instant.
    const narrow = await request(runtime, `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=p_w857_token&windowDays=1&until=2026-12-26T00:00:00Z`);
    assert.equal(narrow.status, 200, narrow.text);
    assert.equal(narrow.body.view.window.from, '2026-12-25T00:00:00.000Z');
    assert.equal(narrow.body.view.totals.records, 1, 'only t_to is inside [12-25, 12-26]');
    assert.equal(narrow.body.view.totals.combined.totalTokens, 30);
    // generatedAt is server now, independent of until.
    assert.equal(narrow.body.view.generatedAt, '2026-12-26T00:00:00.000Z');

    // MAX_SAFE_INTEGER token values still aggregate exactly for a single row.
    runtime.db.prepare('UPDATE resource_usage SET tokens_input = ?, tokens_output = ? WHERE id = ?')
      .run(Number.MAX_SAFE_INTEGER, 1, 't_to');
    const max = await request(runtime, `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=p_w857_token&windowDays=1&until=2026-12-26T00:00:00Z`);
    assert.equal(max.status, 200, max.text);
    assert.equal(max.body.view.totals.combined.inputTokens, Number.MAX_SAFE_INTEGER);
  } finally { runtime.db.close(); }
});

test('W857-A3 token-accounting HTTP: fixed errors, no raw echo, no-store, no write, GET-only (Hono auto-HEAD)', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, v7Now: () => NOW_MS });
  try {
    addProject(runtime, 'p_w857_q');
    addUsage(runtime, { project_id: 'p_w857_q', tokens_input: 1, tokens_output: 1 });

    const before = runtime.db.prepare('SELECT total_changes() AS n').get().n;
    const rowBefore = runtime.db.prepare('SELECT count(*) AS n FROM resource_usage').get().n;

    const cases = [
      [`${TOKEN_ACCOUNTING_ROUTE_PATH}`, 400, TOKEN_ACCOUNTING_ERROR_CODES.projectRequired],
      [`${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=p_w857_q&windowDays=0`, 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
      [`${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=p_w857_q&from=2026-01-01`, 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
      [`${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=SECRET_QUERY_VALUE&windowDays=SECRET2`, 400, TOKEN_ACCOUNTING_ERROR_CODES.invalidQuery],
      [`${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=p_w857_missing`, 404, TOKEN_ACCOUNTING_ERROR_CODES.projectNotFound],
    ];
    for (const [url, status, code] of cases) {
      const res = await request(runtime, url);
      assert.equal(res.status, status, url);
      assert.equal(res.body.code, code, url);
      assert.equal(res.headers.get('cache-control'), 'no-store', url);
      assert.equal(res.text.includes('SECRET_QUERY_VALUE'), false);
      assert.equal(res.text.includes('SECRET2'), false);
      assert.equal(res.text.includes('resource_usage'), false, 'error bodies never leak internal names');
    }

    // GET only: POST/PUT/PATCH/DELETE are 404 and the router lets HEAD fall through to GET.
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const res = await request(runtime, `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=p_w857_q`, { method, body: method === 'POST' ? {} : undefined });
      assert.equal(res.status, 404, method);
    }
    const head = await request(runtime, `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=p_w857_q`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.text, '');

    const after = runtime.db.prepare('SELECT total_changes() AS n').get().n;
    assert.equal(after, before, 'token-accounting GET/HEAD/4xx must not write');
    assert.equal(runtime.db.prepare('SELECT count(*) AS n FROM resource_usage').get().n, rowBefore);
  } finally { runtime.db.close(); }
});

// ===========================================================================
// B. BUDGET FORECAST API (W842)
// ===========================================================================

test('W857-B1 budget-forecast query parser is allowlist-strict and rejects prototype-shaped/duplicate/bounded-number probes', () => {
  const def = parseBudgetForecastQuery(new URLSearchParams('projectId=p_w857'));
  assert.deepEqual(def.query, {
    projectId: 'p_w857', window: 'all', method: 'elapsed_average', rateWindowMs: null,
    minimumSamples: 1, confidenceSampleTarget: 5, budgetId: null,
  });
  assert.deepEqual(parseBudgetForecastQuery(new URLSearchParams('')).body, {
    ok: false, error: 'projectId is required', code: BUDGET_FORECAST_ERROR_CODES.projectRequired,
  });

  const bad = [
    'projectId=p_w857&__proto__=x', 'projectId=p_w857&__proto__[polluted]=1', 'projectId=p_w857&constructor=1',
    'projectId=p_w857&toString=1', 'projectId=p_w857&at=2026-12-26T00:00:00Z',
    'projectId=p_w857&now=1', 'projectId=p_w857&asOf=1', 'projectId=p_w857&periodStart=1', 'projectId=p_w857&periodEnd=1',
    'projectId=p_w857&window=weekly', 'projectId=p_w857&method=magic',
    'projectId=p_w857&rateWindowMs=3600000', 'projectId=p_w857&method=recent_window',
    'projectId=p_w857&method=recent_window&rateWindowMs=0',
    'projectId=p_w857&method=recent_window&rateWindowMs=-1',
    'projectId=p_w857&method=recent_window&rateWindowMs=1.0',
    'projectId=p_w857&method=recent_window&rateWindowMs=0360000',
    'projectId=p_w857&method=recent_window&rateWindowMs=31622400001',
    'projectId=p_w857&minimumSamples=0', 'projectId=p_w857&minimumSamples=101',
    'projectId=p_w857&confidenceSampleTarget=0', 'projectId=p_w857&confidenceSampleTarget=101',
    'projectId=p_w857&budgetId=%20', `projectId=p_w857&budgetId=${'b'.repeat(121)}`,
    'projectId=p_w857&projectId=p_w857', 'projectId=p_w857&project%49d=p_w857',
    'projectId=p_w857&window=daily&window=daily', 'projectId=p_w857&budgetId=a&budgetId=a',
    'projectId=%20%20', `projectId=${'x'.repeat(201)}`, 'projectId=p_w857%00',
    'projectId=p_w857&window=daily&method=recent_window&rateWindowMs=43200.5',
  ];
  for (const query of bad) {
    const parsed = parseBudgetForecastQuery(new URLSearchParams(query));
    assert.equal(parsed.ok, false, `rejected ${query}`);
    assert.equal(parsed.status, 400, query);
    assert.equal(parsed.code, BUDGET_FORECAST_ERROR_CODES.invalidQuery, query);
    assert.deepEqual(parsed.body, {
      ok: false, error: 'invalid budget forecast query', code: BUDGET_FORECAST_ERROR_CODES.invalidQuery,
    });
    assert.equal(JSON.stringify(parsed).includes('p_w857'), false, 'fixed error bodies never echo request data');
  }

  // rateWindowMs maximum is exactly 366 days; zero is not allowed.
  const max = parseBudgetForecastQuery(new URLSearchParams('projectId=p_w857&method=recent_window&rateWindowMs=31622400000'));
  assert.equal(max.ok, true);
  assert.equal(max.query.rateWindowMs, 31622400000);
  assert.equal(parseBudgetForecastQuery(new URLSearchParams('projectId=p_w857&window=daily&budgetId=b1')).query.budgetId, 'b1');
  assert.equal(parseBudgetForecastQuery(new URLSearchParams('projectId=p_w857&budgetId=%20b1%20')).query.budgetId, 'b1');
});

test('W857-B2 budget-forecast window resolver: local day/month boundaries as exact UTC instants across DST/half-hour/adversarial zones', () => {
  const zones = ['UTC', 'Asia/Dubai', 'America/New_York', 'Europe/London', 'Asia/Kolkata',
    'Australia/Lord_Howe', 'Pacific/Chatham', 'America/Santiago', 'America/Havana', 'Asia/Beirut',
    'America/Sao_Paulo', 'Africa/Cairo', 'Pacific/Apia'];
  const instants = ['2026-03-08T12:00:00Z', '2026-03-29T00:30:00Z', '2026-10-25T00:30:00Z',
    '2026-11-01T06:30:00Z', '2026-09-06T05:30:00Z', '2026-04-05T05:00:00Z', '2026-09-27T05:00:00Z',
    '2024-09-08T04:00:00Z', '2026-01-01T00:00:00Z', '2026-12-31T23:59:59.999Z', '2026-03-08T07:00:00Z'];
  for (const zone of zones) {
    for (const text of instants) {
      const now = Date.parse(text);
      const keys = localBudgetWindowKeys(now, zone);
      for (const window of ['daily', 'monthly']) {
        const resolved = resolveBudgetWindow({ nowMs: now, resetTimezone: zone, window });
        const start = Date.parse(resolved.start);
        const end = Date.parse(resolved.end);
        assert.ok(start <= now && now < end, `${zone} ${text} ${window} brackets now`);
        assert.ok(end > start, `${zone} ${text} ${window} positive period`);
        assert.equal(resolved.periodMs, end - start);
        if (window === 'daily') {
          assert.equal(localBudgetWindowKeys(start, zone).day, keys.day, `${zone} ${text} daily start`);
          assert.notEqual(localBudgetWindowKeys(start - 1, zone).day, keys.day, `${zone} ${text} start is the first instant of the local day`);
        } else {
          assert.equal(localBudgetWindowKeys(start, zone).month, keys.month, `${zone} ${text} monthly start`);
        }
      }
    }
  }
  // Invalid zones and non-daily/monthly windows are explicit errors (route maps to unsupported).
  assert.throws(() => resolveBudgetWindow({ nowMs: NOW_MS, resetTimezone: 'Not/AZone', window: 'daily' }));
  assert.throws(() => resolveBudgetWindow({ nowMs: NOW_MS, resetTimezone: 'UTC', window: 'weekly' }));
  // A DST spring-forward local day is 23h in New York.
  const ny = resolveBudgetWindow({ nowMs: Date.parse('2026-03-08T12:00:00Z'), resetTimezone: 'America/New_York', window: 'daily' });
  assert.equal(ny.periodMs, 23 * 3_600_000);
});

function seedForecastLedger(runtime, clock) {
  const pA = 'p_w857_forecast_a';
  const pB = 'p_w857_forecast_b';
  addProject(runtime, pA);
  addProject(runtime, pB);
  const projectLimit = runtime.v7Runtime.budget.setLimit({
    scope: 'project', scopeId: pA, currency: 'USD', resetTimezone: 'UTC',
    dailyMinor: 150, monthlyMinor: 10000, dailyTokens: 500, monthlyTokens: 5000,
    label: 'W857_PROJECT_A_ONLY_LABEL',
  });
  const workspaceLimit = runtime.v7Runtime.budget.setLimit({
    scope: 'workspace', scopeId: runtime.bootstrap.workspaceId, currency: 'USD', resetTimezone: 'UTC',
    dailyMinor: 100000, monthlyMinor: 100000, label: 'W857 shared workspace cap',
  });
  const record = (at, input) => {
    clock.now = Math.max(clock.now, at);
    const out = runtime.v7Runtime.ledger.recordUsage({ ...input, at });
    assert.equal(out.recorded, true, 'synthetic legacy usage must record');
    return out.entry;
  };
  record(Date.parse('2026-12-10T12:00:00Z'), {
    kind: 'measured', scope: { projectId: pA }, category: 'prompt', amountMinor: 2000, tokens: 1000,
    note: 'W857_LEDGER_SECRET_A',
  });
  record(Date.parse('2026-12-20T12:00:00Z'), {
    kind: 'estimated', scope: { projectId: pA }, category: 'prompt', amountMinor: 400, tokens: 50,
  });
  record(Date.parse('2026-12-20T12:00:00Z'), {
    kind: 'measured', scope: { projectId: pB }, category: 'prompt', amountMinor: 7777, tokens: 4000,
    note: 'W857_LEDGER_SECRET_B',
  });
  clock.now = NOW_MS;
  runtime.v7Runtime.persist();
  return { pA, pB, projectLimit, workspaceLimit };
}

test('W857-B3 budget-forecast HTTP: project slice isolation, shared cap slice, budgetId scope, fixed errors/no-store/no writes', async () => {
  const clock = { now: NOW_MS };
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, v7Now: () => clock.now });
  try {
    const { pA, pB, projectLimit, workspaceLimit } = seedForecastLedger(runtime, clock);
    const before = runtime.db.prepare('SELECT total_changes() AS n').get().n;
    const ledgerBefore = JSON.stringify(runtime.v7Runtime.ledger.exportState());

    const res = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${pA}`);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.ok, true);
    assert.equal(res.body.schema, BUDGET_FORECAST_API_SCHEMA);
    const view = res.body.view;
    assert.equal(view.scope.projectId, pA);
    assert.equal(view.source.authorityKind, 'legacy-budget-ledger');
    assert.equal(view.source.otherProjectUsageRowsExcluded, 1);
    // The project's own budget and the shared workspace cap are both listed; the
    // workspace cap is explicitly labelled as a project slice.
    assert.deepEqual(view.budgets.map((b) => b.id).sort(), [projectLimit.id, workspaceLimit.id].sort());
    assert.equal(view.budgets.find((b) => b.id === workspaceLimit.id).sharedCap, true);
    assert.equal(view.budgets.find((b) => b.id === workspaceLimit.id).coversProjectAs, 'project_slice');
    assert.equal(view.budgets.find((b) => b.id === projectLimit.id).coversProjectAs, 'whole_project');
    assert.equal(view.availability.hasBudget, true);
    const monthly = view.forecasts.find((f) => f.budgetId === projectLimit.id && f.metric === 'monthlyMinor');
    assert.equal(monthly.forecast.totalSpent, 2000, 'other project 7777 and estimated 400 are not counted');
    assert.equal(monthly.forecast.includedRecords, 1);
    // Neither the other project's id/note nor the secret ledger note is echoed.
    assert.equal(res.text.includes(pB), false);
    assert.equal(res.text.includes('7777'), false);
    assert.equal(res.text.includes('W857_LEDGER_SECRET_A'), false);
    assert.equal(res.text.includes('W857_LEDGER_SECRET_B'), false);
    // Alerts are advisory only.
    assert.equal(view.alerts.advisoryOnly, true);

    // Budget B: project-A's project budget and label must not be listed or leaked.
    const resB = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${pB}`);
    assert.equal(resB.status, 200, resB.text);
    assert.equal(resB.body.view.budgets.some((b) => b.id === projectLimit.id), false);
    assert.equal(resB.text.includes('W857_PROJECT_A_ONLY_LABEL'), false);
    assert.equal(resB.text.includes(pA), false);
    assert.equal(resB.body.view.source.otherProjectUsageRowsExcluded, 2);
    assert.equal(resB.body.view.budgets.every((b) => b.sharedCap === true), true);

    // A same-request budgetId that does not cover this project yields zero forecasts, never another project's data.
    const foreignBudget = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${pB}&budgetId=${encodeURIComponent(projectLimit.id)}`);
    assert.equal(foreignBudget.status, 200, foreignBudget.text);
    assert.equal(foreignBudget.body.view.forecasts.length, 0);
    assert.equal(foreignBudget.body.view.budgets.length, 0);
    assert.ok(foreignBudget.body.view.availability.reasons.includes('budget_id_not_found'));
    assert.equal(foreignBudget.text.includes('W857_PROJECT_A_ONLY_LABEL'), false);
    assert.equal(foreignBudget.text.includes('7777'), false);

    // Errors: fixed bodies, no echo, no-store; wrong project 404 fixed.
    const missing = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}`);
    assert.equal(missing.status, 400);
    assert.equal(missing.body.code, BUDGET_FORECAST_ERROR_CODES.projectRequired);
    assert.equal(missing.headers.get('cache-control'), 'no-store');
    const bad = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${pA}&__proto__=SECRET_X`);
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, BUDGET_FORECAST_ERROR_CODES.invalidQuery);
    assert.equal(bad.text.includes('SECRET_X'), false);
    const unknown = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=p_w857_not_there`);
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.code, BUDGET_FORECAST_ERROR_CODES.projectNotFound);
    assert.equal(unknown.headers.get('cache-control'), 'no-store');

    // GET only (Hono auto-handles HEAD via the GET handler).
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const out = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${pA}`, { method, body: method === 'POST' ? {} : undefined });
      assert.equal(out.status, 404, method);
    }
    const head = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${pA}`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.text, '');

    assert.equal(runtime.db.prepare('SELECT total_changes() AS n').get().n, before, 'forecast GET/HEAD/4xx must not change SQLite total_changes');
    assert.equal(JSON.stringify(runtime.v7Runtime.ledger.exportState()), ledgerBefore, 'forecast route must not mutate the ledger');
  } finally { runtime.db.close(); }
});

test('W857-B4 budget-forecast builder: start-inclusive/end-exclusive/now boundary, malformed rows counted, unknown budgetId yields zero forecasts', () => {
  const dayStart = Date.parse('2026-12-26T00:00:00.000Z');
  const now = Date.parse('2026-12-26T12:00:00.000Z');
  const authority = {
    kind: 'legacy-budget-ledger', stateSchema: 'shall.budgetLedger.v1', currency: 'USD', timezone: 'UTC',
    totalBudgetRows: 1,
    budgets: [{ id: 'b_w857', scope: 'project', scopeId: 'p_w857', currency: 'USD', resetTimezone: 'UTC', dailyMinor: 100000, dailyTokens: 50000, label: 'W857 cap' }],
    usage: [
      { id: 'u_start', at: dayStart, kind: 'measured', amountMinor: 100, tokens: 5, category: 'prompt', scope: { projectId: 'p_w857' } },
      { id: 'u_end_in', at: Date.parse('2026-12-26T11:59:59.999Z'), kind: 'measured', amountMinor: 50, tokens: 5, category: 'prompt', scope: { projectId: 'p_w857' } },
      // period end boundary is both periodEnd and after now — never counted.
      { id: 'u_period_end', at: Date.parse('2026-12-27T00:00:00.000Z'), kind: 'measured', amountMinor: 700, tokens: 5, category: 'prompt', scope: { projectId: 'p_w857' } },
      { id: 'u_before', at: dayStart - 1, kind: 'measured', amountMinor: 900, tokens: 5, category: 'prompt', scope: { projectId: 'p_w857' } },
      { id: 'u_after_now', at: now + 1, kind: 'measured', amountMinor: 800, tokens: 5, category: 'prompt', scope: { projectId: 'p_w857' } },
      { id: 'u_estimated', at: now - 3600000, kind: 'estimated', amountMinor: 400, tokens: 5, category: 'prompt', scope: { projectId: 'p_w857' } },
      { id: 'u_other_project', at: now - 3600000, kind: 'measured', amountMinor: 7777, tokens: 5, category: 'prompt', scope: { projectId: 'p_w857_other' } },
      { id: 'u_no_scope', at: now - 3600000, kind: 'measured', amountMinor: 11, tokens: 5, category: 'prompt' },
      { id: 'u_bad_amount', at: now - 3600000, kind: 'measured', amountMinor: -1, tokens: 5, scope: { projectId: 'p_w857' } },
      { id: 'u_bad_tokens', at: now - 3600000, kind: 'measured', amountMinor: 1, tokens: -3, scope: { projectId: 'p_w857' } },
      { id: 'u_bad_at', at: Number.NaN, kind: 'measured', amountMinor: 1, tokens: 5, scope: { projectId: 'p_w857' } },
      { id: '', at: now - 3600000, kind: 'measured', amountMinor: 1, tokens: 5, scope: { projectId: 'p_w857' } },
    ],
    unknownResolutions: {},
  };
  const query = parseBudgetForecastQuery(new URLSearchParams('projectId=p_w857&window=daily')).query;
  const view = buildBudgetForecastView({
    project: { id: 'p_w857', workspaceId: 'w_w857' }, authority, ownerUserId: 'owner_w857', nowMs: now, query,
  });
  assert.equal(view.forecasts.length, 2, 'dailyMinor + dailyTokens only for window=daily');
  const daily = view.forecasts.find((f) => f.metric === 'dailyMinor');
  assert.equal(daily.period.start, '2026-12-26T00:00:00.000Z');
  assert.equal(daily.period.end, '2026-12-27T00:00:00.000Z');
  assert.equal(daily.forecast.totalSpent, 150, 'start included; periodEnd and after-now excluded');
  assert.equal(daily.forecast.includedRecords, 2);
  // Counts stay honest: every malformed/unattributable/other-project row is in source, not in spend.
  assert.equal(view.source.otherProjectUsageRowsExcluded, 1);
  assert.equal(view.source.unattributableUsageRowsExcluded, 1);
  assert.equal(view.source.malformedUsageRows, 4);
  assert.equal(view.source.truncated, false);
  assert.equal(view.source.projectUsageRows, 6);
  assert.equal(view.source.usageKinds.measured, 5, 'usageKinds counts all parsed project rows by kind');
  assert.equal(view.source.usageKinds.estimated, 1);

  // Unknown/non-covering budgetId: fixed 200-shape, zero forecasts, no fabricated limits.
  const q2 = parseBudgetForecastQuery(new URLSearchParams('projectId=p_w857&budgetId=nope')).query;
  const noBudget = buildBudgetForecastView({
    project: { id: 'p_w857', workspaceId: 'w_w857' }, authority, ownerUserId: 'owner_w857', nowMs: now, query: q2,
  });
  assert.equal(noBudget.forecasts.length, 0);
  assert.equal(noBudget.budgets.length, 0);
  assert.equal(noBudget.availability.status, 'unavailable');
  assert.ok(noBudget.availability.reasons.includes('budget_id_not_found'));
  assert.equal(noBudget.source.applicableBudgets, 1);

  // No stored budget: no_budget, zero forecasts, no invented default limit.
  const empty = buildBudgetForecastView({
    project: { id: 'p_w857', workspaceId: 'w_w857' },
    authority: { ...authority, budgets: [], usage: [], totalBudgetRows: 0 },
    ownerUserId: 'owner_w857', nowMs: now, query,
  });
  assert.equal(empty.availability.status, 'no_budget');
  assert.equal(empty.forecasts.length, 0);
  assert.equal(empty.availability.hasBudget, false);
});

// ===========================================================================
// C. STORAGE ADMISSION API + READ-ONLY INVENTORY SCANNER (W845/W853)
// ===========================================================================

function scannerPolicy(categories, deviceOverrides = {}) {
  return {
    schema: 'shall.storagePolicy.v1',
    version: 1,
    defaultDevice: 'device-a',
    notes: 'W857_PRIVATE_POLICY_NOTE',
    devices: {
      'device-a': {
        label: 'W857 synthetic device',
        role: 'local',
        budgetBytes: 100 * GIB,
        minFreeBytes: 20 * GIB,
        pressure: { warnFreeBytes: 45 * GIB, criticalFreeBytes: 30 * GIB, emergencyFreeBytes: 15 * GIB },
        admissionBlockAtOrAbove: 'warn',
        note: 'W857_PRIVATE_DEVICE_NOTE',
        categories,
        ...deviceOverrides,
      },
    },
  };
}

function writeSized(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(bytes, 7));
}

test('W857-C1 storage admission query parser: pair-only allowlist and strict canonical bytes bounds', () => {
  const ok = parseStorageAdmissionQuery(new URLSearchParams(''));
  assert.deepEqual(ok, { ok: true, category: null, bytes: null });
  assert.deepEqual(parseStorageAdmissionQuery(new URLSearchParams('category=caches&bytes=0')), {
    ok: true, category: 'caches', bytes: 0,
  });
  assert.deepEqual(parseStorageAdmissionQuery(new URLSearchParams('bytes=1&category=caches')), {
    ok: true, category: 'caches', bytes: 1,
  });
  assert.equal(parseStorageAdmissionQuery(new URLSearchParams(`category=caches&bytes=${Number.MAX_SAFE_INTEGER}`)).bytes, Number.MAX_SAFE_INTEGER);

  for (const query of [
    'category=caches', 'bytes=1', 'category=caches&bytes=1&extra=1', 'category=caches&bytes=1&__proto__=x',
    'category=caches&bytes=1&category=caches', 'category=caches&bytes=1&bytes=1',
    'category=caches&bytes=1&constructor=1', 'Category=caches&bytes=1', 'category=caches&bytes=1&bytes=1&bytes=1',
  ]) {
    const parsed = parseStorageAdmissionQuery(new URLSearchParams(query));
    assert.equal(parsed.ok, false, query);
    assert.equal(parsed.code, STORAGE_ADMISSION_ERROR_CODES.invalidQuery, query);
  }
  for (const query of [
    'category=&bytes=1', `category=${'c'.repeat(129)}&bytes=1`, 'category=caches&bytes=-1',
    'category=caches&bytes=+1', 'category=caches&bytes=1.0', 'category=caches&bytes=1e3',
    'category=caches&bytes=01', 'category=caches&bytes=', 'category=caches&bytes=0x10',
    'category=caches&bytes=%201', 'category=caches&bytes=1%20', 'category=caches&bytes=1_000',
    'category=caches&bytes=%D9%A1', 'category=caches&bytes=9007199254740992',
    'category=caches&bytes=9999999999999999', 'category=caches&bytes=00000000000000000',
    'category=caches&bytes=10000000000000000',
  ]) {
    const parsed = parseStorageAdmissionQuery(new URLSearchParams(query));
    assert.equal(parsed.ok, false, query);
    assert.ok([STORAGE_ADMISSION_ERROR_CODES.invalidCategory, STORAGE_ADMISSION_ERROR_CODES.invalidBytes].includes(parsed.code), query);
  }
  // The parser leaves category membership to the policy; prototype-shaped names must fail membership later.
  assert.equal(parseStorageAdmissionQuery(new URLSearchParams('category=__proto__&bytes=1')).ok, true);
  assert.deepEqual(parseStorageAdmissionQuery(null), { ok: false, code: STORAGE_ADMISSION_ERROR_CODES.invalidQuery });
});

test('W857-C2 storage admission handler: auth/context/method gates, fail-closed previews, no path leak, no-store and read-only flags', async () => {
  await withTempAsync('storage-handler', async (base) => {
    const cacheRoot = path.join(base, 'cache-root');
    writeSized(path.join(cacheRoot, 'a.bin'), 1024);
    const protectedRoot = path.join(base, 'kiorly-root');
    writeSized(path.join(protectedRoot, 'never.bin'), 999);
    const volumePath = path.join(base, 'volume-root');
    fs.mkdirSync(volumePath, { recursive: true });
    const policy = scannerPolicy({
      caches: { capBytes: 10 * GIB, reservedBytes: 1 * GIB, evictable: true, roots: [cacheRoot] },
      kiorly: { capBytes: 30 * GIB, reservedBytes: 15 * GIB, protected: true, roots: [protectedRoot] },
      worktrees: { capBytes: 20 * GIB, reservedBytes: 0, roots: [] },
    });
    const snapshot = { totalBytes: 100 * GIB, freeBytes: 60 * GIB };
    const ownerCtx = { kind: 'session', principal: { userId: 'u_w857', accountId: 'acct_w857_owner' }, session: {} };
    const otherCtx = { kind: 'session', principal: { userId: 'u_w857_other', accountId: 'acct_w857_other' }, session: {} };
    const make = (extra = {}) => createStorageAdmissionHandler({
      readPolicy: () => policy, readSnapshot: () => snapshot, volumePath,
      isOwner: (ctx) => ctx?.principal?.accountId === 'acct_w857_owner',
      authGateEnabled: true, scan: false, now: () => NOW_MS, ...extra,
    });
    const handler = make();
    const call = (overrides = {}) => handler({
      method: 'GET', url: `http://localhost${STORAGE_ADMISSION_PATH}`, authContext: ownerCtx, ...overrides,
    });

    // Auth: missing context with gate on, invalid context shapes, non-owner.
    const missing = await call({ authContext: null });
    assert.equal(missing.status, 401);
    assert.equal(missing.body.code, STORAGE_ADMISSION_ERROR_CODES.authRequired);
    for (const badCtx of [
      {}, { kind: 'other', principal: { userId: 'u', accountId: 'a' }, session: {} },
      { kind: 'session', principal: { accountId: 'a' }, session: {} },
      { kind: 'session', principal: { userId: 'u', accountId: 'a', status: 'disabled' }, session: {} },
      { kind: 'session', principal: { userId: 'u', accountId: 'a' }, session: { revokedAt: '2026-01-01T00:00:00Z' } },
      { kind: 'session', principal: { userId: 'u', accountId: 'a' }, session: { accountId: 'different' } },
      { kind: 'session', principal: { userId: '', accountId: 'a' }, session: {} },
    ]) {
      const out = await call({ authContext: badCtx });
      assert.equal(out.status, 401, JSON.stringify(badCtx));
      assert.equal(out.body.code, STORAGE_ADMISSION_ERROR_CODES.authInvalid);
      assert.equal(out.headers['cache-control'], 'no-store');
    }
    const nonOwner = await call({ authContext: otherCtx });
    assert.equal(nonOwner.status, 403);
    assert.equal(nonOwner.body.code, STORAGE_ADMISSION_ERROR_CODES.notOwner);
    // Legacy auth-unconfigured local mode keeps the implicit single owner.
    const legacy = await make({ authGateEnabled: false })({
      method: 'GET', url: `http://localhost${STORAGE_ADMISSION_PATH}`, authContext: null,
    });
    assert.equal(legacy.status, 200);
    assert.equal(legacy.body.schema, 'shall.storageAdmission.v1');
    // isOwner throwing is a fixed 500, never an exception or raw message.
    const throwingOwner = await make({ isOwner: () => { throw new Error('W857_OWNER_SECRET'); } })({
      method: 'GET', url: `http://localhost${STORAGE_ADMISSION_PATH}`, authContext: ownerCtx,
    });
    assert.equal(throwingOwner.status, 500);
    assert.equal(throwingOwner.body.code, STORAGE_ADMISSION_ERROR_CODES.internalError);
    assert.equal(JSON.stringify(throwingOwner.body).includes('W857_OWNER_SECRET'), false);

    // Method: direct handler answers 405 + Allow: GET for non-GET (including HEAD).
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']) {
      const out = await call({ method });
      assert.equal(out.status, 405, method);
      assert.equal(out.body.code, STORAGE_ADMISSION_ERROR_CODES.methodNotAllowed);
      assert.equal(out.headers.allow, 'GET');
      assert.equal(out.headers['cache-control'], 'no-store');
    }

    // Query validation against the normalized device policy (prototype-shaped category names fail closed).
    for (const [suffix, code] of [
      ['?category=caches', STORAGE_ADMISSION_ERROR_CODES.invalidQuery],
      ['?bytes=1', STORAGE_ADMISSION_ERROR_CODES.invalidQuery],
      ['?category=caches&bytes=1&extra=SECRET_Q', STORAGE_ADMISSION_ERROR_CODES.invalidQuery],
      ['?category=caches&bytes=1&category=caches', STORAGE_ADMISSION_ERROR_CODES.invalidQuery],
      ['?category=caches&bytes=1&bytes=1', STORAGE_ADMISSION_ERROR_CODES.invalidQuery],
      ['?category=__proto__&bytes=1', STORAGE_ADMISSION_ERROR_CODES.invalidCategory],
      ['?category=constructor&bytes=1', STORAGE_ADMISSION_ERROR_CODES.invalidCategory],
      ['?category=no-such-category&bytes=1', STORAGE_ADMISSION_ERROR_CODES.invalidCategory],
      ['?category=caches&bytes=-1', STORAGE_ADMISSION_ERROR_CODES.invalidBytes],
      ['?category=caches&bytes=01', STORAGE_ADMISSION_ERROR_CODES.invalidBytes],
      ['?category=caches&bytes=9007199254740992', STORAGE_ADMISSION_ERROR_CODES.invalidBytes],
    ]) {
      const out = await call({ url: `http://localhost${STORAGE_ADMISSION_PATH}${suffix}` });
      assert.equal(out.status, 400, suffix);
      assert.equal(out.body.code, code, suffix);
      assert.equal(JSON.stringify(out.body).includes('SECRET_Q'), false);
      assert.equal(out.body.error.includes('SECRET_Q'), false);
    }

    // Status summary: scan disabled -> nothing measured, admission:null; fixed error shape no raw messages.
    const status = await call();
    assert.equal(status.status, 200);
    assert.equal(status.headers['cache-control'], 'no-store');
    assert.equal(status.body.admission, null);
    assert.equal(status.body.inventory.source, 'none');
    assert.equal(status.body.inventory.supplied, false);
    assert.equal(status.body.categories.every((c) => c.measured === false && c.usedBytes === null), true);
    assert.equal(status.body.quotaTotals.measuredCategories, 0);
    assert.equal(status.body.snapshot.path, volumePath);
    assert.equal(JSON.stringify(status.body).includes(cacheRoot), false, 'policy roots must never leak into the response');
    assert.equal(JSON.stringify(status.body).includes(protectedRoot), false);
    assert.equal(JSON.stringify(status.body).includes('W857_PRIVATE'), false);
    assert.equal(status.body.readOnly, true);
    assert.equal(status.body.sideEffects, false);
    assert.equal(status.body.deletionPerformed, false);
    assert.equal(status.body.cleanupNotOffered, true);
    assert.equal(status.body.actionsAvailable, false);
    assert.equal(status.body.approvalToken, null);
    assert.equal(status.body.releaseClaim, false);

    // Unmeasured category preview fails closed (never allow-by-default).
    const unmeasured = await call({ url: `http://localhost${STORAGE_ADMISSION_PATH}?category=caches&bytes=1` });
    assert.equal(unmeasured.status, 200);
    assert.equal(unmeasured.body.admission.allowed, false);
    assert.equal(unmeasured.body.admission.blocked, true);
    assert.equal(unmeasured.body.admission.categoryUsageMeasured, false);
    assert.ok(unmeasured.body.admission.reasons.includes('category-usage-unmeasured'));
    assert.ok(unmeasured.body.admission.reasons.includes('invalid-category-usage'));
    assert.equal(unmeasured.body.admission.projectedCategoryBytes, null);

    // A trusted measured inventory drives a real allow / block preview.
    const measuredHandler = make({
      inventory: { categories: { caches: { bytes: 1 * GIB, measured: true } } },
    });
    const measuredCall = (suffix) => measuredHandler({
      method: 'GET', url: `http://localhost${STORAGE_ADMISSION_PATH}${suffix}`, authContext: ownerCtx,
    });
    const allow = await measuredCall('?category=caches&bytes=1048576');
    assert.equal(allow.status, 200, JSON.stringify(allow.body));
    assert.equal(allow.body.inventory.source, 'supplied');
    assert.equal(allow.body.inventory.supplied, true);
    assert.equal(allow.body.admission.allowed, true, JSON.stringify(allow.body.admission));
    assert.equal(allow.body.admission.categoryUsageMeasured, true);
    assert.equal(allow.body.admission.categoryUsedBytes, 1 * GIB);
    assert.equal(allow.body.admission.projectedCategoryBytes, 1 * GIB + 1048576);
    assert.equal(allow.body.categories.find((c) => c.id === 'caches').measured, true);
    const block = await measuredCall('?category=caches&bytes=10737418240');
    assert.equal(block.status, 200);
    assert.equal(block.body.admission.blocked, true);
    assert.ok(block.body.admission.reasons.includes('category-cap'));
    assert.ok(block.body.admission.headroom.categoryCapHeadroomBytes < 0);
    // 0 bytes is a valid canonical request (no-op preview).
    assert.equal((await measuredCall('?category=caches&bytes=0')).status, 200);
    // MAX_SAFE_INTEGER is the documented cap and is accepted (not rejected as invalid).
    const maxBytes = await measuredCall(`?category=caches&bytes=${Number.MAX_SAFE_INTEGER}`);
    assert.equal(maxBytes.status, 200);
    assert.equal(maxBytes.body.admission.requestedBytes, Number.MAX_SAFE_INTEGER);
    assert.equal(maxBytes.body.admission.allowed, false);
    assert.equal(JSON.stringify(maxBytes.body).includes(cacheRoot), false);

    // A scanner-level failure is a fixed fail-closed marker, never an exception or raw path.
    const failing = make({
      scan: { limits: { maxEntriesPerCategory: 10, maxEntriesTotal: 20, maxDepth: 2, maxDurationMs: 10 },
        home: base, tmpdir: base, dataDir: base, clock: () => { throw new Error('W857_CLOCK_SECRET'); } },
    });
    const failed = await failing({
      method: 'GET', url: `http://localhost${STORAGE_ADMISSION_PATH}`, authContext: ownerCtx,
    });
    assert.equal(failed.status, 200, JSON.stringify(failed.body));
    assert.equal(failed.body.inventory.source, 'none');
    assert.equal(failed.body.inventory.supplied, false);
    assert.equal(failed.body.inventory.scanner.failed, true);
    assert.equal(failed.body.inventory.scanner.error, 'scan-unavailable');
    assert.equal(failed.body.categories.every((c) => c.usedBytes === null && c.measured === false), true);
    assert.equal(JSON.stringify(failed.body).includes('W857_CLOCK_SECRET'), false);
    assert.equal(JSON.stringify(failed.body).includes(cacheRoot), false);
    assert.equal(JSON.stringify(failed.body).includes('W857_PRIVATE'), false);
  });
});

test('W857-C3 storage scanner: only lstat/readdir are reachable, protected/rootless/symlink roots never visited, counts honest', () => {
  withTemp('scanner', (base) => {
    const cacheRoot = path.join(base, 'cache');
    writeSized(path.join(cacheRoot, 'a.bin'), 10);
    writeSized(path.join(cacheRoot, 'nested', 'b.bin'), 20);
    const outside = path.join(base, 'outside');
    writeSized(path.join(outside, 'secret.bin'), 5000);
    fs.symlinkSync(path.join(outside, 'secret.bin'), path.join(cacheRoot, 'link-file'));
    fs.symlinkSync(outside, path.join(cacheRoot, 'link-dir'));
    const protectedRoot = path.join(base, 'kiorly');
    writeSized(path.join(protectedRoot, 'never.bin'), 999);
    const fileRoot = path.join(base, 'file-root');
    writeSized(fileRoot, 3);
    fs.symlinkSync(cacheRoot, path.join(base, 'cache-link'));

    const spy = {
      lstatCalls: [], readdirCalls: [],
      lstatSync(p, ...rest) { this.lstatCalls.push(String(p)); return fs.lstatSync(p, ...rest); },
      readdirSync(p, ...rest) { this.readdirCalls.push(String(p)); return fs.readdirSync(p, ...rest); },
    };
    const policy = scannerPolicy({
      caches: { capBytes: 10 * GIB, reservedBytes: 1 * GIB, evictable: true, roots: [cacheRoot] },
      kiorly: { capBytes: 30 * GIB, reservedBytes: 15 * GIB, protected: true, roots: [protectedRoot] },
      empty: { capBytes: 5 * GIB, reservedBytes: 0, roots: [] },
      missing: { capBytes: 5 * GIB, reservedBytes: 0, roots: [path.join(base, 'does-not-exist')] },
      rootlink: { capBytes: 5 * GIB, reservedBytes: 0, roots: [path.join(base, 'cache-link')] },
      rootfile: { capBytes: 5 * GIB, reservedBytes: 0, roots: [fileRoot] },
      relative: { capBytes: 5 * GIB, reservedBytes: 0, roots: ['relative/path'] },
    });
    // Record tree metadata before/after to prove the scanner never writes/chmods.
    const before = fs.readdirSync(cacheRoot, { recursive: true }).sort()
      .map((name) => `${name}:${fs.lstatSync(path.join(cacheRoot, name)).mode}`);
    const inv = scanStorageInventory({
      policy, deviceId: 'device-a', now: NOW_MS, fs: spy,
      limits: { maxEntriesPerCategory: 1000, maxEntriesTotal: 2000, maxDepth: 5, maxDurationMs: 60000 },
    });
    const after = fs.readdirSync(cacheRoot, { recursive: true }).sort()
      .map((name) => `${name}:${fs.lstatSync(path.join(cacheRoot, name)).mode}`);
    assert.deepEqual(after, before);

    const caches = inv.categories.caches;
    assert.equal(caches.measured, true);
    assert.deepEqual(caches.reasons, []);
    assert.equal(caches.bytes, 30, 'only regular-file sizes inside the root; symlinks/outside dirs are not followed');
    assert.equal(caches.files, 2);
    assert.equal(caches.directories, 1);
    assert.equal(caches.symlinksSkipped, 2);
    assert.equal(caches.truncated, false);
    assert.equal(caches.rootsVisited, 1);
    // The protected category and rootless category are never touched at the filesystem layer.
    for (const call of [...spy.lstatCalls, ...spy.readdirCalls]) {
      assert.equal(call === protectedRoot || call.startsWith(`${protectedRoot}${path.sep}`), false, 'protected root visited');
    }
    assert.equal(inv.categories.kiorly.reasons.includes('protected-category'), true);
    assert.equal(inv.categories.kiorly.measured, false);
    assert.equal(inv.categories.kiorly.rootsVisited, 0);
    assert.equal(inv.categories.empty.reasons.includes('no-roots'), true);
    assert.equal(inv.categories.missing.reasons.includes('root-missing'), true);
    assert.equal(inv.categories.rootlink.reasons.includes('root-symlink-skipped'), true);
    assert.equal(inv.categories.rootfile.reasons.includes('root-not-directory'), true);
    assert.equal(inv.categories.relative.reasons.includes('root-not-absolute'), true);
    for (const id of ['kiorly', 'empty', 'missing', 'rootlink', 'rootfile', 'relative']) {
      assert.equal(inv.categories[id].measured, false, id);
      assert.equal(inv.categories[id].rootsVisited, 0, id);
    }
    assert.equal(inv.truncated, false);
    assert.equal(inv.totals.measuredCategories, 1);
    assert.equal(inv.totals.categories, 7);
    assert.equal(inv.readOnly, true);
    assert.equal(inv.scanner.readOnly, true);
    assert.equal(inv.scanner.followsSymlinks, false);
    assert.equal(inv.scanner.readsFileContent, false);
    assert.equal(inv.scanner.name, 'storageInventoryScanner');

    // No paths or file names are emitted in the scanner inventory.
    const text = JSON.stringify(inv);
    for (const needle of [cacheRoot, protectedRoot, outside, 'a.bin', 'b.bin', 'secret.bin', 'never.bin', 'W857_PRIVATE']) {
      assert.equal(text.includes(needle), false, `scanner output must not contain ${needle}`);
    }
    // The injected fs object exposes ONLY lstat/readdir; a write or content read would have thrown.
    assert.deepEqual(Object.keys(spy).sort(), ['lstatCalls', 'lstatSync', 'readdirCalls', 'readdirSync']);
    // Quotas trust measured rows only; an unmeasured category is never reported as 0.
    const quotas = computeQuotas(normalizePolicy(policy).devices['device-a'], inv);
    assert.equal(quotas.categories.find((c) => c.id === 'caches').usedBytes, 30);
    assert.equal(quotas.categories.find((c) => c.id === 'kiorly').usedBytes, null);
    assert.equal(quotas.categories.find((c) => c.id === 'missing').usedBytes, null);
  });
});

test('W857-C4 storage scanner: every cap turns the category unmeasured (truncated honest), never a partial "measured" quota', () => {
  withTemp('scanner-caps', (base) => {
    const big = path.join(base, 'big');
    for (let i = 0; i < 20; i += 1) writeSized(path.join(big, `f${i}.bin`), 1);
    const small = path.join(base, 'small');
    writeSized(path.join(small, 's1.bin'), 2);
    writeSized(path.join(small, 's2.bin'), 2);
    const deep = path.join(base, 'deep');
    writeSized(path.join(deep, 'a', 'b', 'c', 'd.bin'), 4);
    const other = path.join(base, 'other');
    for (let i = 0; i < 20; i += 1) writeSized(path.join(other, `o${i}.bin`), 1);

    // Entry cap: the capped category stays unmeasured; other categories still get measured.
    const entryPolicy = scannerPolicy({
      big: { capBytes: 1 * GIB, reservedBytes: 0, roots: [big] },
      small: { capBytes: 1 * GIB, reservedBytes: 0, roots: [small] },
    });
    const entryInv = scanStorageInventory({
      policy: entryPolicy,
      deviceId: 'device-a', now: NOW_MS,
      limits: { maxEntriesPerCategory: 5, maxEntriesTotal: 1000, maxDepth: 4, maxDurationMs: 60000 },
    });
    assert.equal(entryInv.categories.big.measured, false);
    assert.equal(entryInv.categories.big.truncated, true);
    assert.ok(entryInv.categories.big.reasons.includes('limit:max-entries-per-category'));
    assert.equal(entryInv.categories.small.measured, true);
    assert.equal(entryInv.categories.small.bytes, 4);
    assert.equal(entryInv.truncated, true);
    const entryQuotas = computeQuotas(normalizePolicy(entryPolicy).devices['device-a'], entryInv);
    assert.equal(entryQuotas.categories.find((c) => c.id === 'big').usedBytes, null, 'partial bytes must never be admitted as measured');
    assert.equal(entryQuotas.categories.find((c) => c.id === 'small').usedBytes, 4);

    // Depth cap.
    const depthInv = scanStorageInventory({
      policy: scannerPolicy({ deep: { capBytes: 1 * GIB, reservedBytes: 0, roots: [deep] } }),
      deviceId: 'device-a', now: NOW_MS,
      limits: { maxEntriesPerCategory: 100, maxEntriesTotal: 200, maxDepth: 1, maxDurationMs: 60000 },
    });
    assert.equal(depthInv.categories.deep.measured, false);
    assert.ok(depthInv.categories.deep.reasons.includes('limit:max-depth'));
    assert.equal(depthInv.categories.deep.truncated, true);

    // Total entry cap stops globally and later categories are explicitly unmeasured with the stop reason.
    const totalInv = scanStorageInventory({
      policy: scannerPolicy({
        big: { capBytes: 1 * GIB, reservedBytes: 0, roots: [big] },
        other: { capBytes: 1 * GIB, reservedBytes: 0, roots: [other] },
        small: { capBytes: 1 * GIB, reservedBytes: 0, roots: [small] },
      }),
      deviceId: 'device-a', now: NOW_MS,
      limits: { maxEntriesPerCategory: 100, maxEntriesTotal: 7, maxDepth: 4, maxDurationMs: 60000 },
    });
    assert.equal(totalInv.categories.big.measured, false);
    assert.ok(totalInv.categories.big.reasons.includes('limit:max-entries-total'));
    assert.equal(totalInv.categories.other.measured, false);
    assert.ok(totalInv.categories.other.reasons.includes('limit:max-entries-total'));
    assert.equal(totalInv.categories.small.measured, false, 'no category after a global stop can be measured');
    assert.equal(totalInv.totals.entries, 7);
    assert.equal(totalInv.truncated, true);

    // Root-count cap and category-count cap.
    const rootsInv = scanStorageInventory({
      policy: scannerPolicy({
        big: { capBytes: 1 * GIB, reservedBytes: 0, roots: [big, small] },
        small: { capBytes: 1 * GIB, reservedBytes: 0, roots: [small] },
        other: { capBytes: 1 * GIB, reservedBytes: 0, roots: [other] },
      }),
      deviceId: 'device-a', now: NOW_MS,
      limits: { maxEntriesPerCategory: 100, maxEntriesTotal: 1000, maxDepth: 4, maxDurationMs: 60000, maxRootsPerCategory: 1, maxCategories: 1 },
    });
    assert.ok(rootsInv.categories.big.reasons.includes('limit:max-roots'));
    assert.equal(rootsInv.categories.big.measured, false);
    assert.equal(rootsInv.categories.big.rootsVisited, 0);
    assert.ok(rootsInv.categories.small.reasons.includes('limit:max-categories'));
    assert.ok(rootsInv.categories.other.reasons.includes('limit:max-categories'));

    // A zero time budget stops before visiting categories and marks them all honestly.
    const zeroTime = scanStorageInventory({
      policy: scannerPolicy({ big: { capBytes: 1 * GIB, reservedBytes: 0, roots: [big] } }),
      deviceId: 'device-a', now: NOW_MS,
      limits: { maxEntriesPerCategory: 100, maxEntriesTotal: 1000, maxDepth: 4, maxDurationMs: 0 },
    });
    assert.equal(zeroTime.categories.big.measured, false);
    assert.ok(zeroTime.categories.big.reasons.includes('limit:max-duration'));
    assert.equal(zeroTime.categories.big.rootsVisited, 0);
  });
});

test('W857-C5 storage scanner cache: TTL boundary, no-rescan hit, policy/time changes miss, request cannot pick cache scope', async () => {
  await withTempAsync('scanner-cache', async (base) => {
    const root = path.join(base, 'root');
    writeSized(path.join(root, 'one.bin'), 3);
    let policy = scannerPolicy({ caches: { capBytes: 10 * GIB, reservedBytes: 0, roots: [root] } });
    let nowMs = NOW_MS;
    let fsCalls = 0;
    const spy = {
      lstatSync(p, ...rest) { fsCalls += 1; return fs.lstatSync(p, ...rest); },
      readdirSync(p, ...rest) { fsCalls += 1; return fs.readdirSync(p, ...rest); },
    };
    const volumePath = path.join(base, 'volume');
    fs.mkdirSync(volumePath, { recursive: true });
    const handler = createStorageAdmissionHandler({
      readPolicy: () => policy,
      readSnapshot: () => ({ totalBytes: 100 * GIB, freeBytes: 60 * GIB }),
      volumePath, isOwner: () => true, authGateEnabled: false,
      scan: {
        limits: { maxEntriesPerCategory: 100, maxEntriesTotal: 200, maxDepth: 4, maxDurationMs: 60000 },
        home: base, tmpdir: base, dataDir: base, fs: spy, ttlMs: 15000,
      },
      now: () => nowMs,
    });
    const call = (suffix = '') => handler({
      method: 'GET', url: `http://localhost${STORAGE_ADMISSION_PATH}${suffix}`, authContext: null,
    });

    const first = await call();
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.inventory.source, 'scanner');
    assert.equal(first.body.inventory.supplied, true);
    assert.equal(first.body.categories.find((c) => c.id === 'caches').measured, true);
    assert.equal(first.body.inventory.scanner.cache.hit, false);
    assert.equal(first.body.inventory.scanner.cache.ageMs, 0);
    assert.equal(first.body.inventory.scanner.cache.ttlMs, 15000);
    const callsAfterFirst = fsCalls;
    assert.ok(callsAfterFirst > 0);

    // Within TTL: a cache hit rescans nothing and reports its age.
    nowMs = NOW_MS + 1000;
    const second = await call();
    assert.equal(second.body.inventory.scanner.cache.hit, true);
    assert.equal(second.body.inventory.scanner.cache.ageMs, 1000);
    assert.equal(fsCalls, callsAfterFirst, 'cache hit must not touch the filesystem');

    // A request query cannot change the cache scope: still one hit, and the preview is computed from cached usage.
    const queried = await call('?category=caches&bytes=0');
    assert.equal(queried.status, 200);
    assert.equal(queried.body.inventory.scanner.cache.hit, true);
    assert.equal(queried.body.admission.categoryUsageMeasured, true);
    assert.equal(fsCalls, callsAfterFirst);

    // At exactly ttlMs the entry expires and must rescan.
    nowMs = NOW_MS + 15000;
    const expired = await call();
    assert.equal(expired.body.inventory.scanner.cache.hit, false);
    assert.ok(fsCalls > callsAfterFirst, 'expired cache entry must rescan');
    const callsAfterExpiry = fsCalls;

    // A backwards clock is treated as stale (negative age -> miss), never a long-lived cache hit.
    nowMs = NOW_MS + 14000;
    const backwards = await call();
    assert.equal(backwards.body.inventory.scanner.cache.hit, false);
    assert.ok(fsCalls > callsAfterExpiry);
    const callsAfterBackwards = fsCalls;

    // A policy change changes the cache key: rescan even within TTL.
    nowMs += 1;
    policy = scannerPolicy({ caches: { capBytes: 11 * GIB, reservedBytes: 0, roots: [root] } });
    const changed = await call();
    assert.equal(changed.body.inventory.scanner.cache.hit, false);
    assert.ok(fsCalls > callsAfterBackwards);
    assert.equal(changed.body.categories.find((c) => c.id === 'caches').capBytes, 11 * GIB);

    // Cache key is deterministic, opaque, and changes with trusted scope inputs only.
    const policyKey = scannerPolicy({ caches: { capBytes: 10 * GIB, reservedBytes: 0, roots: [root] } });
    const k1 = storageInventoryCacheKey({ policy: policyKey, deviceId: 'device-a', dataDir: base, home: base, tmpdir: base, limits: { maxEntriesPerCategory: 100 } });
    const k2 = storageInventoryCacheKey({ policy: policyKey, deviceId: 'device-a', dataDir: base, home: base, tmpdir: base, limits: { maxEntriesPerCategory: 100 } });
    const k3 = storageInventoryCacheKey({ policy: policyKey, deviceId: 'device-a', dataDir: `${base}-other`, home: base, tmpdir: base, limits: { maxEntriesPerCategory: 100 } });
    assert.match(k1, /^[0-9a-f]{64}$/);
    assert.equal(k1, k2);
    assert.notEqual(k1, k3);
    assert.equal(k1.includes(base), false, 'cache key never exposes the trusted path');
  });
});

test('W857-C6 real createApp route: default storage scan is wired to a bounded temp policy root and exposes only scanner metadata', async () => {
  await withTempAsync('storage-app', async (base) => {
    const root = path.join(base, 'cache-root');
    writeSized(path.join(root, 'x.bin'), 11);
    writeSized(path.join(root, 'y.bin'), 22);
    const volumePath = path.join(base, 'data-volume');
    fs.mkdirSync(volumePath, { recursive: true });
    const runtime = createApp({
      dbPath: ':memory:', autoStartScheduler: false, v7Now: () => NOW_MS,
      storageAdmissionPolicy: scannerPolicy({ caches: { capBytes: 10 * GIB, reservedBytes: 0, evictable: true, roots: [root] } }),
      storageAdmissionSnapshot: { totalBytes: 100 * GIB, freeBytes: 60 * GIB },
      storageAdmissionVolumePath: volumePath,
      storageAdmissionScan: {
        limits: { maxEntriesPerCategory: 100, maxEntriesTotal: 200, maxDepth: 4, maxDurationMs: 60000 },
        home: base, tmpdir: base, dataDir: base,
      },
    });
    try {
      const res = await request(runtime, STORAGE_ADMISSION_PATH);
      assert.equal(res.status, 200, res.text);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const body = res.body;
      assert.equal(body.inventory.source, 'scanner');
      assert.equal(body.inventory.supplied, true);
      assert.equal(body.inventory.scanner.name, 'storageInventoryScanner');
      assert.equal(body.inventory.scanner.readOnly, true);
      assert.equal(body.inventory.scanner.followsSymlinks, false);
      assert.equal(body.inventory.scanner.readsFileContent, false);
      assert.equal(body.categories.find((c) => c.id === 'caches').measured, true);
      assert.equal(body.categories.find((c) => c.id === 'caches').usedBytes, 33);
      assert.equal(body.snapshot.path, volumePath);
      assert.equal(JSON.stringify(body).includes(root), false);
      assert.equal(JSON.stringify(body).includes(os.homedir()), false, 'temp policy roots only: no real home paths are scanned or reported');
      const preview = await request(runtime, `${STORAGE_ADMISSION_PATH}?category=caches&bytes=1`);
      assert.equal(preview.status, 200, preview.text);
      assert.equal(preview.body.admission.categoryUsageMeasured, true);
      assert.equal(preview.body.admission.categoryUsedBytes, 33);
      // No write action exists on the route.
      assert.equal(preview.body.sideEffects, false);
      assert.equal(preview.body.actionsAvailable, false);
      assert.equal(preview.body.approvalToken, null);
    } finally { runtime.db.close(); }
  });
});

// ===========================================================================
// D. HELP REVIEW API (W838/W841), CSRF/host/origin, PROMOTION CLI (W854)
// ===========================================================================

const HELP_REVIEW_GET = '/api/v1/v7/help/review';
const HELP_REVIEW_DECISIONS = '/api/v1/v7/help/review/decisions';
const HELP_REVIEW_COMMENTS = '/api/v1/v7/help/review/comments';

function helpReviewViewStoreFromDisk(storePath) {
  return JSON.parse(fs.readFileSync(storePath, 'utf8'));
}

test('W857-D1 help-review API: strict body/query validation, attestation, digest 409, serialized writes, decision/comment consistency', async () => {
  await withTempAsync('help-review-api', async (base) => {
    const { sourcePath, storePath } = copyHelpFixtures(base);
    const runtime = reviewRuntime({ helpSourcePath: sourcePath, helpReviewStorePath: storePath });
    try {
      const articleId = firstCriticalArticleId();
      let res = await request(runtime, HELP_REVIEW_GET);
      assert.equal(res.status, 200, res.text);
      assert.equal(res.body.schema, 'shall.help.review.api.v1');
      assert.equal(res.body.ok, true);
      assert.equal(res.body.helpGate.ready, false, 'the API must never make the Help gate green');
      assert.equal(res.body.helpSource.reviewed, false);
      assert.equal(res.body.store.writable, true);
      assert.equal(res.body.store.mode, 'configured');
      assert.equal(res.body.store.path, storePath);
      assert.equal(res.body.mutation, null);
      assert.equal(res.body.readOnly, true);
      const listed = [...res.body.articles, ...res.body.otherArticles];
      const row = listed.find((r) => r.id === articleId);
      assert.ok(row, 'critical article row is listed');
      const digest = row.articleDigest;
      assert.match(digest, /^[0-9a-f]{64}$/);

      // Query allowlist + unknown article.
      for (const suffix of ['?nope=1', '?articleId=a&articleId=b', '?articleId=', '?articleId=%00', `?articleId=${'x'.repeat(201)}`]) {
        const q = await request(runtime, `${HELP_REVIEW_GET}${suffix}`);
        assert.equal(q.status, 400, suffix);
        assert.equal(q.body.code, 'help-review/invalid-query', suffix);
        assert.equal(q.headers.get('cache-control'), 'no-store');
      }
      const unknownArticle = await request(runtime, `${HELP_REVIEW_GET}?articleId=no-such-article`);
      assert.equal(unknownArticle.status, 404);
      assert.equal(unknownArticle.body.code, 'help-review/article-not-found');
      const detail = await request(runtime, `${HELP_REVIEW_GET}?articleId=${encodeURIComponent(articleId)}`);
      assert.equal(detail.status, 200, detail.text);
      assert.equal(detail.body.article.id, articleId);
      assert.equal(detail.body.article.commentThread.length, 0);

      // Everything below must leave the store byte-identical.
      const bytesBefore = fs.readFileSync(storePath);
      const post = (suffix, body, headers = {}) => request(runtime, suffix, { method: 'POST', body, headers });
      const rawPost = (suffix, rawBody, headers = {}) => request(runtime, suffix, {
        method: 'POST', rawBody, headers: { 'content-type': 'application/json', ...headers },
      });
      const validDecision = {
        articleId, decision: 'approve', reviewer: 'Synthetic Auditor', humanAttestation: true,
        note: 'W857 synthetic audit note', expectedArticleDigest: digest,
      };

      const rejects = [
        [HELP_REVIEW_DECISIONS, { ...validDecision, humanAttestation: false }, 400, 'help-review/human-attestation-required'],
        [HELP_REVIEW_DECISIONS, { ...validDecision, humanAttestation: 'true' }, 400, 'help-review/human-attestation-required'],
        [HELP_REVIEW_DECISIONS, { ...validDecision, humanAttestation: 1 }, 400, 'help-review/human-attestation-required'],
        [HELP_REVIEW_DECISIONS, (({ humanAttestation, ...rest }) => rest)(validDecision), 400, 'help-review/human-attestation-required'],
        [HELP_REVIEW_DECISIONS, { ...validDecision, extra: 'x' }, 400, 'help-review/unknown-field'],
        [HELP_REVIEW_DECISIONS, { ...validDecision, reviewer: 'AI' }, 400, 'help-review/reviewer-not-human'],
        [HELP_REVIEW_DECISIONS, { ...validDecision, reviewer: 'x' }, 400, 'help-review/reviewer-invalid'],
        [HELP_REVIEW_DECISIONS, { ...validDecision, reviewer: 'Bad\u0007Name' }, 400, 'help-review/reviewer-invalid'],
        [HELP_REVIEW_DECISIONS, { ...validDecision, note: 'n'.repeat(4001) }, 400, 'help-review/note-too-long'],
        [HELP_REVIEW_DECISIONS, { ...validDecision, decision: 'shipit' }, 400, 'help-review/invalid-decision'],
        [HELP_REVIEW_DECISIONS, { ...validDecision, articleId: 'no-such-article' }, 404, 'help-review/article-not-found'],
        [HELP_REVIEW_DECISIONS, { ...validDecision, articleId: 12 }, 400, 'help-review/invalid-field'],
        [HELP_REVIEW_DECISIONS, { ...validDecision, articleId: 'bad\u0000id' }, 400, 'help-review/invalid-field'],
        [HELP_REVIEW_DECISIONS, { ...validDecision, expectedArticleDigest: 'abc' }, 400, 'help-review/invalid-field'],
        [HELP_REVIEW_DECISIONS, { ...validDecision, expectedArticleDigest: 'a'.repeat(64) }, 409, 'help-review/article-changed'],
        [HELP_REVIEW_DECISIONS, { ...validDecision, note: 7 }, 400, 'help-review/invalid-field'],
        [HELP_REVIEW_DECISIONS, { ...validDecision, unknownRepeated: ['a', 'a'] }, 400, 'help-review/unknown-field'],
        [HELP_REVIEW_COMMENTS, { articleId, reviewer: 'Synthetic Auditor', text: '   ', expectedArticleDigest: digest }, 400, 'help-review/comment-required'],
        [HELP_REVIEW_COMMENTS, { articleId, reviewer: 'Synthetic Auditor', text: 'x'.repeat(4001) }, 400, 'help-review/comment-too-long'],
        [HELP_REVIEW_COMMENTS, { articleId, reviewer: 'AI', text: 'hello' }, 400, 'help-review/reviewer-not-human'],
        [HELP_REVIEW_COMMENTS, { articleId, reviewer: 'Synthetic Auditor', text: 'hello', humanAttestation: true }, 400, 'help-review/unknown-field'],
        [HELP_REVIEW_COMMENTS, { articleId, reviewer: 'Synthetic Auditor', text: 7 }, 400, 'help-review/invalid-field'],
        [HELP_REVIEW_COMMENTS, { articleId, reviewer: 'Synthetic Auditor', text: 'hello', expectedArticleDigest: 'a'.repeat(64) }, 409, 'help-review/article-changed'],
      ];
      for (const [suffix, body, status, code] of rejects) {
        const out = await post(suffix, body);
        assert.equal(out.status, status, `${suffix} ${JSON.stringify(body).slice(0, 140)} -> ${out.status} ${out.text.slice(0, 200)}`);
        assert.equal(out.body.code, code, `${suffix} ${JSON.stringify(body).slice(0, 140)}`);
        assert.equal(out.headers.get('cache-control'), 'no-store');
      }
      // Malformed / non-object / wrong content type / oversized bodies.
      const JSON_CT = { 'content-type': 'application/json' };
      for (const [raw, headers, status, code] of [
        ['{not-json', JSON_CT, 400, 'help-review/invalid-json'],
        ['[]', JSON_CT, 400, 'help-review/invalid-body'],
        ['null', JSON_CT, 400, 'help-review/invalid-body'],
        ['"str"', JSON_CT, 400, 'help-review/invalid-body'],
        [JSON.stringify(validDecision), {}, 415, 'help-review/invalid-content-type'],
        [JSON.stringify(validDecision), { 'content-type': 'text/plain' }, 415, 'help-review/invalid-content-type'],
        [JSON.stringify({ ...validDecision, note: 'x'.repeat(40000) }), JSON_CT, 413, 'help-review/body-too-large'],
      ]) {
        const out = await request(runtime, HELP_REVIEW_DECISIONS, { method: 'POST', rawBody: raw, headers });
        assert.equal(out.status, status, `${raw.slice(0, 30)} -> ${out.status} ${out.text.slice(0, 150)}`);
        assert.equal(out.body.code, code);
      }
      // Prototype-shaped JSON key is an own enumerable key after JSON.parse -> unknown-field, never merged.
      const protoRaw = `{"articleId":${JSON.stringify(articleId)},"decision":"approve","reviewer":"Synthetic Auditor","humanAttestation":true,"__proto__":{"polluted":true}}`;
      const protoOut = await rawPost(HELP_REVIEW_DECISIONS, protoRaw);
      assert.equal(protoOut.status, 400);
      assert.equal(protoOut.body.code, 'help-review/unknown-field');
      assert.equal(protoOut.body.field, '__proto__');
      assert.equal(({}).polluted, undefined);
      assert.deepEqual(fs.readFileSync(storePath), bytesBefore, 'all rejected POSTs must leave the store byte-identical');

      // Wrong methods on the exact paths are explicit 405 + Allow; GET paths are 405 for POST.
      for (const [method, suffix, allow] of [
        ['GET', HELP_REVIEW_DECISIONS, 'POST'], ['POST', HELP_REVIEW_GET, 'GET'], ['OPTIONS', HELP_REVIEW_GET, 'GET'],
        ['DELETE', HELP_REVIEW_COMMENTS, 'POST'], ['PUT', HELP_REVIEW_GET, 'GET'],
      ]) {
        const out = await request(runtime, suffix, { method });
        assert.equal(out.status, 405, `${method} ${suffix}`);
        assert.equal(out.body.code, 'help-review/method-not-allowed');
        assert.equal(out.headers.get('allow'), allow);
        assert.equal(out.headers.get('cache-control'), 'no-store');
      }

      // Valid decision (explicit JSON boolean true, current digest): recorded atomically.
      const decision = await post(HELP_REVIEW_DECISIONS, validDecision);
      assert.equal(decision.status, 200, decision.text);
      assert.equal(decision.body.ok, true);
      assert.equal(decision.body.readOnly, false);
      assert.equal(decision.body.mutation.type, 'decision_recorded');
      assert.equal(decision.body.mutation.articleId, articleId);
      assert.equal(decision.body.mutation.eventSeq, 1);
      assert.equal(decision.body.article.id, articleId);
      assert.equal(decision.body.article.decision.decision, 'approve');
      assert.equal(decision.body.article.decision.reviewer, 'Synthetic Auditor');
      assert.equal(decision.body.article.decision.humanAttestation, true);
      assert.equal(decision.body.helpGate.ready, false, 'even after approval the gate stays red');
      assert.equal(decision.body.helpSource.reviewed, false);
      assert.equal(decision.body.humanReview.critical.approved, 1);

      // Valid comment: appends an event, never changes the review status.
      const comment = await post(HELP_REVIEW_COMMENTS, {
        articleId, reviewer: 'Synthetic Auditor', text: '<img src=x onerror=alert(1)> W857 comment', expectedArticleDigest: digest,
      });
      assert.equal(comment.status, 200, comment.text);
      assert.equal(comment.body.mutation.type, 'comment_added');
      assert.equal(comment.body.mutation.eventSeq, 2);
      assert.equal(comment.body.mutation.commentId, 'c1');
      assert.equal(comment.body.article.decision.decision, 'approve', 'commenting must not change the decision');
      assert.equal(comment.body.article.commentThread.length, 1);
      assert.equal(comment.body.article.commentThread[0].text, '<img src=x onerror=alert(1)> W857 comment');
      assert.equal(comment.body.article.commentThread[0].currentDigest, true);

      // Persisted store: append-only events with increasing seq, counters moved, digest bound to the current article.
      let saved = helpReviewViewStoreFromDisk(storePath);
      assert.equal(saved.events.length, 2);
      assert.deepEqual(saved.events.map((e) => e.seq), [1, 2]);
      assert.equal(saved.counters.nextEventSeq, 3);
      assert.equal(saved.counters.nextCommentId, 2);
      assert.equal(saved.articles[articleId].decision.articleDigest, digest);
      assert.equal(saved.articles[articleId].comments[0].articleDigest, digest);

      // Post-write 409 leaves the loaded state untouched.
      const conflict = await post(HELP_REVIEW_DECISIONS, { ...validDecision, decision: 'reject', expectedArticleDigest: 'b'.repeat(64) });
      assert.equal(conflict.status, 409);
      assert.equal(conflict.body.code, 'help-review/article-changed');
      assert.equal(helpReviewViewStoreFromDisk(storePath).events.length, 2);

      // Concurrent POSTs are serialized: no two events share a seq and nothing is lost.
      const concurrent = await Promise.all(Array.from({ length: 5 }, (_, i) => post(HELP_REVIEW_DECISIONS, {
        articleId, decision: i % 2 === 0 ? 'approve' : 'reject', reviewer: 'Synthetic Auditor',
        humanAttestation: true, note: `W857 concurrent ${i}`, expectedArticleDigest: digest,
      })));
      for (const out of concurrent) assert.equal(out.status, 200, out.text);
      saved = helpReviewViewStoreFromDisk(storePath);
      assert.equal(saved.events.length, 7);
      assert.deepEqual(saved.events.map((e) => e.seq), [1, 2, 3, 4, 5, 6, 7]);
      assert.equal(new Set(saved.events.map((e) => e.seq)).size, 7);
      assert.equal(saved.articles[articleId].decision.articleDigest, digest);
      assert.equal(saved.articles[articleId].comments.length, 1);
    } finally { runtime.db.close(); }
  });
});

test('W857-D2 help-review POST CSRF/host/origin defences: cross-origin, cross-site, bad Host and non-JSON bodies refused before any write', async () => {
  await withTempAsync('help-review-csrf', async (base) => {
    const { sourcePath, storePath } = copyHelpFixtures(base);
    const runtime = reviewRuntime({ helpSourcePath: sourcePath, helpReviewStorePath: storePath });
    try {
      const articleId = firstCriticalArticleId();
      const body = { articleId, decision: 'approve', reviewer: 'Synthetic Auditor', humanAttestation: true };
      const before = fs.readFileSync(storePath);
      const post = (headers, url = `http://localhost${HELP_REVIEW_DECISIONS}`, raw = JSON.stringify(body)) =>
        runtime.app.request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: raw });

      // In the real server the Host header is always present; set it explicitly here
      // because Request() does not add one for a synthetic app.request() URL.
      const evilOrigin = await post({ host: 'localhost', origin: 'https://evil.invalid' });
      assert.equal(evilOrigin.status, 403);
      assert.equal((await evilOrigin.json()).error, 'origin not allowed');
      const crossSite = await post({ host: 'localhost', 'sec-fetch-site': 'cross-site' });
      assert.equal(crossSite.status, 403);
      assert.equal((await crossSite.json()).error, 'cross-site request refused');
      const evilHost = await post({ host: 'evil.invalid' });
      assert.equal(evilHost.status, 403);
      assert.equal((await evilHost.json()).error, 'host not allowed');
      const lookalikeHost = await post({ host: 'localhost.evil.invalid' });
      assert.equal(lookalikeHost.status, 403);
      const evilOriginSameHost = await post({ host: 'localhost', origin: 'http://localhost.evil.invalid' });
      assert.equal(evilOriginSameHost.status, 403);

      // No CORS allow-origin header is present on any response.
      for (const res of [evilOrigin, crossSite, evilHost, lookalikeHost, evilOriginSameHost]) {
        assert.equal(res.headers.get('access-control-allow-origin'), null);
      }

      assert.deepEqual(fs.readFileSync(storePath), before, 'all blocked CSRF attempts must leave the store byte-identical');
      // Same-origin is allowed through the origin fence, but a non-JSON body is still refused (simple-form CSRF).
      const sameOriginBadBody = await post({ host: 'localhost', origin: 'http://localhost', 'content-type': 'text/plain' }, undefined, 'a=1');
      assert.equal(sameOriginBadBody.status, 415, 'text/plain body from a same-origin form is blocked by JSON content-type');
      assert.equal((await sameOriginBadBody.json()).code, 'help-review/invalid-content-type');
      const sameOriginJsonInvalid = await post({ host: 'localhost', origin: 'http://localhost' }, undefined, '{}');
      assert.equal(sameOriginJsonInvalid.status, 400, 'same-origin JSON reaches the handler and is validated normally');
      // A same-origin valid request would write (proves the fence does not block legitimate owner POSTs).
      const sameOriginValid = await post({ host: 'localhost', origin: 'http://localhost' });
      assert.equal(sameOriginValid.status, 200, await sameOriginValid.clone().text());
      assert.notDeepEqual(fs.readFileSync(storePath), before);
      assert.equal(helpReviewViewStoreFromDisk(storePath).events.length, 1);
    } finally { runtime.db.close(); }
  });
});

test('W857-D3 help-review promotion CLI: dry-run writes nothing, confirm copies verbatim, --replace backs up 0600 and verifies, same-file aliases refused', async () => {
  await withTempAsync('promote', async (base) => {
    const sourceInfo = loadHelpSource(HELP_SOURCE_PATH);
    const template = JSON.parse(fs.readFileSync(HELP_REVIEW_STORE_PATH, 'utf8'));
    const articleId = firstCriticalArticleId();
    const pretty = (value) => `${JSON.stringify(value, null, 2)}\n`;

    let srcStore = recordDecision(template, {
      source: sourceInfo.source, articleId, decision: 'approve', reviewer: 'Synthetic Source Reviewer',
      humanAttestation: true, note: 'W857 source note', at: '2026-12-26T10:00:00.000Z',
    });
    srcStore = recordComment(srcStore, {
      source: sourceInfo.source, articleId, reviewer: 'Synthetic Source Reviewer',
      text: 'W857 source comment', at: '2026-12-26T10:01:00.000Z',
    });
    const sourcePath = path.join(base, 'source-store.json');
    const targetPath = path.join(base, 'target-store.json');
    fs.writeFileSync(sourcePath, pretty(srcStore));
    fs.writeFileSync(targetPath, pretty(template));
    const sourceBytes = fs.readFileSync(sourcePath);
    const targetBytesBefore = fs.readFileSync(targetPath);

    const run = async (args) => {
      const out = []; const err = [];
      const code = await promoteMain(args, { stdout: (text) => out.push(text), stderr: (text) => err.push(text) });
      return { code, out: out.join(''), err: err.join('') };
    };
    const residual = () => fs.readdirSync(base).filter((name) => name.includes('.tmp') || name.includes('.bak-'));

    // Validator accepts the real template + recorded evidence and rejects structural tampering.
    assert.equal(validateReviewStore(template, sourceInfo).decisions, 0);
    assert.equal(validateReviewStore(srcStore, sourceInfo).events, 2);
    const noEvents = JSON.parse(JSON.stringify(srcStore)); noEvents.events = [];
    assert.throws(() => validateReviewStore(noEvents, sourceInfo), (error) => error.code === 'STORE_EVIDENCE_INCONSISTENT');
    const badReviewer = JSON.parse(JSON.stringify(srcStore)); badReviewer.articles[articleId].decision.reviewer = 'Someone Else';
    assert.throws(() => validateReviewStore(badReviewer, sourceInfo), (error) => error.code === 'STORE_EVIDENCE_INCONSISTENT');
    const unknownField = { ...JSON.parse(JSON.stringify(srcStore)), futureField: true };
    assert.throws(() => validateReviewStore(unknownField, sourceInfo), (error) => error.code === 'STORE_UNKNOWN_FIELD');

    // Default is a dry run: exit 0, no bytes changed, no temp/backup files.
    const beforeList = fs.readdirSync(base).sort();
    const dry = await run(['--from', sourcePath, '--to', targetPath]);
    assert.equal(dry.code, 0, dry.err);
    assert.match(dry.out, /DRY RUN/);
    assert.deepEqual(fs.readFileSync(targetPath), targetBytesBefore);
    assert.deepEqual(fs.readdirSync(base).sort(), beforeList);
    assert.deepEqual(residual(), []);

    // --confirm copies source bytes verbatim (target had no evidence -> copy, no backup).
    const applied = await run(['--from', sourcePath, '--to', targetPath, '--confirm']);
    assert.equal(applied.code, 0, applied.err);
    assert.match(applied.out, /APPLIED/);
    assert.deepEqual(fs.readFileSync(targetPath), sourceBytes, 'copy plan writes the source store bytes verbatim');
    assert.equal(JSON.parse(fs.readFileSync(targetPath, 'utf8')).events.length, 2);
    assert.deepEqual(fs.readFileSync(sourcePath), sourceBytes, '--from is never modified');
    assert.deepEqual(residual(), []);
    const afterApplyList = fs.readdirSync(base).sort();
    const again = await run(['--from', sourcePath, '--to', targetPath, '--confirm']);
    assert.equal(again.code, 0, again.err);
    assert.deepEqual(fs.readFileSync(targetPath), sourceBytes);
    assert.deepEqual(fs.readdirSync(base).sort(), afterApplyList, 'no-op rerun creates no backup');

    // Target with divergent evidence: dry-run refused (exit 2), nothing written, then --replace backs up 0600.
    let targetStore = recordDecision(template, {
      source: sourceInfo.source, articleId, decision: 'reject', reviewer: 'Synthetic Target Reviewer',
      humanAttestation: true, note: 'W857 target-only note', at: '2026-12-26T09:00:00.000Z',
    });
    const target2 = path.join(base, 'target-conflict.json');
    fs.writeFileSync(target2, pretty(targetStore));
    fs.chmodSync(target2, 0o640);
    const target2Before = fs.readFileSync(target2);

    const refused = await run(['--from', sourcePath, '--to', target2]);
    assert.equal(refused.code, 2, refused.err);
    assert.match(refused.err, /TARGET_EVIDENCE_REQUIRES_REPLACE/);
    assert.deepEqual(fs.readFileSync(target2), target2Before);
    assert.deepEqual(residual(), []);

    const replaced = await run(['--from', sourcePath, '--to', target2, '--replace', '--confirm']);
    assert.equal(replaced.code, 0, replaced.err);
    assert.match(replaced.out, /--replace overwrites target review evidence/);
    const backups = fs.readdirSync(base).filter((name) => name.startsWith('target-conflict.json.bak-'));
    assert.equal(backups.length, 1, 'exactly one timestamped backup is created');
    const backupPath = path.join(base, backups[0]);
    assert.equal(fs.statSync(backupPath).mode & 0o777, 0o600, 'backup with reviewer notes is 0600');
    assert.deepEqual(fs.readFileSync(backupPath), target2Before, 'backup holds the prior target bytes exactly');
    assert.deepEqual(fs.readFileSync(target2), sourceBytes);
    assert.equal(fs.statSync(target2).mode & 0o777, 0o640, 'target mode is preserved');
    const replacedList = fs.readdirSync(base).sort();
    const replacedAgain = await run(['--from', sourcePath, '--to', target2, '--replace', '--confirm']);
    assert.equal(replacedAgain.code, 0, replacedAgain.err);
    assert.deepEqual(fs.readdirSync(base).sort(), replacedList, 'equivalent replace rerun is a no-op with no extra backup');

    // --from / --to aliases of the same file (symlink and hard link) are refused before anything is written.
    const symlinkPath = path.join(base, 'source-link.json');
    fs.symlinkSync(sourcePath, symlinkPath);
    const viaSymlink = await run(['--from', symlinkPath, '--to', sourcePath]);
    assert.equal(viaSymlink.code, 2);
    assert.match(viaSymlink.err, /FROM_EQUALS_TO/);
    const hardlinkPath = path.join(base, 'source-hardlink.json');
    fs.linkSync(sourcePath, hardlinkPath);
    const viaHardlink = await run(['--from', sourcePath, '--to', hardlinkPath]);
    assert.equal(viaHardlink.code, 2);
    assert.match(viaHardlink.err, /FROM_EQUALS_TO/);
    assert.deepEqual(fs.readFileSync(sourcePath), sourceBytes);
  });
});

// ---------------------------------------------------------------------------
// E. Auth-configured loopback-IdP route matrix for the four new owner surfaces
//    (helpers mirror the in-repo loopback test IdP pattern; synthetic users only)
// ---------------------------------------------------------------------------

const AUTH_CLIENT_ID = '1234567890-w857test.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w857-test-only-client-secret';
const AUTH_REDIRECT_URI = 'http://127.0.0.1:43183/api/v1/auth/google/callback';
const AUTH_ISSUER = 'https://accounts.google.com';
const AUTH_OWNER_USER = Object.freeze({
  sub: 'google-sub-w857-owner', email: 'w857-owner@example.invalid', email_verified: true,
  name: 'W857 Owner', picture: 'https://example.invalid/w857-owner.png',
});
const AUTH_OTHER_USER = Object.freeze({
  sub: 'google-sub-w857-other', email: 'w857-other@example.invalid', email_verified: true,
  name: 'W857 Other', picture: 'https://example.invalid/w857-other.png',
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

async function startW857Idp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: AUTH_CLIENT_ID, redirectUri: AUTH_REDIRECT_URI, clientSecret: AUTH_CLIENT_SECRET,
      users: [AUTH_OWNER_USER, AUTH_OTHER_USER], issuer: AUTH_ISSUER,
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

async function signInW857(app, { params = {} } = {}) {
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

async function linkW857Identity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w857-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: AUTH_ISSUER, subject, idempotencyKey: key ?? `w857-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w857-test-verified-identity' } });
}

function createW857SecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w857_second';
  const userId = 'u_w857_second_owner';
  const workspaceId = 'w_w857_second';
  const projectId = 'p_w857_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W857 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w857-other@example.invalid', 'W857 Other Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W857 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W857 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

test('W857-E1 auth-configured loopback IdP: 401 signed-out / 403 non-owner / 200 owner on all four owner surfaces; foreign projects never leak', async () => {
  const provider = await startW857Idp();
  const realStoreBefore = fs.readFileSync(HELP_REVIEW_STORE_PATH);
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: AUTH_CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: AUTH_CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: AUTH_REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      await withTempAsync('auth', async (base) => {
        const { sourcePath, storePath } = copyHelpFixtures(base);
        const runtime = createApp({
          dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider, v7Now: () => NOW_MS,
          pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
          helpSourcePath: sourcePath, helpReviewStorePath: storePath,
          storageAdmissionScan: false,
          storageAdmissionSnapshot: { totalBytes: 100 * GIB, freeBytes: 60 * GIB },
          storageAdmissionVolumePath: base,
        });
        try {
          await linkW857Identity(runtime, { subject: AUTH_OWNER_USER.sub });
          const second = createW857SecondAccount(runtime);
          await linkW857Identity(runtime, { subject: AUTH_OTHER_USER.sub, ownerUserId: second.userId, key: 'w857-link-other' });
          const owner = await signInW857(runtime.app);
          const other = await signInW857(runtime.app, { params: { test_user: '1' } });
          const ownerProject = addProject(runtime, 'p_w857_auth_owner');
          addUsage(runtime, { project_id: ownerProject, recorded_at: '2026-12-20T00:00:00.000Z', tokens_input: 40, tokens_output: 2 });
          addUsage(runtime, { project_id: second.projectId, recorded_at: '2026-12-20T00:00:00.000Z', tokens_input: 500, tokens_output: 100 });

          const ownToken = `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=${ownerProject}`;
          const ownBudget = `${BUDGET_FORECAST_ROUTE_PATH}?projectId=${ownerProject}`;
          const surfaces = [ownToken, ownBudget, STORAGE_ADMISSION_PATH, HELP_REVIEW_GET];
          for (const surface of surfaces) {
            const signedOut = await request(runtime, surface);
            assert.equal(signedOut.status, 401, `${surface} signed-out`);
            assert.equal(signedOut.body.code, 'auth/not-signed-in');
            assert.equal(signedOut.headers.get('cache-control'), 'no-store');
            const nonOwner = await request(runtime, surface, { cookie: other.cookie });
            assert.equal(nonOwner.status, 403, `${surface} non-owner -> ${nonOwner.status} ${nonOwner.text.slice(0, 120)}`);
            assert.equal(nonOwner.body.code, 'authz/route-not-wired');
            assert.equal(nonOwner.text.includes('totalTokens'), false);
            const ownerRes = await request(runtime, surface, { cookie: owner.cookie });
            assert.equal(ownerRes.status, 200, `${surface} owner -> ${ownerRes.status} ${ownerRes.text.slice(0, 200)}`);
            assert.equal(ownerRes.headers.get('cache-control'), 'no-store');
          }
          const ownerToken = await request(runtime, ownToken, { cookie: owner.cookie });
          assert.equal(ownerToken.body.view.totals.combined.totalTokens, 42);
          const ownerHelp = await request(runtime, HELP_REVIEW_GET, { cookie: owner.cookie });
          assert.equal(ownerHelp.body.helpGate.ready, false);

          // Foreign project on the two project-scoped owner surfaces: authz denial, no view / no totals.
          for (const [surface, expected] of [
            [`${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=${second.projectId}`, 'token'],
            [`${BUDGET_FORECAST_ROUTE_PATH}?projectId=${second.projectId}`, 'budget'],
          ]) {
            const foreign = await request(runtime, surface, { cookie: owner.cookie });
            assert.ok([403, 404].includes(foreign.status), `${expected} foreign status ${foreign.status}`);
            assert.match(String(foreign.body.code ?? ''), /^authz\//);
            assert.equal(typeof foreign.body.view, 'undefined');
            assert.equal(foreign.text.includes('totalTokens'), false);
            assert.equal(foreign.text.includes('500'), false);
          }
          // Unknown project: fixed surface-specific 404 (never a view).
          const unknownToken = await request(runtime, `${TOKEN_ACCOUNTING_ROUTE_PATH}?projectId=no-such-project-w857`, { cookie: owner.cookie });
          assert.equal(unknownToken.status, 404);
          assert.equal(unknownToken.body.code, TOKEN_ACCOUNTING_ERROR_CODES.projectNotFound);
          const unknownBudget = await request(runtime, `${BUDGET_FORECAST_ROUTE_PATH}?projectId=no-such-project-w857`, { cookie: owner.cookie });
          assert.equal(unknownBudget.status, 404);
          assert.equal(unknownBudget.body.code, BUDGET_FORECAST_ERROR_CODES.projectNotFound);

          // Owner can POST a Help review decision (temp store only); non-owner and signed-out cannot.
          const articleId = firstCriticalArticleId();
          const detail = await request(runtime, `${HELP_REVIEW_GET}?articleId=${encodeURIComponent(articleId)}`, { cookie: owner.cookie });
          const digest = detail.body.article.articleDigest;
          const body = { articleId, decision: 'approve', reviewer: 'Synthetic Auditor', humanAttestation: true, expectedArticleDigest: digest };
          const ownerPost = await request(runtime, HELP_REVIEW_DECISIONS, { method: 'POST', body, cookie: owner.cookie });
          assert.equal(ownerPost.status, 200, ownerPost.text.slice(0, 300));
          assert.equal(ownerPost.body.mutation.eventSeq, 1);
          assert.equal(helpReviewViewStoreFromDisk(storePath).events.length, 1);
          const nonOwnerPost = await request(runtime, HELP_REVIEW_DECISIONS, { method: 'POST', body, cookie: other.cookie });
          assert.equal(nonOwnerPost.status, 403);
          const signedOutPost = await request(runtime, HELP_REVIEW_DECISIONS, { method: 'POST', body });
          assert.equal(signedOutPost.status, 401);
          assert.equal(helpReviewViewStoreFromDisk(storePath).events.length, 1, 'denied POSTs write nothing');
        } finally { runtime.db.close(); }
      });
    });
  } finally {
    await provider.close();
    assert.deepEqual(fs.readFileSync(HELP_REVIEW_STORE_PATH), realStoreBefore, 'the real repo review store must stay byte-identical');
  }
});
