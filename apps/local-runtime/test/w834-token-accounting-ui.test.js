// W834 — read-only token accounting card inside the existing Outcome Economics view.
//
// Part 1 slices the real W834 renderer block from v3-client.js and evaluates it
// with tiny deterministic stubs (pure HTML assertions; no network, no browser).
// Part 2 drives the real client source through the shared VM harness with a
// mocked fetch boundary: owner/session gate, one GET on view open, one more on
// Refresh, and section-local error handling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createHarness } from './_v3-client-harness.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const BLOCK_START = '// W834-TOKEN-ACCOUNTING-UI-BEGIN';
const BLOCK_END = '// W834-TOKEN-ACCOUNTING-UI-END';
const START = SOURCE.indexOf(BLOCK_START);
const END = SOURCE.indexOf(BLOCK_END);
assert.ok(START >= 0 && END > START, 'W834 renderer block markers exist');
const PURE_BLOCK = SOURCE.slice(START, END + BLOCK_END.length);

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}
function pureExports() {
  const context = vm.createContext({
    esc,
    v7FmtInt: (value) => {
      const n = Number(value);
      return Number.isFinite(n) ? Math.trunc(n).toLocaleString('en-US') : 'not reported';
    },
  });
  vm.runInContext(
    `${PURE_BLOCK}\n;globalThis.__w834 = { oeTokenAccountingViewHtml, oeTokenAccountingEnvelopeView, oeTaText, oeTaErrorHtml, oeTaBlockedHtml };`,
    context,
    { filename: 'w834-pure-renderer.js' },
  );
  return context.__w834;
}
const PURE = pureExports();
const clone = (value) => JSON.parse(JSON.stringify(value));

