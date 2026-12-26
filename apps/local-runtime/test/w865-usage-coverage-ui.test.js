// W865 — usageCoverage transparency notice inside the existing Outcome
// Economics view (analytics + usage responses from w863).
//
// Part 1 slices the real W865 renderer block from v3-client.js and evaluates
// it with a tiny esc stub: pure HTML assertions, no network, no browser.
// Part 2 drives the real client source through the shared VM harness with a
// mocked fetch boundary: the analytics/usage responses the view already loads
// produce the notice, clean payloads keep the legacy layout, no extra request
// is sent, and server values are not modified.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createHarness } from './_v3-client-harness.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const BLOCK_START = '// W865-USAGE-COVERAGE-UI-BEGIN';
const BLOCK_END = '// W865-USAGE-COVERAGE-UI-END';
const START = SOURCE.indexOf(BLOCK_START);
const END = SOURCE.indexOf(BLOCK_END);
assert.ok(START >= 0 && END > START, 'W865 renderer block markers exist');
const PURE_BLOCK = SOURCE.slice(START, END + BLOCK_END.length);

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}
const context = vm.createContext({ esc });
vm.runInContext(
  `${PURE_BLOCK}\n;globalThis.__w865 = { outcomeUsageCoverageHtml, outcomeLimitationsNoteText, outcomeUsageCoverageModel, oeUcText, OE_UC_WARNING_LIMIT, OE_UC_WARNING_MAX_CHARS };`,
  context,
  { filename: 'w865-pure-renderer.js' },
);
const PURE = context.__w865;
const clone = (value) => JSON.parse(JSON.stringify(value));

// ---------------------------------------------------------------------------
// Fixtures shaped like the w863 usageCoverage contract.
// ---------------------------------------------------------------------------
const BASE_NOTE = 'Missing/unavailable cost data is never fabricated or estimated to fill gaps. Outcomes are counted only from explicitly verified outcome events with evidence.';
const INVALID_WARNING = '6 resource_usage row(s) matched this scope but could not be normalized (unsafe or malformed numeric values) and are excluded from usage, analytics and joins totals (usageCoverage.invalidRows). Returned totals are partial and cover usable rows only. Raw values are not echoed.';
const TRUNCATED_WARNING = '1001 usable resource_usage row(s) matched this scope; only the latest 1000 are included (usageCoverage.maxRows=1000, truncated=true). Usage-derived figures cover the included rows only.';
const INVALID_NOTE_SENTENCE = '6 resource_usage row(s) could not be normalized (unsafe or malformed numeric values) and are excluded from every usage-derived figure (usageCoverage.invalidRows); usage-derived figures are partial.';
const TRUNCATED_NOTE_SENTENCE = 'Only the latest 1000 of 1001 usable resource_usage row(s) were included (usageCoverage.truncated=true); usage-derived figures cover the included rows only.';
const COVERAGE_NOTE = 'usageCoverage describes every resource_usage row matched by the request filters ...';

function coverage(overrides = {}) {
  return {
    table: 'resource_usage', totalRows: 8, usableRows: 2, invalidRows: 6,
    includedRows: 2, maxRows: 1000, truncated: false, partial: true,
    warnings: [INVALID_WARNING], note: COVERAGE_NOTE,
    ...overrides,
  };
}
function cleanCoverage(overrides = {}) {
  return coverage({ totalRows: 2, usableRows: 2, invalidRows: 0, includedRows: 2, maxRows: 1000, truncated: false, partial: false, warnings: [], ...overrides });
}
function analytics(overrides = {}) {
  return {
    usage: {
      byCostClass: {
        actual_billed: { count: 1, amountUsd: 1.25 },
        incremental_spend: { count: 0, amountUsd: 0 },
        unavailable: { count: 1, amountUsd: null },
      },
      records: 2, totalRetries: 3, recordsWithoutTokenCounts: 0,
      tokensInput: 987654, tokensOutput: 321,
    },
    outcomes: { totalVerified: 2 },
    paidCostPerVerifiedOutcome: 3,
    paidCostBasis: 'Only actual_billed + incremental_spend are divided by verified outcomes.',
    usageCoverage: coverage(),
    dataLimitations: {
      unavailableCostRecords: 1, recordsWithoutTokenCounts: 0,
      invalidUsageRows: 6, usageRowsTruncated: false,
      note: `${BASE_NOTE} ${INVALID_NOTE_SENTENCE}`,
    },
    joins: null,
    ...overrides,
  };
}
function usagePayload(overrides = {}) {
  return {
    usage: [{
      id: 'ru_valid_1', costClass: 'actual_billed', agent: 'valid-agent', model: 'valid-model',
      amountUsd: 1.25, tokensInput: 987654, tokensOutput: 321, durationMs: 10, retryCount: 0,
      evidence: 'synthetic W865 usage evidence', provenance: { mode: 'manual' },
    }],
    usageCoverage: coverage(),
    ...overrides,
  };
}

function statHtml(html, field) {
  const match = html.match(new RegExp(`data-oe-uc-field="${field}"[\\s\\S]*?<dd>([\\s\\S]*?)</dd>`));
  return match ? match[1] : '';
}
function assertCount(html, field, value, formatted = String(value)) {
  const cell = statHtml(html, field);
  assert.ok(cell.includes(`data-oe-uc-value="${value}"`), `${field}: data value ${value} in ${cell}`);
  assert.ok(cell.includes(`>${formatted}</span>`), `${field}: formatted ${formatted} in ${cell}`);
}
function warningItems(html) { return (html.match(/<li data-oe-uc-warning="1">/g) || []).length; }

