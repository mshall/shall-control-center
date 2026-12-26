// W847 — read-only "Storage admission" card inside the existing V7 Controls
// "Budget & hard limits" section.
//
// Part 1 slices the real W847 renderer block from v3-client.js and evaluates
// it with tiny deterministic stubs (pure HTML assertions; no network, no
// browser). Fixtures are produced by the REAL W845 builder
// (buildStorageAdmissionReport) from a local synthetic policy/snapshot —
// never production data. Part 2 drives the real client source through the
// shared VM harness with a mocked fetch boundary: owner gate (zero GET for
// blocked states), one GET on Settings open, one on explicit Refresh, no
// polling/repaint re-fetch, and the explicit-only dry-run form.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createHarness } from './_v3-client-harness.js';
import { buildStorageAdmissionReport, STORAGE_ADMISSION_SCHEMA } from '../src/storageAdmissionApi.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const POLICY = JSON.parse(readFileSync(new URL('../../../scripts/local/vanthor-storage-policy.json', import.meta.url), 'utf8'));
const BLOCK_START = '// W847-STORAGE-ADMISSION-UI-BEGIN';
const BLOCK_END = '// W847-STORAGE-ADMISSION-UI-END';
const START = SOURCE.indexOf(BLOCK_START);
const END = SOURCE.indexOf(BLOCK_END);
assert.ok(START >= 0 && END > START, 'W847 renderer block markers exist');
const PURE_BLOCK = SOURCE.slice(START, END + BLOCK_END.length);
const ROUTE = '/api/v1/v7/storage/admission';
const MAX_SAFE = 9007199254740991;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}
const PURE_CTX = vm.createContext({
  esc,
  document: { documentElement: { lang: 'en' }, querySelector() { return null; }, getElementById() { return null; } },
  currentLocale: () => 'en',
});
vm.runInContext(
  `${PURE_BLOCK}\n;globalThis.__w847 = { storageAdmissionViewHtml, storageAdmissionEnvelopeView, saAdmissionRecord, storageAdmissionBodyHtml, storageAdmissionErrorHtml, storageAdmissionBlockedHtml, storageAdmissionSectionHtml, storageAdmissionUi, storageAdmissionAccess, saDryRunValidation, saPreviewErrorHtml, saPreviewHtml, saReasonText, saText, saFmtBytes, saLevelText, saCatStatusText, storageAdmissionLastReadHtml, saEnsureDraftCategory, handleStorageAdmissionInput, handleStorageAdmissionChange };`,
  PURE_CTX,
  { filename: 'w847-pure-renderer.js' },
);
const PURE = PURE_CTX.__w847;
const clone = (value) => JSON.parse(JSON.stringify(value));

// ---------------------------------------------------------------------------
// W845-shaped fixtures built by the REAL builder from synthetic local data.
// ---------------------------------------------------------------------------
const NOW_MS = Date.parse('2026-12-26T06:00:00.000Z');
const GIB = 1024 ** 3;
const VOLUME = '/tmp/w847-synthetic-volume';
const SNAPSHOT = { totalBytes: 994610155520, freeBytes: 64424509440 };
const INVENTORY = {
  categories: { caches: { bytes: 15866281984, measured: true } },
  capturedAt: '2026-12-26T05:00:00.000Z',
};
function makeReport(overrides = {}) {
  return buildStorageAdmissionReport({
    policy: overrides.policy ?? POLICY,
    snapshot: overrides.snapshot ?? SNAPSHOT,
    inventory: overrides.inventory === undefined ? INVENTORY : overrides.inventory,
    now: NOW_MS,
    volumePath: overrides.volumePath ?? VOLUME,
    category: overrides.category ?? null,
    bytes: overrides.bytes ?? null,
  });
}
const RICH = makeReport();
assert.equal(RICH.schema, STORAGE_ADMISSION_SCHEMA);
assert.equal(RICH.pressure.level, 'critical');
assert.equal(RICH.categories.length, 11);
assert.equal(RICH.categories.find((c) => c.id === 'caches').status, 'over-cap');
assert.equal(RICH.categories.find((c) => c.id === 'logs').usedBytes, null);

const OK_SNAPSHOT = { totalBytes: 1024 * GIB, freeBytes: 800 * GIB };
const OK_INVENTORY = { categories: { caches: { bytes: GIB, measured: true } }, capturedAt: '2026-12-26T05:00:00.000Z' };
const ALLOWED_REPORT = makeReport({ snapshot: OK_SNAPSHOT, inventory: OK_INVENTORY, category: 'caches', bytes: 100 * 1024 * 1024 });
assert.equal(ALLOWED_REPORT.admission.allowed, true);
const BLOCKED_REPORT = makeReport({ category: 'caches', bytes: 1073741824 });
assert.equal(BLOCKED_REPORT.admission.allowed, false);
assert.deepEqual(BLOCKED_REPORT.admission.reasons, ['min-free-floor', 'pressure-critical', 'category-cap']);
const UNMEASURED_REPORT = makeReport({ category: 'logs', bytes: 1024 });
assert.equal(UNMEASURED_REPORT.admission.allowed, false);
assert.equal(UNMEASURED_REPORT.admission.categoryUsageMeasured, false);
assert.equal(UNMEASURED_REPORT.admission.projectedCategoryBytes, null);
assert.ok(UNMEASURED_REPORT.admission.reasons.includes('category-usage-unmeasured'));
assert.ok(UNMEASURED_REPORT.admission.reasons.includes('invalid-category-usage'));

function htmlOf(view, locale = 'en', opts = {}) {
  return PURE.storageAdmissionViewHtml(view, { locale, ...opts });
}
function setLocale(locale) {
  PURE_CTX.currentLocale = () => locale;
  PURE_CTX.document.documentElement.lang = locale;
}
function resetPureUi() {
  Object.assign(PURE.storageAdmissionUi, {
    loading: false, loaded: false, loadedAt: null, requestSeq: 0,
    view: null, error: null, blocked: null, draftCategory: '', draftBytes: '',
    previewLoading: false, preview: null, previewRequest: null, previewError: null, formError: null,
  });
  setLocale('en');
}

