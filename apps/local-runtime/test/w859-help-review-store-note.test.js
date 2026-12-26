// W859 — packaged per-user Help review store mode/note in the existing Settings
// Help review card (v3-client.js + v3-style.css only).
//
// Part 1 slices the real W841 renderer block out of v3-client.js and evaluates
// it with a tiny deterministic stub context (pure HTML assertions, no network).
// Part 2 drives the real client source through the shared VM harness with a
// mocked fetch boundary: a packaged-user-data store view must keep the
// on-demand GET/POST behaviour unchanged, show the warning + documented CLI as
// read-only code, render the writable decision form when writable:true, and
// never execute or copy anything.
//
// All data here is synthetic. No real user store, no real human decision, no
// external network, no file system mutation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createHarness, tick } from './_v3-client-harness.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const BLOCK_START = '// W841-HELP-REVIEW-UI-BEGIN';
const BLOCK_END = '// W841-HELP-REVIEW-UI-END';
const START = SOURCE.indexOf(BLOCK_START);
const END = SOURCE.indexOf(BLOCK_END);
assert.ok(START >= 0 && END > START, 'W841 renderer block markers exist');
const BLOCK = SOURCE.slice(START, END + BLOCK_END.length);

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

function pureExports() {
  const context = vm.createContext({ esc });
  vm.runInContext(`
    globalThis.state = { auth: { phase: 'signed_in', user: { isInstanceOwner: true }, blocked: false, locked: false } };
    globalThis.authContentAllowed = () => !state.auth.blocked && !state.auth.locked;
    globalThis.ownerOnlyUiAllowed = () => !(state.auth.phase === 'signed_in' && state.auth.user && state.auth.user.isInstanceOwner === false);
    globalThis.document = { documentElement: { lang: 'en' } };
    globalThis.settingsSearchHiddenAttr = () => '';
    ${BLOCK}
    globalThis.__w859 = {
      hrT, hrPackagedStoreHtml, settingsHelpReviewBodyHtml, settingsHelpReviewHtml,
      HELP_REVIEW_UI_TEXT, helpReviewUi, helpReviewWritable, helpReviewDecisionReady,
    };
  `, context, { filename: 'w859-pure.js' });
  return { api: context.__w859, context };
}
const { api: P, context: PURE } = pureExports();

// ---------------------------------------------------------------------------
// Synthetic w838-shaped fixtures (shall.help.review.api.v1). All invented.
// ---------------------------------------------------------------------------
const DIGEST = 'a'.repeat(64);
const CRITICAL_IDS = Array.from({ length: 18 }, (_, i) => `c${String(i + 1).padStart(2, '0')}`);
const OTHER_IDS = Array.from({ length: 12 }, (_, i) => `o${String(i + 1).padStart(2, '0')}`);
const PACKAGED_NOTE = 'Packaged app: decisions are saved in this per-user review store. They are not copied into the repository review store, CLI progress export or coverage gate.';
const PACKAGED_PATH = '/Users/synthetic/Library/Application Support/shall-control-center-dev/data/help-review/help-review-state.v1.json';