// ---------------------------------------------------------------------------
// 1. Pure renderer: clean / missing / malformed produce no notice
// ---------------------------------------------------------------------------
test('W865 pure: clean coverage, missing coverage and malformed values produce no notice', () => {
  const a = analytics({ usageCoverage: cleanCoverage(), dataLimitations: { invalidUsageRows: 0, usageRowsTruncated: false, note: BASE_NOTE } });
  const u = { usage: [], usageCoverage: cleanCoverage() };
  assert.equal(PURE.outcomeUsageCoverageHtml(a, u, { locale: 'en' }), '', 'clean partial=false/invalidRows=0/truncated=false renders nothing');
  assert.equal(PURE.outcomeLimitationsNoteText(a, u), BASE_NOTE, 'clean note is returned verbatim');

  const missing = analytics({ usageCoverage: undefined, dataLimitations: { note: BASE_NOTE } });
  delete missing.usageCoverage;
  const missingUsage = { usage: [] };
  assert.equal(PURE.outcomeUsageCoverageHtml(missing, missingUsage, { locale: 'en' }), '', 'missing usageCoverage renders nothing');
  assert.equal(PURE.outcomeLimitationsNoteText(missing, missingUsage), BASE_NOTE, 'missing coverage keeps the note');

  // Malformed coverage that carries no true partial signal is not a warning.
  const malformed = analytics({
    usageCoverage: { invalidRows: '6', truncated: 'yes', partial: 'true', totalRows: {} },
    dataLimitations: { note: BASE_NOTE },
  });
  assert.equal(PURE.outcomeUsageCoverageHtml(malformed, missingUsage, { locale: 'en' }), '');
  for (const bad of [null, [], 'junk', 7, true]) {
    const holder = analytics({ usageCoverage: bad, dataLimitations: { note: BASE_NOTE } });
    assert.equal(PURE.outcomeUsageCoverageHtml(holder, missingUsage, { locale: 'en' }), '', `malformed usageCoverage ${JSON.stringify(bad)} is safe`);
  }
  // Null / missing payloads never throw.
  assert.equal(PURE.outcomeUsageCoverageHtml(null, undefined, { locale: 'en' }), '');
  assert.equal(PURE.outcomeUsageCoverageHtml('nope', [], { locale: 'en' }), '');
  assert.equal(PURE.outcomeLimitationsNoteText(null, undefined), '');
});

// ---------------------------------------------------------------------------
// 2. Pure renderer: partial (invalid rows) notice content
// ---------------------------------------------------------------------------
test('W865 pure: partial invalidRows coverage renders counts, flags, exclusion note and one deduplicated warning', () => {
  const a = analytics();
  const u = usagePayload();
  const html = PURE.outcomeUsageCoverageHtml(a, u, { locale: 'en' });
  assert.ok(html.startsWith('<div class="card oe-uc"'));
  assert.equal((html.match(/id="oe-usage-coverage"/g) || []).length, 1);
  assert.match(html, /data-oe-usage-coverage="partial"/);
  assert.match(html, /role="status"/);
  assert.ok(html.includes('Warning · partial data'), 'text-labelled status, not colour-only');
  assert.ok(html.includes('Usage coverage is partial'));
  assert.ok(html.includes('cover only the included usable rows'));
  assert.ok(html.includes('Missing rows were not replaced with estimates.'));

  assertCount(html, 'totalRows', 8);
  assertCount(html, 'usableRows', 2);
  assertCount(html, 'invalidRows', 6);
  assertCount(html, 'includedRows', 2);
  assertCount(html, 'maxRows', 1000, '1,000');
  assert.ok(statHtml(html, 'partial').includes('data-oe-uc-flag="true">true<'), 'partial flag true is shown');
  assert.ok(statHtml(html, 'truncated').includes('data-oe-uc-flag="false">false<'), 'truncated flag false is shown');

  assert.ok(html.includes('data-oe-uc-invalid-note="1"'));
  assert.ok(html.includes('Invalid rows are excluded and not counted'));
  assert.ok(html.includes('Stored legacy invalid rows remain in the database'));
  assert.ok(html.includes('does not repair, delete or guess them'));
  assert.equal(html.includes('data-oe-uc-truncated-note'), false, 'no truncation sentence when not truncated');

  // Same warning arrives from analytics and usage: show it once.
  assert.equal(warningItems(html), 1, 'identical warnings from both payloads are deduplicated');
  assert.ok(html.includes(INVALID_WARNING));
  assert.ok(html.includes('<strong>Server warnings</strong>'));
  assert.equal(html.includes('data-oe-uc-warnings-more'), false);
  assert.equal(html.includes('data-oe-uc-warnings-empty'), false);

  // Totals/tokens/attribution from the responses are not part of the notice.
  assert.equal(html.includes('987654'), false, 'no raw token value');
  assert.equal(html.includes('valid-agent'), false, 'no attribution');
  assert.equal(html.includes(COVERAGE_NOTE), false, 'static coverage note is not dumped into the notice');
  assert.equal(html.includes('onerror'), false);
});

test('W865 pure: invalidRows>0 alone triggers the notice even when partial=false (server inconsistency is surfaced)', () => {
  const cov = coverage({ partial: false, invalidRows: 3, usableRows: 1, totalRows: 4, includedRows: 1, truncated: false });
  const a = analytics({ usageCoverage: cov, dataLimitations: { invalidUsageRows: 3, usageRowsTruncated: false, note: `${BASE_NOTE} ${INVALID_NOTE_SENTENCE}` } });
  const html = PURE.outcomeUsageCoverageHtml(a, { usage: [] }, { locale: 'en' });
  assert.ok(html.includes('data-oe-usage-coverage="partial"'));
  assertCount(html, 'invalidRows', 3);
  assert.ok(statHtml(html, 'partial').includes('data-oe-uc-flag="false">false<'), 'raw partial flag is reported faithfully');
  assert.ok(html.includes('data-oe-uc-invalid-note="1"'));
  assert.equal(html.includes('data-oe-uc-truncated-note'), false);
});

