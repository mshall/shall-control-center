// SW-468 / P0-10 — W454-F1 fix: Release Provenance UI refuses a forged nested
// evaluator report even when the authoritative top-level verdict is unchanged.
//
// Runs the REAL v3-client.js source in a Node VM with a mocked fetch boundary
// (same technique as the w439 UI test). The fixtures mirror the real route:
// GET /api/v1/v7/release/provenance for a source checkout is Unknown/false with
// 8 checks where only `database` is Verified, and a packaged payload may be
// Verified only when both the top-level and report verdicts agree.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const T_CAPTURED = '2026-12-23T09:00:00.000Z';
const T_EVALUATED = '2026-12-23T09:00:00.120Z';

function clone(value) { return JSON.parse(JSON.stringify(value)); }

function createReleaseHarness() {
  const noop = () => {};
  const documentStub = {
    getElementById() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener: noop,
    removeEventListener: noop,
    createElement() {
      return {
        style: {}, dataset: {},
        classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
        setAttribute: noop, addEventListener: noop,
      };
    },
    body: {},
    documentElement: {
      style: { setProperty: noop, getPropertyValue: () => '' },
      dataset: {}, setAttribute: noop, getAttribute: () => null,
    },
  };
  let response = { status: 200, payload: null };
  const fetchCalls = [];
  async function fetchMock(path, opts = {}) {
    fetchCalls.push({
      path: String(path),
      method: String((opts && opts.method) || 'GET').toUpperCase(),
      body: opts && opts.body !== undefined ? opts.body : null,
    });
    const text = JSON.stringify(response.payload);
    return { ok: response.status >= 200 && response.status < 300, status: response.status, async text() { return text; } };
  }
  const context = vm.createContext({
    console, URL, URLSearchParams, document: documentStub,
    window: { addEventListener: noop, removeEventListener: noop, innerWidth: 1200, innerHeight: 800 },
    navigator: { serviceWorker: { register: async () => ({}) }, languages: [] },
    localStorage: { getItem() { return null; }, setItem: noop, removeItem: noop },
    location: { pathname: '/v3', search: '', hash: '', href: 'http://127.0.0.1:3995/v3', origin: 'http://127.0.0.1:3995' },
    history: { pushState: noop, replaceState: noop },
    fetch: fetchMock, setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: () => 0,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    alert: noop, confirm: () => true,
  });
  const start = SOURCE.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = SOURCE.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const script = `${SOURCE.slice(start, stop)}
;globalThis.__release = { V7_RELEASE_STATUSES, V7_RELEASE_RUNTIME_KINDS, v7CheckedReleasePayload, v7ReleaseViewHtml,
  v7ReleaseSectionHtml, v7ReleaseClearState, v7ReleaseWorstStatus, loadSettingsV7Release, settingsV7Ui, state };`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__release;
  api.state.auth.blocked = false;
  api.state.auth.locked = false;
  return {
    api, fetchCalls,
    setResponse(payload, status = 200) { response = { status, payload }; },
  };
}

const SOURCE_CHECKS = [
  ['observations', 'Unknown'], ['identity', 'Unknown'], ['testReceipt', 'Unknown'],
  ['channelIsolation', 'Unknown'], ['database', 'Verified'], ['source', 'Unknown'],
  ['signing', 'Unknown'], ['update', 'Unknown'],
];

function makeCheck(id, status) {
  const verified = status === 'Verified';
  return {
    id,
    label: `${id} check label`,
    status,
    ok: verified,
    reasonCode: verified ? null : `${id}_missing`,
    reason: verified ? `${id} is consistent.` : `${id} evidence is missing.`,
    remedy: verified ? null : { code: `${id}_missing`, message: `Supply ${id} evidence.` },
    findings: verified ? [] : [{ code: `${id}_missing`, status, message: `${id} evidence is missing.` }],
  };
}

