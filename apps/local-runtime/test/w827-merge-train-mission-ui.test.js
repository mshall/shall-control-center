// W827 — read-only merge-train Mission view UI (pure renderer + static wiring).
//
// The renderer block is sliced from the real v3-client.js and evaluated with
// tiny deterministic stubs, so these tests exercise the shipped HTML builder
// without booting the whole client or touching the network. The flow-level
// load/refresh/gate tests live in v7-mission-ui.test.js (real client harness).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  buildMergeTrainMissionView,
  MERGE_TRAIN_MISSION_VIEW_SCHEMA,
  MERGE_TRAIN_PENDING_SEAL_SCHEMA,
} from '../../../packages/shall-product/src/mergeTrainMissionView.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const BLOCK_START = '// W827-MERGE-TRAIN-MISSION-VIEW-BEGIN';
const BLOCK_END = '// W827-MERGE-TRAIN-MISSION-VIEW-END';
const START = SOURCE.indexOf(BLOCK_START);
const END = SOURCE.indexOf(BLOCK_END);
assert.ok(START >= 0 && END > START, 'W827 renderer block markers exist');
const PURE_BLOCK = SOURCE.slice(START, END + BLOCK_END.length);

const NOW = '2026-12-26T05:30:00.000Z';
const APPROVED = '2026-12-26T05:00:00.000Z';
const REVIEW_EXPIRES = '2026-12-26T05:30:30.000Z';
const sha = (c) => c.repeat(40);
const digest = (c) => `sha256:${c.repeat(64)}`;
const clone = (value) => JSON.parse(JSON.stringify(value));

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
    v7FmtWhen: (value) => (value === null || value === undefined || value === '' ? 'not reported' : new Date(value).toISOString()),
    v7FmtDuration: (value) => {
      const n = Number(value);
      if (!Number.isFinite(n)) return '—';
      if (Math.abs(n) < 1000) return `${Math.round(n)} ms`;
      if (Math.abs(n) < 60000) return `${(n / 1000).toFixed(1)} s`;
      if (Math.abs(n) < 3600000) return `${Math.round(n / 60000)} min`;
      return `${(n / 3600000).toFixed(1)} h`;
    },
  });
  vm.runInContext(
    `${PURE_BLOCK}\n;globalThis.__w827 = { v7MergeTrainMissionViewHtml, v7MergeTrainEnvelopeView, v7MtText };`,
    context,
    { filename: 'w827-pure-renderer.js' },
  );
  return context.__w827;
}
const PURE = pureExports();
const render = (view, opts = {}) => PURE.v7MergeTrainMissionViewHtml(view, { locale: 'en', ...opts });

