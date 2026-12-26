#!/usr/bin/env node
// W864 — independent post-fix re-verification of W857 findings F1..F7.
//
// Fresh verification code (not the W857 repro and not the W860/W861/W862 tests).
// Each section recreates the ORIGINAL W857 scenario and asserts the CORRECTED
// (fixed) expectations. Synthetic temp dirs + in-memory SQLite only.
//
// LOCAL-ONLY audit: no product source edit, no real store write, no network,
// no credentials, no Kiorly, no push/PR/fetch/gh. The real Help source/store
// are read only. Exit 0 = all corrected expectations hold.
//
// Usage: node scripts/audit/w864-postfix-verification.mjs
// Optional: W864_VERIFICATION_JSON=/abs/path.json (or relative to cwd) writes
// the full per-finding JSON summary.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import { createApp } from '../../apps/local-runtime/src/app.js';
import {
  buildBudgetForecastView, parseBudgetForecastQuery, resolveBudgetWindow,
} from '../../apps/local-runtime/src/budgetForecastApi.js';
import { forecastBudget } from '../../packages/shall-product/src/budgetForecast.js';
import { scanStorageInventory } from '../../apps/local-runtime/src/storageInventoryScanner.js';
import {
  STORAGE_ADMISSION_ERROR_CODES,
  STORAGE_ADMISSION_PATH,
  STORAGE_ADMISSION_UNSAFE_PROJECTION_REASON,
  buildStorageAdmissionReport,
  createStorageAdmissionHandler,
  parseStorageAdmissionQuery,
} from '../../apps/local-runtime/src/storageAdmissionApi.js';
import {
  StoragePolicyError, evaluateAdmission, normalizePolicy, normalizeSnapshot,
} from '../../packages/shall-product/src/storageBudget.js';
import { loadHelpSource, loadReviewStore, recordDecision } from '../../scripts/help-review.mjs';
import {
  validateReviewStore as validatePromotionStore,
} from '../../scripts/help-review-promote.mjs';
import {
  HELP_REVIEW_BASE_PATH, HELP_REVIEW_DECISIONS_PATH,
} from '../../apps/local-runtime/src/helpReviewApi.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const HELP_SOURCE = path.join(REPO, 'docs/help/shall-help.v1.json');
const HELP_STORE = path.join(REPO, 'docs/help/review/help-review-state.v1.json');
const NOW_MS = Date.parse('2026-12-26T12:00:00.000Z');
const HOUR_MS = 3_600_000;
const GIB = 1024 ** 3;

const findings = [];
let current = null;

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function printDetail(detail) {
  if (detail === undefined) return '';
  try {
    const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
    return ` :: ${text.length > 500 ? `${text.slice(0, 500)}…` : text}`;
  } catch {
    return '';
  }
}

