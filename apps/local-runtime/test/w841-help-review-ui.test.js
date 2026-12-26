// W841 — owner-only Help human review workspace inside the existing Settings
// surface (v3-client.js + v3-style.css only).
//
// Part 1 slices the real W841 renderer block out of v3-client.js and evaluates
// it with a tiny deterministic stub context (pure HTML/payload assertions; no
// network, no browser, no auto-submit).
// Part 2 drives the real client source through the shared VM harness with a
// mocked fetch boundary: owner gate, exactly one GET on Settings open and on
// Refresh, article selection with the real help-article reads, explicit
// decision/comment POSTs, exact allowlist payloads, 409/400 error recovery and
// zero requests for blocked sessions.
//
// No real human decision is recorded by this file: every API answer is a
// synthetic fixture inside the VM.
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
    globalThis.__w841 = {
      hrT, hrStatusHtml, hrCountsHtml, hrArticleListHtml, hrArticleMetaHtml, hrCommentThreadHtml,
      hrHelpLocaleHtml, hrDecisionFormHtml, hrCommentFormHtml, hrActionErrorHtml, hrNoticeHtml,
      hrGetErrorHtml, helpReviewBlockedHtml, helpReviewDecisionPayload, helpReviewCommentPayload,
      helpReviewDecisionReady, helpReviewCommentReady, helpReviewAccess, helpReviewWritable,
      helpReviewUi, settingsHelpReviewBodyHtml, settingsHelpReviewHtml, HELP_REVIEW_UI_TEXT,
    };
  `, context, { filename: 'w841-pure.js' });
  return { api: context.__w841, context };
}
const { api: P, context: PURE_CTX } = pureExports();

// ---------------------------------------------------------------------------
// Synthetic w838-shaped fixtures (shall.help.review.api.v1). All invented.
// ---------------------------------------------------------------------------
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
const CRITICAL_IDS = Array.from({ length: 18 }, (_, i) => `c${String(i + 1).padStart(2, '0')}`);
const OTHER_IDS = Array.from({ length: 12 }, (_, i) => `o${String(i + 1).padStart(2, '0')}`);

function row(id, extra = {}) {
  return {
    id, titleEn: `Title ${id}`, titleAr: `عنوان ${id}`, category: 'safety',
    criticalSafety: CRITICAL_IDS.includes(id), status: 'pending',
    articleDigest: DIGEST_A, articleDigestAtInit: null, decision: null, decisionStale: false,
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
function makeView(mutator) {
  const v = baseView();
  if (typeof mutator === 'function') mutator(v);
  return v;
}
function articleDetail(view, id) {
  const rows = [...view.articles, ...view.otherArticles];
  const found = rows.find((r) => r && r.id === id);
  if (!found) return view;
  if (view.article && view.article.id === id) return view;
  return { ...view, article: { ...found, commentThread: [] } };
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
  if (selectedArticleId) P.helpReviewUi.view = articleDetail(view, selectedArticleId);
}
function setPureLocale(lang) { PURE_CTX.document.documentElement.lang = lang; PURE_CTX.state.auth.blocked = false; }
function pureAccess(stateAuth) { PURE_CTX.state.auth = stateAuth; return P.helpReviewAccess(); }

function countFor(html, group, key) {
  const gi = html.indexOf(`data-help-review-counts="${group}"`);
  assert.ok(gi >= 0, `counts group ${group} exists`);
  const chunk = html.slice(gi);
  const m = new RegExp(`data-help-review-count="${key}"[\\s\\S]{0,220}?<dd>(\\d+)</dd>`).exec(chunk);
  assert.ok(m, `count ${group}.${key} rendered`);
  return Number(m[1]);
}

// ---------------------------------------------------------------------------
// 1. Pure renderer helpers
// ---------------------------------------------------------------------------
test('W841 pure: bilingual text table is complete and the attestation label carries the Arabic phrase', () => {
  const en = P.HELP_REVIEW_UI_TEXT.en;
  const ar = P.HELP_REVIEW_UI_TEXT.ar;
  assert.deepEqual(Object.keys(en).sort(), Object.keys(ar).sort(), 'EN/AR key parity');
  assert.equal(en.title, 'Help human review');
  assert.equal(ar.title, 'مراجعة المساعدة البشرية');
  assert.ok(en.attestationLabel.includes('أنا إنسان راجعت هذا المحتوى بنفسي'));
  assert.ok(ar.attestationLabel.includes('أنا إنسان راجعت هذا المحتوى بنفسي'));
  assert.ok(en.missingKeyFallback === undefined);
  assert.equal(P.hrT('ar', 'refresh'), 'تحديث');
  assert.equal(P.hrT('en', 'refresh'), 'Refresh');
});

test('W841 pure: zero-progress fixture paints the gate RED / not-ready and all critical counts', () => {
  setPureLocale('en');
  pureSetView(baseView());
  const html = P.settingsHelpReviewBodyHtml('en');
  assert.match(html, /data-help-review-gate-ready="false"/);
  assert.match(html, /data-help-review-source-reviewed="false"/);
  assert.ok(html.includes('RED · not ready'), 'visible not-ready text');
  assert.equal(html.includes('GREEN · ready'), false, 'never a green gate when backend says false');
  const gateAt = html.indexOf('data-help-review-gate-ready="false"');
  const gateTag = html.slice(html.lastIndexOf('<span', gateAt), gateAt + 30);
  assert.ok(gateTag.includes('hr-verdict--bad'));
  for (const [key, value] of Object.entries({ total: 18, approved: 0, rejected: 0, changesRequested: 0, stale: 0, pending: 18, remaining: 18, reviewed: 0 })) {
    assert.equal(countFor(html, 'critical', key), value, `critical.${key}`);
  }
  for (const [key, value] of Object.entries({ total: 30, approved: 0, rejected: 0, changesRequested: 0, stale: 0, pending: 30, remaining: 30, reviewed: 0 })) {
    assert.equal(countFor(html, 'all', key), value, `all.${key}`);
  }
  assert.ok(html.includes('data-help-review-all-critical-approved="false"'));
  assert.ok(html.includes('data-help-review-next-article="c01"'));
  assert.ok(html.includes('data-help-review-reviewer-order="1"'));
  assert.ok(html.includes('data-help-review-store-writable="true"'));
  assert.equal(html.includes('data-help-review-store-readonly="1"'), false);
  assert.ok(html.includes('data-help-review-policy="humanAttestationRequired"'));
  assert.ok(html.includes('data-help-review-policy="doesNotMutateHelpSource"'));
  // 18 critical + 12 other queue rows are all bounded and rendered.
  assert.equal((html.match(/data-help-review-queue-item="/g) || []).length, 30);
  assert.equal((html.match(/data-help-review-queue-item="c/g) || []).length, 18);
  assert.equal((html.match(/data-help-review-queue-item="o/g) || []).length, 12);
});

test('W841 pure: non-zero progress and all five status labels come from the backend verbatim', () => {
  setPureLocale('en');
  const v = makeView((x) => {
    x.humanReview.critical = { total: 18, approved: 4, rejected: 1, changesRequested: 2, stale: 1, pending: 10, remaining: 13, reviewed: 8 };
    x.humanReview.all = { total: 30, approved: 6, rejected: 1, changesRequested: 2, stale: 1, pending: 20, remaining: 23, reviewed: 10 };
    x.humanReview.allCriticalApproved = false;
    x.articles[0].status = 'approved';
    x.articles[1].status = 'rejected';
    x.articles[2].status = 'changes_requested';
    x.articles[3].status = 'stale';
    x.articles[4].status = 'pending';
  });
  pureSetView(v);
  const html = P.settingsHelpReviewBodyHtml('en');
  for (const [key, value] of Object.entries({ total: 18, approved: 4, rejected: 1, changesRequested: 2, stale: 1, pending: 10, remaining: 13, reviewed: 8 })) {
    assert.equal(countFor(html, 'critical', key), value, `critical.${key} verbatim`);
  }
  for (const [key, value] of Object.entries({ total: 30, approved: 6, rejected: 1, changesRequested: 2, stale: 1, pending: 20, remaining: 23, reviewed: 10 })) {
    assert.equal(countFor(html, 'all', key), value, `all.${key} verbatim`);
  }
  assert.ok(html.includes('data-help-review-status="approved"'));
  assert.ok(html.includes('data-help-review-status="rejected"'));
  assert.ok(html.includes('data-help-review-status="changes_requested"'));
  assert.ok(html.includes('data-help-review-status="stale"'));
  assert.ok(html.includes('data-help-review-status="pending"'));
  assert.ok(html.includes('Stale — decide again on current content'));
  assert.ok(html.includes('Changes requested'));
  // Gate stays RED while the backend ready flag is false, even with approvals.
  assert.match(html, /data-help-review-gate-ready="false"/);
  assert.equal(html.includes('GREEN · ready'), false);
});

test('W841 pure: gate and source reviewed only turn good when the backend says true', () => {
  setPureLocale('en');
  const v = makeView((x) => {
    x.helpSource.reviewed = true;
    x.helpGate.ready = true;
    x.helpGate.sourceReviewed = true;
    x.humanReview.allCriticalApproved = true;
    x.humanReview.critical.approved = 18; x.humanReview.critical.pending = 0; x.humanReview.critical.remaining = 0; x.humanReview.critical.reviewed = 18;
  });
  pureSetView(v);
  const html = P.settingsHelpReviewBodyHtml('en');
  assert.match(html, /data-help-review-gate-ready="true"/);
  assert.match(html, /data-help-review-source-reviewed="true"/);
  assert.ok(html.includes('GREEN · ready'));
  assert.ok(html.includes('true · reviewed'));
  assert.ok(html.includes('data-help-review-all-critical-approved="true"'));
  assert.equal(html.includes('RED · not ready'), false);
});

test('W841 pure: writable:false shows the read-only store warning and renders no write form at all', () => {
  setPureLocale('en');
  const v = makeView((x) => { x.store.writable = false; });
  pureSetView(v, 'c01');
  const html = P.settingsHelpReviewBodyHtml('en');
  assert.match(html, /data-help-review-store-writable="false"/);
  assert.ok(html.includes('data-help-review-store-readonly="1"'));
  assert.ok(html.includes('The review store is not writable'));
  assert.equal(html.includes('data-help-review-decision-form'), false);
  assert.equal(html.includes('data-help-review-comment-form'), false);
  assert.equal(html.includes('data-help-review-decision-submit'), false);
  assert.equal(html.includes('data-help-review-comment-submit'), false);
  assert.equal(html.includes('data-help-review-field="reviewer"'), false);
  assert.equal(html.includes('data-help-review-field="attestation"'), false);
});

test('W841 pure: writable form is default-empty, attestation unchecked and Confirm disabled until reviewer + decision + attestation', () => {
  setPureLocale('en');
  pureSetView(baseView(), 'c01');
  let html = P.settingsHelpReviewBodyHtml('en');
  assert.ok(html.includes('data-help-review-decision-form="1"'));
  assert.ok(html.includes('data-help-review-comment-form="1"'));
  assert.ok(html.includes('<fieldset class="hr-fieldset"'));
  assert.ok(html.includes('<legend id="v3-help-review-decision-legend"'));
  assert.ok(html.includes('for="v3-help-review-reviewer"'));
  assert.ok(html.includes('for="v3-help-review-attestation"'));
  assert.ok(html.includes('for="v3-help-review-note"'));
  const reviewerInput = /<input[^>]*id="v3-help-review-reviewer"[^>]*>/.exec(html)[0];
  assert.ok(reviewerInput.includes('value=""'), 'reviewer name has no default value');
  assert.equal(reviewerInput.includes('placeholder'), false, 'no default / placeholder reviewer');
  const checkbox = /<input[^>]*id="v3-help-review-attestation"[^>]*>/.exec(html)[0];
  assert.equal(checkbox.includes('checked'), false, 'attestation defaults unchecked');
  assert.equal(checkbox.includes('type="checkbox"'), true);
  const buttonTag = () => /<button[^>]*id="v3-help-review-decision-submit"[^>]*>/.exec(html)[0];
  assert.ok(buttonTag().includes('disabled'), 'Confirm disabled on first render');
  assert.ok(html.includes('data-help-review-expected-digest="1"'));
  assert.ok(html.includes(DIGEST_A));
  assert.ok(html.includes('data-help-review-comment-submit'));
  assert.ok(/<button[^>]*id="v3-help-review-comment-submit"[^>]*disabled/.test(html), 'comment submit disabled without inputs');

  // reviewer only: still disabled
  P.helpReviewUi.form.reviewer = 'A Named Human';
  html = P.settingsHelpReviewBodyHtml('en');
  assert.ok(buttonTag().includes('disabled'));
  // reviewer + decision, attestation still false: still disabled and never true
  P.helpReviewUi.form.decision = 'approve';
  html = P.settingsHelpReviewBodyHtml('en');
  assert.ok(buttonTag().includes('disabled'));
  assert.equal(P.helpReviewDecisionPayload(P.helpReviewUi.form, P.helpReviewUi.view.article).humanAttestation, false);
  // all three: enabled
  P.helpReviewUi.form.attestation = true;
  html = P.settingsHelpReviewBodyHtml('en');
  assert.equal(buttonTag().includes(' disabled'), false, 'Confirm enabled only with reviewer + decision + attestation');
  // invalid decision: disabled again
  P.helpReviewUi.form.decision = 'auto-approve';
  html = P.settingsHelpReviewBodyHtml('en');
  assert.ok(buttonTag().includes('disabled'));
  assert.equal(P.helpReviewDecisionReady(), false);
  // unknown decision never makes a payload with true
  assert.equal(P.helpReviewDecisionReady({ reviewer: 'A Named Human', decision: 'approve', attestation: 'true' }, { id: 'c01' }), false);
  assert.equal(P.helpReviewDecisionReady({ reviewer: 'A Named Human', decision: 'approve', attestation: true, note: 'x'.repeat(4001) }, { id: 'c01' }), false);
});

test('W841 pure: exact allowlist payload builders — boolean true, optional fields omitted, digest optional, comments have no attestation', () => {
  const article = { id: 'c01', articleDigest: DIGEST_A };
  const decision = P.helpReviewDecisionPayload({
    reviewer: '  A Named Human  ', decision: 'request-changes', attestation: true, note: '  Reviewed EN + AR  ',
    ignoredField: 'must not be sent', humanAttestation: false,
  }, article);
  assert.deepEqual(Object.keys(decision).sort(), ['articleId', 'decision', 'expectedArticleDigest', 'humanAttestation', 'note', 'reviewer'].sort());
  assert.deepEqual(JSON.parse(JSON.stringify(decision)), {
    articleId: 'c01', decision: 'request-changes', reviewer: 'A Named Human', humanAttestation: true,
    note: 'Reviewed EN + AR', expectedArticleDigest: DIGEST_A,
  });
  assert.equal(typeof decision.humanAttestation, 'boolean');

  const minimal = P.helpReviewDecisionPayload({ reviewer: ' A Named Human ', decision: 'reject', attestation: true, note: '   ' }, { id: 'c01' });
  assert.deepEqual(Object.keys(minimal).sort(), ['articleId', 'decision', 'humanAttestation', 'reviewer'].sort());
  assert.equal('note' in minimal, false, 'empty optional note is omitted');
  assert.equal('expectedArticleDigest' in minimal, false, 'digest omitted when the article has none');
  const badDigest = P.helpReviewDecisionPayload({ reviewer: 'A Named Human', decision: 'approve', attestation: true }, { id: 'c01', articleDigest: 'not-a-digest' });
  assert.equal('expectedArticleDigest' in badDigest, false, 'invalid digest is never sent');
  const unattested = P.helpReviewDecisionPayload({ reviewer: 'A Named Human', decision: 'approve', attestation: false }, article);
  assert.equal(unattested.humanAttestation, false, 'the builder never invents true');
  assert.equal(unattested.humanAttestation === true, false);

  const comment = P.helpReviewCommentPayload({ reviewer: '  A Named Human ', text: '  A reviewer comment  ', attestation: true, note: 'ignored' }, article);
  assert.deepEqual(Object.keys(comment).sort(), ['articleId', 'expectedArticleDigest', 'reviewer', 'text'].sort());
  assert.deepEqual(JSON.parse(JSON.stringify(comment)), { articleId: 'c01', reviewer: 'A Named Human', text: 'A reviewer comment', expectedArticleDigest: DIGEST_A });
  assert.equal('humanAttestation' in comment, false, 'comments never carry humanAttestation');
  const commentMinimal = P.helpReviewCommentPayload({ reviewer: 'A Named Human', text: 'x' }, { id: 'c01' });
  assert.deepEqual(Object.keys(commentMinimal).sort(), ['articleId', 'reviewer', 'text'].sort());
  assert.equal(P.helpReviewCommentReady({ reviewer: 'A Named Human', text: 'x' }, { id: 'c01' }), true);
  assert.equal(P.helpReviewCommentReady({ reviewer: 'A', text: 'x' }, { id: 'c01' }), false);
  assert.equal(P.helpReviewCommentReady({ reviewer: 'A Named Human', text: '   ' }, { id: 'c01' }), false);
});

test('W841 pure: hostile strings are escaped everywhere (titles, metadata, digest note, comments, help content, policy)', () => {
  setPureLocale('en');
  const hostile = `"><img src=x onerror=alert(1)><script>alert('x')</script>`;
  const v = makeView((x) => {
    x.helpSource.sourceStatus = hostile;
    x.helpSource.version = hostile;
    x.helpGate.note = hostile;
    x.policy.note = hostile;
    x.policy.staleDecisionRule = hostile;
    x.nextArticleId = 'c01';
    x.articles[0].titleEn = hostile;
    x.articles[0].titleAr = hostile;
    x.articles[0].category = hostile;
    x.articles[0].decision = { decision: 'approve', reviewer: hostile, humanAttestation: true, decidedAt: hostile, note: hostile, articleDigest: DIGEST_A, sourceVersion: hostile };
    x.articles[0].status = 'approved';
    x.articles[0].id = 'c01';
  });
  pureSetView(v, 'c01');
  P.helpReviewUi.view.article.commentThread = [{ id: hostile, reviewer: hostile, at: hostile, text: hostile, articleDigest: DIGEST_A, currentDigest: false }];
  P.helpReviewUi.helpContent = {
    articleId: 'c01', loading: false,
    en: { title: hostile, sourceStatus: hostile, body: [{ id: 'what', heading: hostile, text: hostile }] },
    ar: { title: hostile, sourceStatus: hostile, body: [{ id: 'what', heading: hostile, text: hostile }] },
    errors: { en: null, ar: null },
  };
  const html = P.settingsHelpReviewBodyHtml('en');
  assert.equal(html.includes('<img src=x'), false);
  assert.equal(html.includes('<script>alert'), false);
  assert.ok(html.includes('&lt;img src=x'), 'hostile markup is shown as escaped text');
  assert.ok(html.includes('&lt;script&gt;'), 'script tags are escaped text');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'escaped copy present');
  // direct helper (no outer renderer) also escapes
  const s = P.hrHelpLocaleHtml('en', { title: hostile, body: [{ id: 'what', heading: hostile, text: hostile }] }, null, 'en');
  assert.equal(s.includes('<img src=x'), false);
  assert.ok(s.includes('&lt;img src=x'));
  // attribute-shaped hostile id stays quoted inside data-*
  const st = P.hrStatusHtml(hostile, 'en');
  assert.equal(st.includes('<img'), false);
});