function fixture() {
  return {
    ok: true,
    schema: 'shall.v7Lifecycle.mergeTrain.status.v1',
    version: 1,
    configured: true,
    missingProducers: [],
    localCIMergeGateMode: 'governed',
    mergeTrainGate: 'w781-governed-always',
    evidenceGatePolicy: 'governed',
    queueDigest: digest('a'),
    queues: [{
      key: '/tmp/w827/repo#main',
      target: { repository: '/tmp/w827/repo', targetBranch: 'main' },
      baseSha: sha('1'),
      baseGeneration: 2,
      seq: 3,
      candidateOrder: ['cand_a'],
      candidates: [{
        candidateId: 'cand_a', status: 'integrated', candidateSha: sha('2'),
        baseSha: sha('1'), integratedSha: sha('3'),
      }],
    }],
    composedReview: {
      required: 'owner-explicit-exact-queue-state',
      latest: {
        authorizationId: 'mtrev_abc123', actorUserId: 'u_owner', baseSha: sha('1'),
        queueDigest: digest('a'), policyDigest: digest('b'),
        approvedAt: APPROVED, expiresAt: REVIEW_EXPIRES, candidateIds: ['cand_a'],
      },
    },
    deliveryEvidence: {
      requiredForGovernedDelivery: true,
      latest: {
        authorizationId: 'mtevd_abc123', actorUserId: 'u_owner',
        reviewAuthorizationId: 'mtrev_abc123', queueDigest: digest('a'), baseSha: sha('1'),
        policyDigest: digest('b'), configDigest: digest('c'),
        approvedAt: APPROVED, expiresAt: REVIEW_EXPIRES, candidateIds: ['cand_a'],
        criterionMappingCount: 2, negativeControlCount: 3,
      },
    },
    lastRun: {
      schema: 'shall.v7Lifecycle.mergeTrain.run.v1', version: 1, at: APPROVED, actorUserId: 'u_owner',
      train: {
        status: 'completed', stopReason: null,
        rounds: 1, ciRuns: 1,
        mergedCandidates: ['cand_a'], isolatedCandidates: [],
        lastAttemptedTrainId: 'mtrain_abc',
      },
      candidates: [{ candidateId: 'cand_a', disposition: 'merged' }],
      mergedCandidates: ['cand_a'], isolatedCandidates: [],
      queueDigestBefore: digest('a'), queueDigestAfter: digest('a'),
      delivered: [{ runId: 'lr_a', candidateId: 'cand_a', integratedSha: sha('3'), baseSha: sha('1') }],
      deliveryPending: [],
      blockedRuns: [],
      idempotent: false,
    },
  };
}
const happyView = (extraOptions = {}) => buildMergeTrainMissionView(fixture(), {
  now: NOW,
  runSummaries: [{ runId: 'lr_a', evidenceGate: { verdict: 'pass' } }],
  ...extraOptions,
});