function row(id, extra = {}) {
  return {
    id, titleEn: `Title ${id}`, titleAr: `عنوان ${id}`, category: 'safety',
    criticalSafety: CRITICAL_IDS.includes(id), status: 'pending',
    articleDigest: DIGEST, articleDigestAtInit: null, decision: null, decisionStale: false,
    comments: 0, humanChecks: 1, order: 1, ...extra,
  };
}
function zeroCounts(total) {
  return { total, approved: 0, rejected: 0, changesRequested: 0, stale: 0, pending: total, remaining: total, reviewed: 0 };
}
function baseView() {
  return {
    schema: 'shall.help.review.api.v1', version: 1, ok: true, asOf: '2026-12-26T05:00:00.000Z',
    readOnly: true, mutation: null,
    helpSource: {
      path: 'docs/help/shall-help.v1.json', schema: 'shall.help.source.v1', version: '1.4.6',
      sha256: 'c'.repeat(64), semanticHash: 'd'.repeat(64), articleCount: 30, criticalCount: 18,
      reviewed: false, sourceStatus: 'baseline-authored-unreviewed',
    },
    helpGate: { ready: false, sourceReviewed: false, sourceStatus: 'baseline-authored-unreviewed', note: 'gate note' },
    humanReview: { critical: zeroCounts(18), all: zeroCounts(30), allCriticalApproved: false },
    nextArticleId: 'c01', reviewerOrder: [...CRITICAL_IDS],
    articles: CRITICAL_IDS.map((id, i) => row(id, { order: i + 1 })),
    otherArticles: OTHER_IDS.map((id) => row(id)),
    events: { count: 0, lastSeq: 0 },
    policy: {
      humanAttestationRequired: true, decisionRequiresHumanFlag: true, doesNotMutateHelpSource: true,
      staleDecisionRule: 'A decision counts only while its digest matches the current article.',
      note: 'Records review evidence only; never edits the Help source.',
    },
    store: { path: 'docs/help/review/help-review-state.v1.json', writable: true },
  };
}
function packagedView() {
  const v = baseView();
  v.store = { path: PACKAGED_PATH, writable: true, mode: 'packaged-user-data', note: PACKAGED_NOTE };
  return v;
}

function resetPureUi() {
  const ui = P.helpReviewUi;
  ui.loading = false; ui.loaded = false; ui.loadedAt = null; ui.requestSeq = 0;
  ui.view = null; ui.error = null; ui.selectedArticleId = null; ui.articleLoading = false; ui.articleError = null;
  ui.helpContent = null; ui.helpContentSeq = 0;
  ui.form = { reviewer: '', decision: '', note: '', attestation: false };
  ui.comment = { reviewer: '', text: '' };
  ui.busy = null; ui.actionError = null; ui.actionNotice = null;
}
function pureSetView(view, selectedArticleId = null) {
  resetPureUi();
  P.helpReviewUi.view = view;
  P.helpReviewUi.loaded = true;
  P.helpReviewUi.loadedAt = '2026-12-26T05:00:00.000Z';
  P.helpReviewUi.selectedArticleId = selectedArticleId;
  if (selectedArticleId) {
    const found = [...view.articles, ...view.otherArticles].find((r) => r && r.id === selectedArticleId);
    assert.ok(found, `fixture row ${selectedArticleId}`);
    P.helpReviewUi.view = { ...view, article: { ...found, commentThread: [] } };
  }
}
function setPureLocale(lang) {
  PURE.document.documentElement.lang = lang;
  PURE.state.auth = { phase: 'signed_in', user: { id: 'u-owner', isInstanceOwner: true }, blocked: false, locked: false };
}