test('W841 pure: Arabic locale is RTL with Arabic labels and lang/dir on help content blocks', () => {
  setPureLocale('ar');
  pureSetView(baseView(), 'c01');
  P.helpReviewUi.helpContent = {
    articleId: 'c01', loading: false, errors: { en: null, ar: null },
    en: { title: 'English title', sourceStatus: 'baseline-authored-unreviewed', body: [{ id: 'what', heading: 'What', text: 'English text' }] },
    ar: { title: 'العنوان العربي', sourceStatus: 'baseline-authored-unreviewed', body: [{ id: 'what', heading: 'ماذا', text: 'نص عربي' }] },
  };
  const section = P.settingsHelpReviewHtml({ active: false });
  assert.ok(section.includes('lang="ar"'));
  assert.ok(section.includes('dir="rtl"'));
  assert.ok(section.includes('مراجعة المساعدة البشرية'));
  assert.ok(section.includes('تحديث'));
  const html = P.settingsHelpReviewBodyHtml('ar');
  assert.ok(html.includes('أحمر · غير جاهزة'));
  assert.ok(html.includes('قائمة مراجعة السلامة الحرجة'));
  assert.ok(html.includes('موافقة'));
  assert.ok(html.includes('طلب تغييرات'));
  assert.ok(html.includes('أنا إنسان راجعت هذا المحتوى بنفسي'));
  assert.ok(html.includes('data-help-review-help-locale="ar"'));
  assert.ok(html.includes('lang="ar" dir="rtl" data-help-review-help-locale="ar"'));
  assert.ok(html.includes('lang="en" dir="ltr" data-help-review-help-locale="en"'));
  assert.equal(html.includes('GREEN · ready'), false);
  setPureLocale('en');
});