function sourceCheckoutPayload() {
  const checks = SOURCE_CHECKS.map(([id, status]) => makeCheck(id, status));
  return {
    schema: 'shall.releaseProvenanceRoute.v1',
    version: 1,
    readOnly: true,
    runtimeKind: 'source-checkout',
    capturedAt: T_CAPTURED,
    evaluatedAt: T_EVALUATED,
    status: 'Unknown',
    verified: false,
    contradictions: [],
    missing: {
      records: ['installed', 'available', 'tested', 'testReceipt'],
      fields: { running: ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256', 'effectiveFlags', 'signing'] },
    },
    report: {
      schema: 'shall.releaseProvenance.report.v1',
      version: 1,
      evaluatedAt: T_EVALUATED,
      status: 'Unknown',
      verified: false,
      exactCandidateMatch: false,
      testReceiptVerified: false,
      checks,
      remedies: checks.filter((check) => check.status !== 'Verified').map((check) => ({
        checkId: check.id, code: check.remedy.code, message: check.remedy.message,
      })),
    },
    limitations: ['A source checkout can never be Verified.'],
  };
}

function packagedVerifiedPayload() {
  const payload = clone(sourceCheckoutPayload());
  payload.runtimeKind = 'packaged';
  payload.status = 'Verified';
  payload.verified = true;
  payload.missing = { records: [], fields: {} };
  payload.report.status = 'Verified';
  payload.report.verified = true;
  payload.report.exactCandidateMatch = true;
  payload.report.testReceiptVerified = true;
  payload.report.remedies = [];
  payload.report.checks = payload.report.checks.map((check) => ({
    ...check, status: 'Verified', ok: true, reasonCode: null, reason: `${check.id} passed.`, remedy: null, findings: [],
  }));
  return payload;
}

function blockedPackagedPayload() {
  const payload = clone(sourceCheckoutPayload());
  payload.runtimeKind = 'packaged';
  payload.status = 'Blocked';
  payload.verified = false;
  payload.missing = { records: [], fields: {} };
  payload.report.status = 'Blocked';
  payload.report.verified = false;
  payload.report.checks = payload.report.checks.map((check) => ({
    ...check, status: 'Blocked', ok: false, reasonCode: `${check.id}_blocked`,
    reason: `${check.id} is blocked.`, remedy: { code: `${check.id}_blocked`, message: `Fix ${check.id}.` }, findings: [],
  }));
  payload.report.remedies = payload.report.checks.map((check) => ({
    checkId: check.id, code: check.remedy.code, message: check.remedy.message,
  }));
  return payload;
}

function nestedReportForgery() {
  const payload = clone(sourceCheckoutPayload());
  payload.missing = { records: [], fields: {} };
  payload.report.status = 'Verified';
  payload.report.verified = true;
  payload.report.exactCandidateMatch = true;
  payload.report.testReceiptVerified = true;
  payload.report.remedies = [];
  payload.report.checks = payload.report.checks.map((check) => ({
    ...check, status: 'Verified', ok: true, reasonCode: null, reason: null, remedy: null, findings: [],
  }));
  return payload;
}

test('W454-F1 regression: a nested-report-only forgery over a source checkout is refused, paints no view or badges, shows an invalid alert, and clears the previous live view', async () => {
  const h = createReleaseHarness();
  h.setResponse(sourceCheckoutPayload());
  assert.equal(await h.api.loadSettingsV7Release(), true, 'the valid source-checkout payload loads first');
  const before = h.api.v7ReleaseSectionHtml();
  assert.ok(before.includes('data-v7release-view="1"'), 'a valid view is painted before the forgery');
  assert.ok(before.includes('data-v7release-check="database" data-v7release-check-status="Verified" data-v7release-check-ok="true"'));
  assert.ok(before.includes('signing_missing'), 'a real non-Verified check is on screen before the forgery');

  const forged = nestedReportForgery();
  assert.equal(h.api.v7CheckedReleasePayload(forged).error.kind, 'invalid', 'the validator rejects the forged nested report');
  assert.ok(h.api.v7CheckedReleasePayload(forged).error, 'validator error is present');

  h.setResponse(forged);
  const callsBefore = h.fetchCalls.length;
  assert.equal(await h.api.loadSettingsV7Release(), false, 'the forged payload is not loaded');
  assert.equal(h.fetchCalls.length, callsBefore + 1, 'one on-demand GET is made');
  assert.equal(h.fetchCalls.at(-1).path, '/api/v1/v7/release/provenance');
  assert.equal(h.fetchCalls.at(-1).method, 'GET');
  assert.equal(h.fetchCalls.at(-1).body, null);

  const ui = h.api.settingsV7Ui;
  assert.equal(ui.release, null, 'no view model is kept');
  assert.equal(ui.releaseLoadedAt, null, 'no loaded-at timestamp is kept');
  assert.equal(ui.releaseLoading, false);
  assert.equal(ui.releaseError.kind, 'invalid', 'forgery is an unexpected response');
  assert.equal(ui.releaseError.code, 'ui/unexpected-shape');

  const html = h.api.v7ReleaseSectionHtml();
  assert.ok(html.includes('data-v7release-error="1"'), 'an alert wrapper is rendered');
  assert.ok(html.includes('role="alert"'));
  assert.ok(html.includes('data-v7-error-kind="invalid"'));
  assert.match(html, /Unexpected runtime response/);
  assert.ok(html.includes('Check release provenance'), 'the control returns to its initial label');
  assert.equal(html.includes('data-v7release-view="1"'), false, 'no verdict view is rendered');
  assert.equal(html.includes('data-v7release-status-badge'), false, 'no status badge is painted');
  assert.equal(html.includes('data-v7release-check='), false, 'no check row is painted');
  assert.equal(html.includes('Checks Verified'), false, 'no checks KPI is painted');
  assert.equal(html.includes('Evaluator report status'), false, 'no report KPI is painted');
  assert.equal(html.includes('Verified by server'), false, 'no qualification claim is painted');
  assert.equal(html.includes('signing_missing'), false, 'the previous real check text is cleared');
  assert.equal(html.includes('Captured at'), false, 'the previous view is fully cleared');
  assert.equal(html.includes('data-v7release-status-badge="Verified"'), false, 'no nested Verified badge survives');

  // A later real payload recovers exactly as before.
  h.setResponse(sourceCheckoutPayload());
  assert.equal(await h.api.loadSettingsV7Release(), true);
  const recovered = h.api.v7ReleaseSectionHtml();
  assert.ok(recovered.includes('data-v7release-view="1"'));
  assert.ok(recovered.includes('data-v7release-status="Unknown" data-v7release-verified="false" data-v7release-runtime-kind="source-checkout"'));
  assert.equal(recovered.includes('Unexpected runtime response'), false);
});

test('the real source-checkout Unknown/false payload is preserved: 8 checks, only database Verified, 7 remedies, no Release qualification', () => {
  const h = createReleaseHarness();
  const payload = sourceCheckoutPayload();
  const checked = h.api.v7CheckedReleasePayload(payload);
  assert.equal(checked.error, undefined, 'the honest source-checkout payload is accepted');
  assert.deepEqual(checked.value, payload);

  const html = h.api.v7ReleaseViewHtml(payload);
  assert.ok(html.includes('data-v7release-status="Unknown"'));
  assert.ok(html.includes('data-v7release-verified="false"'));
  assert.ok(html.includes('data-v7release-runtime-kind="source-checkout"'));
  assert.ok(html.includes('Checks Verified</span><strong>1 of 8</strong>'));
  assert.equal((html.match(/data-v7release-check="/g) || []).length, 8, 'all 8 checks render');
  assert.ok(html.includes('data-v7release-check="database" data-v7release-check-status="Verified" data-v7release-check-ok="true"'));
  for (const [id, status] of SOURCE_CHECKS) {
    if (id === 'database') continue;
    assert.ok(html.includes(`data-v7release-check="${id}" data-v7release-check-status="${status}" data-v7release-check-ok="false"`), `${id} stays ${status}/ok:false`);
  }
  assert.equal((html.match(/data-v7release-status-badge="Verified"/g) || []).length, 1, 'only the database check badge is Verified');
  assert.ok(html.includes('<strong>Not verified</strong>'), 'release qualification stays Not verified');
  assert.ok(html.includes('data-v7release-remedy='), 'remedies render');
  assert.equal(html.includes('Verified by server'), false);
});

test('the top-level verdict must agree with the nested report for any runtime kind; contradictions may only cap it downward', () => {
  const h = createReleaseHarness();
  const accepts = (label, payload) => assert.equal(h.api.v7CheckedReleasePayload(payload).error, undefined, label);
  const refuses = (label, payload) => assert.ok(h.api.v7CheckedReleasePayload(payload).error, label);

  accepts('honest source checkout', sourceCheckoutPayload());
  accepts('honest packaged Verified', packagedVerifiedPayload());
  accepts('honest packaged Blocked/false', blockedPackagedPayload());

  const packaged = packagedVerifiedPayload();
  const topUnknown = { ...clone(packaged), status: 'Unknown', verified: false };
  refuses('packaged top-level Unknown/false with report Verified/true', topUnknown);
  const topVerifiedFalse = { ...clone(packaged), verified: false };
  refuses('status Verified with top-level verified:false', topVerifiedFalse);
  const topVerifiedForUnknownReport = (() => {
    const payload = clone(packaged);
    payload.report.status = 'Unknown';
    payload.report.verified = false;
    payload.report.exactCandidateMatch = false;
    payload.report.testReceiptVerified = false;
    payload.report.checks = payload.report.checks.map((check) => ({
      ...check, status: 'Unknown', ok: false, reasonCode: `${check.id}_missing`,
      reason: 'missing', remedy: { code: `${check.id}_missing`, message: 'missing' }, findings: [],
    }));
    payload.report.remedies = payload.report.checks.map((check) => ({
      checkId: check.id, code: check.remedy.code, message: check.remedy.message,
    }));
    return payload; // top-level remains Verified/true
  })();
  refuses('top-level Verified/true over an Unknown/false report cannot upgrade it', topVerifiedForUnknownReport);

  const capped = clone(packaged);
  capped.contradictions = [{ code: 'signing_claim_conflict' }];
  capped.status = 'Mismatched';
  capped.verified = false;
  accepts('contradictions cap a Verified report at Mismatched/false', capped);
  refuses('capped report must not stay top-level Verified/true', { ...clone(capped), status: 'Verified', verified: true });
  refuses('capped report must not stay top-level Verified/false', { ...clone(capped), status: 'Verified', verified: false });
  refuses('capped report must not be top-level Mismatched/true', { ...clone(capped), verified: true });

  const cappedSource = clone(sourceCheckoutPayload());
  cappedSource.contradictions = [{ code: 'source_conflict' }];
  cappedSource.status = 'Mismatched';
  cappedSource.verified = false;
  refuses('a source checkout stays Unknown/false even when contradictions would cap it', cappedSource);

  const mismatchedTop = clone(sourceCheckoutPayload());
  mismatchedTop.status = 'Limited';
  mismatchedTop.verified = false;
  refuses('top-level status may not disagree with the report status', mismatchedTop);

  const claimedVerified = clone(sourceCheckoutPayload());
  claimedVerified.status = 'Verified';
  claimedVerified.verified = true;
  refuses('a source checkout can never be Verified', claimedVerified);
});

test('each check ok must equal status===Verified; report status must be the worst check status; report.verified needs internal agreement', () => {
  const h = createReleaseHarness();
  const refuses = (label, payload) => assert.ok(h.api.v7CheckedReleasePayload(payload).error, label);
  const accepts = (label, payload) => assert.equal(h.api.v7CheckedReleasePayload(payload).error, undefined, label);

  const okTrueOnUnknown = clone(sourceCheckoutPayload());
  okTrueOnUnknown.report.checks[0].ok = true;
  refuses('Unknown check with ok:true', okTrueOnUnknown);

  const okFalseOnVerified = clone(sourceCheckoutPayload());
  okFalseOnVerified.report.checks[4].ok = false;
  refuses('Verified check with ok:false', okFalseOnVerified);

  const limitedCheckOkTrue = clone(sourceCheckoutPayload());
  limitedCheckOkTrue.report.checks[0].status = 'Limited';
  limitedCheckOkTrue.report.checks[0].ok = true;
  refuses('Limited check with ok:true', limitedCheckOkTrue);

  const reportVerifiedWithUnknownCheck = clone(packagedVerifiedPayload());
  reportVerifiedWithUnknownCheck.report.checks[0] = {
    ...reportVerifiedWithUnknownCheck.report.checks[0], status: 'Unknown', ok: false,
  };
  refuses('report.status Verified with a non-Verified check', reportVerifiedWithUnknownCheck);

  const reportUnknownWithVerifiedChecks = clone(packagedVerifiedPayload());
  reportUnknownWithVerifiedChecks.report.status = 'Unknown';
  reportUnknownWithVerifiedChecks.report.verified = false;
  reportUnknownWithVerifiedChecks.status = 'Unknown';
  reportUnknownWithVerifiedChecks.verified = false;
  refuses('report.status Unknown while every check is Verified', reportUnknownWithVerifiedChecks);

  const reportVerifiedFalseTop = clone(packagedVerifiedPayload());
  reportVerifiedFalseTop.report.verified = false;
  reportVerifiedFalseTop.status = 'Verified';
  reportVerifiedFalseTop.verified = false;
  refuses('report.status Verified with report.verified:false', reportVerifiedFalseTop);

  const reportVerifiedNoExactMatch = clone(packagedVerifiedPayload());
  reportVerifiedNoExactMatch.report.exactCandidateMatch = false;
  refuses('report.verified true without an exact candidate match', reportVerifiedNoExactMatch);

  const reportVerifiedNoReceipt = clone(packagedVerifiedPayload());
  reportVerifiedNoReceipt.report.testReceiptVerified = false;
  refuses('report.verified true without a verified test receipt', reportVerifiedNoReceipt);

  const reportUnknownVerifiedTrue = clone(sourceCheckoutPayload());
  reportUnknownVerifiedTrue.report.verified = true;
  refuses('report.verified:true with report.status Unknown', reportUnknownVerifiedTrue);

  // Sanity: a consistent non-Verified aggregate is still accepted.
  accepts('packaged Blocked/false with all checks Blocked/ok:false', blockedPackagedPayload());
});