// ---------------------------------------------------------------------------
// 1. Static contracts
// ---------------------------------------------------------------------------
test('W847 static: mounted in the existing V7 budget section, one status GET + one explicit dry-run GET, no timer, no mutation, no cleanup link', () => {
  assert.ok(SOURCE.includes(BLOCK_START) && SOURCE.includes(BLOCK_END), 'renderer block markers present');
  assert.ok(PURE_BLOCK.includes("const STORAGE_ADMISSION_PATH = '/api/v1/v7/storage/admission';"));
  assert.ok(PURE_BLOCK.includes("const STORAGE_ADMISSION_SCHEMA = 'shall.storageAdmission.v1';"));
  assert.ok(SOURCE.includes('`${budgetLedgerForecastHtml}${storageAdmissionSectionHtml()}`'), 'card appended inside the existing Budget & hard limits section');
  assert.ok(SOURCE.includes('`${v7SectionContentHtml(\'budget\', \'budget ledger\', v7BudgetHtml)}${budgetForecastSectionHtml()}`'), 'W844 ledger+forecast literal unchanged');
  assert.ok(SOURCE.includes("loadStorageAdmission({ reason: 'settings-open' }).catch(() => {});"), 'Settings view open triggers one load');
  assert.ok(SOURCE.includes('if (t.dataset && t.dataset.saRefresh !== undefined) { refreshStorageAdmission().catch(() => {}); return; }'), 'explicit Refresh wired through the delegated view click handler');
  assert.ok(SOURCE.includes('if (t.dataset && t.dataset.saCheck !== undefined) { checkStorageAdmissionDryRun().catch(() => {}); return; }'), 'explicit dry-run Check wired through the delegated view click handler');
  assert.ok(SOURCE.includes('if (state.view === \'settings\' && handleStorageAdmissionChange(t)) return;'), 'category select change handler wired');
  assert.ok(SOURCE.includes('if (state.view === \'settings\' && handleStorageAdmissionInput(e.target)) return;'), 'bytes input handler wired');
  assert.ok(SOURCE.includes("e.target.id === 'v3-storage-admission-form'"), 'form submit (keyboard Enter) wired');
  assert.equal((SOURCE.match(/loadStorageAdmission\(\{ reason: 'settings-open' \}\)/g) || []).length, 1, 'one view-open loader call site');

  assert.equal(PURE_BLOCK.includes('setInterval'), false, 'no interval in the storage-admission block');
  assert.equal(PURE_BLOCK.includes('setTimeout'), false, 'no timeout/timer in the storage-admission block');
  assert.equal((PURE_BLOCK.match(/api\(/g) || []).length, 2, 'exactly two GET sites: status + explicit dry-run');
  assert.equal(PURE_BLOCK.includes('method: \'GET\''), true);
  assert.ok(PURE_BLOCK.includes("cache: 'no-store'"));
  assert.ok(PURE_BLOCK.includes("credentials: 'same-origin'"));
  assert.equal(/https?:\/\//.test(PURE_BLOCK), false, 'no external URL in the renderer block');
  for (const forbidden of ["method: 'POST'", "method: 'PUT'", "method: 'PATCH'", "method: 'DELETE'", 'fetch(', 'XMLHttpRequest', 'sendBeacon', 'WebSocket']) {
    assert.equal(PURE_BLOCK.includes(forbidden), false, `no mutation/raw network API: ${forbidden}`);
  }
  assert.equal(PURE_BLOCK.includes('<a '), false, 'no links (so no cleanup/apply link)');
  assert.equal((PURE_BLOCK.match(/<button\b/g) || []).length, 2, 'only Refresh + Check buttons in the block');
  for (const path of ['/cleanup', '/apply', '/delete', '/approve', 'approval-token', 'releaseClaim']) {
    assert.equal(PURE_BLOCK.includes(path), false, `no action endpoint/token plumbing: ${path}`);
  }
  assert.equal(/['"`](?:POST|PUT|PATCH|DELETE)['"`]/.test(PURE_BLOCK), false, 'no HTTP method literals other than GET');
  assert.ok(PURE_BLOCK.includes('function storageAdmissionAccess()'));
  assert.ok(PURE_BLOCK.includes("if (typeof authContentAllowed === 'function' && !authContentAllowed())"));
  assert.ok(PURE_BLOCK.includes("if (typeof ownerOnlyUiAllowed === 'function' && !ownerOnlyUiAllowed())"));
});

test('W847 static: W847 CSS is theme-variable-only, logical and mobile-safe; settings search/nav/panel counts stay 15/20/3', () => {
  const cssStart = CSS.indexOf('W847 — Storage admission');
  assert.ok(cssStart > 0, 'W847 CSS block present');
  const cssBlock = CSS.slice(cssStart);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(cssBlock), false, 'no literal colours');
  assert.equal(cssBlock.includes('url(') || cssBlock.includes('@import'), false, 'no external assets');
  assert.equal(/--[a-zA-Z0-9-]+\s*:/.test(cssBlock), false, 'no new custom-property definitions (token count pinned)');
  assert.equal(/\b(?:margin|padding|border)-(?:left|right)\b/.test(cssBlock), false, 'no physical inline-axis property');
  assert.equal(/\b(?:left|right)\s*:/.test(cssBlock), false, 'no physical left/right declarations');
  assert.equal(/\btransition\s*:/.test(cssBlock), false, 'no transition/duration declarations');
  assert.ok(cssBlock.includes('padding-inline-start'));
  assert.ok(cssBlock.includes('@media (max-width: 620px)'));
  assert.ok(cssBlock.includes('@media (max-width: 380px)'));
  assert.ok(cssBlock.includes('grid-template-columns: minmax(0, 1fr)'));
  assert.ok(cssBlock.includes('overflow-wrap: anywhere'));

  const h = createHarness({});
  const counts = vm.runInContext('SETTINGS_SEARCH_SECTIONS.length + "/" + SETTINGS_NAV_IDS.length + "/" + SETTINGS_PANEL_IDS.length', h.context);
  assert.equal(counts, '15/20/3', 'canonical 15 sections, 20 nav entries and 3 panels unchanged');
  const budgetSearch = vm.runInContext('filterSettingsSections("budget forecast")', h.context);
  assert.equal(budgetSearch.v7ControlsMatch, false, 'no new search keyword added');
  assert.equal(budgetSearch.active, true);
});

// ---------------------------------------------------------------------------
// 2. Pure renderer
// ---------------------------------------------------------------------------
test('W847 pure: envelope validation requires the read-only shall.storageAdmission.v1 shape and fails closed on malformed input', () => {
  assert.equal(PURE.storageAdmissionEnvelopeView(RICH).schema, 'shall.storageAdmission.v1');
  assert.equal(PURE.storageAdmissionEnvelopeView(null), null);
  assert.equal(PURE.storageAdmissionEnvelopeView({}), null);
  assert.equal(PURE.storageAdmissionEnvelopeView({ ...RICH, schema: 'shall.other.v1' }), null);
  assert.equal(PURE.storageAdmissionEnvelopeView({ ...RICH, version: 2 }), null);

  const readOnly = clone(RICH); readOnly.readOnly = false;
  assert.equal(PURE.storageAdmissionEnvelopeView(readOnly), null, 'readOnly:false rejected');
  for (const [key, bad] of [['sideEffects', true], ['deletionPerformed', true], ['cleanupNotOffered', false], ['actionsAvailable', true], ['approvalToken', 'TOKEN-SENTINEL']]) {
    const badView = clone(RICH); badView[key] = bad;
    assert.equal(PURE.storageAdmissionEnvelopeView(badView), null, `${key} contract violation rejected`);
  }
  const badSnap = clone(RICH); badSnap.snapshot.freeBytes = null;
  assert.equal(PURE.storageAdmissionEnvelopeView(badSnap), null, 'missing freeBytes rejected — never shown as zero');
  const badPressure = clone(RICH); badPressure.pressure.level = 'nonsense';
  assert.equal(PURE.storageAdmissionEnvelopeView(badPressure), null);
  const badCat = clone(RICH); badCat.categories[0].status = 'whatever';
  assert.equal(PURE.storageAdmissionEnvelopeView(badCat), null);
  const badUsed = clone(RICH); badUsed.categories[0].usedBytes = '0';
  assert.equal(PURE.storageAdmissionEnvelopeView(badUsed), null, 'non-null non-number usedBytes rejected');
  const badTotals = clone(RICH); delete badTotals.quotaTotals.capBytes;
  assert.equal(PURE.storageAdmissionEnvelopeView(badTotals), null);
  const badInventory = clone(RICH); badInventory.inventory = null;
  assert.equal(PURE.storageAdmissionEnvelopeView(badInventory), null);
  assert.equal(PURE.storageAdmissionEnvelopeView({ ...clone(RICH), categories: 'not-an-array' }), null);

  // Missing/malformed view renders a section-local unavailable block, never zeros.
  const unavailable = PURE.storageAdmissionViewHtml(null, { locale: 'en' });
  assert.match(unavailable, /data-sa-unavailable="1"/);
  assert.ok(unavailable.includes('shall.storageAdmission.v1'));
  assert.equal(unavailable.includes('data-sa="view"'), false);
  assert.equal(unavailable.includes('0 B'), false);
  // A partial/malformed view passed straight to the renderer also fails
  // closed (no dereference crash, no zeros).
  for (const malformedView of [{}, { ...clone(RICH), pressure: undefined }, { ...clone(RICH), categories: null }]) {
    const html = PURE.storageAdmissionViewHtml(malformedView, { locale: 'en' });
    assert.match(html, /data-sa-unavailable="1"/);
    assert.equal(html.includes('data-sa="view"'), false);
    assert.equal(html.includes('0 B'), false);
  }
});

test('W847 pure: status summary renders pressure+text label, snapshot, device, thresholds, quotas, inventory, notes/limitations and explicit read-only flags', () => {
  const html = htmlOf(RICH);
  assert.match(html, /data-sa="view" data-sa-pressure="critical"/);
  assert.match(html, /data-sa-pressure-block="1" data-sa-pressure="critical"/);
  assert.ok(html.includes('Pressure: <span data-sa-pressure-label="1">Critical</span>'), 'pressure text label, not colour-only');
  assert.ok(html.includes('critical-free-bytes'));
  assert.ok(html.includes('free bytes are at or below the critical threshold'));
  assert.ok(html.includes('below-min-free-bytes'));
  assert.ok(html.includes('Within the device budget.'));
  assert.match(html, /sa-pressure-critical/);

  // Snapshot: exact returned bytes + path + capturedAt; no invented values.
  assert.match(html, /data-sa-snapshot-total="994610155520"/);
  assert.match(html, /data-sa-snapshot-free="64424509440"/);
  assert.match(html, /data-sa-snapshot-used="930185646080"/);
  assert.ok(html.includes('994,610,155,520 B'));
  assert.ok(html.includes(`<code dir="ltr">${VOLUME}</code>`), 'snapshot path shown');
  assert.ok(html.includes(`<time datetime="${RICH.snapshot.capturedAt}" dir="ltr">`), 'capturedAt rendered as a time');
  assert.ok(html.includes('fs.statfs'));
  assert.ok(html.includes('93.52%'), 'used ratio from the response');
  assert.ok(html.includes('data-sa-device-label="1"'));
  assert.ok(html.includes('data-sa-device-budget="994610155520"'));
  assert.ok(html.includes('data-sa-device-min-free="85899345920"'));
  assert.ok(html.includes('data-sa-threshold="warnFreeBytes"'));
  assert.ok(html.includes('data-sa-threshold="criticalFreeBytes"'));
  assert.ok(html.includes('data-sa-threshold="emergencyFreeBytes"'));
  assert.ok(html.includes('data-sa-threshold="warnUsedRatio"'));
  assert.ok(html.includes('not set'), 'null ratio thresholds are not set (never zero)');

  // Quota totals.
  assert.match(html, /data-sa-qt-categories="11"/);
  assert.match(html, /data-sa-qt-measured="1"/);
  assert.match(html, /data-sa-qt-used="15866281984"/);
  assert.match(html, /data-sa-qt-cap="418759311360"/);
  assert.match(html, /data-sa-qt-reserved="185757335552"/);
  assert.match(html, /data-sa-qt-overcap="2981380096"/);
  assert.match(html, /data-sa-qt-reclaimable="11571314688"/);
  assert.ok(html.includes('data-sa-qt-overcap-categories="1"'));
  assert.ok(html.includes('<code dir="ltr">caches</code>'));
  assert.ok(html.includes('data-sa-inventory-supplied="true"'));
  assert.ok(html.includes('data-sa-inventory-measured="1"'));

  // 11 categories, required fields on each.
  const cards = html.match(/<li class="sa-cat"/g) || [];
  assert.equal(cards.length, 11, 'all 11 policy categories rendered');
  const caches = html.match(/<li class="sa-cat" data-sa-cat="caches"[\s\S]*?<\/li>/)?.[0] || '';
  assert.ok(caches.includes('data-sa-cat-status="over-cap"'));
  assert.ok(caches.includes('data-sa-cat-used="15866281984"'));
  assert.ok(caches.includes('15,866,281,984 B'));
  assert.ok(caches.includes('data-sa-level="warn"'), 'admissionBlockAtOrAbove rendered');
  assert.ok(caches.includes('protected') === false);
  assert.ok(caches.includes('evictable'));
  const kiorly = html.match(/<li class="sa-cat" data-sa-cat="kiorly"[\s\S]*?<\/li>/)?.[0] || '';
  assert.ok(kiorly.includes('data-sa-cat-protected="1"'));
  assert.ok(kiorly.includes('not evictable'));
  const logs = html.match(/<li class="sa-cat" data-sa-cat="logs"[\s\S]*?<\/li>/)?.[0] || '';
  assert.ok(logs.includes('data-sa-cat-used="unmeasured"'), 'null usedBytes renders as unmeasured');
  assert.ok(logs.includes('unmeasured'));
  assert.equal(logs.includes('data-sa-cat-used="0"'), false, 'null usedBytes is never shown as 0');
  assert.ok(logs.includes('data-sa-cat-status="unmeasured"'));
  assert.ok(logs.includes('data-sa-cat-status-label="1">unmeasured'));

  // Notes/limitations from the response.
  assert.ok(html.includes('data-sa-limitations-list="1"'));
  assert.ok(html.includes('Snapshot numbers are a point-in-time fs.statfs read'));
  assert.ok(html.includes('data-sa-notes-list="1"'));
  assert.ok(html.includes('Read-only storage admission status; no file, directory, branch or database row was changed'));
  assert.ok(html.includes('data-sa-notes="1"'));

  // Explicit safety flags and copy — no action/token affordance.
  for (const [flag, value] of [['sideEffects', 'false'], ['deletionPerformed', 'false'], ['cleanupNotOffered', 'true'], ['actionsAvailable', 'false'], ['approvalToken', 'null']]) {
    assert.ok(html.includes(`data-sa-flag="${flag}" data-sa-flag-value="${value}"`), `explicit ${flag} flag`);
  }
  assert.ok(html.includes('<code>sideEffects</code>: <strong>false</strong>'));
  assert.ok(html.includes('<code>deletionPerformed</code>: <strong>false</strong>'));
  assert.ok(html.includes('<code>cleanupNotOffered</code>: <strong>true</strong>'));
  assert.ok(html.includes('<code>actionsAvailable</code>: <strong>false</strong>'));
  assert.ok(html.includes('Cleanup is a separate owner-approved operation'));
  assert.ok(html.includes('data-sa-safety-copy="1"'));
  assert.ok(html.includes('data-sa-readonly="1"') === false, 'read-only badge lives on the section, not the view body');
  assert.equal((html.match(/<button\b/g) || []).length, 1, 'view body has only the Check button; Refresh lives on the section');
  assert.equal(html.includes('<a '), false, 'no links');
});

test('W847 pure: all four pressure levels have text labels (not colour-only) and an honest empty-reason state', () => {
  for (const [level, label] of [['ok', 'OK'], ['warn', 'Warning'], ['critical', 'Critical'], ['emergency', 'Emergency']]) {
    const v = clone(RICH);
    v.pressure.level = level;
    v.pressure.reasons = [];
    const html = htmlOf(v);
    assert.match(html, new RegExp(`data-sa-pressure="${level}"`));
    assert.ok(html.includes(`data-sa-pressure-label="1">${label}</span>`), `${level} text label`);
    assert.ok(html.includes('No pressure threshold is triggered.'));
    assert.ok(html.includes(`sa-pressure-${level}`));
  }
});

test('W847 pure: a view with unmeasured usage never fabricates zero/free; quota over-cap list and unknown/missing fields stay honest', () => {
  // No inventory at all: all 11 categories unmeasured, totals measured 0.
  const noInventory = makeReport({ inventory: null });
  assert.equal(noInventory.categories.every((c) => c.usedBytes === null && c.status === 'unmeasured'), true);
  const html = htmlOf(noInventory);
  assert.equal((html.match(/data-sa-cat-used="unmeasured"/g) || []).length, 11);
  assert.equal(/data-sa-cat-used="0"/.test(html), false, 'no fabricated zero usage');
  assert.match(html, /data-sa-qt-measured="0"/);
  assert.ok(html.includes('data-sa-inventory-supplied="false"'));
  assert.ok(html.includes('not supplied — category usage is unmeasured and admission fails closed'));
  assert.ok(html.includes('none'), 'no over-cap categories shown as none');
  assert.equal(html.includes('0 B'), true, 'real numeric zero totals remain 0 B (quota totals include real zeros)');

  // Missing optional view fields never crash or display undefined/NaN.
  const sparse = clone(RICH);
  delete sparse.snapshot.usedRatio;
  delete sparse.snapshot.freeRatio;
  delete sparse.device.thresholds.warnUsedRatio;
  sparse.notes = [];
  sparse.limitations = [];
  const sparseHtml = htmlOf(sparse);
  assert.equal(sparseHtml.includes('undefined'), false);
  assert.equal(sparseHtml.includes('NaN'), false);
  assert.ok(sparseHtml.includes('data-sa-snapshot-total="994610155520"'));
  assert.equal(sparseHtml.includes('data-sa-notes="1"'), false, 'empty notes/limitations section is omitted');
});

test('W847 pure: preview renders actual allowed/blocked verdict with reasons and signed headroom', () => {
  const allowed = PURE.saPreviewHtml(ALLOWED_REPORT.admission, ALLOWED_REPORT, (k, en) => en);
  assert.match(allowed, /data-sa-preview="1" data-sa-verdict="allowed"/);
  assert.ok(allowed.includes('Allowed — dry-run only'));
  assert.ok(allowed.includes('data-sa-allowed="true"'));
  assert.ok(allowed.includes('data-sa-blocked="false"'));
  assert.ok(allowed.includes('data-sa-applied="false"'));
  assert.ok(allowed.includes('No blocking reason was reported.'));
  assert.ok(allowed.includes('data-sa-headroom-field="freeBytesAboveMinFreeFloor"'));
  assert.ok(allowed.includes('data-sa-preview-requested="104857600"'));

  const blocked = PURE.saPreviewHtml(BLOCKED_REPORT.admission, BLOCKED_REPORT, (k, en) => en);
  assert.match(blocked, /data-sa-preview="1" data-sa-verdict="blocked"/);
  assert.ok(blocked.includes('Blocked — dry-run only'));
  assert.ok(blocked.includes('data-sa-allowed="false"'));
  assert.ok(blocked.includes('data-sa-blocked="true"'));
  assert.ok(blocked.includes('min-free-floor'));
  assert.ok(blocked.includes('projected free space would fall below the minimum free floor'));
  assert.ok(blocked.includes('pressure-critical'));
  assert.ok(blocked.includes('category-cap'));
  assert.ok(blocked.includes('category cap'));
  assert.ok(blocked.includes('data-sa-headroom-field="freeBytesAboveMinFreeFloor"'));
  assert.ok(blocked.includes('-22,548,578,304 B'), 'signed negative headroom shown honestly');
  assert.ok(blocked.includes('-4,055,121,920 B'), 'negative category cap headroom shown');
  assert.ok(blocked.includes('data-sa-headroom-field="categoryCapHeadroomBytes"'));
  assert.ok(blocked.includes('data-sa-headroom-field="deviceBudgetHeadroomBytes"'));
  assert.ok(blocked.includes('Negative headroom means the requirement is exceeded.'));
  assert.equal(blocked.includes('data-sa-preview-unmeasured-note="1"'), false, 'measured category has no unmeasured note');
});

test('W847 pure: unmeasured-category dry-run fails closed with unmeasured (never zero / allow-by-default)', () => {
  const a = UNMEASURED_REPORT.admission;
  const html = PURE.saPreviewHtml(a, UNMEASURED_REPORT, (k, en) => en);
  assert.match(html, /data-sa-verdict="blocked"/);
  assert.ok(html.includes('data-sa-category-usage-measured="false"'));
  assert.ok(html.includes('category-usage-unmeasured'));
  assert.ok(html.includes('category usage is unmeasured — admission fails closed'));
  assert.ok(html.includes('invalid-category-usage'));
  assert.ok(html.includes('data-sa-preview-unmeasured-note="1"'));
  assert.ok(html.includes('data-sa-preview-category-used=""'));
  assert.ok(html.includes('data-sa-headroom-field="categoryCapHeadroomBytes"><span class="muted">not reported</span>'));
  assert.equal(html.includes('data-sa-allowed="true"'), false, 'unmeasured usage is never allowed');
});

test('W847 pure: dry-run byte validation is canonical non-negative integer and bounded by the safe integer cap — no request on invalid input', () => {
  const ui = { view: RICH, draftCategory: 'caches', draftBytes: '' };
  for (const [raw, code] of [
    ['', 'formErrorEmpty'], ['   ', 'formErrorEmpty'], ['-1', 'formErrorInvalid'], ['+1', 'formErrorInvalid'],
    ['1.0', 'formErrorInvalid'], ['1e3', 'formErrorInvalid'], ['01', 'formErrorInvalid'], ['abc', 'formErrorInvalid'],
    ['0x10', 'formErrorInvalid'], ['1,024', 'formErrorInvalid'], ['9007199254740992', 'formErrorTooBig'],
    ['999999999999999999999999999999999999', 'formErrorTooBig'],
  ]) {
    ui.draftBytes = raw;
    const result = PURE.saDryRunValidation(ui);
    assert.equal(result.ok, false, `${JSON.stringify(raw)} rejected`);
    assert.equal(result.code, code, `${JSON.stringify(raw)} error code`);
  }
  for (const raw of ['0', '1', '1073741824', String(MAX_SAFE)]) {
    ui.draftBytes = raw;
    const result = PURE.saDryRunValidation(ui);
    assert.equal(result.ok, true, `${raw} accepted`);
    assert.equal(result.bytes, Number(raw));
  }
  ui.draftCategory = 'not-a-returned-category';
  ui.draftBytes = '1';
  assert.equal(PURE.saDryRunValidation(ui).code, 'formErrorCategory', 'category must be one of the returned categories');
});

test('W847 pure: error, preview-error and blocked renderers are section-local and map 400/401/403/404/503 honestly', () => {
  const L = (key, en) => en;
  for (const [status, code, needle] of [
    [400, 'storage_admission/invalid_query', 'rejected (HTTP 400)'],
    [400, 'storage_admission/invalid_bytes', 'rejected (HTTP 400)'],
    [401, 'auth/not-signed-in', 'Sign in as the instance owner'],
    [403, 'authz/route-not-wired', 'owner-only'],
    [404, 'not_found', 'unavailable on this runtime (HTTP 404)'],
    [503, 'storage_admission/config_unavailable', 'configuration is unavailable (HTTP 503)'],
    [503, 'storage_admission/snapshot_unavailable', 'snapshot is unavailable (HTTP 503)'],
    [503, 'other', 'source is unavailable (HTTP 503)'],
    [500, 'storage_admission/internal_error', 'unavailable (HTTP 500)'],
  ]) {
    const html = PURE.storageAdmissionErrorHtml({ status, code }, L);
    assert.ok(html.includes('data-sa-error="1"'));
    assert.ok(html.includes(`data-sa-error-status="${status}"`));
    assert.ok(html.includes(`data-sa-error-code="${code}"`));
    assert.ok(html.includes(needle), `${status}/${code} mapping`);
    assert.equal(html.includes('data-sa="view"'), false, 'error replaces only the card body view');
  }
  const shape = PURE.storageAdmissionErrorHtml({ status: 200, code: 'ui/unexpected-shape' }, L);
  assert.ok(shape.includes('did not match the read-only shall.storageAdmission.v1 contract'));
  assert.equal(/0 B/.test(shape), false, 'shape error shows no numbers');

  for (const [status, needle] of [[400, 'rejected (HTTP 400)'], [503, 'unavailable (HTTP 503)'], [500, 'unavailable (HTTP 500)']]) {
    const html = PURE.saPreviewErrorHtml({ status, code: 'storage_admission/invalid_bytes' }, L);
    assert.ok(html.includes('data-sa-preview-error="1"'));
    assert.ok(html.includes(`data-sa-preview-error-status="${status}"`));
    assert.ok(html.includes(needle));
  }
  assert.ok(PURE.saPreviewErrorHtml({ status: 200, code: 'ui/unexpected-shape' }, L).includes('did not match shall.storageAdmission.v1'));

  for (const [reason, needle] of [['non_owner', 'not the instance owner'], ['checking', 'not been verified yet'], ['signed_out', 'signed out'], ['locked', 'session is locked']]) {
    const html = PURE.storageAdmissionBlockedHtml(reason, L);
    assert.ok(html.includes(`data-sa-blocked="${reason}"`));
    assert.ok(html.includes(needle), `${reason} message`);
    assert.ok(html.includes('Owner-only.'));
  }
});

test('W847 pure: hostile returned strings are escaped everywhere (labels, ids, reasons, path, notes)', () => {
  const hostile = clone(RICH);
  hostile.device.label = '<img src=x onerror=alert(1)>Device';
  hostile.device.role = '<svg onload=alert(2)>';
  hostile.device.id = 'dev"><script>alert(3)</script>';
  hostile.snapshot.path = '/tmp/<script>alert(4)</script>';
  hostile.pressure.reasons = ['<b onmouseover=alert(5)>reason'];
  hostile.categories[0].label = '<script>alert(6)</script>Hostile Category';
  hostile.categories[0].id = 'cat"><script>alert(7)</script>';
  hostile.categories[0].admissionBlockAtOrAbove = 'warn';
  hostile.quotaTotals.overCapCategories = ['<script>alert(8)</script>'];
  hostile.notes = ['<img src=x onerror=alert(9)>note'];
  hostile.limitations = ['<svg onload=alert(10)>limitation'];
  hostile.inventory.capturedAt = '"><script>alert(11)</script>';
  const html = htmlOf(hostile);
  for (const raw of ['<script>', '<img src=x', '<svg onload', '<b onmouseover']) {
    assert.equal(html.includes(raw), false, `raw hostile markup absent: ${raw}`);
  }
  assert.ok(html.includes('&lt;script&gt;alert(6)&lt;/script&gt;Hostile Category'));
  assert.ok(html.includes('cat&quot;&gt;&lt;script&gt;alert(7)&lt;/script&gt;'));
  assert.ok(html.includes('/tmp/&lt;script&gt;alert(4)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(9)&gt;note'));
  assert.ok(html.includes('&lt;svg onload=alert(10)&gt;limitation'));
  assert.ok(html.includes('&lt;b onmouseover=alert(5)&gt;reason'));
});

test('W847 pure: Arabic locale is RTL with Arabic labels and LTR-bound times/codes; EN default remains unchanged', () => {
  resetPureUi();
  PURE.storageAdmissionUi.view = RICH;
  const enSection = PURE.storageAdmissionSectionHtml();
  assert.ok(enSection.includes('id="v3-storage-admission"'));
  assert.ok(enSection.includes('data-sa="section"'));
  assert.ok(enSection.includes('Storage admission'));
  assert.ok(enSection.includes('>Refresh</button>'));
  assert.ok(enSection.includes('aria-label="Refresh storage admission"'));
  assert.ok(enSection.includes('Read-only'));
  assert.ok(enSection.includes('Cleanup is a separate owner-approved operation'));

  setLocale('ar');
  const arSection = PURE.storageAdmissionSectionHtml();
  assert.ok(arSection.includes('lang="ar" dir="rtl"'));
  assert.ok(arSection.includes('قبول التخزين'));
  assert.ok(arSection.includes('تحديث'));
  assert.ok(arSection.includes('للقراءة فقط'));
  assert.equal(arSection.includes('>Refresh</button>'), false, 'Arabic button label is Arabic');
  const arView = htmlOf(RICH, 'ar');
  assert.ok(arView.includes('lang="ar" dir="rtl"'));
  assert.ok(arView.includes('الضغط'));
  assert.ok(arView.includes('حرج'));
  assert.ok(arView.includes('فحص القبول (تجريبي)'));
  assert.ok(arView.includes('data-sa-pressure="critical"'), 'data attrs stay machine-readable');
  assert.ok(arView.includes('<time datetime="' + RICH.snapshot.capturedAt + '" dir="ltr">'));
  assert.ok(/dir="ltr"/.test(arView), 'times/codes stay LTR');
  resetPureUi();
});

test('W847 pure: section renders the blocked note for every non-owner reason and sends no request', () => {
  resetPureUi();
  PURE.storageAdmissionUi.blocked = 'non_owner';
  PURE_CTX.state = { auth: { blocked: false, locked: false, phase: 'signed_in', user: { isInstanceOwner: false } } };
  PURE_CTX.authContentAllowed = () => true;
  PURE_CTX.ownerOnlyUiAllowed = () => false;
  assert.equal(PURE.storageAdmissionAccess().reason, 'non_owner');
  PURE.storageAdmissionUi.blocked = null;
  const blockedHtml = PURE.storageAdmissionBodyHtml({ locale: 'en' });
  assert.match(blockedHtml, /data-sa-blocked="non_owner"/);
  assert.equal(blockedHtml.includes('data-sa="view"'), false);
  delete PURE_CTX.state;
  delete PURE_CTX.authContentAllowed;
  delete PURE_CTX.ownerOnlyUiAllowed;
  resetPureUi();
});

// ---------------------------------------------------------------------------
// 3. Flow: real client source via the shared VM harness + mocked fetch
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

function flowHarness(options = {}) {
  let current = options.response === undefined ? RICH : options.response;
  const h = createHarness({
    url: '/v3?workspaceId=w1&experience=chat&view=chat&projectId=p1&conversationId=c1',
    onFetch: ({ pathname, method, u }) => {
      if (pathname === ROUTE) {
        if (method !== 'GET') return { httpStatus: 405, body: { error: 'method not allowed', code: 'storage_admission/method_not_allowed' } };
        if (typeof options.respond === 'function') return options.respond(u);
        return current;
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
  const saCalls = () => h.calls.filter((c) => c.path.startsWith(ROUTE));
  const saFetches = () => fetchDetails.filter((d) => d.path.startsWith(ROUTE));
  const setResponse = (next) => { current = next; };
  const ui = () => vm.runInContext('storageAdmissionUi', h.context);
  const body = () => h.getElement('#sa-body').innerHTML;
  const viewHtml = () => h.getElement('#v3-view').innerHTML;
  return { h, fetchDetails, saCalls, saFetches, setResponse, ui, body, viewHtml };
}
function clickControl(h, dataset) {
  const target = { dataset, closest: () => target };
  h.api.handleViewClick({ target, target, preventDefault() {} });
}
function clickRefresh(h) { clickControl(h, { saRefresh: '1' }); }
function clickCheck(h) { clickControl(h, { saCheck: '1' }); }
function setDraftCategory(h, value) {
  vm.runInContext(`handleStorageAdmissionChange({ dataset: { saField: 'category' }, value: ${JSON.stringify(value)} })`, h.context);
}
function setDraftBytes(h, value) {
  vm.runInContext(`handleStorageAdmissionInput({ dataset: { saField: 'bytes' }, value: ${JSON.stringify(value)} })`, h.context);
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
function v7PollTimer(h) {
  for (const [id, timer] of h.timers) {
    if (timer.ms === 15000 && /loadSettingsV7/.test(String(timer.fn))) return { id, ...timer };
  }
  return null;
}

test('W847 flow: Settings open sends exactly one owner GET; Refresh adds one; no polling; 15s V7 repaint does not refetch; search re-render does not refetch', async () => {
  const f = flowHarness();
  await bootOwner(f.h);
  assert.equal(f.saCalls().length, 0, 'chat boot does not read storage admission');

  await openSettings(f.h);
  await waitFor(() => f.saCalls().length === 1 && f.ui().loading === false, 'first storage admission load');
  assert.equal(f.saCalls().length, 1, 'exactly one GET on Settings open');
  const d = f.saFetches()[0];
  assert.equal(d.opts.method, 'GET');
  assert.equal(d.opts.cache, 'no-store');
  assert.equal(d.opts.credentials, 'same-origin');
  assert.equal(d.opts.headers.accept, 'application/json');
  assert.equal(d.path, ROUTE, 'status GET has no query');
  assert.equal(f.h.calls.some((c) => c.path.startsWith(ROUTE) && c.method !== 'GET'), false, 'no mutation');
  assert.equal(f.viewHtml().includes('data-sa="section"'), true, 'card mounted in the rendered Settings view');
  assert.ok(f.viewHtml().includes('data-v7-section="budget"'), 'still inside the existing V7 budget section');
  assert.match(f.body(), /data-sa="view"/);
  assert.match(f.body(), /data-sa-pressure="critical"/);
  assert.match(f.body(), /data-sa-cat="caches"/);
  assert.equal(f.ui().loaded, true);
  assert.equal(f.ui().view.schema, STORAGE_ADMISSION_SCHEMA);

  await tick(80);
  assert.equal(f.saCalls().length, 1, 'no timer-driven storage admission GET');

  clickRefresh(f.h);
  await waitFor(() => f.saCalls().length === 2 && f.ui().loading === false, 'Refresh load');
  assert.equal(f.saCalls().length, 2, 'Refresh adds exactly one GET');
  assert.equal(f.saFetches()[1].opts.cache, 'no-store');
  assert.equal(f.saCalls()[1].method, 'GET');
  assert.match(f.body(), /data-sa="view"/);
  await tick(80);
  assert.equal(f.saCalls().length, 2, 'no polling after Refresh');

  // The V7 15 s poll repaint must not re-fetch storage admission, and must
  // preserve the dry-run draft state (rendered from UI state).
  setDraftCategory(f.h, 'caches');
  setDraftBytes(f.h, '2048');
  const timer = v7PollTimer(f.h);
  assert.ok(timer, 'the existing V7 15s poll timer is scheduled');
  f.h.timers.delete(timer.id);
  timer.fn();
  await tick(80);
  assert.equal(f.saCalls().length, 2, '15s V7 repaint does not refetch storage admission');
  // The V7 poll paints settingsV7ControlsBodyHtml() from in-memory state; in
  // this DOM-light harness that string is the section the browser would mount.
  const repaintedSection = vm.runInContext('storageAdmissionSectionHtml()', f.h.context);
  assert.match(repaintedSection, /data-sa="view"/, 'repaint uses the in-memory status view');
  assert.ok(repaintedSection.includes('value="2048"'), 'draft bytes survive the V7 repaint');
  assert.match(repaintedSection, /<option value="caches" selected/, 'draft category survives the V7 repaint');
  assert.equal(repaintedSection.includes('data-sa-preview="1"'), false, 'no preview fetched just by typing/selecting');

  vm.runInContext('setSettingsSearchQuery("v7 controls"); renderSettings();', f.h.context);
  await tick(30);
  assert.equal(f.saCalls().length, 2, 'search re-render does not re-fetch');

  const enSection = vm.runInContext('storageAdmissionSectionHtml()', f.h.context);
  assert.ok(enSection.includes('id="v3-storage-admission"'));
  assert.ok(enSection.includes('type="button"'));
  assert.ok(enSection.includes('data-sa-refresh="1"'));
  assert.ok(enSection.includes('>Refresh</button>'));
  assert.ok(enSection.includes('aria-label="Refresh storage admission"'));
  assert.ok(enSection.includes('Read-only'));
  assert.equal(/data-sa-refresh="1"[^>]*disabled/.test(enSection), false, 'Refresh enabled for allowed idle owner');
  assert.equal(f.h.getElement('#sa-body').getAttribute('aria-busy'), 'false');
  assert.ok(f.body().includes('aria-live') === false, 'aria-live lives on the section body');
  // A V7 panel repaint during load must not leave the header button stuck on
  // "Refreshing…" once the request has completed.
  const refreshEl = f.h.document.getElementById('sa-refresh');
  refreshEl.textContent = 'جارٍ التحديث…';
  vm.runInContext('paintStorageAdmission()', f.h.context);
  assert.equal(refreshEl.textContent, 'Refresh', 'paint restores the Refresh label after loading ends');

  f.h.document.documentElement.lang = 'ar';
  f.h.context.currentLocale = () => 'ar';
  const arSection = vm.runInContext('storageAdmissionSectionHtml()', f.h.context);
  assert.ok(arSection.includes('lang="ar" dir="rtl"'));
  assert.ok(arSection.includes('قبول التخزين'));
  assert.ok(arSection.includes('تحديث'));
  assert.ok(arSection.includes('للقراءة فقط'));
  assert.equal(arSection.includes('>Refresh</button>'), false, 'Arabic button labelled in Arabic');
  f.h.context.currentLocale = () => 'en';
  f.h.document.documentElement.lang = 'en';
});

test('W847 flow: blocked sessions (non-owner, signed out, locked, pending) show a note and send NO GET', async () => {
  const f = flowHarness();
  await bootOwner(f.h);
  f.h.getElement('#sa-body');
  assert.equal(f.saCalls().length, 0);

  setAuth(f.h, { phase: 'signed_in', owner: false });
  assert.equal(vm.runInContext('storageAdmissionAccess().reason', f.h.context), 'non_owner');
  let ok = await vm.runInContext('loadStorageAdmission({ reason: "view-open" })', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.saCalls().length, 0, 'non-owner sends no request');
  assert.match(f.body(), /data-sa-blocked="non_owner"/);
  assert.ok(f.body().includes('not the instance owner'));

  setAuth(f.h, { phase: 'signed_out', blocked: true });
  assert.equal(vm.runInContext('storageAdmissionAccess().reason', f.h.context), 'signed_out');
  ok = await vm.runInContext('loadStorageAdmission({ reason: "view-open" })', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.saCalls().length, 0, 'signed-out sends no request');
  assert.match(f.body(), /data-sa-blocked="signed_out"/);

  setAuth(f.h, { phase: 'signed_in', owner: true, locked: true });
  assert.equal(vm.runInContext('storageAdmissionAccess().reason', f.h.context), 'locked');
  ok = await vm.runInContext('loadStorageAdmission({ reason: "view-open" })', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.saCalls().length, 0, 'locked session sends no request');
  assert.match(f.body(), /data-sa-blocked="locked"/);

  setAuth(f.h, { phase: 'pending', blocked: true });
  assert.equal(vm.runInContext('storageAdmissionAccess().reason', f.h.context), 'checking');
  ok = await vm.runInContext('loadStorageAdmission({ reason: "view-open" })', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.saCalls().length, 0, 'pending session sends no request');
  assert.match(f.body(), /data-sa-blocked="checking"/);

  // A blocked dry-run click also sends nothing.
  setAuth(f.h, { phase: 'signed_in', owner: false });
  const before = f.saCalls().length;
  await vm.runInContext('checkStorageAdmissionDryRun()', f.h.context);
  assert.equal(f.saCalls().length, before, 'blocked dry-run sends no request');

  // The legacy local single owner is still allowed by the existing owner UI gate.
  setAuth(f.h, { phase: 'local' });
  ok = await vm.runInContext('loadStorageAdmission({ reason: "view-open" })', f.h.context);
  assert.equal(ok, true);
  await tick(10);
  assert.equal(f.saCalls().length, 1, 'legacy local owner reads');
  assert.match(f.body(), /data-sa="view"/);

  // Older signed-in runtime without the additive isInstanceOwner flag stays owner.
  setAuth(f.h, { phase: 'signed_in', owner: true, legacy: true });
  ok = await vm.runInContext('loadStorageAdmission({ reason: "view-open" })', f.h.context);
  assert.equal(ok, true);
  await tick(10);
  assert.equal(f.saCalls().length, 2);
});

test('W847 flow: a non-owner Settings open sends zero storage-admission GET (existing V7 owner block remains)', async () => {
  const f = flowHarness();
  setAuth(f.h, { phase: 'signed_in', owner: false });
  const booted = await f.h.api.bootNavigation();
  assert.equal(booted, true);
  await tick(20);
  await openSettings(f.h);
  await tick(40);
  assert.equal(f.saCalls().length, 0, 'non-owner never fetches storage admission');
  assert.ok(f.viewHtml().includes('data-v7-blocked="1"'), 'existing V7 owner-only block remains');
  assert.equal(f.viewHtml().includes('id="v3-storage-admission"'), false, 'the owner-only V7 gate hides the card');
  assert.equal(f.ui().blocked, 'non_owner');
});

test('W847 flow: 503 config_unavailable, 400, 404 and malformed response stay section-local; explicit Refresh recovers with one GET', async () => {
  const f = flowHarness({ response: { httpStatus: 503, body: { error: 'storage admission configuration is unavailable', code: 'storage_admission/config_unavailable' } } });
  await bootOwner(f.h);
  await openSettings(f.h);
  await waitFor(() => f.saCalls().length === 1 && f.ui().loaded && !f.ui().loading, '503 config load');

  const page = f.viewHtml();
  assert.ok(page.includes('data-v7-section="budget"'), 'existing budget ledger section remains rendered');
  assert.equal(page.includes('Could not load this view'), false, 'no page-level error state');
  const errBody = f.body();
  assert.match(errBody, /data-sa-error="1"/);
  assert.match(errBody, /data-sa-error-status="503"/);
  assert.match(errBody, /data-sa-error-code="storage_admission\/config_unavailable"/);
  assert.match(errBody, /configuration is unavailable \(HTTP 503\)/);
  assert.equal(errBody.includes('data-sa="view"'), false, 'no numbers while config is unavailable');
  assert.equal(f.ui().view, null);

  f.setResponse({ httpStatus: 400, body: { error: 'invalid bytes', code: 'storage_admission/invalid_bytes' } });
  clickRefresh(f.h);
  await waitFor(() => f.saCalls().length === 2 && f.ui().loaded && !f.ui().loading, '400 load');
  assert.match(f.body(), /data-sa-error-status="400"/);
  assert.ok(f.body().includes('rejected (HTTP 400)'));
  assert.ok(f.body().includes('storage_admission/invalid_bytes'));
  assert.equal(f.body().includes('data-sa="view"'), false);

  f.setResponse({ httpStatus: 404, body: { error: 'not found', code: 'not_found' } });
  clickRefresh(f.h);
  await waitFor(() => f.saCalls().length === 3 && f.ui().loaded && !f.ui().loading, '404 load');
  assert.match(f.body(), /data-sa-error-status="404"/);
  assert.ok(f.body().includes('unavailable on this runtime (HTTP 404)'));
  assert.ok(f.viewHtml().includes('data-v7-section="budget"'));

  // Malformed 200 shape: section-local unavailable, never a crash / zero.
  const malformed = clone(RICH);
  delete malformed.snapshot;
  f.setResponse(malformed);
  clickRefresh(f.h);
  await waitFor(() => f.saCalls().length === 4 && f.ui().loaded && !f.ui().loading, 'shape-error load');
  assert.match(f.body(), /data-sa-error-code="ui\/unexpected-shape"/);
  assert.match(f.body(), /did not match the read-only shall.storageAdmission\.v1 contract/);
  assert.equal(f.ui().view, null);
  assert.equal(f.body().includes('0 B'), false, 'no fabricated numbers on malformed response');

  // Recovery on explicit Refresh.
  f.setResponse(RICH);
  clickRefresh(f.h);
  await waitFor(() => f.saCalls().length === 5 && f.ui().loaded && !f.ui().loading && Boolean(f.ui().view), 'recovered load');
  assert.match(f.body(), /data-sa="view"/);
  assert.match(f.body(), /data-sa-pressure="critical"/);
  assert.equal(f.body().includes('data-sa-error'), false);
  assert.equal(f.saCalls().length, 5);
});

test('W847 flow: dry-run is explicit-only, sends the exact category+bytes query, renders allowed/blocked/headroom; select/type never fetch', async () => {
  const f = flowHarness({
    respond: (u) => {
      if (u.searchParams.has('category')) {
        const category = u.searchParams.get('category');
        const bytes = Number(u.searchParams.get('bytes'));
        if (category === 'caches' && bytes === 104857600) return ALLOWED_REPORT;
        return makeReport({ category, bytes });
      }
      return RICH;
    },
  });
  await bootOwner(f.h);
  await openSettings(f.h);
  await waitFor(() => f.saCalls().length === 1 && f.ui().loading === false, 'status load');
  const loadedUi = f.ui();
  assert.equal(loadedUi.draftCategory, 'kiorly', 'default select is the first returned category');

  // Selecting/typing must never issue a request.
  setDraftCategory(f.h, 'caches');
  setDraftBytes(f.h, '1073741824');
  await tick(20);
  assert.equal(f.saCalls().length, 1, 'select/type send no request');
  assert.equal(f.body().includes('data-sa-preview="1"'), false);

  // Mark the form as the active element: the repaint must restore focus to Check.
  const saCheckEl = f.h.document.getElementById('sa-check');
  f.h.document.activeElement = saCheckEl;

  clickCheck(f.h);
  await waitFor(() => f.saCalls().length === 2 && f.ui().previewLoading === false && Boolean(f.ui().preview), 'blocked dry-run result');
  assert.equal(f.saCalls()[1].path, `${ROUTE}?category=caches&bytes=1073741824`, 'exact dry-run query');
  assert.equal(f.saCalls()[1].method, 'GET');
  assert.equal(f.saFetches()[1].opts.method, 'GET');
  assert.equal(f.saFetches()[1].opts.cache, 'no-store');
  assert.equal(f.saFetches()[1].opts.credentials, 'same-origin');
  assert.match(f.body(), /data-sa-preview="1" data-sa-verdict="blocked"/);
  assert.ok(f.body().includes('data-sa-allowed="false"'));
  assert.ok(f.body().includes('data-sa-blocked="true"'));
  assert.ok(f.body().includes('min-free-floor'));
  assert.ok(f.body().includes('-22,548,578,304 B'));
  assert.ok(f.body().includes('data-sa-headroom-field="categoryCapHeadroomBytes"'));
  assert.equal(f.ui().preview.requestedBytes, 1073741824);
  assert.equal(f.h.document.activeElement, saCheckEl, 'focus restored to the Check button after repaint');

  await tick(40);
  assert.equal(f.saCalls().length, 2, 'no automatic retry after a dry-run');
  // Re-render / poll repaint after a preview keeps the preview from state and does not fetch.
  vm.runInContext('paintSettingsV7ControlsPanel()', f.h.context);
  assert.equal(f.saCalls().length, 2, 'repaint after preview does not fetch');
  assert.match(f.body(), /data-sa-preview="1"/);
  assert.ok(f.body().includes('value="1073741824"'), 'preview keeps the draft bytes in the form');

  // Invalid input: no request, section-local form error.
  setDraftBytes(f.h, '1e3');
  clickCheck(f.h);
  await tick(20);
  assert.equal(f.saCalls().length, 2, 'invalid bytes send no request');
  assert.match(f.body(), /data-sa-form-error="formErrorInvalid"/);
  assert.equal(f.ui().preview, null, 'previous preview is not kept beside a form error');
  setDraftBytes(f.h, '');
  clickCheck(f.h);
  await tick(20);
  assert.equal(f.saCalls().length, 2, 'empty bytes send no request');
  assert.match(f.body(), /data-sa-form-error="formErrorEmpty"/);
  setDraftBytes(f.h, '9007199254740992');
  clickCheck(f.h);
  await tick(20);
  assert.equal(f.saCalls().length, 2, 'over-cap bytes send no request');
  assert.match(f.body(), /data-sa-form-error="formErrorTooBig"/);
  // The select is constrained to categories returned by the response.
  setDraftCategory(f.h, 'not-a-returned-category');
  setDraftBytes(f.h, '1');
  clickCheck(f.h);
  await tick(20);
  assert.equal(f.saCalls().length, 2, 'unknown category sends no request');
  assert.match(f.body(), /data-sa-form-error="formErrorCategory"/);

  // Allowed result (measured, enough headroom) with bytes=104857600.
  setDraftCategory(f.h, 'caches');
  setDraftBytes(f.h, '104857600');
  clickCheck(f.h);
  await waitFor(() => f.saCalls().length === 3 && f.ui().previewLoading === false && Boolean(f.ui().preview ), 'allowed dry-run result');
  assert.equal(f.saCalls()[2].path, `${ROUTE}?category=caches&bytes=104857600`);
  assert.match(f.body(), /data-sa-preview="1" data-sa-verdict="allowed"/);
  assert.ok(f.body().includes('data-sa-allowed="true"'));
  assert.ok(f.body().includes('data-sa-blocked="false"'));
  assert.ok(f.body().includes('Allowed — dry-run only'));
  assert.ok(f.body().includes('No blocking reason was reported.'));

  // Unmeasured category → fail-closed reasons shown honestly.
  setDraftCategory(f.h, 'logs');
  setDraftBytes(f.h, '1024');
  clickCheck(f.h);
  await waitFor(() => f.saCalls().length === 4 && f.ui().previewLoading === false && Boolean(f.ui().preview), 'unmeasured dry-run result');
  assert.equal(f.saCalls()[3].path, `${ROUTE}?category=logs&bytes=1024`);
  assert.match(f.body(), /data-sa-verdict="blocked"/);
  assert.ok(f.body().includes('category-usage-unmeasured'));
  assert.ok(f.body().includes('data-sa-category-usage-measured="false"'));
  assert.ok(f.body().includes('data-sa-preview-unmeasured-note="1"'));
  assert.ok(f.body().includes('data-sa-preview-category-used=""'));
  assert.equal(f.body().includes('data-sa-preview-category-used="0"'), false);

  // Refresh returns to the status summary and clears the previous preview.
  clickRefresh(f.h);
  await waitFor(() => f.saCalls().length === 5 && f.ui().loading === false, 'refresh after preview');
  assert.equal(f.saCalls()[4].path, ROUTE, 'Refresh reads the status summary without a query');
  assert.equal(f.body().includes('data-sa-preview="1"'), false);
  assert.match(f.body(), /data-sa="view"/);

  // Only GETs to the storage admission route; no cleanup/apply/delete route.
  for (const call of f.saCalls()) assert.equal(call.method, 'GET');
  assert.equal(f.saCalls().some((c) => /cleanup|apply|delete|approv/i.test(c.path)), false, 'no action endpoint called');
  for (const c of f.saCalls()) assert.ok(c.path === ROUTE || c.path.startsWith(`${ROUTE}?category=`), 'only the documented status/dry-run GET path');
});

test('W847 flow: dry-run failures (400 / 503 / malformed preview) stay section-local, keep the status view, and a later check recovers', async () => {
  let mode = 'status';
  let failure = null;
  const f = flowHarness({
    respond: (u) => {
      if (!u.searchParams.has('category')) return RICH;
      if (mode === 'http') return failure;
      if (mode === 'shape') return { ...clone(RICH), admission: { allowed: 'yes' } };
      return makeReport({ category: u.searchParams.get('category'), bytes: Number(u.searchParams.get('bytes')) });
    },
  });
  await bootOwner(f.h);
  await openSettings(f.h);
  await waitFor(() => f.saCalls().length === 1 && f.ui().loading === false, 'status load');
  setDraftCategory(f.h, 'caches');
  setDraftBytes(f.h, '1024');

  mode = 'http'; failure = { httpStatus: 400, body: { error: 'invalid category', code: 'storage_admission/invalid_category' } };
  clickCheck(f.h);
  await waitFor(() => f.saCalls().length === 2 && f.ui().previewLoading === false && Boolean(f.ui().previewError), 'dry-run 400');
  assert.match(f.body(), /data-sa-preview-error="1"/);
  assert.match(f.body(), /data-sa-preview-error-status="400"/);
  assert.ok(f.body().includes('storage_admission/invalid_category'));
  assert.ok(f.body().includes('rejected (HTTP 400)'));
  assert.match(f.body(), /data-sa="view"/, 'status summary still rendered after a dry-run failure');
  assert.equal(f.ui().preview, null);
  assert.equal(f.ui().view.schema, STORAGE_ADMISSION_SCHEMA);

  failure = { httpStatus: 503, body: { error: 'configuration unavailable', code: 'storage_admission/config_unavailable' } };
  clickCheck(f.h);
  await waitFor(() => f.saCalls().length === 3 && f.ui().previewLoading === false && Boolean(f.ui().previewError), 'dry-run 503');
  assert.match(f.body(), /data-sa-preview-error-status="503"/);
  assert.ok(f.body().includes('unavailable (HTTP 503)'));
  assert.match(f.body(), /data-sa="view"/);
  await tick(30);
  assert.equal(f.saCalls().length, 3, 'no automatic retry of a failed dry-run');

  mode = 'shape';
  clickCheck(f.h);
  await waitFor(() => f.saCalls().length === 4 && f.ui().previewLoading === false && Boolean(f.ui().previewError), 'dry-run malformed');
  assert.match(f.body(), /data-sa-preview-error-code="ui\/unexpected-shape"/);
  assert.ok(f.body().includes('did not match shall.storageAdmission.v1'));
  assert.match(f.body(), /data-sa="view"/);
  assert.equal(f.ui().preview, null);

  mode = 'blocked';
  clickCheck(f.h);
  await waitFor(() => f.saCalls().length === 5 && f.ui().previewLoading === false && Boolean(f.ui().preview), 'dry-run recovery');
  assert.match(f.body(), /data-sa-preview="1" data-sa-verdict="blocked"/);
  assert.equal(f.body().includes('data-sa-preview-error'), false);
  assert.equal(f.saCalls().length, 5);
});

test('W847 flow: check button is keyboard-focusable text button; blocked/loading state prevents duplicate dry-run fetches', async () => {
  const f = flowHarness({
    respond: (u) => (u.searchParams.has('category') ? makeReport({ category: u.searchParams.get('category'), bytes: Number(u.searchParams.get('bytes')) }) : RICH),
  });
  await bootOwner(f.h);
  await openSettings(f.h);
  await waitFor(() => f.saCalls().length === 1 && f.ui().loading === false, 'status load');
  assert.ok(f.body().includes('type="button"'));
  assert.ok(f.body().includes('data-sa-check="1"'));
  assert.ok(f.body().includes('>Check admission (dry-run)</button>'));
  assert.ok(f.body().includes('aria-label="Check admission (dry-run)"'));
  assert.ok(f.body().includes('id="sa-category"'));
  assert.ok(f.body().includes('id="sa-bytes"'));
  assert.ok(f.body().includes('inputmode="numeric"'));
  assert.ok(f.body().includes('pattern="[0-9]*"'));
  assert.ok(f.body().includes('aria-describedby="sa-bytes-hint sa-form-error-slot"'));
  assert.ok(f.body().includes('<label class="sa-field" for="sa-bytes">'));
  assert.equal((f.body().match(/<option /g) || []).length, 11, 'category select populated from the 11 returned categories');

  setDraftCategory(f.h, 'caches');
  setDraftBytes(f.h, '1024');
  // Two quick triggers: the second must be ignored while the first is in flight.
  clickCheck(f.h);
  clickCheck(f.h);
  await waitFor(() => f.saCalls().length === 2 && f.ui().previewLoading === false, 'single dry-run');
  await tick(20);
  assert.equal(f.saCalls().length, 2, 'one explicit click = one GET (no duplicate while loading)');
  assert.match(f.body(), /data-sa-preview="1"/);
});