test('W841 pure: policy flags are shown truthfully (a false flag is never painted as true)', () => {
  setPureLocale('en');
  const v = makeView((x) => {
    x.policy.humanAttestationRequired = false;
    x.policy.decisionRequiresHumanFlag = false;
    x.policy.doesNotMutateHelpSource = false;
  });
  pureSetView(v);
  const html = P.settingsHelpReviewBodyHtml('en');
  for (const flag of ['humanAttestationRequired', 'decisionRequiresHumanFlag', 'doesNotMutateHelpSource']) {
    const at = html.indexOf(`data-help-review-policy="${flag}"`);
    assert.ok(at >= 0);
    const li = html.slice(html.lastIndexOf('<li', at), html.indexOf('</li>', at));
    assert.ok(li.includes('<strong>no</strong>'), `${flag} false is painted no`);
    assert.equal(li.includes('<strong>yes</strong>'), false);
  }
});

test('W841 pure: article selection metadata, digest and comment thread render safely; unavailable help content is honest', () => {
  setPureLocale('en');
  const v = makeView((x) => {
    x.articles[0].status = 'changes_requested';
    x.articles[0].decision = { decision: 'request-changes', reviewer: 'A Named Human', humanAttestation: true, decidedAt: '2026-12-26T05:00:00.000Z', note: 'Please clarify', articleDigest: DIGEST_A, sourceVersion: '1.4.6' };
    x.articles[0].comments = 1;
  });
  pureSetView(v, 'c01');
  P.helpReviewUi.view.article.commentThread = [{ id: 'c1', reviewer: 'A Named Human', at: '2026-12-26T05:01:00.000Z', text: 'Thread text', articleDigest: DIGEST_A, currentDigest: false }];
  P.helpReviewUi.helpContent = { articleId: 'c01', loading: false, en: null, ar: null, errors: { en: { status: 0, code: '', message: '', reason: null, field: null }, ar: { status: 0, code: '', message: '', reason: null, field: null } } };
  const html = P.settingsHelpReviewBodyHtml('en');
  assert.ok(html.includes('data-help-review-selected-article="c01"'));
  assert.ok(html.includes('data-help-review-article-digest="1"'));
  assert.ok(html.includes(DIGEST_A));
  assert.ok(html.includes('data-help-review-article-status="changes_requested"'));
  assert.ok(html.includes('Title c01'));
  assert.ok(html.includes('عنوان c01'));
  assert.ok(html.includes('Thread text'));
  assert.ok(html.includes('written against an older digest'));
  assert.ok(html.includes('data-help-review-help-unavailable="en"'));
  assert.ok(html.includes('data-help-review-help-unavailable="ar"'));
  assert.ok(html.includes('Help content is unavailable'));
  assert.ok(html.includes('data-help-review-decision-state="request-changes"'));
});