// ---------------------------------------------------------------------------
// 1. Pure renderer assertions
// ---------------------------------------------------------------------------
test('W859 pure: packaged-user-data shows store.mode, store.note, the per-user warning and the documented CLI as code', () => {
  setPureLocale('en');
  pureSetView(packagedView(), 'c01');
  const html = P.settingsHelpReviewBodyHtml('en');

  assert.match(html, /data-help-review-store-mode="packaged-user-data"/);
  assert.ok(html.includes('packaged-user-data'), 'raw store.mode is displayed');
  assert.ok(html.includes('packaged app — per-user app data'), 'readable EN mode label');
  assert.ok(html.includes('data-help-review-store-note="1"'), 'store.note is marked');
  assert.ok(html.includes(PACKAGED_NOTE), 'backend store.note is displayed');
  assert.ok(html.includes('data-help-review-store-packaged="1"'), 'packaged warning box exists');
  // The warning states all four required facts.
  assert.ok(html.includes('per-user review store in the app data directory'));
  assert.ok(html.includes('survives app updates'));
  assert.ok(html.includes('NOT the repository review store'));
  assert.ok(html.includes('coverage gate'));
  assert.ok(html.includes('promote them manually with the documented CLI'));
  assert.ok(html.includes('never runs the command'));
  // Read-only documented CLI text (escaped quotes/angle brackets → visible text).
  assert.ok(html.includes('node scripts/help-review-promote.mjs --from &quot;&lt;per-user store path&gt;&quot;'));
  assert.ok(html.includes('node scripts/help-review-promote.mjs --from &quot;&lt;per-user store path&gt;&quot; --confirm'));
  assert.ok(html.includes('data-help-review-promote-command="dry-run"'));
  assert.ok(html.includes('data-help-review-promote-command="confirm"'));
  assert.ok(html.includes('Dry run (default; writes nothing):'));
  assert.ok(html.includes('After reading the dry-run report, write with:'));
  // Existing store behaviour and gate flags untouched.
  assert.match(html, /data-help-review-store-writable="true"/);
  assert.match(html, /data-help-review-gate-ready="false"/);
  assert.equal(html.includes('GREEN · ready'), false);
  assert.equal(html.includes('data-help-review-store-readonly="1"'), false);
  assert.ok(html.includes('data-help-review-decision-form="1"'), 'writable:true still renders the decision form');
});

test('W859 pure: Arabic locale renders the packaged warning and mode label in Arabic, RTL section, LTR code', () => {
  setPureLocale('ar');
  pureSetView(packagedView(), 'c01');
  const body = P.settingsHelpReviewBodyHtml('ar');
  const section = P.settingsHelpReviewHtml({ active: false });
  assert.ok(section.includes('lang="ar" dir="rtl"'), 'Help review section stays RTL in Arabic');
  assert.ok(section.includes('data-help-review-locale="ar"'));
  assert.ok(body.includes('data-help-review-store-packaged="1"'));
  assert.ok(body.includes('data-help-review-store-mode="packaged-user-data"'));
  assert.ok(body.includes('مخزن مراجعة لكل مستخدم'), 'Arabic warning heading');
  assert.ok(body.includes('بوابة تغطية'), 'Arabic coverage-gate warning');
  assert.ok(body.includes('يبقى بعد تحديثات التطبيق'), 'Arabic survives-updates warning');
  assert.ok(body.includes('وضع المخزن'), 'Arabic store.mode label');
  assert.ok(body.includes(PACKAGED_NOTE), 'backend note is shown verbatim and escaped');
  // The command stays LTR code text inside the RTL page.
  assert.ok(body.includes('<pre class="hr-command" dir="ltr"><code data-help-review-promote-command="dry-run">'));
  assert.ok(body.includes('node scripts/help-review-promote.mjs --from &quot;&lt;per-user store path&gt;&quot;'));
  assert.equal(body.includes('GREEN · ready'), false);
  assert.equal(body.includes('أخضر · جاهزة'), false);
  setPureLocale('en');
});

test('W859 pure: repository and configured stores show their mode but NEVER the packaged warning or command', () => {
  setPureLocale('en');
  for (const [mode, desc] of [['repository', 'repository — the repository review store'], ['configured', 'configured — an explicit store path']]) {
    const v = baseView();
    v.store = { path: 'docs/help/review/help-review-state.v1.json', writable: true, mode };
    pureSetView(v, 'c01');
    const html = P.settingsHelpReviewBodyHtml('en');
    assert.match(html, new RegExp(`data-help-review-store-mode="${mode}"`), `raw mode ${mode} displayed`);
    assert.ok(html.includes(desc), `readable ${mode} label`);
    assert.equal(html.includes('data-help-review-store-packaged'), false, `${mode} must not show the packaged warning`);
    assert.equal(html.includes('survives app updates'), false);
    assert.equal(html.includes('help-review-promote.mjs'), false, `${mode} must not show the promotion CLI`);
    assert.equal(html.includes('data-help-review-promote-command'), false);
    assert.equal(html.includes('data-help-review-store-note'), false, `${mode} without note shows no note row`);
    assert.ok(html.includes('data-help-review-decision-form="1"'), `${mode} writable form unchanged`);
    assert.match(html, /data-help-review-gate-ready="false"/);
  }
});