// ---------------------------------------------------------------------------
// 3. Pure renderer: truncated only
// ---------------------------------------------------------------------------
test('W865 pure: truncated-only coverage shows included/usable/maxRows and the truncation note without invalid noise', () => {
  const cov = coverage({
    totalRows: 1001, usableRows: 1001, invalidRows: 0, includedRows: 1000, maxRows: 1000,
    truncated: true, partial: true, warnings: [TRUNCATED_WARNING],
  });
  const a = analytics({
    usageCoverage: cov,
    dataLimitations: { invalidUsageRows: 0, usageRowsTruncated: true, note: `${BASE_NOTE} ${TRUNCATED_NOTE_SENTENCE}` },
  });
  const html = PURE.outcomeUsageCoverageHtml(a, { usage: [] }, { locale: 'en' });
  assert.ok(html.includes('data-oe-usage-coverage="partial"'));
  assertCount(html, 'usableRows', 1001, '1,001');
  assertCount(html, 'invalidRows', 0);
  assertCount(html, 'includedRows', 1000, '1,000');
  assertCount(html, 'maxRows', 1000, '1,000');
  assert.ok(statHtml(html, 'truncated').includes('data-oe-uc-flag="true">true<'));
  assert.ok(html.includes('data-oe-uc-truncated-note="1"'));
  assert.ok(html.includes('Usable rows were truncated'));
  assert.ok(html.includes('no missing rows were estimated'));
  assert.equal(html.includes('data-oe-uc-invalid-note'), false, 'no invalid-rows sentence when invalidRows is 0');
  assert.ok(html.includes('data-oe-uc-warnings="1"'));
  assert.equal(warningItems(html), 1);
  assert.equal(html.includes(TRUNCATED_NOTE_SENTENCE), false, 'dataLimitations truncation sentence is not duplicated in the notice');
});

// ---------------------------------------------------------------------------
// 4. Pure renderer: zero vs missing counts, malformed counts
// ---------------------------------------------------------------------------
test('W865 pure: zero counts are shown as 0; missing/malformed counts are not reported and never guessed', () => {
  // partial=true with a legitimate zero invalidRows: the zero must not vanish.
  const zero = coverage({ partial: true, totalRows: 1, usableRows: 1, invalidRows: 0, includedRows: 1, maxRows: 1000, truncated: false, warnings: [] });
  const zeroHtml = PURE.outcomeUsageCoverageHtml(analytics({ usageCoverage: zero, dataLimitations: { note: BASE_NOTE } }), { usage: [] }, { locale: 'en' });
  assert.ok(zeroHtml.includes('data-oe-usage-coverage="partial"'), 'partial flag alone triggers the notice');
  assertCount(zeroHtml, 'invalidRows', 0, '0');
  assert.ok(zeroHtml.includes('data-oe-uc-warnings-empty="1"'));
  assert.equal(zeroHtml.includes('data-oe-uc-invalid-note'), false, 'zero invalid rows has no invalid-rows note');

  // Missing counts stay "not reported": never rendered as zero.
  const absent = coverage({ partial: true, warnings: [] });
  delete absent.totalRows; delete absent.invalidRows; delete absent.usableRows; delete absent.includedRows; delete absent.maxRows;
  delete absent.truncated;
  const absentHtml = PURE.outcomeUsageCoverageHtml(analytics({ usageCoverage: absent, dataLimitations: { note: BASE_NOTE } }), { usage: [] }, { locale: 'en' });
  assert.ok(absentHtml.includes('data-oe-usage-coverage="partial"'));
  for (const field of ['totalRows', 'usableRows', 'invalidRows', 'includedRows', 'maxRows']) {
    assert.ok(statHtml(absentHtml, field).includes('data-oe-uc-value="unknown"'), `${field}: unknown when missing`);
    assert.equal(statHtml(absentHtml, field).includes('data-oe-uc-value="0"'), false, `${field}: missing is not zero`);
  }
  assert.ok(statHtml(absentHtml, 'partial').includes('data-oe-uc-flag="true">true<'));
  assert.ok(statHtml(absentHtml, 'truncated').includes('data-oe-uc-flag="unknown"'));
  assert.ok(absentHtml.includes('not reported'));
  assert.ok(absentHtml.includes('data-oe-uc-lead="1"'), 'partial=true still renders the generic partial lead');
  assert.equal(absentHtml.includes('data-oe-uc-invalid-note'), false, 'no invalid sentence when no invalid signal exists');
  assert.equal(absentHtml.includes('data-oe-uc-truncated-note'), false);

  // Malformed values (string, negative, fraction, NaN, object) never reach the
  // HTML as numbers, NaN or [object Object].
  const bad = coverage({ partial: true, totalRows: '8', usableRows: -1, invalidRows: 1.5, includedRows: Number.NaN, maxRows: {}, truncated: 'yes', warnings: 'oops' });
  const badHtml = PURE.outcomeUsageCoverageHtml(analytics({ usageCoverage: bad, dataLimitations: { note: BASE_NOTE } }), { usage: [] }, { locale: 'en' });
  assert.ok(badHtml.includes('data-oe-usage-coverage="partial"'), 'explicit partial=true still warns with malformed counts');
  for (const field of ['totalRows', 'usableRows', 'invalidRows', 'includedRows', 'maxRows']) {
    assert.ok(statHtml(badHtml, field).includes('data-oe-uc-value="unknown"'), `${field}: malformed becomes unknown`);
  }
  assert.ok(statHtml(badHtml, 'truncated').includes('data-oe-uc-flag="unknown"'));
  assert.equal(badHtml.includes('NaN'), false);
  assert.equal(badHtml.includes('[object Object]'), false);
  assert.equal(badHtml.includes('undefined'), false);
  assert.ok(badHtml.includes('data-oe-uc-warnings-empty="1"'), 'non-array warnings are ignored safely');
});