// ---------------------------------------------------------------------------
// Fixtures shaped exactly like the w833 `shall.tokenAccounting.api.v1` view.
// ---------------------------------------------------------------------------
const COVERAGE_FIELDS = ['inputTokens', 'outputTokens', 'totalTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'reasoningTokens', 'expandedTotalTokens'];
function coverage(recordsWithValue, records) {
  const out = {};
  for (const field of COVERAGE_FIELDS) {
    const counted = ['inputTokens', 'outputTokens', 'totalTokens'].includes(field) ? recordsWithValue : 0;
    out[field] = { recordsWithValue: counted, recordsWithoutValue: records - counted, available: counted > 0 };
  }
  return out;
}
function bucket(records, inputTokens, outputTokens, totalTokens) {
  return {
    records, byProvenance: { measured: records, estimated: 0, unavailable: 0 },
    inputTokens, outputTokens, totalTokens,
    expandedTotalTokens: null, cachedInputTokens: null, cacheWriteInputTokens: null, reasoningTokens: null,
    recordsWithoutTokenCounts: 0, recordsWithExpandedTotal: 0,
    fieldCoverage: coverage(records, records),
  };
}

function richView() {
  const measured = bucket(5, 1000, 500, 1500);
  const estimated = bucket(2, 50, 20, 70);
  const unavailable = {
    records: 3, byProvenance: { measured: 0, estimated: 0, unavailable: 3 },
    inputTokens: null, outputTokens: null, totalTokens: null,
    expandedTotalTokens: null, cachedInputTokens: null, cacheWriteInputTokens: null, reasoningTokens: null,
    recordsWithoutTokenCounts: 3, recordsWithExpandedTotal: 0, fieldCoverage: coverage(0, 3),
  };
  const combined = {
    records: 10, byProvenance: { measured: 5, estimated: 2, unavailable: 3 },
    inputTokens: 1050, outputTokens: 520, totalTokens: 1570,
    expandedTotalTokens: null, cachedInputTokens: null, cacheWriteInputTokens: null, reasoningTokens: null,
    recordsWithoutTokenCounts: 3, recordsWithExpandedTotal: 0, fieldCoverage: coverage(7, 10),
  };
  return {
    schema: 'shall.tokenAccounting.api.v1',
    generatedAt: '2026-12-26T06:00:00.000Z',
    scope: { projectId: 'p1', workspaceId: 'w1' },
    window: { from: '2026-11-26T06:00:00.000Z', to: '2026-12-26T06:00:00.000Z', windowDays: 30, field: 'recordedAt', bounds: 'inclusive' },
    source: {
      table: 'resource_usage', totalRows: 12, usableRows: 12, invalidRows: 0, totalRowsInWindow: 10, includedRows: 10,
      truncated: false, rowsOutsideWindow: 2,
      excluded: { beforeFrom: 2, afterTo: 0, afterCutoff: 0, undated: 0 },
    },
    recordsWithCounts: 7,
    recordsWithoutTokenCounts: 3,
    provenance: { measured: 5, estimated: 2, unavailable: 3 },
    provenanceSemantics: {
      providerReported: false, appRecorded: true,
      measured: 'numeric token counts recorded on a resource_usage row; NOT provider-verified',
      estimated: 'cost_class local_estimated',
      unavailable: 'cost_class unavailable or no token counts recorded',
      note: 'No provider API or invoice was consulted.',
    },
    totals: {
      records: 10, byProvenance: { measured: 5, estimated: 2, unavailable: 3 },
      measured, estimated, unavailable, combined,
      overlapRiskRecords: 0, warnings: {},
    },
    fieldCoverage: coverage(7, 10),
    groups: {
      byProvider: [{
        key: 'openai', records: 5, byProvenance: { measured: 5, estimated: 0, unavailable: 0 },
        measured, estimated: { ...estimated, records: 0 },
        combined: { records: 5, recordsWithoutTokenCounts: 0, totalTokens: 1500 },
      }],
      byDevice: [{ key: 'unknown', records: 10, measured, estimated, combined }],
      byPeriod: Array.from({ length: 8 }, (_, i) => ({
        key: `2026-12-${String(i + 1).padStart(2, '0')}`,
        records: 1,
        measured: bucket(1, 10, 5, 15), estimated: { ...estimated, records: 0 },
        combined: { records: 1, recordsWithoutTokenCounts: 0, totalTokens: 15 },
      })),
    },
    tokensPerSuccessfulTask: {
      status: 'insufficient_data', value: null,
      insufficientReasons: ['no_successful_tasks', 'no_measured_token_counts'],
    },
    limitations: ['Provider token fields differ by vendor and API version; defaults are a convention, not live verification.'],
    notes: ['No provider token usage recorded for this window.'],
  };
}

function emptyView() {
  const v = richView();
  const zero = { records: 0, byProvenance: { measured: 0, estimated: 0, unavailable: 0 }, inputTokens: 0, outputTokens: 0, totalTokens: 0, expandedTotalTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, reasoningTokens: 0, recordsWithoutTokenCounts: 0, recordsWithExpandedTotal: 0, fieldCoverage: coverage(0, 0) };
  v.source = { table: 'resource_usage', totalRows: 0, totalRowsInWindow: 0, includedRows: 0, truncated: false, rowsOutsideWindow: 0, excluded: { beforeFrom: 0, afterTo: 0, afterCutoff: 0, undated: 0 } };
  v.recordsWithCounts = 0; v.recordsWithoutTokenCounts = 0;
  v.provenance = { measured: 0, estimated: 0, unavailable: 0 };
  v.totals = { records: 0, byProvenance: { measured: 0, estimated: 0, unavailable: 0 }, measured: zero, estimated: zero, unavailable: zero, combined: zero, overlapRiskRecords: 0, warnings: {} };
  v.fieldCoverage = coverage(0, 0);
  v.groups = { byTask: [], byStatus: [], byProvider: [], byModel: [], byDevice: [], byOverhead: [], byTaskType: [], byStage: [], byAgent: [], byPeriod: [] };
  v.tokensPerSuccessfulTask = { status: 'insufficient_data', value: null, insufficientReasons: ['no_successful_tasks', 'no_measured_token_counts'] };
  v.notes = ['No provider token usage recorded'];
  return v;
}

function metricHtml(html, field, provenance) {
  const marker = `data-oe-ta-metric="${field}" data-oe-ta-provenance="${provenance}"`;
  const at = html.indexOf(marker);
  assert.ok(at >= 0, `metric ${provenance}:${field} exists`);
  const start = html.lastIndexOf('<div', at);
  const end = html.indexOf('</div>', at);
  return html.slice(start, end + 6);
}

// ---------------------------------------------------------------------------
// 1. Static contracts
// ---------------------------------------------------------------------------
test('W834 static: card is mounted in the existing Outcome Economics view, one GET site, no timer, CSS responsive/token-only', () => {
  assert.ok(SOURCE.includes('// W834-TOKEN-ACCOUNTING-UI-BEGIN'), 'renderer block marker present');
  assert.ok(SOURCE.includes("const OE_TOKEN_ACCOUNTING_PATH = '/api/v1/outcome-economics/token-accounting';"));
  assert.ok(SOURCE.includes('const OE_TOKEN_ACCOUNTING_API_SCHEMA = \'shall.tokenAccounting.api.v1\';'));
  assert.ok(SOURCE.includes('${oeTokenAccountingSectionHtml()}'), 'the card is rendered inside loadOutcomes');
  assert.ok(SOURCE.includes("void loadOutcomeTokenAccounting({ reason: 'view-open' });"), 'view open triggers a load after paint');
  assert.ok(SOURCE.includes('if (t.dataset && t.dataset.oeTaRefresh !== undefined) { refreshOutcomeTokenAccounting().catch(() => {}); return; }'), 'Refresh is wired through the delegated view click handler');

  assert.equal(PURE_BLOCK.includes('setInterval'), false, 'no interval in the token accounting block');
  assert.equal(PURE_BLOCK.includes('setTimeout'), false, 'no timeout/timer in the token accounting block');
  assert.equal((PURE_BLOCK.match(/api\(OE_TOKEN_ACCOUNTING_PATH/g) || []).length, 1, 'exactly one token-accounting GET site');
  assert.ok(PURE_BLOCK.includes("method: 'GET'"));
  assert.ok(PURE_BLOCK.includes("cache: 'no-store'"));
  assert.ok(PURE_BLOCK.includes("credentials: 'same-origin'"));
  assert.equal(/https?:\/\//.test(PURE_BLOCK), false, 'no external URL in the renderer block');

  // No hardcoded or read DSH session/turn usage; only the app ledger is shown.
  for (const forbidden of ['75040553', '75,000,000', '75M', 'session.v4.jsonl', '.dsh/sessions', '~/.dsh']) {
    assert.equal(PURE_BLOCK.includes(forbidden), false, `block does not contain ${forbidden}`);
  }
  assert.ok(PURE_BLOCK.includes('Vanthor app-recorded usage only'), 'scope copy excludes harness/model-turn usage');

  // Owner/session gate mirrors the existing Outcome Economics access helpers.
  assert.ok(PURE_BLOCK.includes('function outcomeTokenAccountingAccess()'));
  assert.ok(PURE_BLOCK.includes('if (!authContentAllowed()) return { allowed: false, reason: \'signed_out\' };'));
  assert.ok(PURE_BLOCK.includes('if (!ownerOnlyUiAllowed()) return { allowed: false, reason: \'non_owner\' };'));
  assert.ok(PURE_BLOCK.includes("if (a.phase === 'local') return { allowed: true, reason: 'local_owner' };"));
  assert.ok(PURE_BLOCK.includes("if (a.phase === 'pending') return { allowed: false, reason: 'checking' };"));

  // The ambiguous mixed-provenance token sum is no longer presented as a total.
  assert.ok(SOURCE.includes('The mixed-provenance in/out token sums are superseded by the provenance-separated <a href="#oe-ta-section">Token accounting</a> section below.'));
  assert.equal(SOURCE.includes('Tokens: ${esc(a.usage.tokensInput)} in'), false, 'legacy ambiguous in/out token line removed');

  // CSS: theme variables only, logical properties, mobile breakpoint.
  const cssStart = CSS.indexOf('W834 — Token accounting');
  assert.ok(cssStart > 0, 'W834 CSS block present');
  const cssBlock = CSS.slice(cssStart);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(cssBlock), false, 'no literal colours');
  assert.equal(cssBlock.includes('url(') || cssBlock.includes('@import'), false, 'no external assets');
  assert.ok(cssBlock.includes('.oe-ta-kpis'));
  assert.ok(cssBlock.includes('padding-inline-start'));
  assert.ok(cssBlock.includes('text-align: start'));
  assert.ok(cssBlock.includes('@media (max-width: 620px)'));
});

test('W834 pure: envelope validation requires ok:true, the API schema and a view object', () => {
  const view = richView();
  assert.equal(PURE.oeTokenAccountingEnvelopeView({ ok: true, schema: 'shall.tokenAccounting.api.v1', view }).schema, 'shall.tokenAccounting.api.v1');
  assert.equal(PURE.oeTokenAccountingEnvelopeView({ ok: true, schema: 'shall.other.v1', view }), null);
  assert.equal(PURE.oeTokenAccountingEnvelopeView({ ok: false, schema: 'shall.tokenAccounting.api.v1', view }), null);
  assert.equal(PURE.oeTokenAccountingEnvelopeView({ ok: true, schema: 'shall.tokenAccounting.api.v1', view: null }), null);
  assert.equal(PURE.oeTokenAccountingEnvelopeView({ ok: true, schema: 'shall.tokenAccounting.api.v1', view: { ...view, schema: 'x' } }), null);
  assert.equal(PURE.oeTokenAccountingEnvelopeView(null), null);
});

// ---------------------------------------------------------------------------
// 2. Pure renderer: rich view / window / counts / provenance
// ---------------------------------------------------------------------------
test('W834 pure: window, source, counts and provenance-separated token totals are rendered', () => {
  const html = PURE.oeTokenAccountingViewHtml(richView(), { locale: 'en' });
  assert.ok(html.includes('data-oe-ta="view"'));
  assert.ok(html.includes('data-oe-ta-window-from="1"'));
  assert.ok(html.includes('2026-11-26T06:00:00.000Z'));
  assert.ok(html.includes('2026-12-26T06:00:00.000Z'));
  assert.ok(html.includes('data-oe-ta-window-days="1">30<'));
  assert.ok(html.includes('data-oe-ta-generated-at="1"'));
  assert.ok(html.includes('data-oe-ta-source-table="1"><code dir="ltr">resource_usage</code>'));
  assert.ok(html.includes('data-oe-ta-total-rows="1">12<'));
  assert.ok(html.includes('data-oe-ta-total-rows-window="1">10<'));
  assert.ok(html.includes('data-oe-ta-usable-rows="1">12<'));
  assert.ok(html.includes('data-oe-ta-invalid-rows="1">0<'));
  assert.ok(html.includes('data-oe-ta-included-rows="1">10<'));
  assert.ok(html.includes('data-oe-ta-truncated-flag="1">no<'));
  assert.ok(html.includes('data-oe-ta-records-with-counts="1">7<'));
  assert.ok(html.includes('data-oe-ta-records-without-counts="1">3<'));
  assert.ok(html.includes('data-oe-ta-provenance-count="measured">measured 5<'));
  assert.ok(html.includes('data-oe-ta-provenance-count="estimated">estimated 2<'));
  assert.ok(html.includes('data-oe-ta-provenance-count="unavailable">unavailable 3<'));

  const measuredInput = metricHtml(html, 'inputTokens', 'measured');
  assert.ok(measuredInput.includes('data-oe-ta-value="1">1,000<'));
  assert.ok(measuredInput.includes('recorded on 5 of 5 records'));
  assert.ok(metricHtml(html, 'outputTokens', 'measured').includes('500'));
  assert.ok(metricHtml(html, 'totalTokens', 'measured').includes('1,500'));
  assert.ok(metricHtml(html, 'inputTokens', 'estimated').includes('50'));
  assert.ok(metricHtml(html, 'outputTokens', 'estimated').includes('20'));
  assert.ok(metricHtml(html, 'totalTokens', 'estimated').includes('70'));
  // The combined bucket stays visibly separate and is labelled "display only".
  const combinedBlock = html.slice(html.indexOf('data-oe-ta-bucket="combined"'));
  assert.ok(combinedBlock.includes('display only'));
  assert.ok(combinedBlock.includes('data-oe-ta-provenance="combined"'));
  assert.ok(metricHtml(html, 'totalTokens', 'combined').includes('1,570'));
  assert.ok(html.includes('Total tokens = reported input + reported output'));
  assert.ok(html.includes('provider-reported: no'), 'measured is not presented as provider-reported');
  assert.ok(html.includes('app-recorded: yes'));
  assert.ok(html.includes('No provider API or invoice was consulted.'));
});

test('W834 pure: empty ledger renders the exact 0-row message and no metric grid', () => {
  const html = PURE.oeTokenAccountingViewHtml(emptyView(), { locale: 'en' });
  assert.ok(html.includes('data-oe-ta-empty="1"'));
  assert.ok(html.includes('No provider token usage recorded (0 rows)'));
  assert.equal(html.includes('data-oe-ta-metric='), false, 'empty ledger renders no zero chart/metric cells');
  assert.equal(html.includes('data-oe-ta-bucket='), false, 'empty ledger renders no provenance token buckets');
  assert.ok(html.includes('data-oe-ta-window-days="1">30<'), 'window still shown for an empty ledger');
  assert.ok(html.includes('data-oe-ta-included-rows="1">0<'));
});

test('W834 pure: an empty window over scanned rows says 0 of N and does not claim an empty database', () => {
  const v = emptyView();
  v.source.totalRows = 4;
  v.source.totalRowsInWindow = 0;
  v.source.rowsOutsideWindow = 4;
  const html = PURE.oeTokenAccountingViewHtml(v, { locale: 'en' });
  assert.ok(html.includes('data-oe-ta-empty-window="1"'));
  assert.ok(html.includes('No usage rows in this window (0 of 4 scanned rows included).'));
  assert.equal(html.includes('No provider token usage recorded (0 rows)'), false);
  assert.equal(html.includes('data-oe-ta-metric='), false);
});

test('W834 pure: rows without any token counts are reported, never turned into zero tokens', () => {
  const v = richView();
  v.recordsWithCounts = 0;
  v.recordsWithoutTokenCounts = 10;
  v.totals.measured = { ...v.totals.measured, inputTokens: null, outputTokens: null, totalTokens: null, recordsWithoutTokenCounts: 5, fieldCoverage: coverage(0, 5) };
  const html = PURE.oeTokenAccountingViewHtml(v, { locale: 'en' });
  assert.ok(html.includes('data-oe-ta-no-counts="1"'));
  assert.ok(html.includes('No token counts recorded.'));
  assert.ok(html.includes('unavailable — not zero'));
  assert.equal(html.includes('data-oe-ta-metric='), false, 'no fake zero metric grid when no row carries counts');
});

// ---------------------------------------------------------------------------
// 3. Pure renderer: null cached/reasoning, coverage, real zeros
// ---------------------------------------------------------------------------
test('W834 pure: cached and reasoning tokens with no recorded value read "Unavailable — not recorded", not 0', () => {
  const v = richView();
  v.totals.measured.cachedInputTokens = null;
  v.totals.measured.reasoningTokens = null;
  v.totals.measured.fieldCoverage.cachedInputTokens = { recordsWithValue: 0, recordsWithoutValue: 5, available: false };
  v.totals.measured.fieldCoverage.reasoningTokens = { recordsWithValue: 0, recordsWithoutValue: 5, available: false };
  const html = PURE.oeTokenAccountingViewHtml(v, { locale: 'en' });
  for (const field of ['cachedInputTokens', 'reasoningTokens']) {
    const cell = metricHtml(html, field, 'measured');
    assert.ok(cell.includes('data-oe-ta-unavailable="1"'), `${field} marked unavailable`);
    assert.ok(cell.includes('Unavailable — not recorded'), `${field} carries the text status`);
    assert.ok(cell.includes('no record reports this field'));
    assert.equal(cell.includes('data-oe-ta-value'), false, `${field} has no numeric value rendered`);
  }
  // A cached value the ledger actually recorded is shown with its coverage.
  const withValue = richView();
  withValue.totals.measured.cachedInputTokens = 250;
  withValue.totals.measured.fieldCoverage.cachedInputTokens = { recordsWithValue: 2, recordsWithoutValue: 3, available: true };
  const htmlValue = PURE.oeTokenAccountingViewHtml(withValue, { locale: 'en' });
  const cached = metricHtml(htmlValue, 'cachedInputTokens', 'measured');
  assert.ok(cached.includes('data-oe-ta-value="1">250<'));
  assert.ok(cached.includes('recorded on 2 of 5 records'));
  assert.equal(cached.includes('data-oe-ta-unavailable'), false);

  // A genuine recorded zero is shown as 0 only when coverage says it was recorded.
  const realZero = richView();
  realZero.totals.measured.reasoningTokens = 0;
  realZero.totals.measured.fieldCoverage.reasoningTokens = { recordsWithValue: 1, recordsWithoutValue: 4, available: true };
  const zeroCell = metricHtml(PURE.oeTokenAccountingViewHtml(realZero, { locale: 'en' }), 'reasoningTokens', 'measured');
  assert.ok(zeroCell.includes('data-oe-ta-value="1">0<'));
  assert.equal(zeroCell.includes('data-oe-ta-unavailable'), false);

  // Ambiguous zero without coverage is never presented as measured zero.
  const ambiguous = richView();
  ambiguous.totals.measured.reasoningTokens = 0;
  delete ambiguous.totals.measured.fieldCoverage.reasoningTokens;
  delete ambiguous.fieldCoverage.reasoningTokens;
  const ambiguousCell = metricHtml(PURE.oeTokenAccountingViewHtml(ambiguous, { locale: 'en' }), 'reasoningTokens', 'measured');
  assert.ok(ambiguousCell.includes('data-oe-ta-unavailable="1"'));
  assert.equal(ambiguousCell.includes('data-oe-ta-value'), false);
});

test('W834 pure: a truncated source flags incompleteness and says the totals are not complete', () => {
  const v = richView();
  v.source.truncated = true;
  v.source.totalRows = 40;
  v.source.includedRows = 10;
  const html = PURE.oeTokenAccountingViewHtml(v, { locale: 'en' });
  assert.ok(html.includes('data-oe-ta-truncated="1"'));
  assert.ok(html.includes('data-oe-ta-truncated-flag="1">yes<'));
  assert.ok(html.includes('Truncated scan.'));
  assert.ok(html.includes('not complete'));
  assert.ok(html.includes('Showing 10 of 40.'));
});

// ---------------------------------------------------------------------------
// 4. Pure renderer: escaping, RTL, groups, success metric
// ---------------------------------------------------------------------------
test('W834 pure: hostile dynamic values are escaped everywhere (no raw markup)', () => {
  const v = richView();
  const poison = '<img src=x onerror="alert(1)">';
  const poisonScript = '<script>alert(2)</script>';
  v.scope.projectId = poison;
  v.scope.workspaceId = '"><svg/onload=alert(3)>';
  v.source.table = poisonScript;
  v.window.from = poison;
  v.generatedAt = poison;
  v.groups.byProvider[0].key = '"><svg onload=alert(4)>';
  v.groups.byPeriod[0].key = poison;
  v.limitations = [poison];
  v.notes = [poisonScript];
  v.provenanceSemantics.measured = '<b onmouseover=alert(5)>x</b>';
  v.provenanceSemantics.note = poison;
  v.tokensPerSuccessfulTask.insufficientReasons = [poison];
  v.window.windowDays = 30;
  const html = PURE.oeTokenAccountingViewHtml(v, { locale: 'en' });
  assert.equal(/<img/i.test(html), false, 'no raw img tag');
  assert.equal(/<script/i.test(html), false, 'no raw script tag');
  assert.equal(/<svg/i.test(html), false, 'no raw svg tag');
  assert.equal(/<b onmouseover/i.test(html), false, 'no raw b tag');
  assert.ok(html.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'));
  assert.ok(html.includes('&lt;script&gt;alert(2)&lt;/script&gt;'));

  // The section-blocked / error renderers escape too.
  const blocked = PURE.oeTaBlockedHtml('<img src=x onerror=1>', (key, en) => en);
  assert.ok(blocked.includes('data-oe-ta-blocked="&lt;img src=x onerror=1&gt;"'));
  const err = PURE.oeTaErrorHtml({ status: 500, code: '<img src=x>', message: '<script>x</script>' }, (key, en) => en);
  assert.equal(/<img/i.test(err), false);
  assert.equal(/<script/i.test(err), false);
});

test('W834 pure: Arabic locale is RTL and labelled in Arabic, EN locale stays English', () => {
  const ar = PURE.oeTokenAccountingViewHtml(richView(), { locale: 'ar' });
  assert.ok(ar.includes('lang="ar" dir="rtl"'));
  assert.ok(ar.includes('رموز الإدخال'));
  assert.ok(ar.includes('رموز الإخراج'));
  assert.ok(ar.includes('إجمالي الرموز'));
  assert.ok(ar.includes('غير متاح — غير مسجَّل'));
  assert.ok(ar.includes('النافذة الزمنية') === false, 'section title lives in the section header, not the view body');
  assert.equal(ar.includes('>Input tokens<'), false, 'Arabic locale does not fall back to the English label');
  assert.equal(ar.includes('Unavailable — not recorded'), false, 'Arabic locale localises the unavailable status');

  assert.equal(PURE.oeTaText('ar', 'sectionTitle', 'Token accounting'), 'محاسبة الرموز');
  assert.equal(PURE.oeTaText('en', 'sectionTitle', 'Token accounting'), 'Token accounting');
  const en = PURE.oeTokenAccountingViewHtml(richView(), { locale: 'en' });
  assert.ok(en.includes('Input tokens'));
  assert.equal(en.includes('dir="rtl"'), false);
});

test('W834 pure: group breakdown is bounded per dimension and unknown-only dimensions are not inferred', () => {
  const html = PURE.oeTokenAccountingViewHtml(richView(), { locale: 'en' });
  assert.ok(html.includes('data-oe-ta-groups="1"'));
  assert.ok(html.includes('data-oe-ta-group-dim="byProvider"'));
  assert.ok(html.includes('data-oe-ta-group-dim="byDevice"'));
  assert.ok(html.includes('showing 6 of 8'));
  assert.ok(html.includes('2026-12-06'));
  assert.equal(html.includes('2026-12-07'), false, 'the 7th group row is beyond the bound');
  assert.ok(html.includes('data-oe-ta-groups-unknown-note="1"'));
  assert.ok(html.includes('unknown-only'));
  assert.ok(html.includes('data-oe-ta-limitations="1"'));
  assert.ok(html.includes('Provider token fields differ by vendor'));
  assert.ok(html.includes('No provider token usage recorded for this window.'));

  const noGroups = richView();
  noGroups.groups = {};
  assert.ok(PURE.oeTokenAccountingViewHtml(noGroups, { locale: 'en' }).includes('data-oe-ta-groups-empty="1"'));
});

test('W834 pure: insufficient tokens-per-successful-task is not rendered as zero; ok values are rendered', () => {
  const html = PURE.oeTokenAccountingViewHtml(richView(), { locale: 'en' });
  assert.ok(html.includes('data-oe-ta-tps="insufficient_data"'));
  assert.ok(html.includes('insufficient data'));
  assert.ok(html.includes('no_successful_tasks'));
  assert.ok(html.includes('— not zero.'));
  const ok = richView();
  ok.tokensPerSuccessfulTask = { status: 'ok', value: 1234 };
  const okHtml = PURE.oeTokenAccountingViewHtml(ok, { locale: 'en' });
  assert.ok(okHtml.includes('data-oe-ta-tps="ok"'));
  assert.ok(okHtml.includes('1,234'));
});

test('W834 pure: an unknown view shape renders a section-local unavailable notice', () => {
  const html = PURE.oeTokenAccountingViewHtml(null, { locale: 'en' });
  assert.ok(html.includes('data-oe-ta-unavailable="1"'));
  assert.ok(html.includes('shall.tokenAccounting.api.v1'));
  assert.equal(html.includes('data-oe-ta-metric='), false);
});

// ---------------------------------------------------------------------------
// 5. Flow: real client source via the shared VM harness + mocked fetch
// ---------------------------------------------------------------------------
const tick = async (n = 30) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
async function waitFor(predicate, label = 'condition', tries = 300) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await tick(2);
  }
  assert.fail(`timed out waiting for ${label}`);
}
function analyticsFixture() {
  return {
    usage: { byCostClass: {}, records: 0, totalRetries: 0, recordsWithoutTokenCounts: 0, tokensInput: 0, tokensOutput: 0 },
    outcomes: { totalVerified: 0 }, paidCostPerVerifiedOutcome: null, paidCostBasis: 'basis', dataLimitations: { note: 'note' }, joins: null,
  };
}
function setAuth(h, { phase = 'signed_in', owner = true, blocked = false, locked = false } = {}) {
  const a = h.api.state.auth;
  a.phase = phase; a.blocked = blocked; a.locked = locked;
  a.user = phase === 'signed_in' ? { id: 'u-owner', isInstanceOwner: owner } : null;
}
function flowHarness(options = {}) {
  let tokenResponse = options.tokenResponse === undefined
    ? { ok: true, schema: 'shall.tokenAccounting.api.v1', view: richView() }
    : options.tokenResponse;
  const analytics = options.analyticsResponse || analyticsFixture();
  const h = createHarness({
    url: '/v3?workspaceId=w1&experience=chat&view=chat&projectId=p1&conversationId=c1',
    onFetch: ({ pathname }) => {
      if (pathname === '/api/v1/outcome-economics/analytics') return analytics;
      if (pathname === '/api/v1/outcome-economics/outcomes') return { outcomes: [] };
      if (pathname === '/api/v1/outcome-economics/usage') return { usage: [] };
      if (pathname === '/api/v1/outcome-economics/token-accounting') return tokenResponse;
      return undefined;
    },
  });
  const fetchDetails = [];
  const originalFetch = h.context.fetch;
  h.context.fetch = async (path, opts = {}) => {
    fetchDetails.push({ path: String(path), opts });
    return originalFetch(path, opts);
  };
  const tokenCalls = () => h.calls.filter((c) => c.path.startsWith('/api/v1/outcome-economics/token-accounting'));
  const tokenFetches = () => fetchDetails.filter((d) => d.path.startsWith('/api/v1/outcome-economics/token-accounting'));
  const setTokenResponse = (next) => { tokenResponse = next; };
  return { h, fetchDetails, tokenCalls, tokenFetches, setTokenResponse };
}
function clickRefresh(h) {
  const target = { dataset: { oeTaRefresh: '1' }, closest: () => target };
  h.api.handleViewClick({ target, target, preventDefault() {} });
}
async function bootChat(h) {
  setAuth(h, { phase: 'signed_in', owner: true });
  const booted = await h.api.bootNavigation();
  assert.equal(booted, true, 'chat route booted');
  await tick(20);
}
async function openOutcomes(h) {
  const result = await h.api.navigateAction({ type: 'navigate', view: 'outcomes', source: 'test' });
  assert.equal(result.changed, true, 'navigation changed');
  assert.equal(h.api.state.view, 'outcomes');
  await tick(30);
}
const uiOf = (h) => vm.runInContext('outcomeTokenAccountingUi', h.context);
const bodyOf = (h) => h.getElement('#oe-ta-body').innerHTML;
const viewOf = (h) => h.getElement('#v3-view').innerHTML;

test('W834 flow: opening Outcome Economics sends exactly one owner GET; Refresh sends exactly one more and does not re-read the other endpoints', async () => {
  const f = flowHarness();
  await bootChat(f.h);
  assert.equal(f.tokenCalls().length, 0, 'chat boot does not read token accounting');
  await openOutcomes(f.h);
  await waitFor(() => f.tokenCalls().length === 1 && !uiOf(f.h).loading, 'first token accounting load');

  const d = f.tokenFetches()[0];
  assert.equal(d.opts.method, 'GET');
  assert.equal(d.opts.cache, 'no-store');
  assert.equal(d.opts.credentials, 'same-origin');
  assert.match(d.path, /\/api\/v1\/outcome-economics\/token-accounting\?projectId=p1$/);
  assert.equal(d.path.includes('from=') || d.path.includes('to=') || d.path.includes('cutoff='), false, 'only projectId is sent (windowDays/until are server defaults)');
  assert.equal(f.tokenCalls()[0].method, 'GET');
  assert.ok(viewOf(f.h).includes('Outcome Economics'));
  assert.ok(viewOf(f.h).includes('data-oe-ta="section"'));
  assert.match(bodyOf(f.h), /data-oe-ta="view"/);
  assert.match(bodyOf(f.h), /data-oe-ta-metric="inputTokens"/);
  assert.match(bodyOf(f.h), /data-oe-ta-value="1">1,000</);

  const analyticsBefore = f.h.calls.filter((c) => c.path.startsWith('/api/v1/outcome-economics/analytics')).length;
  const outcomesBefore = f.h.calls.filter((c) => c.path.startsWith('/api/v1/outcome-economics/outcomes')).length;
  clickRefresh(f.h);
  await waitFor(() => f.tokenCalls().length === 2 && !uiOf(f.h).loading, 'Refresh load');
  assert.equal(f.tokenCalls().length, 2, 'Refresh adds exactly one GET');
  assert.equal(f.h.calls.filter((c) => c.path.startsWith('/api/v1/outcome-economics/analytics')).length, analyticsBefore, 'Refresh does not reload analytics');
  assert.equal(f.h.calls.filter((c) => c.path.startsWith('/api/v1/outcome-economics/outcomes')).length, outcomesBefore, 'Refresh does not reload outcomes');
  assert.equal(f.tokenFetches()[1].opts.cache, 'no-store');
  assert.match(bodyOf(f.h), /data-oe-ta="view"/);

  // No polling: nothing more arrives after waiting.
  await tick(60);
  assert.equal(f.tokenCalls().length, 2, 'no timer-driven token accounting requests');
});

test('W834 flow: the owner/session gate blocks non-owner, signed-out, locked and pending without any token fetch', async () => {
  const f = flowHarness();
  await bootChat(f.h);
  assert.equal(f.tokenCalls().length, 0);

  setAuth(f.h, { phase: 'signed_in', owner: false });
  let ok = await vm.runInContext('loadOutcomeTokenAccounting({ reason: "view-open" })', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.tokenCalls().length, 0, 'non-owner sends no request');
  assert.match(bodyOf(f.h), /data-oe-ta-blocked="non_owner"/);
  assert.match(bodyOf(f.h), /not the instance owner/);

  setAuth(f.h, { phase: 'signed_out', blocked: true });
  ok = await vm.runInContext('loadOutcomeTokenAccounting({ reason: "view-open" })', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.tokenCalls().length, 0, 'signed-out sends no request');
  assert.match(bodyOf(f.h), /data-oe-ta-blocked="signed_out"/);

  setAuth(f.h, { phase: 'signed_in', owner: true, locked: true });
  ok = await vm.runInContext('loadOutcomeTokenAccounting({ reason: "view-open" })', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.tokenCalls().length, 0, 'locked session sends no request');
  assert.match(bodyOf(f.h), /data-oe-ta-blocked="signed_out"/);

  setAuth(f.h, { phase: 'pending' });
  ok = await vm.runInContext('loadOutcomeTokenAccounting({ reason: "view-open" })', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.tokenCalls().length, 0, 'pending session sends no request');
  assert.match(bodyOf(f.h), /data-oe-ta-blocked="checking"/);

  // The unconfigured local single owner (legacy) still reads, as with the adjacent Outcome Economics routes.
  setAuth(f.h, { phase: 'local' });
  ok = await vm.runInContext('loadOutcomeTokenAccounting({ reason: "view-open" })', f.h.context);
  assert.equal(ok, true);
  assert.equal(f.tokenCalls().length, 1);
  assert.match(bodyOf(f.h), /data-oe-ta="view"/);

  // A verified signed-in owner reads as well.
  setAuth(f.h, { phase: 'signed_in', owner: true });
  ok = await vm.runInContext('loadOutcomeTokenAccounting({ reason: "view-open" })', f.h.context);
  assert.equal(ok, true);
  assert.equal(f.tokenCalls().length, 2);

  // A signed-in account from an older runtime without the additive owner flag keeps owner behaviour.
  setAuth(f.h, { phase: 'signed_in', owner: true });
  f.h.api.state.auth.user = { id: 'u-legacy-owner' };
  ok = await vm.runInContext('loadOutcomeTokenAccounting({ reason: "view-open" })', f.h.context);
  assert.equal(ok, true);
  assert.equal(f.tokenCalls().length, 3);
});

test('W834 flow: section-local 404 keeps the Outcome Economics view intact, then Refresh recovers', async () => {
  const f = flowHarness({ tokenResponse: { httpStatus: 404, body: { ok: false, error: 'project not found', code: 'token_accounting/project_not_found' } } });
  await bootChat(f.h);
  await openOutcomes(f.h);
  await waitFor(() => f.tokenCalls().length === 1 && uiOf(f.h).loaded && !uiOf(f.h).loading, '404 token load');

  const page = viewOf(f.h);
  assert.ok(page.includes('Outcome Economics'), 'the existing Outcome Economics view remains rendered');
  assert.equal(page.includes('Could not load this view'), false, 'the page-level error state is not used');
  assert.ok(page.includes('Cost classes'), 'the existing Cost classes card remains');
  const body = bodyOf(f.h);
  assert.match(body, /data-oe-ta-error="1"/);
  assert.match(body, /data-oe-ta-error-status="404"/);
  assert.match(body, /HTTP 404/);
  assert.match(body, /Other Outcome Economics sections are unaffected/);
  assert.equal(body.includes('data-oe-ta="view"'), false);
  assert.equal(uiOf(f.h).view, null);

  f.setTokenResponse({ ok: true, schema: 'shall.tokenAccounting.api.v1', view: richView() });
  clickRefresh(f.h);
  await waitFor(() => f.tokenCalls().length === 2 && !uiOf(f.h).loading && Boolean(uiOf(f.h).view), 'recovered token load');
  assert.match(bodyOf(f.h), /data-oe-ta="view"/);
  assert.equal(bodyOf(f.h).includes('data-oe-ta-error'), false);
});

test('W834 flow: a 403 token-accounting response stays section-local and is reported as owner-only', async () => {
  const f = flowHarness({ tokenResponse: { httpStatus: 403, body: { error: 'this route is restricted to the instance owner until per-principal authorization is wired', code: 'authz/route-not-wired' } } });
  await bootChat(f.h);
  await openOutcomes(f.h);
  await waitFor(() => f.tokenCalls().length === 1 && uiOf(f.h).loaded && !uiOf(f.h).loading, '403 token load');
  assert.ok(viewOf(f.h).includes('Outcome Economics'));
  const body = bodyOf(f.h);
  assert.match(body, /data-oe-ta-error="1"/);
  assert.match(body, /data-oe-ta-error-status="403"/);
  assert.match(body, /data-oe-ta-error-code="authz\/route-not-wired"/);
  assert.match(body, /owner-only/);
});

test('W834 flow: navigating to Outcomes as a non-owner does not send a token-accounting request (existing view access first)', async () => {
  const f = flowHarness({ analyticsResponse: { httpStatus: 403, body: { error: 'forbidden' } } });
  await bootChat(f.h);
  setAuth(f.h, { phase: 'signed_in', owner: false });
  await openOutcomes(f.h);
  await tick(30);
  assert.equal(f.tokenCalls().length, 0, 'no token request when the restricted Outcome Economics view itself is denied');
  assert.ok(viewOf(f.h).includes('Could not load this view'));
});

test('W834 flow: the section HTML is bilingual and its Refresh control is a text-labelled button', async () => {
  const f = flowHarness();
  await bootChat(f.h);
  await openOutcomes(f.h);
  await waitFor(() => f.tokenCalls().length === 1 && !uiOf(f.h).loading, 'token load');

  f.h.document.documentElement.lang = 'en';
  let section = vm.runInContext('oeTokenAccountingSectionHtml()', f.h.context);
  assert.ok(section.includes('id="oe-ta-section"'));
  assert.ok(section.includes('data-oe-ta-refresh="1"'));
  assert.ok(section.includes('>Refresh</button>'));
  assert.ok(section.includes('aria-label="Refresh token accounting"'));
  assert.ok(section.includes('Token accounting'));
  assert.ok(section.includes('Read-only'));
  assert.ok(section.includes('Vanthor app-recorded usage only'));
  assert.match(section, /<div class="row oe-ta-head">/);

  f.h.document.documentElement.lang = 'ar';
  section = vm.runInContext('oeTokenAccountingSectionHtml()', f.h.context);
  assert.ok(section.includes('lang="ar" dir="rtl"'));
  assert.ok(section.includes('محاسبة الرموز'));
  assert.ok(section.includes('تحديث'));
  assert.ok(section.includes('للقراءة فقط'));
  assert.equal(section.includes('>Refresh</button>'), false, 'Arabic section button is labelled in Arabic');
  f.h.document.documentElement.lang = 'en';
});