test('W859 pure: a store.note is displayed whenever present, but a repository note never triggers the packaged warning', () => {
  setPureLocale('en');
  const v = baseView();
  v.store = { path: 'docs/help/review/help-review-state.v1.json', writable: true, mode: 'repository', note: 'Repo-specific store note.' };
  pureSetView(v);
  const html = P.settingsHelpReviewBodyHtml('en');
  assert.ok(html.includes('data-help-review-store-note="1"'));
  assert.ok(html.includes('Repo-specific store note.'));
  assert.equal(html.includes('data-help-review-store-packaged'), false);
  assert.equal(html.includes('help-review-promote.mjs'), false);
});

test('W859 pure: missing/empty/non-string mode and note are safe and show no packaged warning', () => {
  setPureLocale('en');
  const variants = [
    (v) => { v.store = { path: 'docs/help/review/help-review-state.v1.json', writable: true }; },
    (v) => { v.store = { path: 'docs/help/review/help-review-state.v1.json', writable: true, mode: null, note: null }; },
    (v) => { v.store = { path: 'docs/help/review/help-review-state.v1.json', writable: true, mode: '', note: '' }; },
    (v) => { v.store = { path: 'docs/help/review/help-review-state.v1.json', writable: true, mode: 42, note: ['not', 'text'] }; },
    (v) => { v.store = { path: 'docs/help/review/help-review-state.v1.json', writable: true, mode: 'unknown-new-mode', note: '   ' }; },
  ];
  for (const mutate of variants) {
    const v = baseView();
    mutate(v);
    pureSetView(v, 'c01');
    const html = P.settingsHelpReviewBodyHtml('en');
    assert.equal(html.includes('data-help-review-store-packaged'), false, 'no packaged warning without the exact mode');
    assert.equal(html.includes('data-help-review-promote-command'), false);
    assert.equal(html.includes('help-review-promote.mjs'), false);
    assert.ok(html.includes('data-help-review-store-writable="true"'), 'store block still renders');
    assert.ok(html.includes('data-help-review-decision-form="1"'), 'writable form still renders');
    // The store heading and path row are always present (existing behaviour).
    assert.ok(html.includes('data-help-review-panel="store"'));
    assert.ok(html.includes('docs/help/review/help-review-state.v1.json'));
  }
  // Unknown string mode is shown escaped as data; no friendly description invented.
  const v = baseView();
  v.store = { path: 'x', writable: true, mode: 'some-future-mode' };
  pureSetView(v);
  const html = P.settingsHelpReviewBodyHtml('en');
  assert.match(html, /data-help-review-store-mode="some-future-mode"/);
  assert.ok(html.includes('some-future-mode'));
  assert.equal(html.includes('data-help-review-store-packaged'), false);
});

test('W859 pure: hostile store.note, store.mode and store.path are escaped as text/attributes (no markup injection)', () => {
  setPureLocale('en');
  const hostile = `"><img src=x onerror=alert(1)><script>alert('x')</script>&`;
  const v = baseView();
  v.store = {
    path: hostile, writable: true, mode: hostile, note: hostile,
  };
  pureSetView(v);
  const html = P.settingsHelpReviewBodyHtml('en');
  assert.equal(html.includes('<img src=x'), false, 'no raw img element');
  assert.equal(html.includes('<script>alert'), false, 'no raw script element');
  assert.ok(html.includes('&lt;img src=x'), 'hostile text is escaped and visible');
  assert.ok(html.includes('&lt;script&gt;'), 'script tag text escaped');
  const noteAt = html.indexOf('data-help-review-store-note="1"');
  assert.ok(noteAt >= 0);
  const noteChunk = html.slice(noteAt, html.indexOf('</p>', noteAt));
  assert.equal(noteChunk.includes('<img'), false);
  assert.ok(noteChunk.includes('&lt;img src=x'));
  // Hostile mode is not paired with any packaged warning.
  assert.equal(html.includes('data-help-review-store-packaged'), false);
  assert.ok(html.includes('data-help-review-store-mode="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;&lt;script&gt;'));

  // Hostile note with the real packaged mode: warning stays but the note is inert text.
  const p = packagedView();
  p.store.note = hostile;
  pureSetView(p);
  const packaged = P.settingsHelpReviewBodyHtml('en');
  assert.ok(packaged.includes('data-help-review-store-packaged="1"'));
  assert.equal(packaged.includes('<img src=x'), false);
  assert.equal(packaged.includes('<script>alert'), false);
  assert.ok(packaged.includes('&lt;img src=x'));
});