// ---------------------------------------------------------------------------
// 5. Pure renderer: analytics dataLimitations fallback when usageCoverage is absent
// ---------------------------------------------------------------------------
test('W865 pure: analytics dataLimitations.invalidUsageRows/usageRowsTruncated trigger a notice without usageCoverage', () => {
  const a = analytics({
    usageCoverage: undefined,
    dataLimitations: {
      invalidUsageRows: 4, usageRowsTruncated: true,
      note: `${BASE_NOTE} 4 resource_usage row(s) could not be normalized (unsafe or malformed numeric values) and are excluded from every usage-derived figure (usageCoverage.invalidRows); usage-derived figures are partial. Only the latest 1000 of 1004 usable resource_usage row(s) were included (usageCoverage.truncated=true); usage-derived figures cover the included rows only.`,
    },
  });
  delete a.usageCoverage;
  const html = PURE.outcomeUsageCoverageHtml(a, { usage: [] }, { locale: 'en' });
  assert.ok(html.includes('data-oe-usage-coverage="partial"'));
  assert.ok(html.includes('data-oe-uc-limitations-note="invalid"'));
  assert.ok(html.includes('data-oe-uc-limitations-note="truncated"'));
  assert.ok(html.includes('Analytics dataLimitations.invalidUsageRows reports'));
  assert.ok(html.includes('data-oe-uc-value="4"'));
  assert.ok(html.includes('Analytics dataLimitations.usageRowsTruncated reports'));
  assert.ok(html.includes('data-oe-uc-invalid-note="1"'));
  assert.ok(html.includes('data-oe-uc-truncated-note="1"'));
  for (const field of ['totalRows', 'usableRows', 'invalidRows', 'includedRows', 'maxRows']) {
    assert.ok(statHtml(html, field).includes('data-oe-uc-value="unknown"'), `${field}: no coverage object -> not reported (never derived)`);
  }
  assert.ok(statHtml(html, 'partial').includes('data-oe-uc-flag="unknown"'));

  // Limitations flags alone also work when coverage is malformed.
  const malformed = analytics({ usageCoverage: 'broken', dataLimitations: { invalidUsageRows: 2, usageRowsTruncated: false, note: BASE_NOTE } });
  const h2 = PURE.outcomeUsageCoverageHtml(malformed, { usage: [] }, { locale: 'en' });
  assert.ok(h2.includes('data-oe-usage-coverage="partial"'));
  assert.ok(h2.includes('data-oe-uc-limitations-note="invalid"'));
  assert.equal(h2.includes('data-oe-uc-limitations-note="truncated"'), false);

  // A zero limitation with no coverage is clean.
  const zeroLim = analytics({ usageCoverage: undefined, dataLimitations: { invalidUsageRows: 0, usageRowsTruncated: false, note: BASE_NOTE } });
  delete zeroLim.usageCoverage;
  assert.equal(PURE.outcomeUsageCoverageHtml(zeroLim, { usage: [] }, { locale: 'en' }), '');
});

// ---------------------------------------------------------------------------
// 6. Pure renderer: hostile warnings and bounds
// ---------------------------------------------------------------------------
test('W865 pure: hostile warnings are escaped and the warning list is bounded to four with a remainder count', () => {
  const huge = 'Z'.repeat(2000);
  const hostile = [
    '<img src=x onerror=alert(1)>',
    '<script>alert(2)</script>',
    '"><svg onload=alert(3)>',
    huge,
    'fifth harmless warning',
    'fifth harmless warning',
    '<b onmouseover=alert(5)>x</b>',
  ];
  const a = analytics({ usageCoverage: coverage({ warnings: hostile }) });
  const u = { usage: [], usageCoverage: coverage({ warnings: hostile }) };
  const html = PURE.outcomeUsageCoverageHtml(a, u, { locale: 'en' });
  assert.equal(warningItems(html), 4, 'at most four warning items');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('&lt;script&gt;alert(2)&lt;/script&gt;'));
  assert.ok(html.includes('&quot;&gt;&lt;svg onload=alert(3)&gt;'));
  assert.equal(/<img\b/i.test(html), false, 'no raw img tag');
  assert.equal(/<script\b/i.test(html), false, 'no raw script tag');
  assert.equal(/<svg\b/i.test(html), false, 'no raw svg tag');
  assert.equal(/<b onmouseover/i.test(html), false, 'no raw b tag');
  assert.equal(html.includes('<b onmouseover'), false);
  assert.ok(html.includes(`${'Z'.repeat(PURE.OE_UC_WARNING_MAX_CHARS)}…`), 'char-clipped at the bound');
  assert.equal(html.includes('Z'.repeat(PURE.OE_UC_WARNING_MAX_CHARS + 1)), false, 'no unbounded warning text');
  assert.ok(html.includes('data-oe-uc-warnings-more="1"'));
  assert.ok(html.includes('and 2 more server warning(s) not shown'));
  assert.equal(warningItems(html), 4);
  // The duplicate "fifth" at index 5 was deduplicated: index 4 and index 6 are omitted.
  assert.equal(html.includes('fifth harmless warning'), false);
  assert.equal(html.includes('<b onmouseover'), false);
});

test('W865 pure: hostile non-warning fields cannot inject HTML or undefined output', () => {
  const cov = coverage({
    warnings: [],
    totalRows: '<img src=x onerror=alert(9)>',
    invalidRows: 2,
    table: '<script>bad()</script>',
    note: '<script>bad()</script>',
  });
  const a = analytics({ usageCoverage: cov, dataLimitations: { invalidUsageRows: 2, note: '<img src=x onerror=alert(7)>' } });
  const html = PURE.outcomeUsageCoverageHtml(a, { usage: [] }, { locale: 'en' });
  assert.equal(/<img\b/i.test(html), false);
  assert.equal(/<script\b/i.test(html), false);
  assert.equal(html.includes('[object Object]'), false);
  assert.equal(html.includes('undefined'), false);
  assert.ok(statHtml(html, 'totalRows').includes('data-oe-uc-value="unknown"'));
  assert.ok(html.includes('data-oe-uc-invalid-note="1"'));
});

