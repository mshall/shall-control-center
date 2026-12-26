// W844 — read-only "Budget forecast" card inside the existing V7 Controls
// "Budget & hard limits" section.
//
// Part 1 slices the real W844 renderer block from v3-client.js and evaluates
// it with tiny deterministic stubs (pure HTML assertions; no network, no
// browser). Part 2 drives the real client source through the shared VM
// harness with a mocked fetch boundary: owner/session gate, one GET on
// Settings open, one more on Refresh, section-local error recovery and no
// polling/mutation. The view fixtures are produced by the REAL W842 builder
// (buildBudgetForecastView) from synthetic local snapshots only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createHarness } from './_v3-client-harness.js';
import { parseBudgetForecastQuery, buildBudgetForecastView, BUDGET_FORECAST_API_SCHEMA } from '../src/budgetForecastApi.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const BLOCK_START = '// W844-BUDGET-FORECAST-UI-BEGIN';
const BLOCK_END = '// W844-BUDGET-FORECAST-UI-END';
const START = SOURCE.indexOf(BLOCK_START);
const END = SOURCE.indexOf(BLOCK_END);
assert.ok(START >= 0 && END > START, 'W844 renderer block markers exist');
const PURE_BLOCK = SOURCE.slice(START, END + BLOCK_END.length);
const ROUTE = '/api/v1/v7/budget/forecast';

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}
function pureExports(extra = {}) {
  const context = vm.createContext({
    esc,
    document: { documentElement: { lang: 'en' }, querySelector() { return null; } },
    currentLocale: () => 'en',
    ...extra,
  });
  vm.runInContext(
    `${PURE_BLOCK}\n;globalThis.__w844 = { budgetForecastViewHtml, budgetForecastEnvelopeView, budgetForecastErrorHtml, budgetForecastBlockedHtml, budgetForecastBodyHtml, budgetForecastSectionHtml, budgetForecastUi, bfText, bfReasonText };`,
    context,
    { filename: 'w844-pure-renderer.js' },
  );
  return context.__w844;
}
const PURE = pureExports();
const clone = (value) => JSON.parse(JSON.stringify(value));

// ---------------------------------------------------------------------------
// W842-shaped fixtures, built by the real view builder from synthetic local
// snapshots (never production data, no provider/pricing/FX lookup).
// ---------------------------------------------------------------------------
const NOW_MS = Date.parse('2026-12-26T12:00:00.000Z');
const T = (text) => Date.parse(text);

function richSnapshot(overrides = {}) {
  return {
    kind: 'legacy-budget-ledger',
    stateSchema: 'shall.budgetLedger.state.v1',
    currency: 'USD',
    timezone: 'UTC',
    budgets: [
      { id: 'budget-alpha', scope: 'project', scopeId: 'p1', currency: 'USD', resetTimezone: 'UTC', label: 'Daily + monthly project cap', dailyMinor: 500, monthlyMinor: 10000, dailyTokens: 1000, monthlyTokens: 1000, dailyTimeMs: 3600000 },
      { id: 'budget-beta', scope: 'project', scopeId: 'p1', currency: 'USD', resetTimezone: 'UTC', label: 'Second node (must not be summed)', dailyMinor: 3000, monthlyMinor: 3000, dailyTokens: 5000, monthlyTokens: 5000 },
    ],
    usage: [
      { id: 'u1', kind: 'measured', scope: { projectId: 'p1' }, category: 'prompt', amountMinor: 8000, tokens: 600, at: T('2026-12-05T06:00:00.000Z') },
      { id: 'u2', kind: 'measured', scope: { projectId: 'p1' }, category: 'review', amountMinor: 2000, tokens: 200, at: T('2026-12-20T12:00:00.000Z') },
      { id: 'u3', kind: 'measured', scope: { projectId: 'p1' }, category: 'prompt', amountMinor: 500, tokens: 300, at: T('2026-12-26T06:00:00.000Z') },
    ],
    totalBudgetRows: 2,
    unknownResolutions: {},
    ...overrides,
  };
}
function buildView(snapshot = richSnapshot()) {
  const parsed = parseBudgetForecastQuery(new URLSearchParams('projectId=p1'));
  assert.equal(parsed.ok, true);
  return buildBudgetForecastView({
    project: { id: 'p1', workspaceId: 'w1' },
    authority: snapshot,
    ownerUserId: 'owner-1',
    nowMs: NOW_MS,
    query: parsed.query,
  });
}
const RICH = buildView();
assert.equal(RICH.availability.status, 'ok');
assert.equal(RICH.forecasts.length, 8, '8 forecasts exceeds the 6-card first page');
assert.ok(RICH.alerts.triggeredCount > 0, 'rich fixture has triggered advisory alerts');
assert.equal(RICH.unsupported.length, 1, 'rich fixture has one unsupported timeMs limit');

const NO_BUDGET = buildView(richSnapshot({ budgets: [], usage: [], totalBudgetRows: 0 }));
const INSUFFICIENT = buildView(richSnapshot({
  budgets: [{ id: 'budget-quiet', scope: 'project', scopeId: 'p1', currency: 'USD', resetTimezone: 'UTC', label: 'Quiet cap', dailyTokens: 1000 }],
  usage: [], totalBudgetRows: 1,
}));
const UNAVAILABLE = buildView(richSnapshot({
  budgets: [{ id: 'budget-time', scope: 'project', scopeId: 'p1', currency: 'USD', resetTimezone: 'UTC', label: 'Time-only cap', dailyTimeMs: 3600000 }],
  usage: [], totalBudgetRows: 1,
}));
const JPY_USAGE = [
  { id: 'u1', kind: 'measured', scope: { projectId: 'p1' }, category: 'prompt', amountMinor: 100, tokens: 200, currency: 'JPY', at: T('2026-12-26T06:00:00.000Z') },
];
const JPY = buildView(richSnapshot({
  currency: 'JPY',
  budgets: [{ id: 'budget-jpy', scope: 'project', scopeId: 'p1', currency: 'JPY', resetTimezone: 'UTC', label: 'JPY cap', dailyMinor: 500, dailyTokens: 1000 }],
  usage: JPY_USAGE, totalBudgetRows: 1,
}));
const MIXED = buildView(richSnapshot({
  budgets: [{ id: 'budget-mixed', scope: 'project', scopeId: 'p1', currency: 'USD', resetTimezone: 'UTC', label: 'Mixed availability cap', dailyMinor: 5000, monthlyMinor: 10000, dailyTokens: 1000 }],
  usage: [{ id: 'u1', kind: 'measured', scope: { projectId: 'p1' }, category: 'prompt', amountMinor: 100, tokens: 10, at: T('2026-12-01T12:00:00.000Z') }],
  totalBudgetRows: 1,
}));
assert.equal(MIXED.availability.status, 'ok');
assert.ok(MIXED.forecasts.some((f) => f.status === 'insufficient_data' && f.reasons.includes('no_measured_records')));