test('W859 pure: the packaged warning is text only — no button, input, script or handler, and no execution primitive in the block', () => {
  setPureLocale('en');
  pureSetView(packagedView(), 'c01');
  const html = P.settingsHelpReviewBodyHtml('en');
  const start = html.indexOf('data-help-review-store-packaged="1"');
  assert.ok(start >= 0);
  const box = html.slice(html.lastIndexOf('<div', start), html.indexOf('</div>', start));
  assert.ok(box.includes('data-help-review-promote-command="dry-run"'));
  assert.equal(/<(?:button|input|select|textarea|script|iframe|object|embed)\b/i.test(box), false, 'no interactive/injected element in the warning box');
  assert.equal(/\son[a-z]+\s*=/i.test(box), false, 'no inline event handler in the warning box');
  assert.equal(/<a\b/i.test(box), false, 'no link/copy action required');
  assert.equal(box.includes('navigator.clipboard'), false);
  // The W841 UI block never gains process/exec/clipboard/eval primitives.
  for (const forbidden of ['child_process', 'execSync', 'execFile', 'spawn(', 'navigator.clipboard', 'eval(', 'new Function']) {
    assert.equal(BLOCK.includes(forbidden), false, `W841 block must not contain ${forbidden}`);
  }
  // The only occurrences of the CLI are the two rendered code strings.
  assert.equal((BLOCK.match(/scripts\/help-review-promote\.mjs/g) || []).length, 1, 'CLI string defined once in the block');
});

test('W859 pure: mode/note do not alter the writable form defaults, read-only hiding or gate flags', () => {
  setPureLocale('en');
  // packaged writable: form exists, empty reviewer, unchecked attestation, disabled Confirm.
  pureSetView(packagedView(), 'c01');
  let html = P.settingsHelpReviewBodyHtml('en');
  assert.ok(html.includes('data-help-review-decision-form="1"'));
  assert.ok(html.includes('data-help-review-comment-form="1"'));
  assert.equal(/<input[^>]*id="v3-help-review-attestation"[^>]*checked/.test(html), false);
  assert.match(html, /<input[^>]*id="v3-help-review-reviewer"[^>]*value=""/);
  assert.match(html, /<button[^>]*id="v3-help-review-decision-submit"[^>]*disabled/);
  assert.equal(P.helpReviewDecisionReady(), false, 'packaged mode never auto-approves');
  assert.equal(P.helpReviewWritable(), true, 'writable:true still controls the form');

  // packaged read-only: packaged warning remains, read-only warning + no forms.
  const ro = packagedView();
  ro.store.writable = false;
  pureSetView(ro, 'c01');
  html = P.settingsHelpReviewBodyHtml('en');
  assert.ok(html.includes('data-help-review-store-packaged="1"'), 'packaged context still disclosed when read-only');
  assert.ok(html.includes('data-help-review-store-readonly="1"'));
  assert.ok(html.includes('The review store is not writable'));
  assert.equal(html.includes('data-help-review-decision-form'), false);
  assert.equal(html.includes('data-help-review-comment-form'), false);
  assert.equal(P.helpReviewWritable(), false);

  // packaged does not flip gate flags that the backend reports false.
  pureSetView(packagedView(), 'c01');
  html = P.settingsHelpReviewBodyHtml('en');
  assert.match(html, /data-help-review-gate-ready="false"/);
  assert.match(html, /data-help-review-source-reviewed="false"/);
  assert.match(html, /data-help-review-all-critical-approved="false"/);
  assert.equal(html.includes('GREEN · ready'), false);
  assert.equal(html.includes('true · reviewed'), false);
});