// ---------------------------------------------------------------------------
// 7. Pure renderer: RTL / Arabic labels with LTR numbers and code
// ---------------------------------------------------------------------------
test('W865 pure: Arabic locale renders RTL labels with LTR numeric/code tokens, English locale stays LTR', () => {
  const ar = PURE.outcomeUsageCoverageHtml(analytics(), usagePayload(), { locale: 'ar' });
  assert.ok(ar.includes('lang="ar" dir="rtl"'));
  assert.ok(ar.includes('تغطية الاستخدام جزئية'));
  assert.ok(ar.includes('تحذير · بيانات جزئية'));
  for (const label of ['إجمالي الصفوف', 'الصفوف الصالحة', 'صفوف غير صالحة (مستبعدة)', 'الصفوف المُدرجة', 'الحد الأقصى للصفوف', 'جزئي', 'مقتطع']) {
    assert.ok(ar.includes(label), `Arabic label: ${label}`);
  }
  assert.equal(ar.includes('>Total rows<'), false, 'Arabic labels are not English fallbacks');
  assert.equal(ar.includes('>Usable rows<'), false);
  assert.ok(statHtml(ar, 'totalRows').includes('dir="ltr"'), 'number is LTR-isolated inside RTL');
  assert.ok(statHtml(ar, 'totalRows').includes('data-oe-uc-value="8"'));
  assert.ok(statHtml(ar, 'maxRows').includes('>1,000</span>'));
  assert.ok(statHtml(ar, 'partial').includes('dir="ltr"'), 'code flag is LTR inside RTL');
  assert.ok(ar.includes('<strong>تحذيرات الخادم</strong>'));
  assert.ok(ar.includes('<ul class="oe-uc-warning-list" dir="ltr">'), 'English server warnings stay LTR inside the RTL notice');
  assert.ok(ar.includes('&lt;') === false, 'no unexpected escaped markup for this clean fixture');
  assert.equal(PURE.oeUcText('ar', 'heading', 'Usage coverage is partial'), 'تغطية الاستخدام جزئية');
  assert.equal(PURE.oeUcText('en', 'heading', 'Usage coverage is partial'), 'Usage coverage is partial');

  const en = PURE.outcomeUsageCoverageHtml(analytics(), usagePayload(), { locale: 'en' });
  assert.equal(en.includes('dir="rtl"'), false, 'English notice is not RTL');
  assert.equal(en.includes('تغطية'), false);
  assert.ok(en.includes('Total rows'));
});

// ---------------------------------------------------------------------------
// 8. Pure note coordination: duplicate dataLimitations sentences are removed
// ---------------------------------------------------------------------------
test('W865 pure: dataLimitations.note keeps its baseline text and drops only the duplicate partial sentences when the notice is shown', () => {
  const a = analytics();
  a.dataLimitations.note = `${BASE_NOTE} ${INVALID_NOTE_SENTENCE}`;
  const u = usagePayload();
  const out = PURE.outcomeLimitationsNoteText(a, u);
  assert.equal(out, BASE_NOTE);
  assert.equal(out.includes('usageCoverage.invalidRows'), false);
  assert.equal(out.includes('could not be normalized'), false);

  const trunc = analytics({
    usageCoverage: coverage({ truncated: true, invalidRows: 4, totalRows: 1005, usableRows: 1001, includedRows: 1000, partial: true, warnings: [INVALID_WARNING, TRUNCATED_WARNING] }),
    dataLimitations: { invalidUsageRows: 4, usageRowsTruncated: true, note: `${BASE_NOTE} ${INVALID_NOTE_SENTENCE} ${TRUNCATED_NOTE_SENTENCE}` },
  });
  assert.equal(PURE.outcomeLimitationsNoteText(trunc, { usage: [] }), BASE_NOTE);

  // A note sentence identical to a coverage warning is also removed (no repeat).
  const same = analytics({ usageCoverage: cleanCoverage({ partial: true, warnings: ['Server says partial.'] }), dataLimitations: { note: `${BASE_NOTE} Server says partial.` } });
  assert.equal(PURE.outcomeLimitationsNoteText(same, { usage: [] }), BASE_NOTE);
  assert.equal(PURE.outcomeLimitationsNoteText(analytics({ usageCoverage: cleanCoverage(), dataLimitations: { note: BASE_NOTE } }), { usage: [] }), BASE_NOTE);
});