function check(label, condition, detail) {
  const ok = Boolean(condition);
  current.checks.push({ label, ok, detail: detail === undefined ? null : detail });
  if (!ok) current.failed = true;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} — ${label}${printDetail(detail)}`);
  return ok;
}

function observe(key, value) {
  current.observations[key] = value;
}

function residual(text) {
  current.residuals.push(text);
}

async function runFinding(id, title, fn) {
  current = { id, title, status: 'PENDING', checks: [], observations: {}, residuals: [] };
  findings.push(current);
  console.log(`\n=== ${id} — ${title} ===`);
  try {
    await fn();
  } catch (error) {
    current.failed = true;
    current.error = String(error?.stack ?? error);
    check('section completed without throwing', false, String(error?.message ?? error));
  }
  const passed = current.checks.filter((entry) => entry.ok).length;
  const total = current.checks.length;
  current.status = current.failed || total === 0 ? 'PARTIAL' : 'FIXED';
  console.log(`  ${id} STATUS: ${current.status} (${passed}/${total} checks)`
    + `${current.residuals.length ? ` · ${current.residuals.length} documented residual(s)` : ''}`);
}

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `shall-w864-verify-${label}-`));
}

function writeBytes(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.alloc(bytes, 1));
}

function delayMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function addProject(runtime, id) {
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, runtime.bootstrap.workspaceId, `W864 verify ${id}`, 'greenfield', 'active');
  return id;
}

function gatePolicy(categories) {
  return {
    schema: 'shall.storagePolicy.v1', version: 1, defaultDevice: 'device-a',
    devices: {
      'device-a': {
        budgetBytes: 100 * GIB, minFreeBytes: 20 * GIB,
        pressure: { warnFreeBytes: 45 * GIB, criticalFreeBytes: 30 * GIB, emergencyFreeBytes: 15 * GIB },
        categories,
      },
    },
  };
}

function scanLimits(overrides = {}) {
  return {
    maxEntriesPerCategory: 100, maxEntriesTotal: 200, maxDepth: 4,
    maxDurationMs: 60_000, ...overrides,
  };
}

function requestJson(response) {
  return response.text().then((text) => {
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* keep text */ }
    return { status: response.status, headers: response.headers, text, body: parsed };
  });
}

// ---------------------------------------------------------------------------
// Independent reference for the W857 pre-fix records->forecastBudget path.
// Used to prove a cached/re-based forecast is the pure module's exact report
// (not an approximation / not a partial window).
// ---------------------------------------------------------------------------
function directLegacyForecast({ authority, projectId, budget, item, query, alerts }) {
  const scopeKey = {
    project: 'projectId', workspace: 'workspaceId', account: 'accountId', team: 'teamId',
    provider: 'providerId', task: 'taskId', overnight_session: 'overnightSessionId',
  }[budget.scope];
  const records = [];
  for (const row of authority.usage) {
    if (!row.scope || row.scope.projectId !== projectId) continue;
    if (row.scope[scopeKey] !== budget.scopeId) continue;
    if (row.kind === 'included') continue;
    const base = {
      id: row.id, timestamp: new Date(row.at).toISOString(), category: row.category ?? undefined,
      ...(row.scope.taskId ? { taskId: row.scope.taskId } : {}),
    };
    if (row.kind === 'measured') {
      if (item.unit === 'costCents') {
        records.push({ ...base, provenance: 'measured', costCents: row.amountMinor, currency: budget.currency.toUpperCase() });
      } else {
        records.push({ ...base, provenance: 'measured', tokens: row.tokens });
      }
    } else if (row.kind === 'estimated') {
      records.push({ ...base, provenance: 'estimated' });
    } else {
      records.push({ ...base, provenance: 'unavailable' });
    }
  }
  const policy = {
    method: query.method,
    ...(query.method === 'recent_window' ? { rateWindowMs: query.rateWindowMs } : {}),
    minimumSamples: query.minimumSamples,
    confidenceSampleTarget: query.confidenceSampleTarget,
    alerts,
  };
  return forecastBudget({
    now: new Date(NOW_MS).toISOString(),
    budget: {
      id: item.budgetId, label: item.budgetLabel ?? undefined,
      scope: { type: 'project', id: projectId }, limit: item.limit, unit: item.unit,
      ...(item.unit === 'costCents' ? { currency: item.currency } : {}),
      periodStart: item.period.start, periodEnd: item.period.end,
    },
    records,
    policy,
  });
}

function legacyAuthority(budgets, usage) {
  return {
    kind: 'legacy-budget-ledger', stateSchema: 'shall.budgetLedger.v1', currency: 'USD', timezone: 'UTC',
    totalBudgetRows: budgets.length, budgets, usage, unknownResolutions: {},
  };
}

// ===========================================================================
// F1 — budget forecast: bounded work, exact totals, honest truncation
// ===========================================================================
await runFinding('F1', 'budget forecast 20k usage rows x 100 budgets: bounded, exact, honest truncation', async () => {
  const n = 20_000;
  const budgets = [];
  for (let i = 0; i < 100; i += 1) {
    budgets.push({
      id: `w864_b${String(i).padStart(3, '0')}`, scope: 'workspace', scopeId: 'w1',
      currency: 'USD', resetTimezone: 'UTC', label: `W864 budget ${i}`,
      dailyMinor: 1_000_000 + i * 1000, monthlyMinor: 5_000_000 + i * 10_000,
    });
  }
  const usage = [];
  for (let i = 0; i < n; i += 1) {
    usage.push({
      id: `w864_u${i}`, at: NOW_MS - HOUR_MS, kind: 'measured', amountMinor: 1, tokens: 1,
      category: 'prompt', scope: { projectId: 'p_w864_f1', workspaceId: 'w1' },
    });
  }
  const authority = legacyAuthority(budgets, usage);
  const parsed = parseBudgetForecastQuery(new URLSearchParams('projectId=p_w864_f1'));
  check('budget query parses', parsed.ok === true, parsed.ok ? undefined : parsed);
  const query = parsed.query;

  const elapsedRuns = [];
  let view = null;
  for (let run = 0; run < 3; run += 1) {
    const started = performance.now();
    view = buildBudgetForecastView({
      project: { id: 'p_w864_f1', workspaceId: 'w1' }, authority,
      ownerUserId: 'owner_w864', nowMs: NOW_MS, query,
    });
    elapsedRuns.push(Math.round(performance.now() - started));
  }
  const sorted = [...elapsedRuns].sort((a, b) => a - b);
  const medianMs = sorted[Math.floor(sorted.length / 2)];
  observe('baseElapsedMsRuns', elapsedRuns);
  observe('baseMedianMs', medianMs);
  observe('w857BeforeElapsedMsDocumented', '21846 / 22210 (W857 report)');

  check('100 applicable budgets -> 200 forecasts', view.forecasts.length === 200 && view.source.applicableBudgets === 100,
    { forecasts: view.forecasts.length, applicableBudgets: view.source.applicableBudgets });
  check('source.truncated === false for base case', view.source.truncated === false
    && Array.isArray(view.source.truncatedReasons) && view.source.truncatedReasons.length === 0,
  { truncated: view.source.truncated, truncatedReasons: view.source.truncatedReasons });
  check('usage evaluations bounded (2 x 20k rows, not budgets x rows)',
    view.source.forecastUsageEvaluations === 2 * n
      && view.source.maxForecastUsageEvaluations === 200_000
      && view.source.forecastUsageEvaluations <= view.source.maxForecastUsageEvaluations,
    { forecastUsageEvaluations: view.source.forecastUsageEvaluations, max: view.source.maxForecastUsageEvaluations });
  check('median elapsed < 2000 ms and every run < 3000 ms',
    medianMs < 2000 && Math.max(...elapsedRuns) < 3000, { elapsedRuns, medianMs });
  check('every forecast has exact totals for the full 20k-row window',
    view.forecasts.every((item) => item.forecast.totalSpent === n
      && item.forecast.includedRecords === n && item.forecast.counts.inputRecords === n),
    { sample: view.forecasts[0].forecast.totalSpent, forecasts: view.forecasts.length });
  const byId = new Map(budgets.map((budget) => [budget.id, budget]));
  const limitsApplied = view.forecasts.every((item) => {
    const budget = byId.get(item.budgetId);
    return budget !== undefined && item.limit === (item.metric === 'dailyMinor' ? budget.dailyMinor : budget.monthlyMinor);
  });
  check('distinct per-budget limits are applied to their own forecasts', limitsApplied,
    { first: view.forecasts[0].limit, last: view.forecasts[view.forecasts.length - 1].limit });

  const sampleIndexes = [0, 1, 99, 100, 198, 199];
  const mismatches = [];
  for (const index of sampleIndexes) {
    const item = view.forecasts[index];
    const budget = byId.get(item.budgetId);
    const direct = directLegacyForecast({
      authority, projectId: 'p_w864_f1', budget, item, query, alerts: view.alerts.policy.thresholds,
    });
    if (!isDeepStrictEqual(item.forecast, direct)) mismatches.push(index);
  }
  check('sampled forecasts deep-equal the direct pure forecastBudget report (no partial/fake forecast)',
    mismatches.length === 0, { sampled: sampleIndexes, mismatchedIndexes: mismatches });

  // Pathological distinct-basis input (30 distinct daily reset timezones x cost+tokens).
  const zones = [];
  const seenStarts = new Set();
  for (const zone of Intl.supportedValuesOf('timeZone')) {
    let window;
    try { window = resolveBudgetWindow({ nowMs: NOW_MS, resetTimezone: zone, window: 'daily' }); }
    catch { continue; }
    if (seenStarts.has(window.start)) continue;
    seenStarts.add(window.start);
    zones.push(zone);
    if (zones.length >= 30) break;
  }
  check('30 distinct daily period timezones available for the pathological basis', zones.length === 30,
    { zones: zones.length });

  const capBudgets = zones.map((zone, i) => ({
    id: `w864_z${String(i).padStart(2, '0')}`, scope: 'workspace', scopeId: 'w1',
    currency: 'USD', resetTimezone: zone, dailyMinor: 1_000_000, dailyTokens: 1_000_000,
  }));
  const capRows = 5000;
  const capUsage = [];
  for (let i = 0; i < capRows; i += 1) {
    capUsage.push({
      id: `w864_cap_u${i}`, at: NOW_MS - HOUR_MS, kind: 'measured', amountMinor: 1, tokens: 1,
      category: 'prompt', scope: { projectId: 'p_w864_f1_cap', workspaceId: 'w1' },
    });
  }
  const capAuthority = legacyAuthority(capBudgets, capUsage);
  const capQuery = parseBudgetForecastQuery(new URLSearchParams('projectId=p_w864_f1_cap&window=daily')).query;
  const capStarted = performance.now();
  const capView = buildBudgetForecastView({
    project: { id: 'p_w864_f1_cap', workspaceId: 'w1' }, authority: capAuthority,
    ownerUserId: 'owner_w864', nowMs: NOW_MS, query: capQuery,
  });
  const capElapsedMs = Math.round(performance.now() - capStarted);
  observe('capElapsedMs', capElapsedMs);
  observe('capForecastsReturned', capView.forecasts.length);
  observe('capForecastUsageEvaluations', capView.source.forecastUsageEvaluations);

  check('pathological distinct basis: truncated=true with usage_evaluation_limit reason',
    capView.source.truncated === true
      && capView.source.truncatedReasons.includes('usage_evaluation_limit')
      && capView.availability.reasons.includes('usage_evaluation_limit_reached')
      && capView.notes.some((line) => line.includes('usage-evaluation bound')),
    { truncatedReasons: capView.source.truncatedReasons, availabilityReasons: capView.availability.reasons });
  check('pathological cap exactly 200000 evaluations, some forecasts kept, not all 60',
    capView.source.forecastUsageEvaluations === 200_000
      && capView.forecasts.length > 0 && capView.forecasts.length < capBudgets.length * 2,
    { evaluations: capView.source.forecastUsageEvaluations, forecasts: capView.forecasts.length });
  check('pathological cap elapsed < 5000 ms', capElapsedMs < 5000, { capElapsedMs });
  const capComplete = capView.forecasts.every((item) => {
    const inWindow = NOW_MS - HOUR_MS >= Date.parse(item.period.start)
      && NOW_MS - HOUR_MS < Date.parse(item.period.end) && NOW_MS - HOUR_MS <= NOW_MS;
    return item.forecast.counts.inputRecords === capRows
      && item.forecast.counts.uniqueRecords === capRows
      && item.forecast.includedRecords === (inWindow ? capRows : 0)
      && item.forecast.totalSpent === (inWindow ? capRows : 0);
  });
  check('every returned capped forecast covers its complete window (no partial spend total)', capComplete,
    { returned: capView.forecasts.length });
  const capByBudget = new Map(capBudgets.map((budget) => [budget.id, budget]));
  const capSamples = [0, capView.forecasts.length - 1];
  const capMismatch = [];
  for (const index of capSamples) {
    const item = capView.forecasts[index];
    const direct = directLegacyForecast({
      authority: capAuthority, projectId: 'p_w864_f1_cap', budget: capByBudget.get(item.budgetId),
      item, query: capQuery, alerts: capView.alerts.policy.thresholds,
    });
    if (!isDeepStrictEqual(item.forecast, direct)) capMismatch.push(index);
  }
  check('capped forecasts equal direct pure forecastBudget (complete window, not partial)',
    capMismatch.length === 0, { sampled: capSamples, mismatch: capMismatch });
});

// ===========================================================================
// F2 — unsafe-integer write / legacy poisoned row / lateral reader residual
// ===========================================================================
await runFinding('F2', 'unsafe 2^53 token write is rejected without commit; legacy 2^53 row counted; lateral readers probed', async () => {
  const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, v7Now: () => NOW_MS });
  try {
    const projectId = addProject(runtime, 'p_w864_f2');
    const rowCount = () => runtime.db.prepare('SELECT count(*) AS n FROM resource_usage').get().n;
    const totalChanges = () => runtime.db.prepare('SELECT total_changes() AS n').get().n;
    const postUsage = async (body) => requestJson(await runtime.app.request(
      'http://localhost/api/v1/outcome-economics/usage', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      },
    ));
    const getToken = async () => requestJson(await runtime.app.request(
      `http://localhost/api/v1/outcome-economics/token-accounting?projectId=${projectId}`,
    ));

    const rowsBefore = rowCount();
    const changesBefore = totalChanges();
    const unsafe = 2 ** 53;
    const rejected = await postUsage({
      projectId, costClass: 'actual_billed', amountUsd: 0, tokensInput: unsafe,
      evidence: 'W864 unsafe write verification',
    });
    const rowsAfter = rowCount();
    const changesAfter = totalChanges();
    observe('unsafePost', { status: rejected.status, body: rejected.text.slice(0, 240) });
    check('POST tokensInput=2^53 -> 400', rejected.status === 400, { status: rejected.status });
    check('rejected POST leaves row count unchanged', rowsAfter === rowsBefore, { rowsBefore, rowsAfter });
    check('rejected POST leaves total_changes() unchanged', changesAfter === changesBefore,
      { changesBefore, changesAfter });
    check('400 response does not echo the unsafe integer', !rejected.text.includes('9007199254740992'));

    const accepted = await postUsage({
      projectId, costClass: 'actual_billed', amountUsd: 0,
      tokensInput: Number.MAX_SAFE_INTEGER, tokensOutput: 0,
      evidence: 'W864 max safe verification', recordedAt: '2026-12-20T00:00:00.000Z',
    });
    observe('maxSafePostStatus', accepted.status);
    check('POST tokensInput=MAX_SAFE -> 201 accepted', accepted.status === 201,
      { status: accepted.status, body: accepted.text.slice(0, 200) });
    let token = await getToken();
    check('token-accounting GET 200 with exact MAX_SAFE aggregate and no invalid rows',
      token.status === 200 && token.body?.view?.totals?.combined?.inputTokens === Number.MAX_SAFE_INTEGER
        && token.body?.view?.source?.invalidRows === 0,
      { status: token.status, totals: token.body?.view?.totals, source: token.body?.view?.source });

    // Pre-fix legacy poisoned row inserted via direct SQL (bypasses the validator).
    runtime.db.prepare(`INSERT INTO resource_usage
      (id, project_id, prompt_id, agent, provider, model, role, task_type, cost_class, amount_usd,
       allocation_method, tokens_input, tokens_output, duration_ms, retry_count, evidence, recorded_at, created_by, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'ru_w864_legacy_unsafe', projectId, null, null, null, null, null, null, 'actual_billed', 0,
      null, unsafe, 0, null, 0, 'W864 legacy synthetic poisoned row', '2026-12-21T00:00:00.000Z',
      'owner', '2026-12-21T00:00:00.000Z',
    );
    token = await getToken();
    const view = token.body?.view;
    observe('tokenAfterLegacy', {
      status: token.status, source: view?.source, totals: view?.totals, notes: view?.notes,
    });
    check('legacy 2^53 row: token-accounting GET 200', token.status === 200, { status: token.status });
    check('legacy 2^53 row counted in source.invalidRows and excluded from usable rows',
      view?.source?.totalRows === 2 && view?.source?.usableRows === 1 && view?.source?.invalidRows === 1
        && view?.totals?.records === 1,
      { source: view?.source, totalsRecords: view?.totals?.records });
    check('legacy 2^53 row excluded from exact totals; valid MAX_SAFE row remains exact',
      view?.totals?.combined?.inputTokens === Number.MAX_SAFE_INTEGER,
      { combined: view?.totals?.combined });
    check('token GET body never echoes the legacy unsafe integer', !token.text.includes('9007199254740992'));
    const tokenAgain = await getToken();
    check('repeat token-accounting GET still 200 invalidRows=1 (no permanent 500)',
      tokenAgain.status === 200 && tokenAgain.body?.view?.source?.invalidRows === 1,
      { status: tokenAgain.status, invalidRows: tokenAgain.body?.view?.source?.invalidRows });

    // Lateral legacy SELECT * readers on the current head (not part of the W860
    // fix scope; may be fixed later by w863). Recorded as residual, not a pass.
    const lateral = {};
    for (const [name, url] of [
      ['usage', `/api/v1/outcome-economics/usage?projectId=${projectId}`],
      ['analytics', `/api/v1/outcome-economics/analytics?projectId=${projectId}`],
      ['joins', `/api/v1/outcome-economics/joins?projectId=${projectId}`],
    ]) {
      const result = await requestJson(await runtime.app.request(`http://localhost${url}`));
      lateral[name] = { status: result.status, body: result.text.slice(0, 240) };
    }
    observe('lateralReadersAfterLegacyRow', lateral);
    const failingLateral = Object.entries(lateral).filter(([, value]) => value.status !== 200);
    const echoLateral = Object.entries(lateral)
      .filter(([, value]) => value.body.includes('9007199254740992')).map(([name]) => name);
    if (failingLateral.length > 0) {
      residual(`Legacy 2^53 row still breaks the lateral outcome-economics SELECT * readers on current head: ${failingLateral.map(([name, value]) => `${name}=${value.status}`).join(', ')}. productError maps the node:sqlite conversion failure to 400 (not 500) and the fixed error message echoes the unsafe integer on: ${echoLateral.join(', ') || 'none'}. These readers were out of the W860 fix scope; w863 fixes outcome readers separately.`);
    } else {
      observe('lateralReadersResidual', 'none — all three lateral readers returned 200 on current head');
    }
  } finally {
    runtime.db.close();
  }
});