function pendingSeal(overrides = {}) {
  const TREE = sha('5');
  const SOURCE_TREE = sha('6');
  return {
    schema: MERGE_TRAIN_PENDING_SEAL_SCHEMA,
    pendingId: 'mtpend_abc123',
    status: 'pending',
    repository: '/tmp/w827/repo',
    targetBranch: 'main',
    authorizationId: 'mtevd_abc123',
    reviewAuthorizationId: 'mtrev_abc123',
    actorUserId: 'u_owner',
    policyDigest: digest('b'),
    configDigest: digest('c'),
    suiteId: 'suite_1',
    queueDigestBefore: digest('a'),
    baseSha: sha('1'),
    trainId: 'mtrain_abc',
    round: 1,
    candidateId: 'cand_a',
    runId: 'lr_a',
    appliedCommitSha: sha('3'),
    appliedTreeHash: TREE,
    parentSha: sha('1'),
    sourceCommitSha: sha('2'),
    sourceTreeHash: SOURCE_TREE,
    options: { marker: 'W827_OPTIONS_SECRET' },
    checks: [{ name: 'merge-train:ci', passed: true }],
    gateCapturedAt: APPROVED,
    authorizationApprovedAt: APPROVED,
    authorizationExpiresAt: REVIEW_EXPIRES,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Envelope + happy governed view
// ---------------------------------------------------------------------------
test('W827 pure: envelope validation fails closed for missing/wrong schema and happy view renders read-only evidence', () => {
  const view = happyView();
  assert.equal(view.state, 'ready');
  for (const bad of [
    null, undefined, {}, { ok: true }, { ok: true, schema: MERGE_TRAIN_MISSION_VIEW_SCHEMA },
    { ok: true, schema: 'wrong', view },
    { ok: true, schema: MERGE_TRAIN_MISSION_VIEW_SCHEMA, view: { ...view, schema: 'wrong' } },
    { ok: false, schema: MERGE_TRAIN_MISSION_VIEW_SCHEMA, view },
    { ok: true, schema: MERGE_TRAIN_MISSION_VIEW_SCHEMA, view: 'not-a-record' },
  ]) assert.equal(PURE.v7MergeTrainEnvelopeView(bad), null, 'bad envelope is rejected');
  assert.equal(PURE.v7MergeTrainEnvelopeView({ ok: true, schema: MERGE_TRAIN_MISSION_VIEW_SCHEMA, view }), view);

  const html = render(view);
  for (const needle of [
    'data-v7mt-view="1"', 'data-v7mt-readonly="true"', 'Read-only', 'readOnly:true', 'actionsAvailable:false',
    'w781-governed-always', 'provider configured', 'governed',
    'data-v7mt-count="queued"', 'data-v7mt-count="integrated"', 'cand_a', 'data-v7mt-candidate-status="integrated"',
    'data-v7mt-review-state="valid"', 'data-v7mt-evidence-state="valid"',
    'Criterion mappings', 'Negative controls',
    'data-v7mt-last-run-status="completed"', 'data-v7mt-count-merged="1"',
    'data-v7mt-evidence-gate="available"', 'data-v7mt-verdict="pass"',
  ]) assert.ok(html.includes(needle), `happy view renders ${needle}`);
  assert.equal(html.includes('data-v7mt-compat-warning'), false, 'governed mode shows no compat warning');
  assert.equal(html.includes('data-v7mt-alert-code='), false, 'fixture has no alerts');
  assert.equal(html.includes('<button'), false, 'the pure view has no buttons');
  assert.equal(html.includes('<form'), false, 'the pure view has no forms');
  assert.equal(html.includes('onclick='), false, 'no inline handlers');
  assert.equal(html.includes('<a '), false, 'no links (routes are static text)');
});

test('W827 pure: compat mode + missing provider warn honestly and use governed-compat alert/blocker codes', () => {
  const raw = fixture();
  raw.configured = false;
  raw.missingProducers = ['admission', 'ciRunner'];
  raw.evidenceGatePolicy = 'compat';
  raw.deliveryEvidence.requiredForGovernedDelivery = false;
  raw.deliveryEvidence.latest = null;
  raw.composedReview.latest = null;
  raw.queues[0].candidates[0].status = 'queued';
  const view = buildMergeTrainMissionView(raw, { now: NOW });
  assert.equal(view.mode.lifecycleEvidencePolicy, 'compat');
  const html = render(view);
  for (const needle of [
    'data-v7mt-compat-warning="1"', 'compat mode', 'governed_compat_mode',
    'data-v7mt-provider-missing="1"', 'provider_missing', 'admission', 'ciRunner',
    'data-v7mt-provider="1"', 'provider not configured',
    'trusted_ci_config', 'data-v7mt-needed-routes="1"',
  ]) assert.ok(html.includes(needle), `compat/provider view renders ${needle}`);
  assert.ok(html.includes('data-v7mt-review-state="pending"'), 'missing composed review is pending with queued candidates');
  assert.ok(html.includes('governed claim'), 'compat warning says no governed claim');
});

test('W827 pure: hostile payload values are escaped and raw tokens/options/checks are never read', () => {
  const view = clone(happyView());
  const evil = '<img src=x onerror="globalThis.pwned=1">';
  view.mode.localCIGateMode = evil;
  view.queue.digest = `"><script>bad()</script>`;
  view.queue.candidates[0].candidateId = evil;
  view.queue.candidates[0].reason = evil;
  view.queue.targetBranch = evil;
  view.composedReview.latest.authorizationId = evil;
  view.deliveryEvidence.latest.reviewAuthorizationId = evil;
  view.lastRun.trainId = evil;
  view.alerts = [{ code: evil, severity: 'warning' }];
  view.blockers = [{ code: evil, severity: 'critical', needed: evil, routeId: 'merge_train_review' }];
  view.ownerRoutes = [{ id: 'merge_train_review', method: evil, path: evil, purpose: evil }];
  view.pendingSeals = {
    exposed: true, state: 'invalid', count: 1, validCount: 0, invalidCount: 1, returned: 1, truncated: false,
    validationScope: 'structural_only',
    seals: [{ pendingId: evil, validation: 'invalid', validationCodes: [evil], options: 'W827_OPTIONS_SECRET', checks: 'W827_CHECKS_SECRET' }],
  };
  view.lastRun.status = evil;
  view.lastRun.evidenceGate = { state: 'unavailable', verdicts: {}, total: 0, reasonCodes: [evil] };
  view.secret = 'W827_VIEW_SECRET';
  view.token = 'W827_TOKEN_SECRET';
  view.authorization = 'W827_AUTH_SECRET';
  const html = render(view);
  for (const secret of ['W827_OPTIONS_SECRET', 'W827_CHECKS_SECRET', 'W827_VIEW_SECRET', 'W827_TOKEN_SECRET', 'W827_AUTH_SECRET']) {
    assert.equal(html.includes(secret), false, `raw secret-like payload value ${secret} is not rendered`);
  }
  assert.equal(html.includes('<img'), false, 'hostile tag is escaped');
  assert.equal(html.includes('<script'), false, 'hostile script is escaped');
  assert.equal(html.includes('onerror="'), false, 'hostile attribute is escaped');
  assert.ok(html.includes('&lt;img src=x onerror=&quot;'), 'escaped marker is present');
  assert.ok(html.includes('&lt;script&gt;bad()&lt;/script&gt;'), 'escaped script text is present');
});

test('W827 pure: missing schema renders unavailable and missing/unknown fields are safe defaults', () => {
  const missing = render({});
  assert.ok(missing.includes('data-v7mt-view="unavailable"'));
  assert.ok(missing.includes('unavailable'));
  assert.equal(render(null).includes('data-v7mt-view="unavailable"'), true, 'null view is unavailable, not a throw');
  assert.equal(render({ schema: 'other' }).includes('data-v7mt-view="unavailable"'), true, 'wrong schema is unavailable');

  const minimal = render({ schema: MERGE_TRAIN_MISSION_VIEW_SCHEMA });
  for (const needle of [
    'not reported', 'No alerts reported.', 'No blockers reported.', 'No last run is recorded.',
    'Not exposed by this runtime', 'unknown, not zero',
  ]) assert.ok(minimal.includes(needle), `minimal view keeps ${needle}`);
  assert.equal(minimal.includes('undefined'), false, 'no undefined leaks into markup');
  assert.equal(minimal.includes('NaN'), false, 'no NaN leaks into markup');
  assert.equal(minimal.includes('data-v7mt-verdict="pass"'), false, 'absent evidence gate does not show fake zeros');

  const hostileShapes = render({
    schema: MERGE_TRAIN_MISSION_VIEW_SCHEMA,
    mode: 'oops', queue: [], composedReview: 4, deliveryEvidence: null, pendingSeals: 'nope',
    lastRun: { counts: [], evidenceGate: 'x' }, alerts: [null, 3, {}, 'x'], blockers: [null, 4],
    ownerRoutes: [null, 2, {}], diagnostics: [], state: 7,
  });
  assert.ok(hostileShapes.includes('data-v7mt-view="1"'), 'wrong-shaped fields still render a view without throwing');
  assert.ok(hostileShapes.includes('projection: unknown'), 'non-string state becomes unknown');
});

test('W827 pure: alerts/blockers keep severity and status as text, not colour-only, and routes are static text', () => {
  const view = clone(happyView());
  view.alerts = [
    { code: 'delivery_pending', severity: 'critical' },
    { code: 'queue_conflicts', severity: 'warning' },
    { code: 'deferred_candidates', severity: 'info' },
  ];
  view.blockers = [
    { code: 'delivery_pending', severity: 'critical', needed: 'server_delivery_reconciliation', routeId: null, reasonCodes: ['x'] },
    { code: 'owner_composed_review_required', severity: 'warning', needed: 'owner_explicit_composed_review', routeId: 'merge_train_review', reasonCodes: ['composed_review_missing'] },
  ];
  const html = render(view);
  assert.ok(html.includes('data-v7mt-alert-code="delivery_pending"') && html.includes('data-v7mt-severity="critical"'));
  assert.ok(html.includes('data-v7mt-blocker-code="owner_composed_review_required"'));
  assert.ok(html.includes('owner_explicit_composed_review'));
  assert.ok(html.includes('/api/v1/v7/local-ci/merge-train/review'), 'blocker route path resolves from the static catalogue');
  assert.ok(html.includes('no route mapped'), 'null routeId is shown as no mapped route');
  assert.ok(html.includes('data-v7mt-owner-routes="1"'), 'owner route catalogue is present as static details');
  assert.ok(html.includes('owner_explicit_composed_review'));

  const textOnly = html.replace(/\sclass="[^"]*"/g, '');
  for (const label of ['critical', 'warning', 'info']) {
    assert.ok(textOnly.includes(label), `severity text "${label}" survives removal of all class attributes`);
  }
  assert.ok(textOnly.includes('valid'), 'review/evidence state text survives class removal');
  assert.equal(html.includes('<a '), false, 'static route text is not a link');
  assert.equal(html.includes('<button'), false, 'no action button appears with blockers');
  assert.ok(html.includes('data-v7mt-needed-routes="1"'));
});

test('W827 pure: truncation is explicit and never presented as the whole queue', () => {
  const view = clone(happyView());
  view.queue.truncated = true;
  view.queue.totalCandidates = 60;
  view.queue.returnedCandidates = 50;
  view.queue.queuesTruncated = true;
  view.queue.totalQueues = 25;
  view.queue.returnedQueues = 20;
  const html = render(view);
  assert.ok(html.includes('data-v7mt-truncated="1"'));
  assert.ok(html.includes('Showing 50 of 60 candidates across 20 of 25 queues'));
  assert.ok(html.includes('not the whole queue'));

  const full = render(happyView());
  assert.equal(full.includes('data-v7mt-truncated="1"'), false, 'an untruncated view is not labelled truncated');
});

test('W827 pure: RTL/Arabic labels work and technical values are bidi-isolated LTR', () => {
  const ar = render(happyView(), { locale: 'ar' });
  assert.ok(ar.includes('lang="ar" dir="rtl"'), 'Arabic wrapper is marked RTL');
  for (const label of ['للقراءة فقط', 'الوضع', 'قائمة الانتظار', 'المراجعة المركّبة', 'أدلة التسليم', 'أختام التسليم المعلّقة', 'آخر تشغيل', 'التنبيهات', 'العوائق']) {
    assert.ok(ar.includes(label), `Arabic label ${label} rendered`);
  }
  assert.ok(ar.includes('<code dir="ltr">'), 'technical codes stay LTR under RTL');
  assert.ok(ar.includes('data-v7mt-readonly="true"'), 'structural data hooks do not depend on locale');
  const en = render(happyView());
  assert.ok(en.includes('Composed review') && en.includes('Queue') && en.includes('Last run'));
  assert.equal(en.includes('lang="ar"'), false);
});

test('W827 pure: pending seals are unavailable-not-zero when absent, and structural-only when supplied', () => {
  const absent = render(happyView());
  assert.ok(absent.includes('data-v7mt-seals-unavailable="1"'));
  assert.ok(absent.includes('unknown, not zero'));
  assert.equal(absent.includes('data-v7mt-seals-state='), false, 'no fabricated seal count/state');
  assert.ok(absent.includes('pending_seals_not_exposed'), 'the model reason code is shown next to the unavailable state');

  const raw = fixture();
  raw.queues[0].candidates[0].status = 'queued';
  raw.lastRun = null;
  raw.composedReview.latest.queueDigest = digest('a');
  const seal = pendingSeal();
  const view = buildMergeTrainMissionView(raw, { now: NOW, pendingSeals: [seal] });
  assert.equal(view.pendingSeals.exposed, true);
  const html = render(view);
  for (const needle of [
    'data-v7mt-seals-state="present"', 'data-v7mt-seal-validation="structurally_valid"',
    'mtpend_abc123', 'structural_only', 'Structural validation only',
    'not authorization to reconcile', 'count 1', 'valid 1', 'invalid 0',
  ]) assert.ok(html.includes(needle), `supplied seal view renders ${needle}`);
  assert.equal(html.includes('W827_OPTIONS_SECRET'), false, 'seal options content is not rendered');
  assert.equal(html.includes('checks'), false, 'seal checks content is not rendered');

  const bad = pendingSeal({ pendingId: '', appliedCommitSha: null });
  const badView = buildMergeTrainMissionView(raw, { now: NOW, pendingSeals: [bad] });
  const badHtml = render(badView);
  assert.ok(badHtml.includes('data-v7mt-seal-validation="invalid"'));
  assert.ok(badHtml.includes('pending_seal_missing_id') || badHtml.includes('pending_seal_missing_binding'));
  assert.ok(badHtml.includes('invalid 1'));
});

test('W827 pure: expired TTLs, unavailable evidence-gate verdicts and isolated/deferred/deliveryPending summaries render', () => {
  const expired = buildMergeTrainMissionView(fixture(), { now: '2026-12-26T05:31:00.000Z' });
  const expHtml = render(expired);
  assert.ok(expHtml.includes('data-v7mt-review-state="expired"'));
  assert.ok(expHtml.includes('data-v7mt-evidence-state="expired"'));
  assert.ok(expHtml.includes('0 ms'), 'zero TTL is shown from the model, not recomputed');
  assert.ok(expHtml.includes('composed_review_expired'));
  assert.ok(expHtml.includes('delivery_evidence_expired'));

  const noSummaries = buildMergeTrainMissionView(fixture(), { now: NOW });
  const noVerdict = render(noSummaries);
  assert.ok(noVerdict.includes('data-v7mt-evidence-gate="unavailable"'));
  assert.ok(noVerdict.includes('Evidence-gate verdicts unavailable'));
  assert.equal(noVerdict.includes('data-v7mt-verdict="pass"'), false, 'no fake zero verdicts when unavailable');

  const raw = fixture();
  raw.queues[0].candidates.push(
    { candidateId: 'cand_conflict', status: 'conflict', candidateSha: sha('4'), reason: 'base_moved' },
    { candidateId: 'cand_deferred', status: 'queued', candidateSha: sha('5') },
  );
  raw.lastRun.train.status = 'blocked';
  raw.lastRun.train.stopReason = 'delivery_pending';
  raw.lastRun.candidates = [
    ...raw.lastRun.candidates.map((item) => ({ ...item, disposition: 'merged' })),
    { candidateId: 'cand_conflict', disposition: 'isolated', isolationReason: 'ci_failed', stage: 'verify', findingCodes: ['tests_failed'], runId: 'lr_b' },
    { candidateId: 'cand_deferred', disposition: 'deferred', isolationReason: 'round_limit', stage: 'queue' },
  ];
  raw.lastRun.isolatedCandidates = ['cand_conflict'];
  raw.lastRun.deferredCandidates = ['cand_deferred'];
  raw.lastRun.deliveryPending = [{ runId: 'lr_d', candidateId: 'cand_a', reason: 'delivery_timeout' }];
  raw.lastRun.delivered = [];
  const mixed = buildMergeTrainMissionView(raw, { now: NOW, runSummaries: [{ evidenceGate: { verdict: 'fail' } }, { evidenceGate: { verdict: 'pass' } }] });
  const mixedHtml = render(mixed);
  for (const needle of [
    'data-v7mt-count-isolated="1"', 'data-v7mt-count-deferred="1"', 'data-v7mt-count-delivery-pending="1"',
    'ci_failed', 'delivery_timeout', 'data-v7mt-verdict="fail"', 'data-v7mt-verdict="pass"',
    'data-v7mt-last-run-status="blocked"', 'cand_conflict', 'cand_deferred',
  ]) assert.ok(mixedHtml.includes(needle), `mixed last-run view renders ${needle}`);
  assert.ok(mixedHtml.includes('data-v7mt-alerts="1"'), 'derived alerts are rendered');
  assert.ok(mixedHtml.includes('delivery_pending'));
});

// ---------------------------------------------------------------------------
// Static wiring: real owner gate, same-origin GET no-store, no mutation path
// ---------------------------------------------------------------------------
function lineCount(haystack, needle) { return haystack.split(needle).length - 1; }

test('W827 wiring: ownerSessionUiAllowed gate precedes the only same-origin no-store GET; no mutation endpoints', () => {
  const loaderStart = SOURCE.indexOf('async function loadSettingsV7MergeTrainMissionView(');
  const loaderEnd = SOURCE.indexOf('function refreshSettingsV7MergeTrainMissionView()', loaderStart);
  assert.ok(loaderStart > 0 && loaderEnd > loaderStart, 'merge-train loader found');
  const loader = SOURCE.slice(loaderStart, loaderEnd);
  const gateAt = loader.indexOf('if (!ownerSessionUiAllowed()) {');
  const apiAt = loader.indexOf('await api(V7_MERGE_TRAIN_MISSION_VIEW_PATH');
  assert.ok(gateAt >= 0, 'owner-session gate is present');
  assert.ok(gateAt < apiAt, 'owner-session gate precedes the fetch');
  assert.ok(loader.includes("cache: 'no-store'"), 'fetch uses no-store');
  assert.ok(loader.includes("credentials: 'same-origin'"), 'fetch is same-origin');
  assert.ok(loader.includes("method: 'GET'"), 'fetch is GET');
  assert.equal(/api\([^)]*\{\s*method:\s*'(POST|PUT|PATCH|DELETE)'/.test(loader), false, 'no mutation method in loader');
  assert.equal(lineCount(loader, 'await api('), 1, 'the loader has exactly one api() call');
  assert.equal(loader.includes('post(') || loader.includes('patch('), false, 'no mutation helpers');
  assert.equal(loader.includes('setInterval') || loader.includes('setTimeout'), false, 'no polling timer in loader');

  const sectionStart = SOURCE.indexOf('function v7MergeTrainMissionSectionHtml()');
  const sectionEnd = SOURCE.indexOf('async function loadSettingsV7MergeTrainMissionView(', sectionStart);
  const section = SOURCE.slice(sectionStart, sectionEnd);
  assert.equal(lineCount(section, '<button'), 1, 'the section adds exactly one button');
  assert.ok(section.includes('data-v7mt-refresh="1"'), 'the single button is the safe Refresh control');
  assert.ok(section.includes('<button type="button"'), 'Refresh is a type=button keyboard-accessible button');
  assert.equal(section.includes('data-v7m-night') || section.includes('data-v7m-approval'), false, 'no mutating mission controls in this section');
  assert.equal(section.includes('setInterval') || section.includes('setTimeout'), false, 'no polling timer in section');

  for (const forbidden of ['merge-train/run', 'merge-train/review', 'merge-train/delivery-evidence']) {
    assert.equal(PURE_BLOCK.includes(forbidden), false, `pure renderer does not hardcode mutation route ${forbidden}`);
    assert.equal(section.includes(forbidden), false, `section builder does not hardcode mutation route ${forbidden}`);
  }
  assert.ok(SOURCE.includes('refreshSettingsV7MergeTrainMissionView().catch(() => {}); return; }'), 'Refresh click handler is wired');
  assert.ok(SOURCE.includes('const mergeTrainLoad = loadSettingsV7MergeTrainMissionView('), 'panel load refreshes the read-only view');
  assert.ok(SOURCE.includes('const mergeTrain = v7MergeTrainMissionSectionHtml();'), 'new section is included in the Mission Control body');
  assert.ok(SOURCE.includes('${mission}${mergeTrain}${report}${runtime}${night}'), 'new section renders inside the existing card');
  assert.ok(SOURCE.includes("if (t.dataset && t.dataset.v7mRefresh !== undefined)"), 'existing Refresh remains wired');
  assert.ok(SOURCE.includes("V7_MISSION_LOAD_REQUESTS = Object.freeze(["), 'existing three-route mission load remains');
  assert.equal(SOURCE.slice(SOURCE.indexOf('const V7_MISSION_LOAD_REQUESTS'), SOURCE.indexOf('const V7_MISSION_STATES')).includes('mission-view'), false, 'the new view is not folded into the existing three-route array');
});

test('W827 static: CSS is logical-property/theme-token only and the renderer has no script-bearing HTML', () => {
  const cssStart = CSS.indexOf('/* W827 — read-only merge-train Mission view');
  assert.ok(cssStart >= 0, 'W827 CSS block exists');
  const cssBlock = CSS.slice(cssStart, CSS.indexOf('/* Schedules', cssStart));
  assert.ok(cssBlock.includes('.v7mt'));
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(cssBlock), false, 'no fixed hex colours');
  assert.equal(cssBlock.includes('url(') || cssBlock.includes('@import'), false, 'no external assets');
  assert.equal(/\b(margin|padding)-(left|right)\b/.test(cssBlock), false, 'no physical left/right spacing (RTL-safe)');
  assert.ok(cssBlock.includes('padding-inline-start'), 'uses logical inline properties');
  assert.ok(cssBlock.includes('@media (max-width: 620px)'), 'mobile breakpoint preserved');
  assert.equal(PURE_BLOCK.includes('innerHTML'), false, 'renderer returns escaped HTML strings only');
  assert.equal(PURE_BLOCK.includes('fetch(') || PURE_BLOCK.includes('api('), false, 'renderer is pure (no fetch)');
  assert.equal(PURE_BLOCK.includes('setTimeout') || PURE_BLOCK.includes('setInterval'), false, 'renderer has no timer');
  assert.equal(PURE_BLOCK.includes('post(') || PURE_BLOCK.includes('patch('), false, 'renderer has no mutation call');
});

test('W827 loader unit: owner-session gate sends no request unless positively allowed', async () => {
  const loaderStart = SOURCE.indexOf('async function loadSettingsV7MergeTrainMissionView(');
  const loaderEnd = SOURCE.indexOf('function refreshSettingsV7MergeTrainMissionView()', loaderStart);
  const loaderSource = SOURCE.slice(loaderStart, loaderEnd);
  let allowed = false;
  let calls = 0;
  const state = { loaded: false, loading: false, loadedAt: null, requestSeq: 0, blocked: false, blockedMessage: null, view: null, error: null };
  const view = { schema: MERGE_TRAIN_MISSION_VIEW_SCHEMA };
  const context = vm.createContext({
    settingsV7MergeTrainUi: state,
    V7_MERGE_TRAIN_MISSION_VIEW_PATH: '/api/v1/v7/local-ci/merge-train/mission-view',
    ownerSessionUiAllowed: () => allowed,
    ownerOnlyUiAllowed: () => true,
    paintSettingsV7MissionPanel: () => true,
    v7MissionUiError: (error, label) => ({ kind: 'unsupported', status: error?.status || 0, message: `${label}: ${error?.message}` }),
    v7MergeTrainEnvelopeView: (raw) => (raw && raw.ok === true && raw.view && raw.view.schema === MERGE_TRAIN_MISSION_VIEW_SCHEMA ? raw.view : null),
    api: async () => {
      calls += 1;
      return { ok: true, schema: MERGE_TRAIN_MISSION_VIEW_SCHEMA, view };
    },
    Date,
  });
  vm.runInContext(loaderSource, context);
  assert.equal(await context.loadSettingsV7MergeTrainMissionView(), false);
  assert.equal(calls, 0, 'blocked session sends no request');
  assert.equal(state.blocked, true);
  assert.ok(context.loadSettingsV7MergeTrainMissionView.toString().includes('ownerSessionUiAllowed'));

  allowed = true;
  assert.equal(await context.loadSettingsV7MergeTrainMissionView(), true);
  assert.equal(calls, 1, 'allowed session sends one GET');
  assert.equal(state.blocked, false);
  assert.equal(state.view, view);
  assert.equal(state.loading, false);
  assert.ok(state.loadedAt > 0);
});