// ---------------------------------------------------------------------------
// 9. Source wiring + CSS markers
// ---------------------------------------------------------------------------
test('W865 wiring: the notice is inserted into the existing Outcome Economics view and uses the shared renderer', () => {
  assert.ok(SOURCE.includes('// W865-USAGE-COVERAGE-UI-BEGIN'));
  assert.ok(SOURCE.includes('// W865-USAGE-COVERAGE-UI-END'));
  assert.ok(SOURCE.includes('const coverageNoticeHtml = outcomeUsageCoverageHtml(a, uData, { locale: currentLocale() });'));
  assert.ok(SOURCE.includes('const limitationsNote = outcomeLimitationsNoteText(a, uData);'));
  assert.ok(SOURCE.includes('    ${coverageNoticeHtml}\n    <div class="setting-grid"'));
  assert.ok(SOURCE.includes('data-oe-limitations-note="1">${esc(limitationsNote)}'));
  assert.ok(SOURCE.includes("const [a, oData, uData] = await Promise.all([api('/api/v1/outcome-economics/analytics' + q)"));
  assert.equal(SOURCE.includes("post('/api/v1/outcome-economics/usage/coverage"), false, 'no new endpoint');
  assert.ok(CSS.includes('.oe-uc-stats'));
  assert.ok(CSS.includes('@media (max-width: 620px)'));
  assert.ok(CSS.includes('overflow-wrap: anywhere'));
  assert.ok(CSS.includes('padding-inline-start: 18px'), 'logical RTL spacing');
  assert.equal(/\.oe-uc[^{]*\{[^}]*(left:|right:)/.test(CSS), false, 'notice CSS uses logical properties only');
});

// ---------------------------------------------------------------------------
// 10. Flow: real client source via the shared VM harness + mocked fetch
// ---------------------------------------------------------------------------
const tick = async (n = 30) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
async function waitFor(predicate, label = 'condition', tries = 400) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await tick(2);
  }
  assert.fail(`timed out waiting for ${label}`);
}
function setAuth(h) {
  const a = h.api.state.auth;
  a.phase = 'signed_in'; a.blocked = false; a.locked = false;
  a.user = { id: 'u-owner', isInstanceOwner: true };
}
function flowHarness(options = {}) {
  const state = {
    analytics: options.analytics || analytics(),
    outcomes: options.outcomes || { outcomes: [] },
    usage: options.usage || usagePayload(),
  };
  const h = createHarness({
    url: '/v3?workspaceId=w1&experience=chat&view=chat&projectId=p1&conversationId=c1',
    onFetch: ({ pathname }) => {
      if (pathname === '/api/v1/outcome-economics/analytics') return state.analytics;
      if (pathname === '/api/v1/outcome-economics/outcomes') return state.outcomes;
      if (pathname === '/api/v1/outcome-economics/usage') return state.usage;
      if (pathname === '/api/v1/outcome-economics/token-accounting') return { httpStatus: 404, body: { error: 'token accounting not in scope for w865 flow' } };
      return undefined;
    },
  });
  const fetchDetails = [];
  const originalFetch = h.context.fetch;
  h.context.fetch = async (path, opts = {}) => {
    fetchDetails.push({ path: String(path), opts });
    return originalFetch(path, opts);
  };
  return { h, fetchDetails, state };
}
async function bootChat(h) {
  setAuth(h);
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
const viewOf = (h) => h.getElement('#v3-view').innerHTML;
const pathCalls = (h, suffix) => h.calls.filter((c) => String(c.path).split('?')[0] === `/api/v1/outcome-economics/${suffix}`);
function noticeSlice(view) {
  const start = view.indexOf('id="oe-usage-coverage"');
  if (start < 0) return '';
  const end = view.indexOf('<div class="setting-grid"', start);
  return view.slice(start, end < 0 ? view.length : end);
}

test('W865 flow: analytics+usage usageCoverage partial renders a warning and leaves existing Outcome Economics values untouched', async () => {
  const analyticsResponse = analytics();
  const usageResponse = usagePayload();
  const beforeAnalytics = JSON.stringify(analyticsResponse);
  const beforeUsage = JSON.stringify(usageResponse);
  const f = flowHarness({ analytics: analyticsResponse, usage: usageResponse });
  await bootChat(f.h);
  await openOutcomes(f.h);
  await waitFor(() => viewOf(f.h).includes('data-oe-usage-coverage'), 'coverage notice');
  await tick(60);
  const view = viewOf(f.h);

  assert.equal((view.match(/data-oe-usage-coverage=/g) || []).length, 1, 'exactly one notice in the view');
  assert.ok(view.includes('Usage coverage is partial'));
  assert.ok(view.includes('Warning · partial data'));
  assert.ok(view.includes('data-oe-uc-invalid-note="1"'));
  assert.equal(warningItems(view), 1, 'same warning from both payloads is shown once');
  assert.ok(view.includes('Stored legacy invalid rows remain in the database'));
  assert.equal(view.includes('data-oe-uc-truncated-note'), false);
  assert.ok(statHtml(view, 'totalRows').includes('data-oe-uc-value="8"'));
  assert.ok(statHtml(view, 'usableRows').includes('data-oe-uc-value="2"'));
  assert.ok(statHtml(view, 'invalidRows').includes('data-oe-uc-value="6"'));
  assert.ok(statHtml(view, 'includedRows').includes('data-oe-uc-value="2"'));
  assert.ok(statHtml(view, 'maxRows').includes('>1,000</span>'));
  assert.ok(statHtml(view, 'partial').includes('data-oe-uc-flag="true"'));

  // The existing KPI/cost-basis/cost-class content is still rendered with the
  // same server values (not recomputed or cleared by the notice).
  assert.ok(view.includes('<div class="card"><div class="muted small">Verified outcomes</div><strong style="font-size:22px;">2</strong></div>'));
  assert.ok(view.includes('<div class="card"><div class="muted small">Paid cost / verified outcome</div><strong style="font-size:22px;">$3</strong></div>'));
  assert.ok(view.includes('<div class="card"><div class="muted small">Usage records</div><strong style="font-size:22px;">2</strong></div>'));
  assert.ok(view.includes('<div class="card"><div class="muted small">Total retries</div><strong style="font-size:22px;">3</strong></div>'));
  assert.ok(view.includes('Cost basis:'));
  assert.ok(view.includes('Only actual_billed + incremental_spend are divided by verified outcomes.'));
  assert.ok(view.includes('Cost classes'));
  assert.ok(view.includes('actual_billed'));
  assert.ok(view.includes('amount unavailable'));
  assert.ok(view.includes('Token accounting'));
  assert.ok(view.includes('Verified outcome events'));
  assert.ok(view.includes('Resource usage facts'));

  // The legacy dataLimitations note keeps its baseline sentence but its two
  // duplicate partial sentences (usageCoverage.*) were removed: the warning
  // sentence occurs exactly once in the whole view.
  const noteStart = view.indexOf('data-oe-limitations-note="1">');
  const noteEnd = view.indexOf('</div>', noteStart);
  const legacyNote = view.slice(noteStart, noteEnd);
  assert.ok(legacyNote.includes(BASE_NOTE));
  assert.equal(legacyNote.includes('usageCoverage.invalidRows'), false, 'duplicate partial note sentence removed');
  assert.equal((view.match(/could not be normalized/g) || []).length, 1, 'partial warning appears once, not twice');
  assert.equal((view.match(/usageCoverage\.invalidRows/g) || []).length, 1);

  // The notice carries no raw token values, attribution or coverage note.
  const notice = noticeSlice(view);
  assert.ok(notice.length > 0);
  assert.equal(notice.includes('987654'), false, 'no raw token value in the notice');
  assert.equal(notice.includes('321'), false, 'no raw output token value in the notice');
  assert.equal(notice.includes('valid-agent'), false, 'no attribution in the notice');
  assert.equal(notice.includes('valid-model'), false, 'no attribution in the notice');
  assert.equal(notice.includes(COVERAGE_NOTE), false);

  assert.equal(JSON.stringify(analyticsResponse), beforeAnalytics, 'analytics response was not mutated');
  assert.equal(JSON.stringify(usageResponse), beforeUsage, 'usage response was not mutated');

  // No extra request: the three view reads happen once, all GET, and nothing
  // else arrives while waiting.
  assert.equal(pathCalls(f.h, 'analytics').length, 1);
  assert.equal(pathCalls(f.h, 'outcomes').length, 1);
  assert.equal(pathCalls(f.h, 'usage').length, 1);
  assert.equal(pathCalls(f.h, 'usage').every((c) => c.method === 'GET'), true);
  const callsAfter = f.h.calls.length;
  await tick(120);
  assert.equal(f.h.calls.length, callsAfter, 'no polling/extra request after the view rendered');
  assert.equal(pathCalls(f.h, 'analytics').length, 1);
  assert.equal(pathCalls(f.h, 'usage').length, 1);
  assert.equal(f.h.calls.some((c) => c.method !== 'GET' && c.path.startsWith('/api/v1/outcome-economics/')), false);
});

test('W865 flow: clean or missing coverage keeps the legacy Outcome Economics layout and shows no notice', async () => {
  const cleanAnalytics = analytics({ usageCoverage: cleanCoverage(), dataLimitations: { invalidUsageRows: 0, usageRowsTruncated: false, note: BASE_NOTE } });
  const cleanUsage = usagePayload({ usageCoverage: cleanCoverage() });
  const f = flowHarness({ analytics: cleanAnalytics, usage: cleanUsage });
  await bootChat(f.h);
  await openOutcomes(f.h);
  await waitFor(() => viewOf(f.h).includes('Outcome Economics') && viewOf(f.h).includes('Cost classes'), 'clean view');
  await tick(30);
  let view = viewOf(f.h);
  assert.equal(view.includes('data-oe-usage-coverage'), false, 'no notice for clean coverage');
  assert.equal(view.includes('Usage coverage is partial'), false);
  assert.equal(view.includes('data-oe-limitations-note="1">' + BASE_NOTE + '</div>'), true, 'legacy note untouched');
  assert.ok(view.includes('Verified outcomes'));
  assert.ok(view.includes('Cost classes'));
  assert.ok(view.includes('Token accounting'));

  // Missing usageCoverage (both payloads) with no limitation flags is clean too.
  const noCov = analytics({ dataLimitations: { note: BASE_NOTE } });
  delete noCov.usageCoverage;
  const noCovUsage = usagePayload();
  delete noCovUsage.usageCoverage;
  f.state.analytics = noCov; f.state.usage = noCovUsage;
  await vm.runInContext('loadOutcomes()', f.h.context);
  await tick(20);
  view = viewOf(f.h);
  assert.equal(view.includes('data-oe-usage-coverage'), false, 'no notice when usageCoverage is absent');
  assert.equal(view.includes('Usage coverage is partial'), false);

  // And zero-valued clean coverage still produces no notice.
  f.state.analytics = analytics({ usageCoverage: cleanCoverage({ totalRows: 0, usableRows: 0, includedRows: 0, invalidRows: 0 }), dataLimitations: { invalidUsageRows: 0, usageRowsTruncated: false, note: BASE_NOTE } });
  f.state.usage = usagePayload({ usageCoverage: cleanCoverage({ totalRows: 0, usableRows: 0, includedRows: 0, invalidRows: 0 }), usage: [] });
  await vm.runInContext('loadOutcomes()', f.h.context);
  await tick(20);
  assert.equal(viewOf(f.h).includes('data-oe-usage-coverage'), false, 'no notice for zero-valued clean coverage');
});

test('W865 flow: partial usageCoverage on /usage alone (analytics coverage absent) still renders the notice', async () => {
  const a = analytics({ dataLimitations: { note: BASE_NOTE } });
  delete a.usageCoverage;
  const u = usagePayload({ usageCoverage: coverage({ totalRows: 5, usableRows: 3, invalidRows: 2, includedRows: 3, warnings: ['2 resource_usage row(s) matched this scope but could not be normalized (unsafe or malformed numeric values) and are excluded from usage, analytics and joins totals (usageCoverage.invalidRows). Returned totals are partial and cover usable rows only. Raw values are not echoed.'] }) });
  const f = flowHarness({ analytics: a, usage: u });
  await bootChat(f.h);
  await openOutcomes(f.h);
  await waitFor(() => viewOf(f.h).includes('data-oe-usage-coverage'), 'usage-only notice');
  await tick(20);
  const view = viewOf(f.h);
  assert.ok(view.includes('data-oe-usage-coverage="partial"'));
  assert.ok(statHtml(view, 'invalidRows').includes('data-oe-uc-value="2"'), 'counts come from the triggering /usage coverage');
  assert.ok(statHtml(view, 'totalRows').includes('data-oe-uc-value="5"'));
  assert.ok(view.includes('could not be normalized'));
  assert.equal(view.includes('data-oe-uc-truncated-note'), false);
  assert.ok(view.includes('data-oe-limitations-note="1">' + BASE_NOTE + '</div>'));
});

test('W865 flow: analytics dataLimitations flags render when usageCoverage is missing', async () => {
  const note = `${BASE_NOTE} 3 resource_usage row(s) could not be normalized (unsafe or malformed numeric values) and are excluded from every usage-derived figure (usageCoverage.invalidRows); usage-derived figures are partial. Only the latest 1000 of 1003 usable resource_usage row(s) were included (usageCoverage.truncated=true); usage-derived figures cover the included rows only.`;
  const a = analytics({ dataLimitations: { invalidUsageRows: 3, usageRowsTruncated: true, note } });
  delete a.usageCoverage;
  const u = usagePayload();
  delete u.usageCoverage;
  const f = flowHarness({ analytics: a, usage: u });
  await bootChat(f.h);
  await openOutcomes(f.h);
  await waitFor(() => viewOf(f.h).includes('data-oe-usage-coverage'), 'limits-only notice');
  await tick(20);
  const view = viewOf(f.h);
  assert.ok(view.includes('data-oe-usage-coverage="partial"'));
  assert.ok(view.includes('data-oe-uc-limitations-note="invalid"'));
  assert.ok(view.includes('data-oe-uc-limitations-note="truncated"'));
  assert.ok(view.includes('data-oe-uc-value="3"'));
  assert.ok(view.includes('data-oe-uc-invalid-note="1"'));
  assert.ok(view.includes('data-oe-uc-truncated-note="1"'));
  assert.ok(statHtml(view, 'invalidRows').includes('data-oe-uc-value="unknown"'), 'no count from a missing coverage object is invented');
  const noteStart = view.indexOf('data-oe-limitations-note="1">');
  const legacyNote = view.slice(noteStart, view.indexOf('</div>', noteStart));
  assert.ok(legacyNote.includes(BASE_NOTE));
  assert.equal(legacyNote.includes('usageCoverage.invalidRows'), false, 'duplicate note sentences removed with the banner');
  assert.equal((view.match(/could not be normalized/g) || []).length, 1);
});

test('W865 flow: hostile warnings and note content are escaped in the real view; warnings stay bounded', async () => {
  const hostileWarnings = [
    '<img src=x onerror=alert(1)>',
    '<script>alert(2)</script>',
    '</li><li onclick="alert(3)">x',
    'A'.repeat(900),
    'extra five',
    'extra six',
  ];
  const a = analytics({
    usageCoverage: coverage({ warnings: hostileWarnings, totalRows: '<img src=x onerror=alert(8)>', invalidRows: 2 }),
    dataLimitations: { invalidUsageRows: 2, note: `${BASE_NOTE} <script>alert(9)</script>` },
  });
  const u = usagePayload({ usageCoverage: coverage({ warnings: hostileWarnings }) });
  const f = flowHarness({ analytics: a, usage: u });
  await bootChat(f.h);
  await openOutcomes(f.h);
  await waitFor(() => viewOf(f.h).includes('data-oe-usage-coverage'), 'hostile notice');
  await tick(20);
  const view = viewOf(f.h);
  assert.equal(view.includes('<img src=x onerror=alert(1)>'), false, 'hostile img warning not raw');
  assert.equal(view.includes('<script>alert(2)</script>'), false, 'hostile script warning not raw');
  assert.equal(view.includes('<script>alert(9)</script>'), false, 'hostile legacy note not raw');
  assert.ok(view.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(view.includes('&lt;script&gt;alert(2)&lt;/script&gt;'));
  assert.ok(view.includes('&lt;script&gt;alert(9)&lt;/script&gt;'));
  assert.ok(view.includes('data-oe-uc-warnings-more="1"'));
  assert.ok(view.includes('and 2 more server warning(s) not shown'));
  assert.equal(warningItems(view), 4, 'bounded to four warning items');
  assert.ok(view.includes('A'.repeat(PURE.OE_UC_WARNING_MAX_CHARS) + '…'));
  assert.equal(view.includes('A'.repeat(PURE.OE_UC_WARNING_MAX_CHARS + 1)), false);
  assert.equal(view.includes('data-oe-uc-value="&lt;img'), false, 'hostile count is not echoed');
  assert.ok(statHtml(view, 'totalRows').includes('data-oe-uc-value="unknown"'));
  assert.equal(view.includes('data-oe-uc-badge="1">&lt;'), false);
});

test('W865 flow: Arabic locale renders the notice RTL with Arabic labels and LTR numbers inside the real Outcome Economics view', async () => {
  const f = flowHarness();
  await bootChat(f.h);
  f.h.document.documentElement.lang = 'ar';
  await openOutcomes(f.h);
  await waitFor(() => viewOf(f.h).includes('data-oe-usage-coverage'), 'Arabic notice');
  await tick(20);
  const view = viewOf(f.h);
  const notice = noticeSlice(view);
  assert.ok(notice.includes('lang="ar" dir="rtl"'));
  assert.ok(notice.includes('تغطية الاستخدام جزئية'));
  assert.ok(statHtml(view, 'totalRows').includes('dir="ltr"'));
  assert.ok(statHtml(view, 'totalRows').includes('data-oe-uc-value="8"'));
  assert.equal(notice.includes('>Total rows<'), false);
  assert.ok(notice.includes('إجمالي الصفوف'));
  assert.ok(notice.includes('تحذيرات الخادم'));
  f.h.document.documentElement.lang = 'en';
});