test('W841 pure: long queues stay bounded (limit 50) and the truncation is stated', () => {
  setPureLocale('en');
  const many = Array.from({ length: 60 }, (_, i) => row(`x${String(i + 1).padStart(2, '0')}`, { criticalSafety: true }));
  const html = P.hrArticleListHtml(many, 'critical', 'en', null);
  assert.equal((html.match(/data-help-review-queue-item="/g) || []).length, 50);
  assert.ok(html.includes('data-help-review-queue-truncated="60"'));
  assert.ok(html.includes('Showing the first 50 of 60'));
});

test('W841 pure: blocked notes are owner-only and never include a form; access reasons are honest', () => {
  const saved = PURE_CTX.state.auth;
  try {
    PURE_CTX.state.auth = { phase: 'signed_out', blocked: true, locked: false, user: null };
    assert.equal(P.helpReviewAccess().allowed, false);
    assert.equal(P.helpReviewAccess().reason, 'signed_out');
    let html = P.settingsHelpReviewBodyHtml('en');
    assert.ok(html.includes('data-help-review-blocked="signed_out"'));
    assert.equal(html.includes('data-help-review-decision-form'), false);
    assert.equal(html.includes('data-help-review-comment-form'), false);
    PURE_CTX.state.auth = { phase: 'signed_in', blocked: false, locked: false, user: { id: 'u1', isInstanceOwner: false } };
    assert.equal(P.helpReviewAccess().reason, 'non_owner');
    html = P.settingsHelpReviewBodyHtml('en');
    assert.ok(html.includes('data-help-review-blocked="non_owner"'));
    PURE_CTX.state.auth = { phase: 'pending', blocked: true, locked: false, user: null };
    assert.equal(P.helpReviewAccess().reason, 'checking');
    html = P.settingsHelpReviewBodyHtml('en');
    assert.ok(html.includes('data-help-review-blocked="checking"'));
    PURE_CTX.state.auth = { phase: 'signed_in', blocked: true, locked: true, user: { id: 'u1', isInstanceOwner: true } };
    assert.equal(P.helpReviewAccess().reason, 'signed_out');
    PURE_CTX.state.auth = { phase: 'local', blocked: false, locked: false, user: null };
    assert.equal(P.helpReviewAccess().allowed, true);
    PURE_CTX.state.auth = { phase: 'signed_in', blocked: false, locked: false, user: { id: 'legacy-owner' } };
    assert.equal(P.helpReviewAccess().allowed, true, 'older runtime without isInstanceOwner stays owner');
  } finally { PURE_CTX.state.auth = saved; }
});

test('W841 pure: error renderers show status/code and the right recovery text for 400/403/409/503', () => {
  setPureLocale('en');
  resetPureUi();
  P.helpReviewUi.actionError = { status: 409, code: 'help-review/article-changed', message: 'article changed' };
  let html = P.hrActionErrorHtml('en');
  assert.ok(html.includes('data-help-review-action-error="1"'));
  assert.ok(html.includes('data-help-review-action-error-status="409"'));
  assert.ok(html.includes('data-help-review-action-error-code="help-review/article-changed"'));
  assert.ok(html.includes('The article changed since it was read'));
  P.helpReviewUi.actionError = { status: 400, code: 'help-review/reviewer-not-human', message: 'reviewer must be the named human reviewer, not a placeholder' };
  html = P.hrActionErrorHtml('en');
  assert.ok(html.includes('reviewer must be the named human reviewer, not a placeholder'));
  assert.ok(html.includes('data-help-review-action-error-status="400"'));
  P.helpReviewUi.actionError = { status: 403, code: 'authz/route-not-wired', message: 'forbidden' };
  html = P.hrActionErrorHtml('en');
  assert.ok(html.includes('Owner-only'));
  P.helpReviewUi.actionError = { status: 503, code: 'help-review/storage-unavailable', message: 'unavailable', reason: 'store-read-only' };
  html = P.hrActionErrorHtml('en');
  assert.ok(html.includes('review store is unavailable'));
  const getErr = P.hrGetErrorHtml({ status: 503, code: 'help-review/storage-unavailable', message: 'x', data: { reason: 'store-read-only' } }, 'en');
  assert.ok(getErr.includes('data-help-review-error-status="503"'));
  assert.ok(getErr.includes('data-help-review-error-reason="store-read-only"'));
});

test('W841 pure: W841 CSS uses logical properties, theme variables only and a mobile breakpoint', () => {
  assert.ok(CSS.includes('W841 — Help human review workspace'), 'W841 CSS block present');
  const cssBlock = CSS.slice(CSS.indexOf('W841 — Help human review workspace'));
  assert.ok(cssBlock.includes('.hr-section'));
  assert.ok(cssBlock.includes('@media (max-width: 620px)'));
  assert.equal(/\b(?:margin|padding|border)-(?:left|right)\b/.test(cssBlock), false, 'no physical left/right properties');
  assert.equal(/(?:^|\n)\s*(?:left|right)\s*:/.test(cssBlock), false, 'no physical left/right offsets');
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(cssBlock), false, 'no literal hex colours');
  assert.equal(/rgb\(|rgba\(/.test(cssBlock), false, 'no literal rgb colours');
  assert.ok(cssBlock.includes('var(--red)'));
  assert.ok(cssBlock.includes('var(--green)'));
  assert.ok(cssBlock.includes('overflow-wrap: anywhere'));
});

// ---------------------------------------------------------------------------
// 2. VM flow tests: real v3-client source via the shared harness (mocked fetch)
// ---------------------------------------------------------------------------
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
function flowHarness() {
  const plan = {
    view: baseView(),
    onGet: null,
    onDecision: null,
    onComment: null,
    helpArticle: (id, locale) => ({ httpStatus: 200, body: { slug: id, id, locale, title: `${locale === 'ar' ? 'عنوان' : 'Help'} ${id}`, sourceStatus: 'baseline-authored-unreviewed', criticalSafety: true, body: [{ id: 'what', heading: 'What it does', text: `Help text ${id} ${locale}` }] } }),
    decision: null,
    comment: null,
  };
  const h = createHarness({
    url: '/v3?workspaceId=w1&experience=chat&view=chat&projectId=p1&conversationId=c1',
    onFetch: ({ pathname, method, u, body }) => {
      if (pathname === '/api/v1/v7/help/review') {
        if (method !== 'GET') return { httpStatus: 405, body: { ok: false, code: 'help-review/method-not-allowed' } };
        if (plan.onGet) return plan.onGet(u);
        const id = u.searchParams.get('articleId');
        return { httpStatus: 200, body: id ? articleDetail(plan.view, id) : plan.view };
      }
      if (pathname === '/api/v1/v7/help/review/decisions') return plan.onDecision ? plan.onDecision(body) : { httpStatus: 200, body: plan.decision || articleDetail(plan.view, 'c01') };
      if (pathname === '/api/v1/v7/help/review/comments') return plan.onComment ? plan.onComment(body) : { httpStatus: 200, body: plan.comment || articleDetail(plan.view, 'c01') };
      if (pathname === '/api/v1/help/article') {
        const id = u.searchParams.get('slug');
        const locale = u.searchParams.get('locale');
        return plan.helpArticle(id, locale);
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
  const gets = () => h.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/v1/v7/help/review'));
  const posts = () => h.calls.filter((c) => c.method === 'POST' && c.path.startsWith('/api/v1/v7/help/review'));
  const helpGets = () => h.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/v1/help/article'));
  const ui = () => vm.runInContext('helpReviewUi', h.context);
  const body = () => h.getElement('#v3-help-review-body').innerHTML;
  const viewHtml = () => h.getElement('#v3-view').innerHTML;
  return { h, plan, fetchDetails, gets, posts, helpGets, ui, body, viewHtml };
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
function reviewClick(h, dataset) {
  const target = { dataset, closest() { return target; } };
  h.api.handleViewClick({ target, target, preventDefault() {} });
}
const clickRefresh = (h) => reviewClick(h, { helpReviewRefresh: '1' });
const clickSelect = (h, id) => reviewClick(h, { helpReviewSelect: id });
const clickDecision = (h) => reviewClick(h, { helpReviewDecisionSubmit: '1' });
const clickComment = (h) => reviewClick(h, { helpReviewCommentSubmit: '1' });
function typeField(h, field, value) {
  return vm.runInContext(`handleHelpReviewInput({ dataset: { helpReviewField: ${JSON.stringify(field)} }, value: ${JSON.stringify(value)} })`, h.context);
}
function changeField(h, field, value, checked) {
  return vm.runInContext(`handleHelpReviewChange({ dataset: { helpReviewField: ${JSON.stringify(field)} }, value: ${JSON.stringify(value)}, checked: ${checked === true} })`, h.context);
}
function resetForm(h) {
  const f = vm.runInContext('helpReviewUi.form', h.context);
  f.reviewer = ''; f.decision = ''; f.note = ''; f.attestation = false;
  const c = vm.runInContext('helpReviewUi.comment', h.context);
  c.reviewer = ''; c.text = '';
}
function readyDecisionForm(h) {
  typeField(h, 'reviewer', 'A Named Human');
  changeField(h, 'decision', 'approve');
  changeField(h, 'attestation', '', true);
  typeField(h, 'note', '  Reviewed EN + AR  ');
}

test('W841 flow: owner sees exactly one GET on Settings open, one more on Refresh, and no polling', async () => {
  const f = flowHarness();
  setAuth(f.h, { owner: true });
  await bootAndOpenSettings(f);
  await waitFor(() => f.gets().length === 1 && f.ui().loading === false, 'initial Help review GET');
  assert.equal(f.gets().length, 1);
  assert.equal(f.gets()[0].path, '/api/v1/v7/help/review');
  const firstDetail = f.fetchDetails.find((d) => d.path === '/api/v1/v7/help/review');
  assert.equal(firstDetail.opts.method, undefined, 'a bare GET (no method override)');
  assert.equal(firstDetail.opts.cache, 'no-store');
  assert.equal(firstDetail.opts.credentials, 'same-origin');
  assert.equal(f.posts().length, 0, 'no POST on open');
  assert.ok(f.viewHtml().includes('data-help-review-section="1"'));
  assert.ok(f.body().includes('data-help-review-gate-ready="false"'));
  assert.ok(f.body().includes('RED · not ready'));
  assert.equal(f.body().includes('GREEN · ready'), false);
  assert.equal(f.ui().loaded, true);
  assert.equal(f.ui().view.schema, 'shall.help.review.api.v1');

  await tick(60);
  assert.equal(f.gets().length, 1, 'no timer-driven Help review GET');
  clickRefresh(f.h);
  await waitFor(() => f.gets().length === 2 && f.ui().loading === false, 'Refresh GET');
  assert.equal(f.gets()[1].path, '/api/v1/v7/help/review');
  assert.equal(f.posts().length, 0);
  await tick(60);
  assert.equal(f.gets().length, 2, 'no polling after Refresh');
});

test('W841 flow: signed-out / non-owner / pending / locked sessions send NO GET and NO POST and show a blocked note', async () => {
  const f = flowHarness();
  // signed-in non-owner: Settings opens (content is auth-allowed) but the owner
  // gate blocks the review section and sends nothing.
  setAuth(f.h, { owner: false });
  await bootAndOpenSettings(f);
  await tick(40);
  assert.equal(f.gets().length, 0, 'non-owner sends no review GET');
  assert.equal(f.posts().length, 0);
  assert.ok(f.body().includes('data-help-review-blocked="non_owner"'));
  assert.ok(f.body().includes('is not the instance owner'));
  assert.equal(f.body().includes('data-help-review-decision-form'), false);

  // signed-out / blocked: direct loader call must also decide before fetching.
  setAuth(f.h, { phase: 'signed_out', blocked: true });
  let ok = await vm.runInContext('loadSettingsHelpReview({ reason: "test" })', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.gets().length, 0, 'signed-out sends no review GET');
  let section = vm.runInContext('settingsHelpReviewHtml({ active: false })', f.h.context);
  assert.ok(section.includes('data-help-review-blocked="signed_out"'));
  assert.equal(section.includes('data-help-review-decision-form'), false);
  const blockedSettings = vm.runInContext('renderBlockedSettingsHtml()', f.h.context);
  assert.ok(blockedSettings.includes('data-help-review-section="1"'), 'blocked Settings screen carries the honest note');
  assert.ok(blockedSettings.includes('data-help-review-blocked="signed_out"'));
  assert.equal(blockedSettings.includes('data-help-review-decision-form'), false);

  // pending session: checking note, no fetch (even while blocked=true).
  setAuth(f.h, { phase: 'pending', blocked: true });
  ok = await vm.runInContext('loadSettingsHelpReview({ reason: "test" })', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.gets().length, 0, 'pending sends no review GET');
  assert.ok(vm.runInContext('settingsHelpReviewHtml({ active: false })', f.h.context).includes('data-help-review-blocked="checking"'));

  // locked owner session: no request.
  setAuth(f.h, { owner: true, locked: true, blocked: true });
  ok = await vm.runInContext('loadSettingsHelpReview({ reason: "test" })', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.gets().length, 0, 'locked sends no review GET');
  assert.ok(vm.runInContext('settingsHelpReviewHtml({ active: false })', f.h.context).includes('data-help-review-blocked="signed_out"'));

  // Legacy local single owner is still allowed by the existing owner UI gate.
  setAuth(f.h, { phase: 'local' });
  ok = await vm.runInContext('loadSettingsHelpReview({ reason: "test" })', f.h.context);
  assert.equal(ok, true);
  assert.equal(f.gets().length, 1, 'legacy local owner reads');
  await tick(10);

  // Older signed-in runtime without the additive isInstanceOwner flag stays owner.
  setAuth(f.h, { owner: true, legacy: true });
  ok = await vm.runInContext('loadSettingsHelpReview({ reason: "test" })', f.h.context);
  assert.equal(ok, true);
  assert.equal(f.gets().length, 2);
  assert.equal(f.posts().length, 0, 'blocked sessions never POST');
});

test('W841 flow: writable:false hides the write forms and a forced submit sends no POST', async () => {
  const f = flowHarness();
  f.plan.view = makeView((v) => { v.store.writable = false; });
  setAuth(f.h, { owner: true });
  await bootAndOpenSettings(f);
  await waitFor(() => f.gets().length === 1 && f.ui().loading === false, 'review GET (read-only store)');
  assert.match(f.body(), /data-help-review-store-writable="false"/);
  assert.ok(f.body().includes('data-help-review-store-readonly="1"'));
  assert.equal(f.body().includes('data-help-review-decision-form'), false);
  assert.equal(f.body().includes('data-help-review-comment-form'), false);
  assert.equal(f.body().includes('data-help-review-decision-submit'), false);

  // Even if a caller forces every readiness flag, the submit path must refuse
  // before any network request while store.writable is false.
  vm.runInContext('helpReviewUi.selectedArticleId = "c01"; helpReviewUi.form.reviewer = "A Named Human"; helpReviewUi.form.decision = "approve"; helpReviewUi.form.attestation = true;', f.h.context);
  const ok = await vm.runInContext('submitHelpReviewDecision()', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.posts().length, 0, 'no POST when store.writable is false');
  const cok = await vm.runInContext('submitHelpReviewComment()', f.h.context);
  assert.equal(cok, false);
  assert.equal(f.posts().length, 0, 'no comment POST when store.writable is false');
});

test('W841 flow: opening an article selects it, fetches EN+AR help content, and the form is never auto-submitted', async () => {
  const f = flowHarness();
  setAuth(f.h, { owner: true });
  await bootAndOpenSettings(f);
  await waitFor(() => f.gets().length === 1 && f.ui().loading === false, 'review GET');
  assert.equal(f.body().includes('data-help-review-decision-form'), false, 'no form before an article is selected');
  assert.equal(f.posts().length, 0);

  await clickSelect(f.h, 'c01');
  await waitFor(() => f.gets().length === 2 && f.ui().articleLoading === false && f.ui().helpContent && f.ui().helpContent.loading === false, 'article selection loads');
  assert.equal(f.gets()[1].path, '/api/v1/v7/help/review?articleId=c01');
  assert.equal(f.helpGets().length, 2, 'EN + AR help article reads only');
  assert.ok(f.helpGets().some((c) => c.path.includes('slug=c01') && c.path.includes('locale=en')));
  assert.ok(f.helpGets().some((c) => c.path.includes('slug=c01') && c.path.includes('locale=ar')));
  assert.equal(f.posts().length, 0, 'selection never POSTs');
  assert.ok(f.body().includes('data-help-review-selected-article="c01"'));
  assert.ok(f.body().includes(`data-help-review-article-digest="1">${DIGEST_A}`));
  assert.ok(f.body().includes('data-help-review-help-locale="en"'));
  assert.ok(f.body().includes('data-help-review-help-locale="ar"'));
  assert.ok(f.body().includes('Help text c01 en'));
  assert.ok(f.body().includes('Help text c01 ar'));

  // The rendered form starts empty, attestation unchecked and Confirm disabled.
  assert.ok(f.body().includes('data-help-review-decision-form="1"'));
  const input = /<input[^>]*id="v3-help-review-reviewer"[^>]*>/.exec(f.body())[0];
  assert.ok(input.includes('value=""'));
  assert.equal(input.includes('placeholder'), false);
  assert.equal(/<input[^>]*id="v3-help-review-attestation"[^>]*checked/.test(f.body()), false);
  assert.match(f.body(), /<button[^>]*id="v3-help-review-decision-submit"[^>]*disabled/);
  await tick(20);
  assert.equal(f.posts().length, 0, 'render/load does not auto-submit');

  // Typing reviewer, choosing approve and ticking the box updates local state
  // only; the button is enabled via the explicit readiness check and no POST
  // happens until the explicit Confirm click.
  typeField(f.h, 'reviewer', 'A Named Human');
  changeField(f.h, 'decision', 'approve');
  assert.equal(vm.runInContext('helpReviewDecisionReady()', f.h.context), false, 'still disabled until attestation');
  changeField(f.h, 'attestation', '', true);
  assert.equal(vm.runInContext('helpReviewDecisionReady()', f.h.context), true);
  await tick(20);
  assert.equal(f.posts().length, 0, 'changing fields never auto-submits');
  assert.equal(f.ui().form.attestation, true);

  // Unchecking again returns to disabled and blocks the POST (attestation false).
  changeField(f.h, 'attestation', '', false);
  assert.equal(vm.runInContext('helpReviewDecisionReady()', f.h.context), false);
  let ok = await vm.runInContext('submitHelpReviewDecision()', f.h.context);
  assert.equal(ok, false);
  assert.equal(f.posts().length, 0, 'attestation false never POSTs');
  assert.equal(f.ui().actionError.code, 'ui/validation');
  assert.ok(f.body().includes('data-help-review-action-error="1"'));
});

test('W841 flow: explicit decision POST has the exact allowlist body, updates from the server response and resets the human checkbox', async () => {
  const f = flowHarness();
  setAuth(f.h, { owner: true });
  await bootAndOpenSettings(f);
  await waitFor(() => f.gets().length === 1 && f.ui().loading === false, 'review GET');
  await clickSelect(f.h, 'c01');
  await waitFor(() => f.gets().length === 2 && f.ui().articleLoading === false && f.ui().helpContent && f.ui().helpContent.loading === false, 'select article');

  // Build a response shaped like the real w838 200 decision response.
  const after = articleDetail(baseView(), 'c01');
  after.humanReview.critical = { total: 18, approved: 1, rejected: 0, changesRequested: 0, stale: 0, pending: 17, remaining: 17, reviewed: 1 };
  after.humanReview.all = { total: 30, approved: 1, rejected: 0, changesRequested: 0, stale: 0, pending: 29, remaining: 29, reviewed: 1 };
  after.articles[0].status = 'approved';
  after.articles[0].decision = { decision: 'approve', reviewer: 'A Named Human', humanAttestation: true, decidedAt: '2026-12-26T05:10:00.000Z', note: 'Reviewed EN + AR', articleDigest: DIGEST_A, sourceVersion: '1.4.6' };
  after.article = { ...after.articles[0], commentThread: [] };
  after.mutation = { type: 'decision_recorded', articleId: 'c01', eventSeq: 1 };
  f.plan.decision = after;

  readyDecisionForm(f.h);
  await tick(20);
  assert.equal(f.posts().length, 0);
  await clickDecision(f.h);
  await waitFor(() => f.posts().length === 1, 'decision POST');
  await tick(20);

  const postCall = f.posts()[0];
  assert.equal(postCall.path, '/api/v1/v7/help/review/decisions');
  assert.deepEqual(postCall.body, {
    articleId: 'c01', decision: 'approve', reviewer: 'A Named Human', humanAttestation: true,
    note: 'Reviewed EN + AR', expectedArticleDigest: DIGEST_A,
  });
  assert.deepEqual(Object.keys(postCall.body).sort(), ['articleId', 'decision', 'expectedArticleDigest', 'humanAttestation', 'note', 'reviewer']);
  assert.equal(postCall.body.humanAttestation, true);
  assert.equal(typeof postCall.body.humanAttestation, 'boolean');
  const postDetail = f.fetchDetails.find((d) => d.path === '/api/v1/v7/help/review/decisions');
  assert.equal(postDetail.opts.method, 'POST');
  assert.equal(postDetail.opts.cache, 'no-store');
  assert.equal(postDetail.opts.credentials, 'same-origin');
  assert.match(postDetail.opts.headers['content-type'], /application\/json/);

  // The UI mirrors the server response (no optimistic local arithmetic).
  assert.equal(f.ui().view.humanReview.critical.approved, 1);
  assert.equal(f.ui().view.humanReview.critical.pending, 17);
  assert.ok(f.body().includes('data-help-review-action-notice="decision_recorded"'));
  assert.ok(f.body().includes('data-help-review-action-error') === false);
  assert.equal(countFor(f.body(), 'critical', 'approved'), 1);
  assert.equal(countFor(f.body(), 'critical', 'pending'), 17);
  assert.ok(f.body().includes('data-help-review-article-status="approved"'));
  assert.ok(f.body().includes('data-help-review-decision-state="approve"'));
  // Help source and gate are still honestly RED: approving one article does not
  // turn the Help gate green.
  assert.ok(f.body().includes('data-help-review-gate-ready="false"'));
  assert.equal(f.body().includes('GREEN · ready'), false);
  assert.equal(f.ui().view.helpSource.reviewed, false);
  assert.equal(f.ui().view.helpGate.ready, false);

  // After success: the human checkbox and note are cleared, the typed reviewer
  // remains (it was typed by the human this session); no second POST.
  assert.equal(f.ui().form.attestation, false);
  assert.equal(f.ui().form.note, '');
  assert.equal(f.ui().form.decision, '');
  assert.equal(f.ui().form.reviewer, 'A Named Human');
  assert.equal(f.posts().length, 1);
  assert.equal(f.gets().length, 2, 'successful POST adds no extra GET');
  await tick(30);
  assert.equal(f.posts().length, 1, 'no automatic second decision POST');
});

test('W841 flow: 409 stale decision shows the conflict, refreshes metadata once and never re-sends the decision', async () => {
  const f = flowHarness();
  setAuth(f.h, { owner: true });
  await bootAndOpenSettings(f);
  await waitFor(() => f.gets().length === 1 && f.ui().loading === false, 'review GET');
  await clickSelect(f.h, 'c01');
  await waitFor(() => f.gets().length === 2 && f.ui().articleLoading === false, 'select article');
  const getsBefore = f.gets().length;

  const stale = articleDetail(makeView((v) => {
    v.humanReview.critical = { total: 18, approved: 0, rejected: 0, changesRequested: 0, stale: 1, pending: 17, remaining: 18, reviewed: 1 };
    v.articles[0].status = 'stale';
    v.articles[0].articleDigest = DIGEST_B;
    v.articles[0].decision = { decision: 'approve', reviewer: 'Earlier Human', humanAttestation: true, decidedAt: '2026-12-25T00:00:00.000Z', note: null, articleDigest: DIGEST_A, sourceVersion: '1.4.6' };
  }), 'c01');
  f.plan.onDecision = () => {
    f.plan.view = stale;
    f.plan.onGet = (u) => ({ httpStatus: 200, body: u.searchParams.get('articleId') ? articleDetail(stale, u.searchParams.get('articleId')) : stale });
    return { httpStatus: 409, body: { schema: 'shall.help.review.api.v1', ok: false, code: 'help-review/article-changed', error: 'the Help article changed since it was read; reload it and review the current content' } };
  };
  readyDecisionForm(f.h);
  await clickDecision(f.h);
  await tick(20);
  await waitFor(() => f.posts().length === 1 && f.ui().loading === false && f.ui().view && f.ui().view.humanReview.critical.stale === 1, '409 refresh completes');
  await tick(30);

  assert.equal(f.posts().length, 1, 'the decision is NOT automatically retried');
  assert.equal(f.gets().length, getsBefore + 1, '409 triggers exactly one metadata GET');
  assert.ok(f.ui().actionError, 'section-local action error is kept');
  assert.equal(f.ui().actionError.status, 409);
  assert.equal(f.ui().actionError.code, 'help-review/article-changed');
  assert.ok(f.body().includes('data-help-review-action-error="1"'));
  assert.ok(f.body().includes('data-help-review-action-error-status="409"'));
  assert.ok(f.body().includes('data-help-review-action-error-code="help-review/article-changed"'));
  assert.ok(f.body().includes('The article changed since it was read'));
  // Refreshed current state is now displayed (stale status + new digest) —
  // never a fake approval.
  assert.equal(f.ui().view.humanReview.critical.stale, 1);
  assert.equal(f.ui().view.humanReview.critical.approved, 0);
  assert.ok(f.body().includes('data-help-review-status="stale"'));
  assert.ok(f.body().includes(DIGEST_B));
  await tick(40);
  assert.equal(f.posts().length, 1, 'no retry loop');
});

test('W841 flow: 400 placeholder reviewer error is displayed verbatim, refreshes state once, and never retries', async () => {
  const f = flowHarness();
  setAuth(f.h, { owner: true });
  await bootAndOpenSettings(f);
  await waitFor(() => f.gets().length === 1 && f.ui().loading === false, 'review GET');
  await clickSelect(f.h, 'c01');
  await waitFor(() => f.gets().length === 2 && f.ui().articleLoading === false, 'select article');
  const getsBefore = f.gets().length;
  f.plan.onDecision = () => ({ httpStatus: 400, body: { schema: 'shall.help.review.api.v1', ok: false, code: 'help-review/reviewer-not-human', error: 'reviewer must be the named human reviewer, not a placeholder' } });
  readyDecisionForm(f.h);
  await clickDecision(f.h);
  await waitFor(() => f.posts().length === 1 && f.ui().loading === false && f.ui().actionError, '400 handled');
  await tick(20);
  assert.equal(f.ui().actionError.status, 400);
  assert.equal(f.ui().actionError.code, 'help-review/reviewer-not-human');
  assert.ok(f.body().includes('data-help-review-action-error-status="400"'));
  assert.ok(f.body().includes('data-help-review-action-error-code="help-review/reviewer-not-human"'));
  assert.ok(f.body().includes('reviewer must be the named human reviewer, not a placeholder'), 'server error text is shown escaped as text');
  assert.equal(f.gets().length, getsBefore + 1, 'a 400 also refreshes the metadata once');
  assert.equal(f.posts().length, 1, 'no automatic retry');
  assert.ok(f.body().includes('data-help-review-decision-form="1"'), 'form remains usable after the error');
});

test('W841 flow: comment POST has no humanAttestation, never changes status, and renders the new thread', async () => {
  const f = flowHarness();
  setAuth(f.h, { owner: true });
  await bootAndOpenSettings(f);
  await waitFor(() => f.gets().length === 1 && f.ui().loading === false, 'review GET');
  await clickSelect(f.h, 'c01');
  await waitFor(() => f.gets().length === 2 && f.ui().articleLoading === false, 'select article');

  const withComment = articleDetail(baseView(), 'c01');
  withComment.article.commentThread = [{ id: 'c1', reviewer: 'A Named Human', at: '2026-12-26T05:20:00.000Z', text: 'A reviewer comment', articleDigest: DIGEST_A, currentDigest: true }];
  withComment.article.comments = 1;
  withComment.articles[0].comments = 1;
  withComment.mutation = { type: 'comment_added', articleId: 'c01', eventSeq: 1, commentId: 'c1' };
  f.plan.comment = withComment;

  // Comment readiness needs no attestation.
  typeField(f.h, 'commentReviewer', 'A Named Human');
  typeField(f.h, 'commentText', '  A reviewer comment  ');
  assert.equal(vm.runInContext('helpReviewCommentReady()', f.h.context), true);
  await tick(20);
  assert.equal(f.posts().length, 0, 'typing a comment never auto-submits');
  await clickComment(f.h);
  await waitFor(() => f.posts().length === 1, 'comment POST');
  await tick(20);

  const call = f.posts()[0];
  assert.equal(call.path, '/api/v1/v7/help/review/comments');
  assert.deepEqual(call.body, { articleId: 'c01', reviewer: 'A Named Human', text: 'A reviewer comment', expectedArticleDigest: DIGEST_A });
  assert.deepEqual(Object.keys(call.body).sort(), ['articleId', 'expectedArticleDigest', 'reviewer', 'text']);
  assert.equal('humanAttestation' in call.body, false, 'comments never carry humanAttestation');
  // Comments never change status: still pending, 0 approved.
  assert.equal(f.ui().view.humanReview.critical.approved, 0);
  assert.equal(f.ui().view.humanReview.critical.pending, 18);
  assert.ok(f.body().includes('data-help-review-status="pending"'));
  assert.ok(f.body().includes('A reviewer comment'));
  assert.ok(f.body().includes('data-help-review-comment-id="c1"'));
  assert.ok(f.body().includes('data-help-review-action-notice="comment_added"'));
  assert.equal(f.ui().comment.text, '', 'comment text is cleared after success');
  assert.equal(f.ui().form.attestation, false);
});

test('W841 flow: hostile fixture fields are escaped in the live client DOM strings (no injected markup)', async () => {
  const f = flowHarness();
  const hostile = '"><img src=x onerror=alert(1)><script>alert(1)</script>';
  f.plan.view = makeView((v) => {
    v.articles[0].titleEn = hostile;
    v.articles[0].titleAr = hostile;
    v.helpSource.sourceStatus = hostile;
    v.policy.note = hostile;
  });
  f.plan.helpArticle = (id, locale) => ({ httpStatus: 200, body: { slug: id, locale, title: hostile, sourceStatus: hostile, body: [{ id: 'what', heading: hostile, text: hostile }] } });
  setAuth(f.h, { owner: true });
  await bootAndOpenSettings(f);
  await waitFor(() => f.gets().length === 1 && f.ui().loading === false, 'review GET');
  assert.equal(f.body().includes('<img src=x'), false);
  assert.equal(f.body().includes('<script>alert(1)'), false);
  assert.ok(f.body().includes('&lt;img src=x'), 'hostile title is escaped text');
  await clickSelect(f.h, 'c01');
  await waitFor(() => f.gets().length === 2 && f.ui().articleLoading === false && f.ui().helpContent && f.ui().helpContent.loading === false, 'select article');
  assert.equal(f.body().includes('<script>alert(1)'), false);
  assert.ok(f.body().includes('&lt;script&gt;'));
  assert.equal(f.body().includes('<img src=x'), false);
  assert.ok(f.body().includes('&lt;img src=x'));
});

test('W841 flow: help content unavailable shows an honest per-locale note instead of invented content', async () => {
  const f = flowHarness();
  f.plan.helpArticle = () => ({ httpStatus: 503, body: { ok: false, code: 'help/source-unavailable', error: 'help source unavailable' } });
  setAuth(f.h, { owner: true });
  await bootAndOpenSettings(f);
  await waitFor(() => f.gets().length === 1 && f.ui().loading === false, 'review GET');
  await clickSelect(f.h, 'c01');
  await waitFor(() => f.gets().length === 2 && f.ui().articleLoading === false && f.ui().helpContent && f.ui().helpContent.loading === false, 'select article');
  assert.ok(f.body().includes('data-help-review-help-available="false"'));
  assert.ok(f.body().includes('data-help-review-help-unavailable="en"'));
  assert.ok(f.body().includes('data-help-review-help-unavailable="ar"'));
  assert.ok(f.body().includes('Help content is unavailable'));
  assert.ok(f.body().includes('HTTP 503'));
  // Article metadata + comment form are still available from the review API.
  assert.ok(f.body().includes('data-help-review-article-digest="1"'));
  assert.ok(f.body().includes('data-help-review-decision-form="1"'));
});

test('W841 flow: Arabic locale paints the RTL section and labels; status text is not colour-only', async () => {
  const f = flowHarness();
  setAuth(f.h, { owner: true });
  const booted = await f.h.api.bootNavigation();
  assert.equal(booted, true);
  await tick(20);
  f.h.document.documentElement.lang = 'ar';
  const nav = await f.h.api.navigateAction({ type: 'navigate', view: 'settings', source: 'test' });
  assert.equal(nav.changed, true);
  await tick(30);
  await waitFor(() => f.gets().length === 1 && f.ui().loading === false, 'review GET in Arabic');
  const page = f.viewHtml();
  const start = page.indexOf('data-help-review-section="1"');
  assert.ok(start >= 0);
  const sectionStart = page.lastIndexOf('<section', start);
  const sectionOpen = page.slice(sectionStart, page.indexOf('>', sectionStart) + 1);
  assert.ok(sectionOpen.includes('dir="rtl"'));
  assert.ok(sectionOpen.includes('lang="ar"'));
  assert.ok(sectionOpen.includes('data-help-review-locale="ar"'));
  const body = f.body();
  assert.ok(page.includes('مراجعة المساعدة البشرية'));
  assert.ok(page.includes('تحديث'));
  assert.ok(body.includes('أحمر · غير جاهزة'));
  assert.ok(body.includes('قائمة مراجعة السلامة الحرجة'));
  assert.ok(body.includes('data-help-review-status="pending"'));
  assert.ok(body.includes('قيد الانتظار'), 'status has text, not colour only');
  assert.equal(body.includes('GREEN · ready'), false);
  assert.equal(body.includes('RED · not ready'), false, 'Arabic labels are used in the Arabic locale');

  await clickSelect(f.h, 'c01');
  await waitFor(() => f.gets().length === 2 && f.ui().articleLoading === false && f.ui().helpContent && f.ui().helpContent.loading === false, 'Arabic article selection');
  const selected = f.body();
  assert.ok(selected.includes('موافقة'));
  assert.ok(selected.includes('طلب تغييرات'));
  assert.ok(selected.includes('أنا إنسان راجعت هذا المحتوى بنفسي'));
  assert.ok(selected.includes('data-help-review-help-locale="ar"'));
  assert.ok(selected.includes('lang="ar" dir="rtl" data-help-review-help-locale="ar"'));
  assert.ok(selected.includes('lang="en" dir="ltr" data-help-review-help-locale="en"'));
});

test('W841 flow: a GET 403 is section-local and Refresh recovers with one more GET (Settings stays intact)', async () => {
  const f = flowHarness();
  f.plan.onGet = () => ({ httpStatus: 403, body: { ok: false, code: 'authz/route-not-wired', error: 'help review is restricted to the instance owner' } });
  setAuth(f.h, { owner: true });
  await bootAndOpenSettings(f);
  await waitFor(() => f.gets().length === 1 && f.ui().loading === false && f.ui().error, '403 review GET handled');
  assert.ok(f.body().includes('data-help-review-error="1"'));
  assert.ok(f.body().includes('data-help-review-error-status="403"'));
  assert.ok(f.body().includes('data-help-review-error-code="authz/route-not-wired"'));
  assert.ok(f.body().includes('Owner-only'));
  assert.equal(f.ui().view, null);
  assert.ok(f.viewHtml().includes('id="v3-help-review"'), 'the Settings surface is still rendered next to the section-local error');
  assert.equal(f.ui().loaded, true);
  f.plan.onGet = null;
  clickRefresh(f.h);
  await waitFor(() => f.gets().length === 2 && f.ui().loading === false && f.ui().view, 'Refresh recovery');
  assert.ok(f.body().includes('data-help-review-panel="source-gate"'));
  assert.equal(f.body().includes('data-help-review-error="1"'), false);
  assert.ok(f.body().includes('data-help-review-gate-ready="false"'));
});

test('W841 flow: Settings re-renders (e.g. search) do not re-fetch the review API', async () => {
  const f = flowHarness();
  setAuth(f.h, { owner: true });
  await bootAndOpenSettings(f);
  await waitFor(() => f.gets().length === 1 && f.ui().loading === false, 'review GET');
  const getsBefore = f.gets().length;
  // Trigger a full Settings repaint through an input handler path that calls
  // renderSettings (theme buttons call renderSettings through the click path).
  vm.runInContext('renderSettings()', f.h.context);
  await tick(30);
  assert.equal(f.gets().length, getsBefore, 'a Settings repaint does not call the review API');
  assert.ok(f.viewHtml().includes('data-help-review-section="1"'), 'section is still in the repainted Settings');
});