// ===========================================================================
// F3 — scanner time budget independent of numeric now; rollback fail-closed
// ===========================================================================
await runFinding('F3', 'scanner maxDurationMs enforced with numeric now and no clock; backwards clock stops fail-closed', async () => {
  const base = tempDir('f3');
  try {
    const root = path.join(base, 'root');
    for (let i = 0; i < 20_000; i += 1) writeBytes(path.join(root, `f${i}.bin`), 1);
    const policy = gatePolicy({ caches: { capBytes: 5 * GIB, reservedBytes: 0, roots: [root] } });
    const limits = scanLimits({
      maxEntriesPerCategory: 50_000, maxEntriesTotal: 50_000, maxDepth: 4, maxDurationMs: 1,
    });

    const numericNow = scanStorageInventory({ policy, deviceId: 'device-a', now: 1, limits });
    const numeric = numericNow.categories.caches;
    observe('numericNow20kTree', {
      measured: numeric.measured, entries: numeric.entries, reasons: numeric.reasons,
      durationMs: numericNow.scanner.durationMs,
    });
    check('numeric now / no clock: measured=false', numeric.measured === false, numeric);
    check('numeric now / no clock: reasons include limit:max-duration',
      numeric.reasons.includes('limit:max-duration'), numeric.reasons);
    check('numeric now / no clock: entries < 20000 (budget actually stopped the walk)', numeric.entries < 20_000,
      { entries: numeric.entries });

    // Deterministic 1ms stop before entry 0: a synthetic 4ms readdir delay.
    const smallRoot = path.join(base, 'small-root');
    writeBytes(path.join(smallRoot, 'one.bin'), 10);
    writeBytes(path.join(smallRoot, 'sub', 'two.bin'), 20);
    const smallPolicy = gatePolicy({ caches: { capBytes: 5 * GIB, reservedBytes: 0, roots: [smallRoot] } });
    const slowFs = {
      lstatSync: (...args) => fs.lstatSync(...args),
      readdirSync: (...args) => { delayMs(4); return fs.readdirSync(...args); },
    };
    const slowNumeric = scanStorageInventory({ policy: smallPolicy, deviceId: 'device-a', now: 1, fs: slowFs, limits });
    const slow = slowNumeric.categories.caches;
    observe('numericNowSlowFs', {
      measured: slow.measured, entries: slow.entries, reasons: slow.reasons,
      durationMs: slowNumeric.scanner.durationMs,
    });
    check('numeric now + 4ms slow fs: measured=false, entries=0, limit:max-duration',
      slow.measured === false && slow.entries === 0 && slow.reasons.includes('limit:max-duration'),
      { measured: slow.measured, entries: slow.entries, reasons: slow.reasons });

    let calls = 0;
    const rollback = scanStorageInventory({
      policy, deviceId: 'device-a', now: 1,
      clock: () => (calls++ === 0 ? 1_000_000 : 0), limits,
    });
    const back = rollback.categories.caches;
    observe('backwardsClock20kTree', {
      measured: back.measured, entries: back.entries, reasons: back.reasons,
      durationMs: rollback.scanner.durationMs,
    });
    check('backwards clock: measured=false and clock-non-monotonic + limit:max-duration reasons',
      back.measured === false && back.reasons.includes('clock-non-monotonic')
        && back.reasons.includes('limit:max-duration'),
      { measured: back.measured, reasons: back.reasons });
    check('backwards clock: entries=0 and durationMs is non-negative (never reset below zero)',
      back.entries === 0 && rollback.scanner.durationMs >= 0,
      { entries: back.entries, durationMs: rollback.scanner.durationMs });

    // Mid-scan rollback: elapsed stays accumulated (25ms) and the scan stops fail-closed.
    const midRoot = path.join(base, 'mid-root');
    writeBytes(path.join(midRoot, 'a.bin'), 10);
    writeBytes(path.join(midRoot, 'sub', 'b.bin'), 20);
    const midPolicy = gatePolicy({ caches: { capBytes: 5 * GIB, reservedBytes: 0, roots: [midRoot] } });
    const clockState = { now: 0 };
    let readdirCalls = 0;
    const rollingFs = {
      lstatSync: (...args) => fs.lstatSync(...args),
      readdirSync: (...args) => {
        readdirCalls += 1;
        clockState.now += 25;
        const entries = fs.readdirSync(...args);
        if (readdirCalls === 2) clockState.now -= 100;
        return entries;
      },
    };
    const mid = scanStorageInventory({
      policy: midPolicy, deviceId: 'device-a', now: 1, clock: () => clockState.now, fs: rollingFs,
      limits: scanLimits({ maxEntriesPerCategory: 100, maxEntriesTotal: 100, maxDepth: 4, maxDurationMs: 50 }),
    });
    const midRec = mid.categories.caches;
    observe('midScanRollback', {
      measured: midRec.measured, entries: midRec.entries, bytes: midRec.bytes,
      reasons: midRec.reasons, durationMs: mid.scanner.durationMs,
    });
    check('mid-scan rollback: measured=false with clock-non-monotonic; elapsed preserved (25ms), entries 2 before stop',
      midRec.measured === false && midRec.reasons.includes('clock-non-monotonic')
        && mid.scanner.durationMs === 25 && midRec.entries === 2,
      { measured: midRec.measured, reasons: midRec.reasons, durationMs: mid.scanner.durationMs, entries: midRec.entries });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// ===========================================================================
// F4 — Help promotion validator rejects event-log-inconsistent evidence
// ===========================================================================
await runFinding('F4', 'Help promotion validator rejects tampered note/sourceVersion, seq order and non-ISO timestamps', async () => {
  const sourceInfo = loadHelpSource(HELP_SOURCE);
  const template = JSON.parse(fs.readFileSync(HELP_STORE, 'utf8'));
  const critical = sourceInfo.source.articles.find((article) => article.criticalSafety === true) ?? sourceInfo.source.articles[0];
  const articleId = critical.id;
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const record = (store, fields) => recordDecision(store, {
    source: sourceInfo.source, articleId, reviewer: 'W864 Synthetic Reviewer', humanAttestation: true,
    ...fields,
  });

  const s1 = record(template, {
    decision: 'approve', note: 'original note (w864 temp fixture)', at: '2026-12-26T10:00:00.000Z',
  });
  const s2 = record(s1, {
    decision: 'reject', note: 'second note (w864 temp fixture)', at: '2026-12-26T10:01:00.000Z',
  });

  let baselineAccepted = true;
  let baselineError = null;
  try { validatePromotionStore(s2, sourceInfo); } catch (error) { baselineAccepted = false; baselineError = error?.code; }
  check('positive control: valid 2-event decided store passes promotion validation', baselineAccepted,
    baselineError ?? undefined);

  function rejection(name, mutate, expectedCodes) {
    const bad = clone(s1);
    mutate(bad);
    let rejected = false;
    let code = null;
    let message = null;
    try { validatePromotionStore(bad, sourceInfo); } catch (error) { rejected = true; code = error?.code ?? null; message = error?.message?.slice(0, 160) ?? null; }
    const codeOk = expectedCodes ? expectedCodes.includes(code) : true;
    check(`${name}: rejected${expectedCodes ? ` (${expectedCodes.join('|')})` : ''}`,
      rejected && codeOk, { rejected, code, message });
    return { rejected, code };
  }

  rejection('decision.note tampered vs latest event', (s) => {
    s.articles[articleId].decision.note = 'TAMPERED NOTE (event still has the original note)';
  }, ['STORE_EVIDENCE_INCONSISTENT']);
  rejection('decision.sourceVersion tampered vs latest event', (s) => {
    s.articles[articleId].decision.sourceVersion = '0.0.0-tampered';
  }, ['STORE_EVIDENCE_INCONSISTENT']);
  rejection('two decision events with swapped seq (array-last matches current decision)', (s) => {
    const two = clone(s2);
    two.events[0].seq = 2; two.events[1].seq = 1;
    s.events = two.events; s.articles = two.articles;
  }, ['STORE_EVIDENCE_INCONSISTENT']);
  rejection('event array order reversed (seq truthfully descends by array position)', (s) => {
    const two = clone(s2);
    two.events.reverse();
    s.events = two.events; s.articles = two.articles;
  }, ['STORE_EVENT_INVALID', 'STORE_EVIDENCE_INCONSISTENT']);
  rejection('non-ISO human timestamp on decision + event (original repro)', (s) => {
    s.articles[articleId].decision.decidedAt = 'Dec 26, 2026 10:00:00 GMT';
    s.events[0].at = 'Dec 26, 2026 10:00:00 GMT';
  }, ['STORE_DECISION_INVALID', 'STORE_EVENT_INVALID', 'STORE_EVIDENCE_INCONSISTENT']);
  rejection('non-ISO timestamp on decision only', (s) => {
    s.articles[articleId].decision.decidedAt = '2026-1-1T10:00:00.000Z';
  }, ['STORE_DECISION_INVALID']);
  rejection('non-ISO timestamp on event only', (s) => {
    s.events[0].at = '2026-1-1T10:00:00.000Z';
  }, ['STORE_EVENT_INVALID']);
});

// ===========================================================================
// F5 — malformed Help store articles:[] : GET/POST 503, no write
// ===========================================================================
await runFinding('F5', 'malformed Help store articles:[] -> loadReviewStore rejects; GET/POST 503 store-invalid; no write', async () => {
  const base = tempDir('f5');
  let runtime = null;
  try {
    const sourcePath = path.join(base, 'shall-help.v1.json');
    const storePath = path.join(base, 'help-review-state.v1.json');
    fs.copyFileSync(HELP_SOURCE, sourcePath);
    const template = JSON.parse(fs.readFileSync(HELP_STORE, 'utf8'));
    const malformed = JSON.parse(JSON.stringify(template));
    malformed.articles = [];
    const malformedBytes = Buffer.from(`${JSON.stringify(malformed, null, 2)}\n`);
    fs.writeFileSync(storePath, malformedBytes);
    const beforeHash = sha256(malformedBytes);
    const articleId = JSON.parse(fs.readFileSync(HELP_SOURCE, 'utf8')).articles[0].id;

    let loadCode = null;
    let loadRejected = false;
    try { loadReviewStore(storePath); } catch (error) { loadRejected = true; loadCode = error?.code ?? null; }
    check('loadReviewStore rejects articles:[] with STORE_INVALID', loadRejected && loadCode === 'STORE_INVALID',
      { rejected: loadRejected, code: loadCode });
    check('loadReviewStore leaves the malformed file byte-identical',
      sha256(fs.readFileSync(storePath)) === beforeHash);

    runtime = createApp({
      dbPath: ':memory:', autoStartScheduler: false, v7Now: () => NOW_MS,
      helpSourcePath: sourcePath, helpReviewStorePath: storePath,
    });
    try {
      const get = await requestJson(await runtime.app.request(`http://localhost${HELP_REVIEW_BASE_PATH}`));
      const post = await requestJson(await runtime.app.request(
        `http://localhost${HELP_REVIEW_DECISIONS_PATH}`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            articleId, decision: 'approve', reviewer: 'W864 Synthetic Reviewer',
            humanAttestation: true, note: 'W864 malformed-store verification (temp only)',
          }),
        },
      ));
      observe('get', { status: get.status, code: get.body?.code, reason: get.body?.reason });
      observe('post', { status: post.status, code: post.body?.code, reason: post.body?.reason, mutation: post.body?.mutation });
      for (const [label, result] of [['GET', get], ['POST decisions', post]]) {
        check(`${label} answers 503 help-review/storage-unavailable reason store-invalid`,
          result.status === 503 && result.body?.ok === false
            && result.body?.code === 'help-review/storage-unavailable'
            && result.body?.reason === 'store-invalid',
          { status: result.status, body: result.text.slice(0, 240) });
        check(`${label} has no mutation and cache-control:no-store`,
          result.body?.mutation === undefined && result.headers.get('cache-control') === 'no-store',
          { mutation: result.body?.mutation, cacheControl: result.headers.get('cache-control') });
      }
      check('store bytes unchanged after GET+POST', sha256(fs.readFileSync(storePath)) === beforeHash);
      check('no temp/backup file created beside store',
        JSON.stringify(fs.readdirSync(base).sort()) === JSON.stringify(['help-review-state.v1.json', 'shall-help.v1.json']),
        fs.readdirSync(base).sort());
    } finally {
      runtime.db.close();
      runtime = null;
    }
  } finally {
    if (runtime) runtime.db.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// ===========================================================================
// F6 — directory identity TOCTOU: original symlink race + same-type replacement
//      (ABA remains a documented residual, not a pass)
// ===========================================================================
await runFinding('F6', 'scanner directory swap detected fail-closed (ECHANGED), replacement entries never counted', async () => {
  function raceTree(base, label) {
    const root = path.join(base, `${label}-root`);
    const sub = path.join(root, 'sub');
    const outside = path.join(base, `${label}-outside`);
    fs.mkdirSync(sub, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    writeBytes(path.join(root, 'inside.bin'), 4);
    writeBytes(path.join(sub, 'inside-sub.bin'), 4);
    writeBytes(path.join(outside, 'outside-secret.bin'), 1024);
    return { root, sub, outside };
  }

  const base = tempDir('f6');
  try {
    // (1) Original W857 race with an lstat/readdir-only injected fs.
    {
      const { root, sub, outside } = raceTree(base, 'plain');
      const policy = gatePolicy({ caches: { capBytes: 5 * GIB, reservedBytes: 0, roots: [root] } });
      const limits = scanLimits();
      const control = scanStorageInventory({ policy, deviceId: 'device-a', now: NOW_MS, limits });
      check('plain-fs control scan measured 8 bytes', control.categories.caches.measured === true
        && control.categories.caches.bytes === 8,
      { measured: control.categories.caches.measured, bytes: control.categories.caches.bytes });

      let swapped = false;
      const lstatCalls = [];
      const readdirCalls = [];
      const racingFs = {
        lstatSync(target, ...rest) {
          lstatCalls.push(String(target));
          const stat = fs.lstatSync(target, ...rest);
          if (!swapped && target === sub) {
            swapped = true;
            fs.rmSync(sub, { recursive: true, force: true });
            fs.symlinkSync(outside, sub);
          }
          return stat;
        },
        readdirSync(target, ...rest) {
          readdirCalls.push(String(target));
          return fs.readdirSync(target, ...rest);
        },
      };
      const raced = scanStorageInventory({ policy, deviceId: 'device-a', now: NOW_MS, fs: racingFs, limits });
      const rec = raced.categories.caches;
      observe('plainFsRacedScan', {
        swapped, measured: rec.measured, bytes: rec.bytes, files: rec.files, directories: rec.directories,
        entries: rec.entries, symlinksSkipped: rec.symlinksSkipped, reasons: rec.reasons,
        errorCodes: rec.errorCodes, errors: rec.errors,
      });
      check('plain fs: race really happened (sub -> outside symlink)', swapped === true);
      check('plain fs: measured=false, ECHANGED, reason error:directory-changed',
        rec.measured === false && rec.errorCodes.includes('ECHANGED')
          && rec.reasons.includes('error:directory-changed'),
        { measured: rec.measured, reasons: rec.reasons, errorCodes: rec.errorCodes });
      check('plain fs: replacement entries never counted (bytes=4, files=1)',
        rec.bytes === 4 && rec.files === 1,
        { bytes: rec.bytes, files: rec.files });
      check('plain fs: swapped dir never read and no lstat under outside',
        !readdirCalls.includes(sub)
          && !lstatCalls.some((target) => target === outside || target.startsWith(`${outside}${path.sep}`)),
        { readdirSub: readdirCalls.includes(sub) });
      check('plain fs: response never contains the outside path', !JSON.stringify(raced).includes(outside));
    }

    // (2) Anchored (real fs methods + open/fstat/close) symlink race.
    {
      const { root, sub, outside } = raceTree(base, 'anchored');
      const policy = gatePolicy({ caches: { capBytes: 5 * GIB, reservedBytes: 0, roots: [root] } });
      const limits = scanLimits();
      const counters = { opens: 0, closes: 0 };
      let swapped = false;
      const anchoredFs = {
        ...fs,
        openSync(target, ...rest) { const fd = fs.openSync(target, ...rest); counters.opens += 1; return fd; },
        closeSync(target, ...rest) { counters.closes += 1; return fs.closeSync(target, ...rest); },
        lstatSync(target, ...rest) {
          const stat = fs.lstatSync(target, ...rest);
          if (!swapped && target === sub) {
            swapped = true;
            fs.rmSync(sub, { recursive: true, force: true });
            fs.symlinkSync(outside, sub);
          }
          return stat;
        },
      };
      const raced = scanStorageInventory({ policy, deviceId: 'device-a', now: NOW_MS, fs: anchoredFs, limits });
      const rec = raced.categories.caches;
      observe('anchoredFsRacedScan', {
        swapped, measured: rec.measured, bytes: rec.bytes, files: rec.files, entries: rec.entries,
        reasons: rec.reasons, errorCodes: rec.errorCodes, opens: counters.opens, closes: counters.closes,
      });
      check('anchored fs: measured=false, ECHANGED, bytes=4 (outside 1024 not counted)',
        rec.measured === false && rec.errorCodes.includes('ECHANGED') && rec.bytes === 4,
        { measured: rec.measured, bytes: rec.bytes, reasons: rec.reasons });
      check('anchored fs: all opened anchor fds closed (no fd leak)', counters.opens >= 1 && counters.closes === counters.opens,
        { opens: counters.opens, closes: counters.closes });
    }

    // (3) Same-type directory replacement with a pre-created rename swap.
    {
      const { root, sub } = raceTree(base, 'replacement');
      const replacement = path.join(base, 'replacement-new');
      const displaced = path.join(base, 'replacement-displaced');
      fs.mkdirSync(replacement, { recursive: true });
      writeBytes(path.join(replacement, 'after-replacement.bin'), 777);
      const oldIno = fs.statSync(sub).ino;
      const newIno = fs.statSync(replacement).ino;
      check('pre-created replacement has a distinct inode', oldIno !== newIno, { oldIno, newIno });
      let replaced = false;
      const replacingFs = {
        ...fs,
        lstatSync(target, ...rest) {
          const stat = fs.lstatSync(target, ...rest);
          if (!replaced && target === sub) {
            replaced = true;
            fs.renameSync(sub, displaced);
            fs.renameSync(replacement, sub);
          }
          return stat;
        },
      };
      const policy = gatePolicy({ caches: { capBytes: 5 * GIB, reservedBytes: 0, roots: [root] } });
      const raced = scanStorageInventory({
        policy, deviceId: 'device-a', now: NOW_MS, fs: replacingFs, limits: scanLimits(),
      });
      const rec = raced.categories.caches;
      observe('sameTypeReplacementScan', {
        replaced, measured: rec.measured, bytes: rec.bytes, reasons: rec.reasons, errorCodes: rec.errorCodes,
      });
      check('same-type replacement: measured=false, ECHANGED, replacement 777 bytes never counted',
        replaced === true && rec.measured === false && rec.errorCodes.includes('ECHANGED') && rec.bytes === 4,
        { replaced, measured: rec.measured, bytes: rec.bytes, reasons: rec.reasons });
    }

    residual('F6 ABA window: Node has no openat/fstatat/fd-relative readdir; the anchor fd carries dev+ino identity but readdir/lstat remain path-based and are bracketed by identity checks. An attacker able to complete a swap-and-restore (ABA) inside a syscall window can still evade detection. Not fully closed; do not scan roots an untrusted writer is actively racing, or move to a native fd-relative implementation.');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// ===========================================================================
// F7 — storage admission MAX_SAFE preview: unsafe projections null + reason
// ===========================================================================
await runFinding('F7', 'MAX_SAFE preview arithmetic: unsafe projections null + reason; boundary allowed; MAX_SAFE+1 rejected', async () => {
  const policy = gatePolicy({ caches: { capBytes: 500, reservedBytes: 0, roots: [] } });
  const snapshot = { totalBytes: 1_000_000_000_000, freeBytes: 500_000_000_000 };
  const report = buildStorageAdmissionReport({
    policy, deviceId: 'device-a', snapshot,
    inventory: { categories: { caches: { bytes: 300, measured: true } } },
    inventorySource: 'supplied', now: NOW_MS, volumePath: '/tmp/w864-volume',
    category: 'caches', bytes: Number.MAX_SAFE_INTEGER,
  });
  const admission = report.admission;
  observe('maxSafeAdmission', {
    requestedBytes: admission.requestedBytes,
    projectedDeviceUsedBytes: admission.projectedDeviceUsedBytes,
    projectedCategoryBytes: admission.projectedCategoryBytes,
    projectedFreeBytes: admission.projectedFreeBytes,
    deviceBudgetHeadroomBytes: admission.headroom.deviceBudgetHeadroomBytes,
    reasons: admission.reasons, allowed: admission.allowed, blocked: admission.blocked,
  });

  check('MAX_SAFE requestedBytes remains accepted', admission.requestedBytes === Number.MAX_SAFE_INTEGER);
  check('unsafe projectedDeviceUsedBytes -> null; projectedCategoryBytes -> null; device headroom -> null',
    admission.projectedDeviceUsedBytes === null
      && admission.projectedCategoryBytes === null
      && admission.headroom.deviceBudgetHeadroomBytes === null,
    { deviceUsed: admission.projectedDeviceUsedBytes, category: admission.projectedCategoryBytes,
      headroom: admission.headroom.deviceBudgetHeadroomBytes });
  check('projection-unsafe-integer reason present', admission.reasons.includes(STORAGE_ADMISSION_UNSAFE_PROJECTION_REASON),
    { reason: STORAGE_ADMISSION_UNSAFE_PROJECTION_REASON });
  check('every non-null headroom value is a safe integer',
    Object.values(admission.headroom).every((value) => value === null || Number.isSafeInteger(value)),
    admission.headroom);
  const exactSafe = {
    projectedFreeBytes: Number(500_000_000_000n - BigInt(Number.MAX_SAFE_INTEGER)),
    freeBytesAboveMinFreeFloor: Number(500_000_000_000n - BigInt(Number.MAX_SAFE_INTEGER) - BigInt(20 * GIB)),
    categoryCapHeadroomBytes: Number(500n - 300n - BigInt(Number.MAX_SAFE_INTEGER)),
  };
  check('safe projections are exact BigInt-verified integers (not rounded)',
    admission.projectedFreeBytes === exactSafe.projectedFreeBytes
      && admission.headroom.freeBytesAfterRequest === exactSafe.projectedFreeBytes
      && admission.headroom.freeBytesAboveMinFreeFloor === exactSafe.freeBytesAboveMinFreeFloor
      && admission.headroom.categoryCapHeadroomBytes === exactSafe.categoryCapHeadroomBytes,
    { admission: { projectedFreeBytes: admission.projectedFreeBytes, headroom: admission.headroom }, exactSafe });
  const normPolicy = normalizePolicy(policy);
  const normSnapshot = normalizeSnapshot(snapshot);
  const pure = evaluateAdmission({
    device: normPolicy.devices['device-a'], snapshot: normSnapshot, category: 'caches',
    bytes: Number.MAX_SAFE_INTEGER, categoryUsedBytes: 300,
  });
  check('allowed/blocked semantics unchanged vs pure evaluateAdmission',
    admission.allowed === pure.allowed && admission.blocked === !pure.allowed,
    { allowed: admission.allowed, pureAllowed: pure.allowed });

  const parsedTooLarge = parseStorageAdmissionQuery(new URLSearchParams(
    `category=caches&bytes=${Number.MAX_SAFE_INTEGER + 1}`,
  ));
  check('parser rejects MAX_SAFE+1 as invalid_bytes',
    parsedTooLarge.ok === false && parsedTooLarge.code === STORAGE_ADMISSION_ERROR_CODES.invalidBytes,
    parsedTooLarge);
  const parsedMax = parseStorageAdmissionQuery(new URLSearchParams(
    `category=caches&bytes=${Number.MAX_SAFE_INTEGER}`,
  ));
  check('parser accepts MAX_SAFE', parsedMax.ok === true && parsedMax.bytes === Number.MAX_SAFE_INTEGER,
    parsedMax);
  let buildTooLargeThrew = false;
  try {
    buildStorageAdmissionReport({
      policy, deviceId: 'device-a', snapshot,
      inventory: { categories: { caches: { bytes: 300, measured: true } } },
      inventorySource: 'supplied', now: NOW_MS, volumePath: '/tmp/w864-volume',
      category: 'caches', bytes: Number.MAX_SAFE_INTEGER + 1,
    });
  } catch (error) { buildTooLargeThrew = error instanceof StoragePolicyError; }
  check('report builder rejects MAX_SAFE+1 with StoragePolicyError', buildTooLargeThrew);

  const handler = createStorageAdmissionHandler({
    readPolicy: () => policy,
    readSnapshot: () => snapshot,
    volumePath: '/tmp/w864-volume',
    isOwner: () => true,
    authGateEnabled: false,
    inventory: { categories: { caches: { bytes: 300, measured: true } } },
    scan: false,
    now: () => NOW_MS,
  });
  const call = (bytes) => handler({
    method: 'GET',
    url: `http://localhost${STORAGE_ADMISSION_PATH}?category=caches&bytes=${bytes}`,
    authContext: null,
  });
  const tooLarge = await call(Number.MAX_SAFE_INTEGER + 1);
  check('handler MAX_SAFE+1 -> 400 invalid_bytes', tooLarge.status === 400
    && tooLarge.body?.code === STORAGE_ADMISSION_ERROR_CODES.invalidBytes,
  { status: tooLarge.status, code: tooLarge.body?.code });
  const accepted = await call(Number.MAX_SAFE_INTEGER);
  check('handler MAX_SAFE -> 200 with unsafe projections null + reason',
    accepted.status === 200 && accepted.body?.admission?.projectedDeviceUsedBytes === null
      && accepted.body?.admission?.reasons?.includes(STORAGE_ADMISSION_UNSAFE_PROJECTION_REASON),
    { status: accepted.status, projected: accepted.body?.admission?.projectedDeviceUsedBytes });

  // Allowed-overflow boundary: verdict stays allowed even though one projection is null.
  const allowedPolicy = {
    schema: 'shall.storagePolicy.v1', version: 1, defaultDevice: 'device-a',
    devices: {
      'device-a': {
        label: 'W864 huge synthetic device', role: 'local',
        budgetBytes: 10_000_000_000_000_000, minFreeBytes: 0,
        pressure: { warnFreeBytes: 0, criticalFreeBytes: 0, emergencyFreeBytes: 0 },
        admissionBlockAtOrAbove: 'warn',
        categories: {
          caches: { label: 'caches', capBytes: 10_000_000_000_000_000, reservedBytes: 0, evictable: true, roots: [] },
        },
      },
    },
  };
  const boundary = buildStorageAdmissionReport({
    policy: allowedPolicy, deviceId: 'device-a',
    snapshot: { totalBytes: Number.MAX_SAFE_INTEGER, freeBytes: Number.MAX_SAFE_INTEGER },
    inventory: { categories: { caches: { bytes: 1, measured: true } } },
    inventorySource: 'supplied', now: NOW_MS, volumePath: '/tmp/w864-volume',
    category: 'caches', bytes: Number.MAX_SAFE_INTEGER,
  }).admission;
  observe('allowedOverflowBoundary', {
    projectedCategoryBytes: boundary.projectedCategoryBytes, reasons: boundary.reasons,
    allowed: boundary.allowed, blocked: boundary.blocked,
  });
  check('allowed-overflow boundary: projectedCategoryBytes=null, unsafe reason, still allowed:true/blocked:false',
    boundary.projectedCategoryBytes === null
      && boundary.reasons.includes(STORAGE_ADMISSION_UNSAFE_PROJECTION_REASON)
      && boundary.allowed === true && boundary.blocked === false,
    { allowed: boundary.allowed, blocked: boundary.blocked, projected: boundary.projectedCategoryBytes });
  check('allowed-overflow boundary: every headroom value null or safe integer',
    Object.values(boundary.headroom).every((value) => value === null || Number.isSafeInteger(value)),
    boundary.headroom);
});

// ===========================================================================
// Summary
// ===========================================================================
let gitHead = null;
let gitBranch = null;
try {
  gitHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();
  gitBranch = execFileSync('git', ['branch', '--show-current'], { cwd: REPO, encoding: 'utf8' }).trim();
} catch { /* optional local context */ }

const failedFindings = findings.filter((finding) => finding.status !== 'FIXED');
const verdict = failedFindings.length === 0 ? 'ALL_FIXED_WITH_DOCUMENTED_RESIDUALS' : 'FINDINGS_REMAIN';
const summary = {
  task: 'AUDIT-POSTFIX-INDEPENDENT-RECHECK',
  tree: 'tree-5b69afa374319480',
  generatedAt: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  gitHead,
  gitBranch,
  verdict,
  findings: findings.map((finding) => ({
    id: finding.id,
    title: finding.title,
    status: finding.status,
    checks: finding.checks,
    observations: finding.observations,
    residuals: finding.residuals,
    ...(finding.error ? { error: finding.error } : {}),
  })),
};

console.log('\n--- W864 independent post-fix re-verification summary ---');
for (const finding of findings) {
  const passed = finding.checks.filter((entry) => entry.ok).length;
  const failed = finding.checks.length - passed;
  console.log(`${finding.id}  ${finding.status.padEnd(8)} ${String(passed).padStart(2)} pass / ${failed} fail`
    + `${finding.residuals.length > 0 ? `  (residual: ${finding.residuals.length})` : ''}`);
  for (const item of finding.residuals) console.log(`    residual: ${item}`);
}
console.log(`VERDICT: ${verdict}`);
console.log(`HEAD: ${gitHead ?? 'unknown'} (${gitBranch ?? 'unknown'})`);

if (process.env.W864_VERIFICATION_JSON) {
  const out = path.resolve(process.cwd(), process.env.W864_VERIFICATION_JSON);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`JSON summary: ${out}`);
}
process.exitCode = failedFindings.length === 0 ? 0 : 1;