test('W859 pure: CSS adds theme-token-only, logical-property-only styles for the new warning and command block', () => {
  const cssBlock = CSS.slice(CSS.indexOf('W841 — Help human review workspace'));
  assert.ok(cssBlock.includes('.hr-packaged-store'));
  assert.ok(cssBlock.includes('.hr-command'));
  assert.ok(cssBlock.includes('var(--orange)'));
  assert.equal(/\b(?:margin|padding|border)-(?:left|right)\b/.test(cssBlock), false, 'no physical left/right properties');
  assert.equal(/(?:^|\n)\s*(?:left|right)\s*:/.test(cssBlock), false, 'no physical left/right offsets');
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(cssBlock), false, 'no literal hex colours');
  assert.equal(/rgb\(|rgba\(/.test(cssBlock), false, 'no literal rgb colours');
  assert.ok(cssBlock.includes('white-space: pre-wrap'));
  assert.ok(cssBlock.includes('overflow-wrap: anywhere'));
  assert.ok(cssBlock.includes('dir="ltr"') === false, 'CSS never carries markup');
});

test('W859 pure: EN/AR text table keeps parity and every new key is non-empty', () => {
  const en = P.HELP_REVIEW_UI_TEXT.en;
  const ar = P.HELP_REVIEW_UI_TEXT.ar;
  assert.deepEqual(Object.keys(en).sort(), Object.keys(ar).sort(), 'EN/AR key parity');
  const added = [
    'storeMode', 'storeModeRepository', 'storeModeConfigured', 'storeModePackaged', 'storeNote',
    'storePackagedHeading', 'storePackagedWarn', 'storePackagedPromote',
    'storePromoteDryRunLabel', 'storePromoteConfirmLabel', 'storePromoteHint', 'storeNeverExecutes',
  ];
  for (const key of added) {
    assert.ok(typeof en[key] === 'string' && en[key].length > 0, `EN ${key}`);
    assert.ok(typeof ar[key] === 'string' && ar[key].length > 0, `AR ${key}`);
  }
  assert.equal(P.hrT('ar', 'storeMode'), 'وضع المخزن');
  assert.ok(ar.storePackagedWarn.includes('ليس مخزن المراجعة في المستودع'));
  assert.ok(ar.storePackagedPromote.includes('يدوياً'));
});

// ---------------------------------------------------------------------------
// 2. VM flow tests: real v3-client source through the shared harness
// ---------------------------------------------------------------------------
async function waitFor(predicate, label = 'condition', tries = 300) {
  for (let i = 0; i < tries; i += 1) {
    if (await predicate()) return;
    await tick(2);
  }
  assert.fail(`timed out waiting for ${label}`);
}

function packagedHarness(view) {
  const plan = { view };
  const h = createHarness({
    url: '/v3?workspaceId=w1&experience=chat&view=chat&projectId=p1&conversationId=c1',
    onFetch: ({ pathname, method, u }) => {
      if (pathname === '/api/v1/v7/help/review') {
        if (method !== 'GET') return { httpStatus: 405, body: { ok: false, code: 'help-review/method-not-allowed' } };
        const id = u.searchParams.get('articleId');
        if (!id) return { httpStatus: 200, body: plan.view };
        const found = [...plan.view.articles, ...plan.view.otherArticles].find((r) => r && r.id === id);
        return { httpStatus: 200, body: { ...plan.view, article: { ...found, commentThread: [] } } };
      }
      if (pathname === '/api/v1/help/article') {
        const id = u.searchParams.get('slug');
        const locale = u.searchParams.get('locale');
        return { httpStatus: 200, body: { slug: id, id, locale, title: `${locale === 'ar' ? 'عنوان' : 'Help'} ${id}`, sourceStatus: 'baseline-authored-unreviewed', criticalSafety: true, body: [{ id: 'what', heading: 'What it does', text: `Help text ${id} ${locale}` }] } };
      }
      return undefined;
    },
  });
  const gets = () => h.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/v1/v7/help/review'));
  const posts = () => h.calls.filter((c) => c.method === 'POST' && c.path.startsWith('/api/v1/v7/help/review'));
  const ui = () => vm.runInContext('helpReviewUi', h.context);
  const body = () => h.getElement('#v3-help-review-body').innerHTML;
  const viewHtml = () => h.getElement('#v3-view').innerHTML;
  return { h, plan, gets, posts, ui, body, viewHtml };
}

function setOwner(h, { owner = true, phase = 'signed_in' } = {}) {
  const a = h.api.state.auth;
  a.phase = phase; a.blocked = false; a.locked = false;
  a.user = phase === 'signed_in' ? { id: 'u-owner', isInstanceOwner: owner } : null;
}

async function bootAndOpenSettings(f) {
  const booted = await f.h.api.bootNavigation();
  assert.equal(booted, true, 'route booted');
  await tick(20);
  const result = await f.h.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  assert.equal(result.changed, true);
  assert.equal(f.h.api.state.view, 'settings');
  await tick(30);
}

test('W859 flow: packaged store renders the warning/CLI with the same single on-demand GET and zero POSTs', async () => {
  const f = packagedHarness(packagedView());
  setOwner(f.h);
  await bootAndOpenSettings(f);
  await waitFor(() => f.gets().length === 1 && f.ui().loading === false, 'initial Help review GET');
  assert.equal(f.gets().length, 1);
  assert.equal(f.gets()[0].path, '/api/v1/v7/help/review');
  assert.equal(f.posts().length, 0, 'no POST on render');
  const first = f.body();
  assert.ok(first.includes('data-help-review-store-mode="packaged-user-data"'));
  assert.ok(first.includes('data-help-review-store-packaged="1"'));
  assert.ok(first.includes('data-help-review-store-note="1"'));
  assert.ok(first.includes(PACKAGED_NOTE));
  assert.ok(first.includes('node scripts/help-review-promote.mjs --from &quot;&lt;per-user store path&gt;&quot;'));
  assert.ok(first.includes(PACKAGED_PATH), 'the backend-provided store path is still shown');
  assert.match(first, /data-help-review-gate-ready="false"/);
  assert.equal(first.includes('GREEN · ready'), false);
  // No promotion/copy request or unknown network call is generated by the new text.
  assert.equal(f.h.calls.some((c) => /promote/i.test(c.path)), false, 'no promote request');
  assert.equal(f.h.calls.some((c) => c.method !== 'GET'), false, 'no mutation calls at all after render');

  await tick(60);
  assert.equal(f.gets().length, 1, 'no extra GET from the packaged notice');
  assert.equal(f.posts().length, 0);
  // A Settings repaint (e.g. search) still does not refetch or POST.
  vm.runInContext('renderSettings()', f.h.context);
  await tick(20);
  assert.equal(f.gets().length, 1, 'repaint does not refetch');
  assert.equal(f.posts().length, 0);
  assert.ok(f.viewHtml().includes('data-help-review-store-packaged="1"'));
});

test('W859 flow: packaged + writable:true keeps the decision form gated on explicit input; selection adds its normal reads and no POST', async () => {
  const f = packagedHarness(packagedView());
  setOwner(f.h);
  await bootAndOpenSettings(f);
  await waitFor(() => f.gets().length === 1 && f.ui().loading === false, 'review GET');
  assert.equal(f.body().includes('data-help-review-decision-form'), false, 'no form before selection');
  assert.equal(f.posts().length, 0);

  // Select c01 via the normal explicit article click.
  const target = { dataset: { helpReviewSelect: 'c01' }, closest() { return target; } };
  f.h.api.handleViewClick({ target, target, preventDefault() {} });
  await waitFor(() => f.gets().length === 2 && f.ui().articleLoading === false && f.ui().helpContent && f.ui().helpContent.loading === false, 'article selection');
  assert.equal(f.gets()[1].path, '/api/v1/v7/help/review?articleId=c01');
  assert.equal(f.posts().length, 0, 'selection never POSTs');
  const selected = f.body();
  assert.ok(selected.includes('data-help-review-decision-form="1"'), 'writable packaged store still shows the decision form');
  assert.ok(selected.includes('data-help-review-store-packaged="1"'));
  assert.equal(/<input[^>]*id="v3-help-review-attestation"[^>]*checked/.test(selected), false, 'attestation still unchecked');
  assert.match(selected, /<button[^>]*id="v3-help-review-decision-submit"[^>]*disabled/);
  assert.equal(f.ui().form.attestation, false);
  assert.equal(f.ui().form.reviewer, '');
  // No auto-approve after a few ticks.
  await tick(40);
  assert.equal(f.posts().length, 0, 'no automatic decision POST');
  assert.equal(f.ui().view.helpGate.ready, false);
  assert.equal(f.ui().view.helpSource.reviewed, false);
});

test('W859 flow: packaged + writable:false stays read-only (warning text visible, no form, forced submit sends no POST)', async () => {
  const ro = packagedView();
  ro.store.writable = false;
  const f = packagedHarness(ro);
  setOwner(f.h);
  await bootAndOpenSettings(f);
  await waitFor(() => f.gets().length === 1 && f.ui().loading === false, 'review GET');
  const html = f.body();
  assert.ok(html.includes('data-help-review-store-packaged="1"'), 'packaged disclosure still shown');
  assert.ok(html.includes('data-help-review-store-readonly="1"'));
  assert.ok(html.includes('The review store is not writable'));
  assert.equal(html.includes('data-help-review-decision-form'), false);
  assert.equal(html.includes('data-help-review-comment-form'), false);
  assert.equal(f.posts().length, 0);
  // Even forced readiness must not POST while writable:false.
  vm.runInContext('helpReviewUi.selectedArticleId = "c01"; helpReviewUi.form.reviewer = "A Named Human"; helpReviewUi.form.decision = "approve"; helpReviewUi.form.attestation = true;', f.h.context);
  const ok = await vm.runInContext('submitHelpReviewDecision()', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.posts().length, 0, 'forced submit refused with no request');
});

test('W859 flow: packaged mode does not change repository-mode gate or counts (backend flags still authoritative)', async () => {
  const f = packagedHarness(packagedView());
  setOwner(f.h);
  await bootAndOpenSettings(f);
  await waitFor(() => f.gets().length === 1 && f.ui().loading === false, 'review GET');
  const html = f.body();
  assert.match(html, /data-help-review-gate-ready="false"/);
  assert.match(html, /data-help-review-source-reviewed="false"/);
  assert.equal(html.includes('GREEN · ready'), false);
  assert.equal(html.includes('true · reviewed'), false);
  // Counts still come from the backend verbatim (zero progress, all pending).
  assert.match(html, /data-help-review-counts="critical"[\s\S]*?data-help-review-count="pending"[\s\S]*?<dd>18<\/dd>/);
  assert.match(html, /data-help-review-counts="critical"[\s\S]*?data-help-review-count="approved"[\s\S]*?<dd>0<\/dd>/);
  assert.equal(f.posts().length, 0);
  await tick(40);
  assert.equal(f.gets().length, 1, 'no polling timer');
});