function htmlOf(view, locale = 'en') { return PURE.budgetForecastViewHtml(view, { locale }); }
function cardAt(html, budgetId, metric) {
  const marker = `data-bf-budget-id="${budgetId}" data-bf-metric="${metric}"`;
  const at = html.indexOf(marker);
  assert.ok(at >= 0, `card for ${budgetId}/${metric} exists`);
  const start = html.lastIndexOf('<article', at);
  const end = html.indexOf('</article>', at);
  assert.ok(start >= 0 && end > at, 'card boundaries found');
  return html.slice(start, end + '</article>'.length);
}
function kpiAt(html, key) {
  const marker = `data-bf-kpi="${key}"`;
  const at = html.indexOf(marker);
  assert.ok(at >= 0, `kpi ${key} exists`);
  const start = html.lastIndexOf('<div', at);
  const end = html.indexOf('</div>', at);
  return html.slice(start, end + 6);
}
function minorMajor(minor) {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${String(abs % 100).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// 1. Static contracts
// ---------------------------------------------------------------------------
test('W844 static: mounted in the existing V7 budget section, one GET site, no timer, no mutation, no external URL', () => {
  assert.ok(SOURCE.includes(BLOCK_START) && SOURCE.includes(BLOCK_END), 'renderer block markers present');
  assert.ok(PURE_BLOCK.includes("const BUDGET_FORECAST_PATH = '/api/v1/v7/budget/forecast';"));
  assert.ok(PURE_BLOCK.includes("const BUDGET_FORECAST_API_SCHEMA = 'shall.budgetForecast.api.v1';"));
  assert.ok(SOURCE.includes("`${v7SectionContentHtml('budget', 'budget ledger', v7BudgetHtml)}${budgetForecastSectionHtml()}`"), 'card lives inside the existing Budget & hard limits section');
  assert.ok(SOURCE.includes("loadBudgetForecast({ reason: 'settings-open' }).catch(() => {});"), 'view open triggers one load after paint');
  assert.ok(SOURCE.includes('if (t.dataset && t.dataset.bfRefresh !== undefined) { refreshBudgetForecast().catch(() => {}); return; }'), 'Refresh is wired through the delegated view click handler');

  assert.equal(PURE_BLOCK.includes('setInterval'), false, 'no interval in the budget-forecast block');
  assert.equal(PURE_BLOCK.includes('setTimeout'), false, 'no timeout/timer in the budget-forecast block');
  assert.equal((PURE_BLOCK.match(/api\(BUDGET_FORECAST_PATH/g) || []).length, 1, 'exactly one budget-forecast GET site');
  assert.ok(PURE_BLOCK.includes("method: 'GET'"));
  assert.ok(PURE_BLOCK.includes("cache: 'no-store'"));
  assert.ok(PURE_BLOCK.includes("credentials: 'same-origin'"));
  assert.equal(/https?:\/\//.test(PURE_BLOCK), false, 'no external URL in the renderer block');
  for (const forbidden of ["method: 'POST'", "method: 'PUT'", "method: 'PATCH'", "method: 'DELETE'", 'fetch(', 'XMLHttpRequest', 'sendBeacon']) {
    assert.equal(PURE_BLOCK.includes(forbidden), false, `no mutation/raw fetch API: ${forbidden}`);
  }
  assert.equal(SOURCE.includes("refreshBudgetForecast().catch(() => {})"), true);
  assert.equal((SOURCE.match(/refreshBudgetForecast\(\)\.catch/g) || []).length, 1, 'single Refresh handler');

  // Owner/session gate mirrors the adjacent Outcome Economics token card and
  // the V7 Controls owner read gate.
  assert.ok(PURE_BLOCK.includes('function budgetForecastAccess()'));
  assert.ok(PURE_BLOCK.includes("if (typeof authContentAllowed === 'function' && !authContentAllowed())"));
  assert.ok(PURE_BLOCK.includes("if (typeof ownerOnlyUiAllowed === 'function' && !ownerOnlyUiAllowed())"));
  assert.ok(PURE_BLOCK.includes("if (a.phase === 'local') return { allowed: true, reason: 'local_owner', projectId };"));
  assert.ok(PURE_BLOCK.includes("if (a.phase === 'pending') return { allowed: false, reason: 'checking' };"));

  // No settings search index / nav / panel count changes.
  assert.ok(SOURCE.includes('const SETTINGS_PANEL_SEARCH = Object.freeze(['));
});

test('W844 static: the new CSS uses theme variables only, logical properties and a mobile breakpoint', () => {
  const cssStart = CSS.indexOf('W844 — Budget forecast');
  assert.ok(cssStart > 0, 'W844 CSS block present');
  const cssBlock = CSS.slice(cssStart);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(cssBlock), false, 'no literal colours');
  assert.equal(cssBlock.includes('url(') || cssBlock.includes('@import'), false, 'no external assets');
  assert.ok(cssBlock.includes('border-inline-start'));
  assert.ok(cssBlock.includes('padding-inline-start'));
  assert.ok(cssBlock.includes('@media (max-width: 620px)'));
  assert.ok(cssBlock.includes('grid-template-columns: minmax(0, 1fr)'));
  assert.ok(cssBlock.includes('overflow-wrap: anywhere'));
});

test('W844 static: settings search, nav and panel counts are unchanged', async () => {
  const h = createHarness({});
  const counts = vm.runInContext('SETTINGS_SEARCH_SECTIONS.length + "/" + SETTINGS_NAV_IDS.length + "/" + SETTINGS_PANEL_IDS.length', h.context);
  assert.equal(counts, '15/20/3', 'canonical 15 sections, 20 nav entries and 3 panels');
  const v7 = vm.runInContext('filterSettingsSections("v7 controls")', h.context);
  assert.equal(v7.v7ControlsMatch, true, 'existing V7 Controls search still matches');
  assert.equal(v7.panelMatches.length, 0, 'V7 does not leak into the three-panel list');
  const budgetSearch = vm.runInContext('filterSettingsSections("budget forecast")', h.context);
  assert.equal(budgetSearch.v7ControlsMatch, false, 'no new keyword was added to the search index');
  assert.equal(budgetSearch.active, true);
  const logo = vm.runInContext('filterSettingsSections("logo motion").matchedCount', h.context);
  assert.equal(logo, 1, 'pinned canonical query unchanged');
});

// ---------------------------------------------------------------------------
// 2. Pure renderer: envelope validation + all four availability states
// ---------------------------------------------------------------------------
test('W844 pure: envelope validation requires ok:true, the API schema, a view and a valid availability status', () => {
  assert.equal(PURE.budgetForecastEnvelopeView({ ok: true, schema: 'shall.budgetForecast.api.v1', view: RICH }).schema, 'shall.budgetForecast.api.v1');
  assert.equal(PURE.budgetForecastEnvelopeView({ ok: false, schema: 'shall.budgetForecast.api.v1', view: RICH }), null);
  assert.equal(PURE.budgetForecastEnvelopeView({ ok: true, schema: 'shall.other.v1', view: RICH }), null);
  assert.equal(PURE.budgetForecastEnvelopeView({ ok: true, schema: 'shall.budgetForecast.api.v1', view: null }), null);
  assert.equal(PURE.budgetForecastEnvelopeView({ ok: true, schema: 'shall.budgetForecast.api.v1', view: { ...RICH, schema: 'x' } }), null);
  const noAvailability = clone(RICH); delete noAvailability.availability;
  assert.equal(PURE.budgetForecastEnvelopeView({ ok: true, schema: 'shall.budgetForecast.api.v1', view: noAvailability }), null);
  const badStatus = clone(RICH); badStatus.availability.status = 'definitely_not_a_status';
  assert.equal(PURE.budgetForecastEnvelopeView({ ok: true, schema: 'shall.budgetForecast.api.v1', view: badStatus }), null);
  assert.equal(PURE.budgetForecastEnvelopeView(null), null);
});

test('W844 pure: availability is rendered FIRST for ok, no_budget, insufficient_data and unavailable — honest states, no fake numbers', () => {
  const ok = htmlOf(RICH);
  assert.ok(ok.includes('data-bf-availability="ok"'));
  assert.ok(ok.indexOf('data-bf-availability="ok"') < ok.indexOf('data-bf-context="1"'), 'availability precedes context');
  assert.ok(ok.indexOf('data-bf-availability="ok"') < ok.indexOf('data-bf-forecast="1"'), 'availability precedes forecasts');
  assert.ok(ok.includes('Availability: OK — projection available'));
  assert.equal(ok.includes('data-bf-chart'), false);
  assert.equal(ok.includes('<canvas'), false);

  const cases = [
    [NO_BUDGET, 'no_budget', 'No stored budget in the active authority covers this project', 'No budget'],
    [INSUFFICIENT, 'insufficient_data', 'no forecast has enough measured usage', 'Insufficient data'],
    [UNAVAILABLE, 'unavailable', 'no stored limit can be forecast under this query', 'Unavailable'],
  ];
  for (const [view, status, bodyText, heading] of cases) {
    const html = htmlOf(view);
    assert.ok(html.includes(`data-bf-availability="${status}"`), `${status} banner`);
    assert.ok(html.includes(heading), `${status} heading text`);
    assert.ok(html.includes(bodyText), `${status} honest body`);
    assert.equal(html.includes('data-bf-forecast="1"'), false, `${status} renders no forecast card`);
    assert.equal(html.includes('data-bf-kpi='), false, `${status} renders no limit/projection KPI`);
    assert.equal(html.includes('data-bf-chart'), false, `${status} renders no chart`);
    assert.equal(html.includes('<canvas'), false);
    assert.equal(html.includes('<svg'), false);
    assert.equal(/NaN|undefined/.test(html), false, `${status} has no broken numbers`);
  }
  // no_budget must not show a fabricated default limit/spend amount.
  const nb = htmlOf(NO_BUDGET);
  assert.equal(nb.includes('data-bf-minor-units'), false, 'no_budget has no money amount');
  assert.equal(nb.includes('USD 0'), false);
  assert.equal(nb.includes('0.00 USD'), false);
  // insufficient_data names the real reasons, never a placeholder zero.
  assert.ok(htmlOf(INSUFFICIENT).includes('data-bf-reason="no_measured_records"'));
  // unavailable points at the unsupported timeMs limit.
  const un = htmlOf(UNAVAILABLE);
  assert.ok(un.includes('data-bf-unsupported-reason="unit_not_supported"'));
  assert.ok(un.includes('time limits are unavailable and never converted'));
  assert.ok(un.includes('unavailable — unsupported unit'));
  // invalid shape is a section-local unavailable notice, never a crash.
  const invalid = PURE.budgetForecastViewHtml(null, { locale: 'en' });
  assert.ok(invalid.includes('data-bf-unavailable="1"'));
  assert.ok(invalid.includes('shall.budgetForecast.api.v1'));
});

// ---------------------------------------------------------------------------
// 3. Pure renderer: ok view — authority, scope, counts and every forecast field
// ---------------------------------------------------------------------------
test('W844 pure: OK view shows authority kind, currency/timezone, project scope, budget counts and forecasts', () => {
  const html = htmlOf(RICH);
  assert.ok(html.includes('data-bf-authority="legacy-budget-ledger"'));
  assert.ok(html.includes('Legacy budget ledger (legacy-budget-ledger)'));
  assert.ok(html.includes('data-bf-currency="1">USD<'));
  assert.ok(html.includes('data-bf-timezone="1">UTC<'));
  assert.ok(html.includes('data-bf-scope-project="1"><code dir="ltr">p1</code>'));
  assert.ok(html.includes('Project slice: only usage rows whose scope.projectId equals the selected project are counted'));
  assert.ok(html.includes('Budgets covering this project 2'), 'budgets count shown');
  assert.ok(html.includes('total 8 · ok 8 · insufficient data 0 · period ended 0 · empty period 0'), 'forecast counts shown');
  assert.ok(html.includes('data-bf-forecasts-title="1">Forecast items — showing 6 of 8'), 'bounded list count is stated');
  assert.ok(html.includes('data-bf-query="1"'));
  assert.ok(html.includes('data-bf-source-total-budgets="1">2<'));

  const card = cardAt(html, 'budget-alpha', 'dailyMinor');
  const f = RICH.forecasts.find((x) => x.budgetId === 'budget-alpha' && x.metric === 'dailyMinor');
  assert.ok(card.includes('Daily + monthly project cap'), 'budget label');
  assert.ok(card.includes('<code dir="ltr">budget-alpha</code>'), 'budget id');
  assert.ok(card.includes('<code dir="ltr">project:p1</code>'), 'budget scope type/id');
  assert.ok(card.includes('daily · dailyMinor · costCents'), 'metric + unit + window');
  assert.ok(card.includes('data-bf-forecast-status="ok"'));
  assert.ok(card.includes('Status: OK — projection available'), 'status text, not colour-only');
  assert.ok(card.includes(`datetime="${f.period.start}"`), 'period start UTC instant');
  assert.ok(card.includes(`datetime="${f.period.end}"`), 'period end UTC instant');
  assert.ok(card.includes('Period (UTC instants)'));
  assert.ok(card.includes('timezone UTC'));
  assert.ok(kpiAt(card, 'limit').includes(`${minorMajor(f.limit)} USD`), 'limit in whole currency + minor units');
  assert.ok(kpiAt(card, 'limit').includes(`(${f.limit} minor units)`));
  assert.ok(kpiAt(card, 'spent').includes(`${minorMajor(f.forecast.totalSpent)} USD`), 'measured spend');
  assert.ok(kpiAt(card, 'remaining').includes(`${minorMajor(f.forecast.remainingBudget)} USD`), 'remaining');
  assert.ok(kpiAt(card, 'projected').includes(`${minorMajor(f.forecast.projectedPeriodEndSpend)} USD`), 'projected period-end spend');
  assert.ok(kpiAt(card, 'overunder').includes('data-bf-over="1"'), 'over-budget projection flagged by text');
  assert.ok(kpiAt(card, 'overunder').includes('over by'));
  assert.ok(kpiAt(card, 'exhaustion').includes('already at or over the limit'), 'zero time-to-exhaustion rendered');
  assert.ok(kpiAt(card, 'confidence').includes('heuristic (not a statistical guarantee)'));
  assert.ok(/samples \d+\/5/.test(kpiAt(card, 'confidence')));
  assert.ok(card.includes('Method: elapsed average'));
  assert.ok(card.includes('Measured records included: 1'));
  assert.ok(card.includes('data-bf-exhausts-before="true"'));

  const under = cardAt(html, 'budget-alpha', 'dailyTokens');
  assert.ok(under.includes('data-bf-under="1"'));
  assert.ok(under.includes('under by'));
  assert.ok(under.includes('tokens'), 'token unit rendered');

  // Authority kind is explicit for both active-authority variants.
  const unified = clone(RICH);
  unified.authority.kind = 'unified-spending';
  unified.authority.unifiedSpendingEnabled = true;
  unified.source.authorityKind = 'unified-spending';
  const unifiedHtml = htmlOf(unified);
  assert.ok(unifiedHtml.includes('data-bf-authority="unified-spending"'));
  assert.ok(unifiedHtml.includes('Unified spending authority (unified-spending)'));
  assert.equal(unifiedHtml.includes('Legacy budget ledger (legacy-budget-ledger)'), false, 'the two authorities are never combined');

  // Shared/broader scope facts come from the budget metadata, not inferred.
  const shared = clone(RICH);
  shared.budgets[0].sharedCap = true;
  shared.budgets[0].coversProjectAs = 'project_slice';
  const sharedCard = cardAt(htmlOf(shared), 'budget-alpha', 'dailyMinor');
  assert.ok(sharedCard.includes('data-bf-shared-cap="1"'));
  assert.ok(sharedCard.includes('shared cap'));
  assert.ok(sharedCard.includes('project slice (partial scope)'));
});

test('W844 pure: insufficient_data forecasts inside an OK view stay not-projected and show their reasons', () => {
  const html = htmlOf(MIXED);
  assert.ok(html.includes('data-bf-availability="ok"'));
  const card = cardAt(html, 'budget-mixed', 'dailyMinor');
  assert.ok(card.includes('data-bf-forecast-status="insufficient_data"'));
  assert.ok(card.includes('Status: insufficient data — no projection'));
  assert.ok(kpiAt(card, 'projected').includes('not projected'), 'null projection is not painted as zero');
  assert.ok(kpiAt(card, 'overunder').includes('not projected'));
  assert.ok(kpiAt(card, 'exhaustion').includes('not projected — no forecast'));
  assert.ok(kpiAt(card, 'confidence').includes('not reported'));
  assert.ok(card.includes('data-bf-reason="no_measured_records"'));
  assert.ok(card.includes('no measured records'));
  assert.ok(html.includes('data-bf-availability-reasons="1"'), 'availability reasons shown first');
});

test('W844 pure: over/under and every time-to-exhaustion reason are rendered from the response only', () => {
  const base = clone(RICH);
  const item = base.forecasts.find((x) => x.budgetId === 'budget-alpha' && x.metric === 'monthlyMinor');
  item.forecast.projectedOverBudget = true;
  item.forecast.projectedOverBudgetAmount = 1234;
  item.forecast.timeToExhaustionReason = 'zero_burn_rate';
  item.forecast.timeToExhaustionMs = null;
  item.forecast.timeToExhaustionAt = null;
  let card = cardAt(htmlOf(base), 'budget-alpha', 'monthlyMinor');
  assert.ok(card.includes('data-bf-over="1"'));
  assert.ok(card.includes('over by') && card.includes('12.34 USD'));
  assert.ok(card.includes('zero measured burn rate'));

  const ended = clone(RICH);
  const e = ended.forecasts.find((x) => x.budgetId === 'budget-alpha' && x.metric === 'monthlyMinor');
  e.forecast.timeToExhaustionReason = 'period_ended';
  card = cardAt(htmlOf(ended), 'budget-alpha', 'monthlyMinor');
  assert.ok(card.includes('not projected — period ended'));

  const at = clone(RICH);
  const a = at.forecasts.find((x) => x.budgetId === 'budget-beta' && x.metric === 'monthlyTokens');
  a.forecast.timeToExhaustionReason = null;
  a.forecast.timeToExhaustionMs = 5400000;
  a.forecast.timeToExhaustionAt = '2026-12-26T13:30:00.000Z';
  card = cardAt(htmlOf(at), 'budget-beta', 'monthlyTokens');
  assert.ok(card.includes('2026-12-26T13:30:00.000Z'));
  assert.ok(card.includes('in about 1h 30m'));

  const missing = clone(RICH);
  const m = missing.forecasts.find((x) => x.budgetId === 'budget-beta' && x.metric === 'monthlyTokens');
  m.forecast.timeToExhaustionReason = null;
  m.forecast.timeToExhaustionMs = null;
  m.forecast.timeToExhaustionAt = null;
  card = cardAt(htmlOf(missing), 'budget-beta', 'monthlyTokens');
  assert.ok(kpiAt(card, 'exhaustion').includes('not reported'));

  // Missing projection booleans fall back to an honest "not projected".
  const noOver = clone(RICH);
  const n = noOver.forecasts.find((x) => x.budgetId === 'budget-beta' && x.metric === 'monthlyTokens');
  n.forecast.projectedOverBudget = null;
  n.forecast.projectedOverUnder = null;
  card = cardAt(htmlOf(noOver), 'budget-beta', 'monthlyTokens');
  assert.ok(kpiAt(card, 'overunder').includes('not projected'));
  assert.ok(card.includes('not projected'));
});

// ---------------------------------------------------------------------------
// 4. Alerts, unsupported, truncation, bounds, escaping, RTL, missing fields
// ---------------------------------------------------------------------------
test('W844 pure: alerts are advisory only, labelled and counted; trigger lists truncate honestly', () => {
  const html = htmlOf(RICH);
  assert.ok(html.includes('data-bf-alerts="1"'));
  assert.ok(html.includes('data-bf-advisory="1"'));
  assert.ok(html.includes('data-bf-advisory-only="true"'));
  assert.ok(html.includes('advisory only — no automatic stop'), 'clear advisory-only wording');
  assert.ok(html.includes('Triggered alerts: ' + RICH.alerts.triggeredCount));
  assert.ok(html.includes('evaluated checks: ' + RICH.alerts.count));
  assert.ok(html.includes('data-bf-alert="spent-ratio-80"'));
  assert.ok(html.includes('spent at or above 80% of the limit'));
  assert.ok(html.includes('data-bf-alert="projected-over-budget"'));
  assert.ok(html.includes('projected over budget'));
  assert.ok(html.includes('data-bf-alert="exhaustion-before-period-end"'));
  assert.ok(html.includes('Severity: warning'));
  assert.ok(html.includes('Severity: critical'));
  assert.ok(html.includes('data-bf-thresholds="1"'));
  assert.equal(html.includes('data-bf-alert-truncated'), false);

  const none = clone(RICH);
  none.alerts.triggered = [];
  none.alerts.triggeredCount = 0;
  const noneHtml = htmlOf(none);
  assert.ok(noneHtml.includes('data-bf-alert-none="1"'));
  assert.ok(noneHtml.includes('No advisory threshold is triggered.'));
  assert.equal(noneHtml.includes('data-bf-alert="'), false);

  const trunc = clone(RICH);
  trunc.alerts.triggeredTruncated = true;
  const truncHtml = htmlOf(trunc);
  assert.ok(truncHtml.includes('data-bf-alert-truncated="1"'));
  assert.ok(truncHtml.includes('capped at 100'));

  const unconfirmed = clone(RICH);
  unconfirmed.alerts.advisoryOnly = false;
  const unconfirmedHtml = htmlOf(unconfirmed);
  assert.ok(unconfirmedHtml.includes('data-bf-advisory-only="false"'));
  assert.ok(unconfirmedHtml.includes('advisory only — no automatic stop'), 'still states no automatic action');
  assert.ok(unconfirmedHtml.includes('did not confirm advisoryOnly'));
});

test('W844 pure: unsupported units/currencies are unavailable and never converted', () => {
  const jpy = htmlOf(JPY);
  assert.ok(jpy.includes('data-bf-unsupported-reason="currency_minor_units_not_supported"'));
  assert.ok(jpy.includes('currency does not use 2 minor-unit digits; shown unavailable, no conversion'));
  assert.ok(jpy.includes('data-bf-availability="ok"'), 'tokens forecast still OK for JPY');
  assert.equal(jpy.includes('¥'), false, 'no currency symbol/conversion invented');
  assert.equal(jpy.includes('$'), false, 'no dollar conversion for JPY');
  const time = htmlOf(UNAVAILABLE);
  assert.ok(time.includes('data-bf-unsupported-reason="unit_not_supported"'));
  assert.ok(time.includes('time limits are unavailable and never converted'));
  assert.ok(time.includes('unit_not_supported'));
  // An unsupported list entry never becomes a forecast card.
  assert.equal(JPY.forecasts.some((f) => f.unit === 'costCents'), false);
});

test('W844 pure: the forecast list is bounded to six cards and the remainder sits in one no-fetch details', () => {
  const html = htmlOf(RICH);
  const moreAt = html.indexOf('data-bf-more="1"');
  assert.ok(moreAt > 0, 'more details exists');
  const main = html.slice(0, moreAt);
  const rest = html.slice(moreAt);
  assert.equal((main.match(/data-bf-forecast="1"/g) || []).length, 6, 'first page has exactly six cards');
  assert.equal((rest.match(/data-bf-forecast="1"/g) || []).length, 2, 'remaining two cards are in the details');
  assert.ok(html.includes('Forecast items — showing 6 of 8'));
  assert.ok(rest.includes('Show all 8 forecast items (2 more)'));
  assert.ok(html.includes('data-bf-cards="1"'));
  // Fewer than the bound: no details element at all.
  const few = clone(RICH); few.forecasts = few.forecasts.slice(0, 3);
  const fewHtml = htmlOf(few);
  assert.equal(fewHtml.includes('data-bf-more="1"'), false);
  assert.ok(fewHtml.includes('showing 3 of 3'));
});

test('W844 pure: truncated response notice is shown and source.truncated stays truthful', () => {
  const trunc = clone(RICH);
  trunc.source.truncated = true;
  const html = htmlOf(trunc);
  assert.ok(html.includes('data-bf-truncated="1"'));
  assert.ok(html.includes('only a bounded set of budgets and forecast items was evaluated'));
  assert.ok(html.includes('data-bf-source-truncated="1">yes<'));
  assert.ok(htmlOf(RICH).includes('data-bf-source-truncated="1">no<'));
});

test('W844 pure: hostile strings are escaped everywhere (labels, ids, reasons, notes, alerts, confidence)', () => {
  const hostile = clone(RICH);
  hostile.authority.kind = '<script>alert("authority")</script>';
  hostile.scope.projectId = '"><img src=x onerror=alert(1)>';
  hostile.limitations = ['<script>alert("limits")</script>'];
  hostile.notes = ['<img src=x onerror="alert(2)">'];
  hostile.unsupported[0].reason = '<svg/onload=alert(3)>';
  hostile.unsupported[0].budgetId = '"><img src=x>';
  hostile.alerts.triggered[0].id = '<img onerror=alert(4)>';
  hostile.alerts.triggered[0].severity = '<script>alert(5)</script>';
  hostile.forecasts[0].budgetLabel = '<img src=x onerror=alert(6)>';
  hostile.forecasts[0].budgetId = '"><script>alert(7)</script>';
  hostile.forecasts[0].metric = '<script>alert(8)</script>';
  hostile.forecasts[0].reasons = ['<script>alert(9)</script>'];
  hostile.forecasts[0].forecast.confidence = { heuristic: true, level: '<img src=x>', score: 1, sampleCount: 1, sampleTarget: 25, drivers: ['<script>alert(10)</script>'] };
  hostile.budgets[0].label = '<script>alert(11)</script>';
  hostile.query.window = '"><svg/onload=alert(12)>';
  const html = htmlOf(hostile);
  for (const raw of ['<script', '<img src=x', '<svg/onload', '<img onerror', '<img src="x"']) {
    assert.equal(html.includes(raw), false, `raw hostile tag absent: ${raw}`);
  }
  assert.ok(html.includes('&lt;script&gt;alert(&quot;authority&quot;)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(6)&gt;'));
  assert.ok(html.includes('&lt;img onerror=alert(4)&gt;'));
  assert.ok(html.includes('&lt;script&gt;alert(10)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;svg/onload=alert(3)&gt;'));
  assert.equal(html.includes('onerror=alert(4)'), true, 'escaped text may mention the literal word, but not as HTML');
  assert.ok(html.includes('&lt;script&gt;alert(9)&lt;/script&gt;'));
});

test('W844 pure: Arabic locale is RTL, labelled in Arabic, with LTR time/code spans preserved', () => {
  const html = htmlOf(RICH, 'ar');
  assert.ok(html.includes('lang="ar" dir="rtl"'), 'view carries lang/dir');
  assert.ok(html.includes('التوفّر'));
  assert.ok(html.includes('متاح — التوقّع متوفر'));
  assert.ok(html.includes('استشارية فقط — بلا إيقاف تلقائي'), 'Arabic advisory-only wording');
  assert.ok(html.includes('الوقت حتى النفاد'));
  assert.ok(html.includes('الفترة (لحظات UTC)'));
  assert.ok(html.includes('<time dir="ltr"'), 'UTC instants remain LTR');
  assert.ok(html.includes('<code dir="ltr">p1</code>'));
  assert.ok(html.includes('لا توجد ميزانية') === false);
  const noBudgetAr = htmlOf(NO_BUDGET, 'ar');
  assert.ok(noBudgetAr.includes('لا توجد ميزانية'));
  assert.ok(noBudgetAr.includes('data-bf-availability="no_budget"'));
  assert.equal(noBudgetAr.includes('data-bf-forecast="1"'), false);
  // RTL switch is presentation only; the English view never declares rtl.
  assert.equal(htmlOf(RICH, 'en').includes('dir="rtl"'), false);
});

test('W844 pure: missing/partial fields never crash and never invent zero values', () => {
  const minimal = { schema: BUDGET_FORECAST_API_SCHEMA, availability: { status: 'ok' } };
  let html;
  assert.doesNotThrow(() => { html = htmlOf(minimal); });
  assert.ok(html.includes('data-bf-availability="ok"'));
  assert.ok(html.includes('data-bf-forecasts-empty="1"'));
  assert.ok(html.includes('not reported'));
  assert.equal(/NaN|undefined|\[object Object\]/.test(html), false);
  assert.equal(html.includes('0.00 USD'), false, 'no fabricated zero amount');

  const partial = clone(RICH);
  partial.forecasts = [{ budgetId: 'budget-alpha' }];
  let partialHtml;
  assert.doesNotThrow(() => { partialHtml = htmlOf(partial); });
  assert.ok(partialHtml.includes('data-bf-forecast="1"'));
  assert.ok(kpiAt(partialHtml, 'limit').includes('not reported'));
  assert.ok(kpiAt(partialHtml, 'spent').includes('not reported'));
  assert.ok(kpiAt(partialHtml, 'remaining').includes('not reported'));
  assert.ok(kpiAt(partialHtml, 'projected').includes('not projected'));
  assert.ok(partialHtml.includes('data-bf-forecast-status="unknown"'));
  assert.equal(/NaN|undefined|\[object Object\]/.test(partialHtml), false);

  const noAvail = clone(RICH); delete noAvail.availability;
  const badHtml = PURE.budgetForecastViewHtml(noAvail, { locale: 'en' });
  assert.ok(badHtml.includes('data-bf-unavailable="1"'));
  assert.ok(badHtml.includes('did not match shall.budgetForecast.api.v1'));
});

test('W844 pure: raw internals are not exposed (store keys, state schema, raw ledger rows)', () => {
  const html = htmlOf(RICH);
  for (const internal of ['workforce_settings', 'v7.runtime.state.v1', 'v7.spending.state.v1', 'shall.budgetLedger.state.v1', 'unknownResolutions', 'W842_USAGE_NOTE_SECRET']) {
    assert.equal(html.includes(internal), false, `raw internal not shown: ${internal}`);
  }
  // Source counts only expose the documented numeric fields.
  assert.ok(html.includes('data-bf-source="1"'));
});

test('W844 pure: error and blocked renderers are section-local and map 401/403/404/503 honestly', () => {
  const L = (key, en) => en;
  for (const [status, code, needle] of [
    [401, 'auth/not-signed-in', 'Sign in as the instance owner'],
    [403, 'authz/route-not-wired', 'owner-only'],
    [404, 'budget_forecast/project_not_found', 'selected project was not found'],
    [404, 'not_found', 'unavailable on this runtime (HTTP 404)'],
    [503, 'budget_forecast/source_unavailable', 'budget source is unavailable (HTTP 503)'],
    [400, 'budget_forecast/project_required', 'rejected (HTTP 400)'],
    [500, 'budget_forecast/unavailable', 'unavailable (HTTP 500)'],
  ]) {
    const html = PURE.budgetForecastErrorHtml({ status, code }, L);
    assert.ok(html.includes('data-bf-error="1"'));
    assert.ok(html.includes(`data-bf-error-status="${status}"`));
    assert.ok(html.includes(`data-bf-error-code="${code}"`));
    assert.ok(html.includes(needle), `${status}/${code} mapping`);
  }
  const shape = PURE.budgetForecastErrorHtml({ status: 200, code: 'ui/unexpected-shape' }, L);
  assert.ok(shape.includes('did not match shall.budgetForecast.api.v1'));
  for (const [reason, needle] of [['non_owner', 'not the instance owner'], ['checking', 'not been verified'], ['signed_out', 'signed out or locked'], ['no_project', 'Select a project']]) {
    const html = PURE.budgetForecastBlockedHtml(reason, L);
    assert.ok(html.includes(`data-bf-blocked="${reason}"`));
    assert.ok(html.includes(needle));
  }
});

// ---------------------------------------------------------------------------
// 5. Flow: real client source via the shared VM harness + mocked fetch
// ---------------------------------------------------------------------------
const tick = async (n = 30) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
async function waitFor(predicate, label = 'condition', tries = 300) {
  for (let i = 0; i < tries; i += 1) {
    if (await predicate()) return;
    await tick(2);
  }
  assert.fail(`timed out waiting for ${label}`);
}
function setAuth(h, { phase = 'signed_in', owner = true, blocked = false, locked = false, legacy = false } = {}) {
  const a = h.api.state.auth;
  a.phase = phase; a.blocked = blocked; a.locked = locked;
  a.user = phase === 'signed_in' ? (legacy ? { id: 'u-legacy' } : { id: 'u-owner', isInstanceOwner: owner }) : null;
}
function envelope(view = RICH) { return { ok: true, schema: 'shall.budgetForecast.api.v1', view }; }

function flowHarness(options = {}) {
  let response = options.response === undefined ? envelope() : options.response;
  const h = createHarness({
    url: '/v3?workspaceId=w1&experience=chat&view=chat&projectId=p1&conversationId=c1',
    projects: options.projects,
    onFetch: ({ pathname, method, u }) => {
      if (pathname === ROUTE) {
        if (method !== 'GET') return { httpStatus: 405, body: { ok: false, code: 'budget_forecast/method-not-allowed' } };
        if (typeof options.viewForProject === 'function') return envelope(options.viewForProject(u.searchParams.get('projectId')));
        return response;
      }
      return undefined;
    },
  });
  const fetchDetails = [];
  const originalFetch = h.context.fetch;
  h.context.fetch = async (path, opts = {}) => {
    fetchDetails.push({ path: String(path), opts });
    return originalFetch(path, opts);
  };
  const forecastCalls = () => h.calls.filter((c) => c.path.startsWith(ROUTE));
  const forecastFetches = () => fetchDetails.filter((d) => d.path.startsWith(ROUTE));
  const setResponse = (next) => { response = next; };
  const ui = () => vm.runInContext('budgetForecastUi', h.context);
  const body = () => h.getElement('#bf-body').innerHTML;
  const viewHtml = () => h.getElement('#v3-view').innerHTML;
  return { h, fetchDetails, forecastCalls, forecastFetches, setResponse, ui, body, viewHtml };
}
function clickRefresh(h) {
  const target = { dataset: { bfRefresh: '1' }, closest: () => target };
  h.api.handleViewClick({ target, target, preventDefault() {} });
}
async function bootOwner(h) {
  setAuth(h, { phase: 'signed_in', owner: true });
  const booted = await h.api.bootNavigation();
  assert.equal(booted, true, 'chat route booted');
  await tick(20);
}
async function openSettings(h) {
  const result = await h.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  assert.equal(result.changed, true, 'navigation changed');
  assert.equal(h.api.state.view, 'settings');
  await tick(30);
}

test('W844 flow: Settings open sends exactly one owner GET; Refresh sends exactly one more; no polling; search re-render does not re-fetch', async () => {
  const f = flowHarness();
  await bootOwner(f.h);
  assert.equal(f.forecastCalls().length, 0, 'chat boot does not read the budget forecast');

  await openSettings(f.h);
  await waitFor(() => f.forecastCalls().length === 1 && f.ui().loading === false, 'first budget forecast load');
  assert.equal(f.forecastCalls().length, 1, 'exactly one GET on Settings open');
  const d = f.forecastFetches()[0];
  assert.equal(d.opts.method, 'GET');
  assert.equal(d.opts.cache, 'no-store');
  assert.equal(d.opts.credentials, 'same-origin');
  assert.equal(d.path, `${ROUTE}?projectId=p1`);
  assert.equal(f.forecastCalls()[0].method, 'GET');
  assert.equal(f.h.calls.some((c) => c.path.startsWith(ROUTE) && c.method !== 'GET'), false, 'no mutation on open');

  assert.ok(f.viewHtml().includes('data-bf="section"'), 'card mounted in the rendered Settings view');
  assert.ok(f.viewHtml().includes('Budget &amp; hard limits') || f.viewHtml().includes('Budget & hard limits'));
  assert.ok(f.viewHtml().includes('data-v7-section="budget"'), 'still inside the existing V7 budget section');
  assert.match(f.body(), /data-bf="view"/);
  assert.match(f.body(), /data-bf-availability="ok"/);
  assert.match(f.body(), /data-bf-forecast="1"/);
  assert.ok(f.body().includes('advisory only — no automatic stop'));
  assert.equal(f.ui().loaded, true);
  assert.equal(f.ui().view.schema, 'shall.budgetForecast.api.v1');

  // No polling: nothing more arrives after an idle window.
  await tick(80);
  assert.equal(f.forecastCalls().length, 1, 'no timer-driven budget forecast GET');

  clickRefresh(f.h);
  await waitFor(() => f.forecastCalls().length === 2 && f.ui().loading === false, 'Refresh load');
  assert.equal(f.forecastCalls().length, 2, 'Refresh adds exactly one GET');
  assert.equal(f.forecastFetches()[1].opts.cache, 'no-store');
  assert.equal(f.forecastCalls()[1].method, 'GET');
  assert.match(f.body(), /data-bf="view"/);

  await tick(80);
  assert.equal(f.forecastCalls().length, 2, 'no polling after Refresh');

  // Settings re-render (search / tab / card) uses current state and never re-fetches.
  vm.runInContext('setSettingsSearchQuery("v7 controls"); renderSettings();', f.h.context);
  await tick(30);
  assert.equal(f.forecastCalls().length, 2, 'search re-render does not re-fetch the budget forecast');

  // Refresh is a text-labelled keyboard button, and Arabic carries lang/dir.
  const enSection = vm.runInContext('budgetForecastSectionHtml()', f.h.context);
  assert.ok(enSection.includes('id="v3-budget-forecast"'));
  assert.ok(enSection.includes('type="button"'));
  assert.ok(enSection.includes('data-bf-refresh="1"'));
  assert.ok(enSection.includes('>Refresh</button>'));
  assert.ok(enSection.includes('aria-label="Refresh budget forecast"'));
  assert.ok(enSection.includes('Read-only'));
  assert.equal(/data-bf-refresh="1"[^>]*disabled/.test(enSection), false, 'Refresh is enabled for an allowed, idle owner');
  assert.ok(f.body().includes('aria-live="polite"') === false, 'aria-live lives on the section body, not the view html');
  assert.equal(f.h.getElement('#bf-body').getAttribute('aria-busy'), 'false');
  f.h.document.documentElement.lang = 'ar';
  const arSection = vm.runInContext('budgetForecastSectionHtml()', f.h.context);
  assert.ok(arSection.includes('lang="ar" dir="rtl"'));
  assert.ok(arSection.includes('توقّع الميزانية'));
  assert.ok(arSection.includes('تحديث'));
  assert.ok(arSection.includes('للقراءة فقط'));
  assert.equal(arSection.includes('>Refresh</button>'), false, 'Arabic button is labelled in Arabic');
  f.h.document.documentElement.lang = 'en';
});

test('W844 flow: blocked sessions (non-owner, signed out, locked, pending, no project) send NO GET', async () => {
  const f = flowHarness();
  await bootOwner(f.h);
  assert.equal(f.forecastCalls().length, 0);

  setAuth(f.h, { phase: 'signed_in', owner: false });
  let ok = await vm.runInContext('loadBudgetForecast({ reason: "view-open" })', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.forecastCalls().length, 0, 'non-owner sends no request');
  assert.match(f.body(), /data-bf-blocked="non_owner"/);
  assert.match(f.body(), /not the instance owner/);

  setAuth(f.h, { phase: 'signed_out', blocked: true });
  ok = await vm.runInContext('loadBudgetForecast({ reason: "view-open" })', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.forecastCalls().length, 0, 'signed-out sends no request');
  assert.match(f.body(), /data-bf-blocked="signed_out"/);

  setAuth(f.h, { phase: 'signed_in', owner: true, locked: true });
  ok = await vm.runInContext('loadBudgetForecast({ reason: "view-open" })', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.forecastCalls().length, 0, 'locked session sends no request');
  assert.match(f.body(), /data-bf-blocked="signed_out"/);

  setAuth(f.h, { phase: 'pending' });
  ok = await vm.runInContext('loadBudgetForecast({ reason: "view-open" })', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.forecastCalls().length, 0, 'pending session sends no request');
  assert.match(f.body(), /data-bf-blocked="checking"/);

  setAuth(f.h, { phase: 'signed_in', owner: true });

  // The legacy local single owner is still allowed by the existing owner UI gate.
  setAuth(f.h, { phase: 'local' });
  ok = await vm.runInContext('loadBudgetForecast({ reason: "view-open" })', f.h.context);
  assert.equal(ok, true);
  await tick(10);
  assert.equal(f.forecastCalls().length, 1, 'legacy local owner reads');
  assert.match(f.body(), /data-bf="view"/);

  // Older signed-in runtime without the additive isInstanceOwner flag stays owner.
  setAuth(f.h, { phase: 'signed_in', owner: true, legacy: true });
  ok = await vm.runInContext('loadBudgetForecast({ reason: "view-open" })', f.h.context);
  assert.equal(ok, true);
  await tick(10);
  assert.equal(f.forecastCalls().length, 2);
});

test('W844 flow: no selected project blocks the card without any fetch', async () => {
  const h = createHarness({ url: '/v3?workspaceId=w1&experience=chat&view=chat&projectId=p1&conversationId=c1' });
  await bootOwner(h);
  const cleared = await h.api.navigateAction({ type: 'switchProject', projectId: null, source: 'test' });
  assert.equal(cleared.changed, true, 'project cleared');
  assert.equal(h.api.state.projectId, null);
  const before = h.calls.filter((c) => c.path.startsWith(ROUTE)).length;
  const ok = await vm.runInContext('loadBudgetForecast({ reason: "view-open" })', h.context);
  assert.equal(ok, false);
  assert.equal(h.calls.filter((c) => c.path.startsWith(ROUTE)).length, before, 'no project sends no forecast GET');
  const body = h.getElement('#bf-body').innerHTML;
  assert.match(body, /data-bf-blocked="no_project"/);
  assert.match(body, /Select a project/);
});

test('W844 flow: a non-owner Settings open does not send a budget-forecast GET (existing V7 owner gate first)', async () => {
  const f = flowHarness();
  setAuth(f.h, { phase: 'signed_in', owner: false });
  const booted = await f.h.api.bootNavigation();
  assert.equal(booted, true);
  await tick(20);
  await openSettings(f.h);
  await tick(40);
  assert.equal(f.forecastCalls().length, 0, 'non-owner never fetches the budget forecast');
  assert.ok(f.viewHtml().includes('data-v7-blocked="1"'), 'existing V7 owner-only block remains');
  assert.equal(f.ui().blocked, 'non_owner');
});

test('W844 flow: 404/503 shape errors stay section-local and Refresh recovers with one more GET', async () => {
  const f = flowHarness({ response: { httpStatus: 404, body: { ok: false, error: 'project not found', code: 'budget_forecast/project_not_found' } } });
  await bootOwner(f.h);
  await openSettings(f.h);
  await waitFor(() => f.forecastCalls().length === 1 && f.ui().loaded && !f.ui().loading, '404 forecast load');

  const page = f.viewHtml();
  assert.ok(page.includes('Budget &amp; hard limits') || page.includes('Budget & hard limits'), 'existing budget section remains');
  assert.ok(page.includes('data-v7-section="budget"'), 'existing budget ledger section rendered');
  assert.equal(page.includes('Could not load this view'), false, 'no page-level error state');
  const errBody = f.body();
  assert.match(errBody, /data-bf-error="1"/);
  assert.match(errBody, /data-bf-error-status="404"/);
  assert.match(errBody, /data-bf-error-code="budget_forecast\/project_not_found"/);
  assert.match(errBody, /selected project was not found/);
  assert.equal(errBody.includes('data-bf="view"'), false);
  assert.equal(f.ui().view, null);

  // Retry hits 503: still section-local, still no numbers.
  f.setResponse({ httpStatus: 503, body: { ok: false, error: 'budget forecast source unavailable', code: 'budget_forecast/source_unavailable' } });
  clickRefresh(f.h);
  await waitFor(() => f.forecastCalls().length === 2 && f.ui().loaded && !f.ui().loading, '503 forecast load');
  assert.match(f.body(), /data-bf-error-status="503"/);
  assert.match(f.body(), /budget source is unavailable \(HTTP 503\)/);
  assert.equal(f.body().includes('data-bf="view"'), false);
  assert.ok(f.viewHtml().includes('data-v7-section="budget"'));

  // Recovery on explicit Refresh.
  f.setResponse(envelope());
  clickRefresh(f.h);
  await waitFor(() => f.forecastCalls().length === 3 && f.ui().loaded && !f.ui().loading && Boolean(f.ui().view), 'recovered forecast load');
  assert.match(f.body(), /data-bf="view"/);
  assert.match(f.body(), /data-bf-availability="ok"/);
  assert.equal(f.body().includes('data-bf-error'), false);
  assert.equal(f.forecastCalls().length, 3);
});

test('W844 flow: an unexpected-shape 200 is a section-local unavailable error and Refresh recovers', async () => {
  const f = flowHarness({ response: { ok: true, schema: 'shall.budgetForecast.api.v1', view: { schema: 'shall.budgetForecast.api.v1', availability: { status: 'nonsense' } } } });
  await bootOwner(f.h);
  await openSettings(f.h);
  await waitFor(() => f.forecastCalls().length === 1 && f.ui().loaded && !f.ui().loading, 'shape-error load');
  assert.match(f.body(), /data-bf-error="1"/);
  assert.match(f.body(), /data-bf-error-code="ui\/unexpected-shape"/);
  assert.match(f.body(), /did not match shall.budgetForecast.api.v1/);
  assert.equal(f.ui().view, null);
  f.setResponse(envelope());
  clickRefresh(f.h);
  await waitFor(() => f.forecastCalls().length === 2 && Boolean(f.ui().view), 'shape recovery');
  assert.match(f.body(), /data-bf="view"/);
});

test('W844 flow: a project switch reloads the Settings view for the new projectId; a mismatched loaded view is stale, never shown', async () => {
  const projects = [
    { id: 'p1', workspaceId: 'w1', name: 'Alpha One' },
    { id: 'p2', workspaceId: 'w1', name: 'Alpha Two' },
  ];
  const viewForProject = (projectId) => {
    const v = clone(RICH);
    v.scope = { ...v.scope, projectId };
    v.query = { ...v.query, projectId };
    return v;
  };
  const f = flowHarness({ projects, viewForProject });
  await bootOwner(f.h);
  await openSettings(f.h);
  await waitFor(() => f.forecastCalls().length === 1 && f.ui().loading === false && Boolean(f.ui().view), 'initial p1 load');
  assert.match(f.forecastFetches()[0].path, /projectId=p1$/);
  assert.ok(f.body().includes('data-bf-scope-project="1"><code dir="ltr">p1</code>'));

  // Defensive stale guard: a loaded view recorded for another project is
  // never painted as if it were the current project's numbers.
  vm.runInContext('budgetForecastUi.loadedProjectId = "p0"; paintBudgetForecast();', f.h.context);
  const staleBody = f.body();
  assert.match(staleBody, /data-bf-stale="1"/);
  assert.ok(staleBody.includes('Project changed'));
  assert.equal(staleBody.includes('data-bf="view"'), false, 'stale numbers are hidden');
  vm.runInContext('budgetForecastUi.loadedProjectId = "p1"; paintBudgetForecast();', f.h.context);
  assert.equal(f.forecastCalls().length, 1, 'stale painting does not fetch');

  // A real project selection re-opens the Settings view: one GET for the new
  // project only (the route change reloads the view loaders).
  const switched = await f.h.api.navigateAction({ type: 'switchProject', projectId: 'p2', source: 'test' });
  assert.equal(switched.changed, true, 'project switch changed the route');
  assert.equal(f.h.api.state.view, 'settings', 'still on the Settings view');
  await waitFor(() => f.forecastCalls().length === 2 && f.ui().loadedProjectId === 'p2' && !f.ui().loading, 'p2 view reload');
  assert.match(f.forecastFetches()[1].path, /projectId=p2$/);
  assert.match(f.body(), /data-bf="view"/);
  assert.ok(f.body().includes('data-bf-scope-project="1"><code dir="ltr">p2</code>'));
  assert.equal(f.body().includes('data-bf-stale'), false);
  await tick(40);
  assert.equal(f.forecastCalls().length, 2, 'exactly one additional GET for the project switch');
});

test('W844 flow: the budget forecast makes only GETs, never calls a mutation, and has no timer of its own', async () => {
  const f = flowHarness();
  await bootOwner(f.h);
  await openSettings(f.h);
  await waitFor(() => f.forecastCalls().length === 1 && !f.ui().loading, 'load');
  clickRefresh(f.h);
  await waitFor(() => f.forecastCalls().length === 2 && !f.ui().loading, 'refresh');
  for (const c of f.forecastCalls()) assert.equal(c.method, 'GET');
  assert.equal(f.forecastFetches().every((d) => d.opts.method === 'GET'), true);
  assert.equal(f.forecastFetches().every((d) => d.opts.cache === 'no-store' && d.opts.credentials === 'same-origin'), true);
  assert.equal(f.h.calls.some((c) => c.path.startsWith(ROUTE) && c.method !== 'GET'), false, 'no POST/PUT/PATCH/DELETE to the forecast route');
  // The only body baked into the block is read-only rendering: no mutation endpoints exist in it.
  for (const verb of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.equal(new RegExp(`['"\`]${verb}['"\`]`).test(PURE_BLOCK), false, `no ${verb} method literal in the block`);
  }
});
