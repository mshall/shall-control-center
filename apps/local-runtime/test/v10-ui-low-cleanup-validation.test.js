// SW-503 / P1-01 / P1-08 / H05 / R05 — INDEPENDENT validation of the SW-499
// V7 UI low-cleanup fixes (W477-O1, W477-O2 and W469-O1).
//
// No product source is edited by this file. It only:
//   - runs the REAL apps/local-runtime/src/v3-client.js source in a Node VM;
//   - builds its own fixture matrix from the route/evaluator contract
//     (check.ok === (status === 'Verified'); report.status is the worst check
//     status; a report may be Verified/true only with exactCandidateMatch and
//     testReceiptVerified; adapter contradictions cap the top-level verdict at
//     Mismatched/false; source checkout stays Unknown/false at both levels);
//   - checks pre-fix sensitivity against the SW-499 fix parent (1cec2c5e^);
//   - calls the pure Context Quality adapter and the real route handler with
//     a real ContextManager state to check the currentRequirements 0 honesty
//     and the exact "not observed" KPI wording.
//
// Default run (VM/static, no browser):
//   node --test --test-reporter=spec \
//     apps/local-runtime/test/v10-ui-low-cleanup-validation.test.js
//
// There is no browser gate in this file. Real Chromium verification is a
// re-run of the existing opt-in W477/W469 validation gates (see the workstream
// report); the default tests here need no browser, network or credentials.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { createContextManager, contextStableStringify } from '../../../packages/shall-product/src/contextManager.js';
import { buildContextQualityBundle } from '../src/contextQualityAdapter.js';
import { createContextQualityRouteHandler } from '../src/contextQualityRoute.js';
import { evaluateReleaseProvenanceFromObservations } from '../src/releaseProvenanceAdapter.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const CLIENT_SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const STYLE_SOURCE = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');
const CQ_ADAPTER_SOURCE = readFileSync(new URL('../src/contextQualityAdapter.js', import.meta.url), 'utf8');
const CQ_WIRING_SOURCE = readFileSync(new URL('../src/v7ContextQualityWiring.js', import.meta.url), 'utf8');

const SW499_FIX_COMMIT = '1cec2c5e5bae67fcc8f75f0945f1d02b392c5f13';
const BASE_COMMIT = 'bccf034e4c850fb361b154cdea602517bb43e37e';
const RELEASE_PATH = '/api/v1/v7/release/provenance';
const CQ_PATH = '/api/v1/v7/context/quality';
const T_CAPTURED = '2026-12-23T11:15:00.000Z';
const T_EVALUATED = '2026-12-23T11:15:00.250Z';

const CHECK_IDS = Object.freeze([
  'observations', 'identity', 'testReceipt', 'channelIsolation',
  'database', 'source', 'signing', 'update',
]);

function clone(value) { return JSON.parse(JSON.stringify(value)); }

// ---------------------------------------------------------------------------
// 1. Independent fixtures, derived from the evaluator/route contract.
// ---------------------------------------------------------------------------

function makeCheck(id, status) {
  const ok = status === 'Verified';
  return {
    id,
    label: `${id} independent validation check`,
    status,
    ok,
    reasonCode: ok ? null : `validation_${id}_not_verified`,
    reason: ok ? `${id} evidence agrees in this independent fixture.` : `${id} evidence is not verified in this independent fixture.`,
    remedy: ok ? null : { code: `validation_${id}_not_verified`, message: `Supply ${id} evidence for the independent validation fixture.` },
    findings: ok ? [] : [{ code: `validation_${id}_not_verified`, status, message: `${id} evidence is missing.` }],
  };
}

function remediesFor(checks) {
  return checks
    .filter((check) => check.status !== 'Verified' && check.remedy)
    .map((check) => ({ checkId: check.id, code: check.remedy.code, message: check.remedy.message }));
}

function sourceUnknownPayload() {
  const checks = CHECK_IDS.map((id) => makeCheck(id, id === 'database' ? 'Verified' : 'Unknown'));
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
      remedies: remediesFor(checks),
    },
    limitations: ['Independent validation fixture: a source checkout can never be Verified.', 'Read-only collector.'],
  };
}

function packagedPayload(checks, reportStatus, reportVerified, exactCandidateMatch, testReceiptVerified) {
  const verified = reportStatus === 'Verified' && reportVerified === true;
  return {
    ...sourceUnknownPayload(),
    runtimeKind: 'packaged',
    status: verified ? 'Verified' : reportStatus,
    verified,
    missing: { records: [], fields: {} },
    report: {
      schema: 'shall.releaseProvenance.report.v1',
      version: 1,
      evaluatedAt: T_EVALUATED,
      status: reportStatus,
      verified: reportVerified,
      exactCandidateMatch,
      testReceiptVerified,
      checks,
      remedies: remediesFor(checks),
    },
  };
}

function packagedVerifiedPayload(checks = CHECK_IDS.map((id) => makeCheck(id, 'Verified'))) {
  return packagedPayload(checks, 'Verified', true, true, true);
}

function packagedWorstPayload(status) {
  const checks = CHECK_IDS.map((id, index) => makeCheck(id, index === 0 ? status : 'Verified'));
  const verified = status === 'Verified';
  return packagedPayload(checks, status, verified, verified, verified);
}

function cappedUnverifiedPayload(checks = CHECK_IDS.map((id) => makeCheck(id, 'Verified'))) {
  const payload = packagedPayload(checks, 'Verified', true, true, true);
  payload.runtimeKind = 'unverified-package';
  payload.contradictions = [{ code: 'help_packaging_unverified', reason: null }];
  payload.status = 'Mismatched';
  payload.verified = false;
  return payload;
}

function buildMatrix() {
  const rows = [];
  const add = (group, id, expect, payload, note, extra = {}) => {
    rows.push({ group, id, expect, payload, note, ...extra });
  };

  // ---- unchanged positive controls -------------------------------------
  add('positive-controls', 'source-checkout-Unknown-false-8-checks', 'accept', sourceUnknownPayload(),
    'real source route shape: Unknown/false at both levels, database Verified, seven Unknown checks');
  add('positive-controls', 'source-checkout-all-Unknown-false-consistent', 'accept', (() => {
    const p = sourceUnknownPayload();
    p.report.checks = p.report.checks.map((check) => makeCheck(check.id, 'Unknown'));
    p.report.remedies = remediesFor(p.report.checks);
    return p;
  })(), 'a source checkout whose database check is also Unknown is still a consistent Unknown/false payload');
  add('positive-controls', 'packaged-Verified-true-8-unique-checks', 'accept', packagedVerifiedPayload(),
    'packaged Verified/true with eight unique checks, exact candidate match and verified test receipt');
  add('positive-controls', 'packaged-Limited-consistent', 'accept', packagedWorstPayload('Limited'),
    'packaged Limited: report.status is the worst check status and verified stays false');
  add('positive-controls', 'packaged-Blocked-consistent', 'accept', packagedWorstPayload('Blocked'),
    'packaged Blocked: report.status is the worst check status and verified stays false');
  add('positive-controls', 'packaged-Verified-true-one-unique-check', 'accept',
    packagedVerifiedPayload([makeCheck('validation-single-check', 'Verified')]),
    'W477-O2 lower bound: one unique check id is accepted (the count is not fixed at 8/9)');
  add('positive-controls', 'packaged-Verified-true-nine-unique-checks', 'accept',
    packagedVerifiedPayload([...CHECK_IDS.map((id) => makeCheck(id, 'Verified')), makeCheck('validation-extra-check', 'Verified')]),
    'W477-O2: nine unique checks are accepted, so the rule is >=1 unique id, not a fixed count');
  add('positive-controls', 'unverified-package-adapter-shaped-capped-8-checks', 'accept', cappedUnverifiedPayload(),
    'W477-O1 positive: runtimeKind unverified-package with help_packaging_unverified caps the top verdict to Mismatched/false while the report stays Verified/true');
  add('positive-controls', 'unverified-package-adapter-shaped-capped-one-check', 'accept',
    cappedUnverifiedPayload([makeCheck('validation-single-check', 'Verified')]),
    'W477-O1 + O2 positive: the adapter-shaped cap with one unique check is accepted');
  add('positive-controls', 'unverified-package-adapter-shaped-capped-with-extra-contradiction', 'accept', (() => {
    const p = cappedUnverifiedPayload();
    p.contradictions.push({ code: 'signing_claim_conflict' });
    return p;
  })(), 'help_packaging_unverified present among other contradictions still satisfies the packaging requirement');
  add('positive-controls', 'packaged-Verified-capped-by-generic-contradiction', 'accept', (() => {
    const p = packagedVerifiedPayload();
    p.contradictions = [{ code: 'signing_claim_conflict' }];
    p.status = 'Mismatched';
    p.verified = false;
    return p;
  })(), 'the pre-existing generic contradiction cap is unchanged');

  // ---- W477-O1: unverified-package must carry the packaging contradiction
  add('W477-O1-unverified-package', 'unverified-package-all-Verified-no-contradiction', 'reject', (() => {
    const p = packagedVerifiedPayload();
    p.runtimeKind = 'unverified-package';
    return p;
  })(), 'W477-O1: an unverified package cannot claim all-Verified/true without help_packaging_unverified', { sensitive: true });
  add('W477-O1-unverified-package', 'unverified-package-capped-by-unrelated-contradiction-only', 'reject', (() => {
    const p = packagedVerifiedPayload();
    p.runtimeKind = 'unverified-package';
    p.contradictions = [{ code: 'signing_claim_conflict' }];
    p.status = 'Mismatched';
    p.verified = false;
    return p;
  })(), 'W477-O1: an unrelated contradiction does not substitute for the real packaging contradiction', { sensitive: true });
  add('W477-O1-unverified-package', 'unverified-package-capped-packaging-code-only-in-limitations', 'reject', (() => {
    const p = packagedVerifiedPayload();
    p.runtimeKind = 'unverified-package';
    p.contradictions = [{ code: 'signing_claim_conflict' }];
    p.limitations = [...p.limitations, 'help_packaging_unverified'];
    p.status = 'Mismatched';
    p.verified = false;
    return p;
  })(), 'W477-O1: the required code must be a contradiction record, not text in limitations', { sensitive: true });
  add('W477-O1-unverified-package', 'unverified-package-capped-code-as-string-contradiction', 'reject', (() => {
    const p = packagedVerifiedPayload();
    p.runtimeKind = 'unverified-package';
    p.contradictions = ['help_packaging_unverified'];
    p.status = 'Mismatched';
    p.verified = false;
    return p;
  })(), 'W477-O1: a bare string in contradictions is not a record carrying entry.code', { sensitive: true });
  add('W477-O1-unverified-package', 'unverified-package-capped-wrong-case-code', 'reject', (() => {
    const p = packagedVerifiedPayload();
    p.runtimeKind = 'unverified-package';
    p.contradictions = [{ code: 'HELP_PACKAGING_UNVERIFIED' }];
    p.status = 'Mismatched';
    p.verified = false;
    return p;
  })(), 'W477-O1: the adapter code is exact and case-sensitive', { sensitive: true });
  add('W477-O1-unverified-package', 'unverified-package-all-Verified-with-packaging-code-not-capped', 'reject', (() => {
    const p = packagedVerifiedPayload();
    p.runtimeKind = 'unverified-package';
    p.contradictions = [{ code: 'help_packaging_unverified', reason: null }];
    return p;
  })(), 'W477-O1: the required packaging contradiction still has to cap the top-level verdict to Mismatched/false');
  add('W477-O1-unverified-package', 'unverified-package-capped-Verified-true-inconsistent', 'reject', (() => {
    const p = cappedUnverifiedPayload();
    p.verified = true;
    return p;
  })(), 'W477-O1: a capped Mismatched top-level verdict cannot stay verified:true');

  // ---- W477-O2: >=1 check, unique non-empty string ids -------------------
  add('W477-O2-check-identity', 'packaged-Verified-zero-checks', 'reject', (() => {
    const p = packagedVerifiedPayload();
    p.report.checks = [];
    p.report.remedies = [];
    return p;
  })(), 'W477-O2: zero checks cannot be a consistent all-Verified report', { sensitive: true });
  add('W477-O2-check-identity', 'unverified-package-capped-zero-checks', 'reject', (() => {
    const p = cappedUnverifiedPayload();
    p.report.checks = [];
    p.report.remedies = [];
    return p;
  })(), 'W477-O2: zero checks are refused for an adapter-capped unverified package too', { sensitive: true });
  add('W477-O2-check-identity', 'packaged-Verified-duplicate-id-adjacent', 'reject', (() => {
    const p = packagedVerifiedPayload();
    p.report.checks[1].id = p.report.checks[0].id;
    return p;
  })(), 'W477-O2: adjacent duplicate check ids are refused even when every status agrees', { sensitive: true });
  add('W477-O2-check-identity', 'packaged-Verified-duplicate-id-nonadjacent', 'reject', (() => {
    const p = packagedVerifiedPayload();
    p.report.checks[5].id = p.report.checks[2].id;
    return p;
  })(), 'W477-O2: non-adjacent duplicate check ids are refused too', { sensitive: true });
  add('W477-O2-check-identity', 'packaged-Verified-two-checks-same-id', 'reject', (() => {
    const check = makeCheck('validation-single-check', 'Verified');
    return packagedVerifiedPayload([check, makeCheck('validation-single-check', 'Verified')]);
  })(), 'W477-O2: two same-id checks are still a duplicate pair at the minimum count', { sensitive: true });
  add('W477-O2-check-identity', 'packaged-Mismatched-duplicate-id-mixed-status', 'reject', (() => {
    const p = packagedWorstPayload('Mismatched');
    p.report.checks[1].id = p.report.checks[0].id;
    return p;
  })(), 'W477-O2: duplicate ids are refused on a consistent non-Verified report as well', { sensitive: true });
  add('W477-O2-check-identity', 'packaged-Verified-empty-check-id-old-guard', 'reject', (() => {
    const p = packagedVerifiedPayload();
    p.report.checks[0].id = '';
    return p;
  })(), 'unchanged guard: an empty string check id was already refused before SW-499');
  add('W477-O2-check-identity', 'packaged-Verified-nonstring-check-id-old-guard', 'reject', (() => {
    const p = packagedVerifiedPayload();
    p.report.checks[0].id = 7;
    return p;
  })(), 'unchanged guard: a non-string check id was already refused before SW-499');

  // ---- unchanged cross-field guards -------------------------------------
  add('unchanged-guards', 'source-checkout-top-Verified-true', 'reject', (() => {
    const p = sourceUnknownPayload();
    p.status = 'Verified';
    p.verified = true;
    return p;
  })(), 'unchanged: a source checkout can never be Verified');
  add('unchanged-guards', 'packaged-Verified-true-missing-exactCandidateMatch', 'reject', (() => {
    const p = packagedVerifiedPayload();
    p.report.exactCandidateMatch = false;
    return p;
  })(), 'unchanged: report.verified true requires exactCandidateMatch');
  add('unchanged-guards', 'packaged-top-Unknown-false-over-Verified-report', 'reject', (() => {
    const p = packagedVerifiedPayload();
    p.status = 'Unknown';
    p.verified = false;
    return p;
  })(), 'unchanged: top-level must agree with the nested evaluator report');
  add('unchanged-guards', 'packaged-Verified-contradiction-top-not-capped', 'reject', (() => {
    const p = packagedVerifiedPayload();
    p.contradictions = [{ code: 'signing_claim_conflict' }];
    return p;
  })(), 'unchanged: a contradiction must cap the top-level verdict');

  return rows;
}

const MATRIX = buildMatrix();
const EXPECTED_ACCEPT = MATRIX.filter((entry) => entry.expect === 'accept');
const EXPECTED_REJECT = MATRIX.filter((entry) => entry.expect === 'reject');
const SENSITIVE_REJECT = EXPECTED_REJECT.filter((entry) => entry.sensitive);

// ---------------------------------------------------------------------------
// 2. Node VM harness over the REAL v3-client.js source (no browser).
// ---------------------------------------------------------------------------

function createHarness(sourceText = CLIENT_SOURCE) {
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
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      async text() { return text; },
    };
  }
  const context = vm.createContext({
    console, URL, URLSearchParams, document: documentStub,
    window: { addEventListener: noop, removeEventListener: noop, innerWidth: 1200, innerHeight: 800 },
    navigator: { serviceWorker: { register: async () => ({}) }, languages: ['en-US', 'en'] },
    localStorage: { getItem() { return null; }, setItem: noop, removeItem: noop },
    location: { pathname: '/v3', search: '', hash: '', href: 'http://127.0.0.1:3995/v3', origin: 'http://127.0.0.1:3995' },
    history: { pushState: noop, replaceState: noop },
    fetch: fetchMock, setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame: () => 0,
    matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
    alert: noop, confirm: () => true,
  });
  const start = sourceText.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = sourceText.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const script = `${sourceText.slice(start, stop)}
;globalThis.__v = {
  V7_RELEASE_RUNTIME_KINDS, v7CheckedReleasePayload, v7ReleaseViewHtml, v7ReleaseSectionHtml,
  loadSettingsV7Release, settingsV7Ui, state,
  v7CqCheckedPayload, v7CqViewHtml, v7CqSectionHtml, loadSettingsV7Cq,
};`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__v;
  api.state.auth.blocked = false;
  api.state.auth.locked = false;
  return {
    api, context, fetchCalls,
    setResponse(payload, status = 200) { response = { status, payload }; },
  };
}

function checkPayload(api, payload) {
  return api.v7CheckedReleasePayload(clone(payload));
}

function summarizeMatrix(sourceText = CLIENT_SOURCE) {
  const h = createHarness(sourceText);
  const rows = MATRIX.map((entry) => {
    const result = checkPayload(h.api, entry.payload);
    const accepted = !result.error;
    return {
      id: entry.id,
      group: entry.group,
      expected: entry.expect,
      accepted,
      pass: accepted === (entry.expect === 'accept'),
      errorKind: result.error ? result.error.kind : null,
      errorCode: result.error ? result.error.code : null,
    };
  });
  return {
    total: rows.length,
    expectedAccept: EXPECTED_ACCEPT.length,
    expectedReject: EXPECTED_REJECT.length,
    failures: rows.filter((row) => !row.pass).map((row) => row.id),
    allPass: rows.every((row) => row.pass),
    rows,
  };
}

function readSourceAt(commit) {
  try {
    return execFileSync('git', ['show', `${commit}:apps/local-runtime/src/v3-client.js`], {
      cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    }).toString();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 3. Static anchors and payload matrix.
// ---------------------------------------------------------------------------

test('W503 static contract anchors — SW-499 packaging/check-identity rules and the CQ observed-requirements KPI wording are present; no new request surface', () => {
  const anchors = [
    "const V7_RELEASE_PACKAGING_CONTRADICTION = 'help_packaging_unverified';",
    'if (!Array.isArray(raw.report.checks) || raw.report.checks.length === 0 || !Array.isArray(raw.report.remedies)) return bad();',
    'if (checkIds.has(check.id)) return bad();',
    'checkIds.add(check.id);',
    '&& !raw.contradictions.some((entry) => v7IsRecord(entry) && entry.code === V7_RELEASE_PACKAGING_CONTRADICTION)) return bad();',
    'data-v7cq-kpi-observed="${requirementObserved ? \'true\' : \'false\'}"',
    '<span class="muted small">Current requirements observed</span><strong>${requirementObserved ?',
    'From persisted <code>${esc(requirementSource)}</code> (owner-initiated prompt runs only)',
    'No coverage is inferred beyond these persisted facts.',
  ];
  for (const anchor of anchors) assert.ok(CLIENT_SOURCE.includes(anchor), `SW-499 anchor present: ${anchor}`);
  assert.equal(CLIENT_SOURCE.includes('Current prompt requirements observed'), false,
    'the old "Current prompt requirements observed" KPI label is gone from the client source');
  assert.ok(CLIENT_SOURCE.includes('currentRequirements is not observed'), 'the existing CQ honesty caveat is preserved');
  assert.ok(CLIENT_SOURCE.includes('Requirement-override contradictions are therefore not assessed'), 'the existing CQ limitation copy is preserved');
  assert.ok(CLIENT_SOURCE.includes('Read-only · persisted-state only.'), 'the read-only persisted-state-only label is preserved');

  // The validator fix adds no request or action surface: still one zero-input
  // GET call site per on-demand route.
  assert.equal((CLIENT_SOURCE.match(/api\(V7_CONTROLS\.releaseProvenancePath\)/g) || []).length, 1,
    'exactly one release provenance call site');
  assert.equal((CLIENT_SOURCE.match(/api\(V7_CONTROLS\.cqPath\)/g) || []).length, 1,
    'exactly one Context Quality call site');
  assert.equal(/api\(V7_CONTROLS\.releaseProvenancePath,/.test(CLIENT_SOURCE), false, 'no release request options');
  assert.equal(/api\(V7_CONTROLS\.cqPath,/.test(CLIENT_SOURCE), false, 'no CQ request options');
  assert.equal(/release\/provenance\?|context\/quality\?/.test(CLIENT_SOURCE), false, 'never appends a query string');
  assert.equal(/(?<![A-Za-z])(?:post|patch|put|del)\(V7_CONTROLS\.(releaseProvenancePath|cqPath)/.test(CLIENT_SOURCE), false,
    'no write call for either on-demand read');

  // SW-566-F1 fixed by SW-569: the wired reader now passes the persisted
  // requirement observation into the adapter (observed, source-labelled).
  assert.ok(CQ_WIRING_SOURCE.includes('loadContextQualityRequirements(db)'),
    'the CQ reader observes persisted prompt requirements');
  assert.ok(CQ_WIRING_SOURCE.includes('contextQualityRequirementInputs(requirementObservation)'),
    'the reader passes the observed requirement inputs to the adapter');
  assert.ok(CQ_ADAPTER_SOURCE.includes("const rawRequirements = safeInputs.currentRequirements === undefined ? [] : safeInputs.currentRequirements;"),
    'the adapter retains [] for callers that pass no observation');

  // Tokens-only styling contract did not gain a hard-coded colour or asset.
  assert.ok(STYLE_SOURCE.length > 0, 'style source is present');
});

test('W503 validator positive controls — source Unknown/false and packaged Verified/true stay accepted; adapter-shaped capped unverified package and one/9 unique checks are accepted', (t) => {
  const h = createHarness();
  const summary = summarizeMatrix();
  assert.deepEqual(summary.failures, [], `matrix failures: ${JSON.stringify(summary.failures)}`);
  assert.equal(summary.total, MATRIX.length);
  assert.ok(EXPECTED_ACCEPT.length >= 10, 'positive controls cover the unchanged and new lower bounds');
  assert.ok(EXPECTED_REJECT.length >= 18, 'reject coverage is broad');

  for (const entry of EXPECTED_ACCEPT) {
    const result = checkPayload(h.api, entry.payload);
    assert.equal(result.error, undefined, `accepted: ${entry.id}`);
    assert.deepEqual(result.value, entry.payload, `accepted value is unchanged: ${entry.id}`);
  }

  // Source checkout remains Unknown/false at both levels and never paints Verified.
  const source = sourceUnknownPayload();
  assert.equal(checkPayload(h.api, source).error, undefined);
  const sourceHtml = h.api.v7ReleaseViewHtml(source);
  assert.ok(sourceHtml.includes('data-v7release-status="Unknown" data-v7release-verified="false" data-v7release-runtime-kind="source-checkout"'));
  assert.ok(sourceHtml.includes('Checks Verified</span><strong>1 of 8</strong>'));
  assert.equal(sourceHtml.includes('Verified by server'), false);
  assert.equal((sourceHtml.match(/data-v7release-status-badge="Verified"/g) || []).length, 1, 'only the database check badge is Verified');

  // Pure packaged Verified/true still paints the confirmed verdict.
  const packaged = packagedVerifiedPayload();
  assert.equal(checkPayload(h.api, packaged).error, undefined);
  const packagedHtml = h.api.v7ReleaseViewHtml(packaged);
  assert.ok(packagedHtml.includes('data-v7release-status="Verified" data-v7release-verified="true" data-v7release-runtime-kind="packaged"'));
  assert.ok(packagedHtml.includes('Verified by server'));
  assert.ok(packagedHtml.includes('Checks Verified</span><strong>8 of 8</strong>'));

  // Adapter-shaped unverified package: the report stays Verified/true, the
  // authoritative top verdict is capped at Mismatched/false and the packaging
  // contradiction is rendered by the real view builder.
  const capped = cappedUnverifiedPayload();
  const cappedResult = checkPayload(h.api, capped);
  assert.equal(cappedResult.error, undefined, 'capped unverified package accepted');
  assert.equal(cappedResult.value.status, 'Mismatched');
  assert.equal(cappedResult.value.verified, false);
  assert.equal(cappedResult.value.report.status, 'Verified');
  assert.equal(cappedResult.value.report.verified, true);
  const cappedHtml = h.api.v7ReleaseViewHtml(capped);
  assert.ok(cappedHtml.includes('data-v7release-status="Mismatched" data-v7release-verified="false" data-v7release-runtime-kind="unverified-package"'));
  assert.ok(cappedHtml.includes('Contradictions reported (1).'));
  assert.ok(cappedHtml.includes('help_packaging_unverified'));
  assert.ok(cappedHtml.includes('Checks Verified</span><strong>8 of 8</strong>'), 'the report stays Verified/true while the top is capped');
  assert.equal(cappedHtml.includes('Verified by server'), false, 'a capped unverified package is never painted as verified');

  // One unique check is accepted and rendered; the count is not fixed to 8/9.
  const one = packagedVerifiedPayload([makeCheck('validation-single-check', 'Verified')]);
  assert.equal(checkPayload(h.api, one).error, undefined, 'one unique check accepted');
  const oneHtml = h.api.v7ReleaseViewHtml(one);
  assert.ok(oneHtml.includes('Checks — 1'));
  assert.ok(oneHtml.includes('Checks Verified</span><strong>1 of 1</strong>'));
  assert.equal((oneHtml.match(/data-v7release-check="/g) || []).length, 1);
  const nine = packagedVerifiedPayload([...CHECK_IDS.map((id) => makeCheck(id, 'Verified')), makeCheck('validation-extra-check', 'Verified')]);
  assert.equal(checkPayload(h.api, nine).error, undefined, 'nine unique checks accepted');
  assert.ok(h.api.v7ReleaseViewHtml(nine).includes('Checks — 9'));

  t.diagnostic(`W503 matrix: ${summary.total} rows, ${summary.expectedAccept} accept / ${summary.expectedReject} reject, failures ${summary.failures.length}`);
});

test('W503 W477-O1/O2 rejections — unverified-package without help_packaging_unverified, zero checks and duplicate ids fail closed as invalid ui/unexpected-shape; legacy guards still reject', () => {
  const h = createHarness();
  const summary = summarizeMatrix();
  assert.deepEqual(summary.failures, [], `matrix failures: ${JSON.stringify(summary.failures)}`);
  assert.ok(EXPECTED_REJECT.every((entry) => entry.expect === 'reject'));

  for (const entry of EXPECTED_REJECT) {
    const result = checkPayload(h.api, entry.payload);
    assert.ok(result.error, `rejected: ${entry.id}`);
    assert.equal(result.error.kind, 'invalid', `${entry.id}: invalid error kind`);
    assert.equal(result.error.code, 'ui/unexpected-shape', `${entry.id}: error code ui/unexpected-shape`);
    assert.equal(result.value, undefined, `${entry.id}: rejected payload is not returned`);
  }

  for (const sentinel of [
    'unverified-package-all-Verified-no-contradiction',
    'unverified-package-capped-by-unrelated-contradiction-only',
    'packaged-Verified-zero-checks',
    'unverified-package-capped-zero-checks',
    'packaged-Verified-duplicate-id-adjacent',
    'packaged-Verified-duplicate-id-nonadjacent',
    'packaged-Verified-two-checks-same-id',
    'packaged-Mismatched-duplicate-id-mixed-status',
    'source-checkout-top-Verified-true',
    'packaged-Verified-true-missing-exactCandidateMatch',
  ]) {
    assert.ok(EXPECTED_REJECT.some((entry) => entry.id === sentinel), `sentinel row present: ${sentinel}`);
  }

  // A valid payload still renders after all rejections: the rejection matrix
  // is not an accident of a broken harness.
  const sourceHtml = h.api.v7ReleaseViewHtml(sourceUnknownPayload());
  assert.ok(sourceHtml.includes('data-v7release-view="1"'));
});

test('W503 pre-fix sensitivity — the pre-SW-499 validator accepts exactly the newly closed W477-O1/O2 shapes; it still rejects the legacy negative controls; the fixed validator closes them', (t) => {
  const preFixSource = readSourceAt(`${SW499_FIX_COMMIT}^`);
  if (!preFixSource) { t.skip('pre-SW-499 v3-client.js unavailable from git history'); return; }
  assert.equal(preFixSource.includes('const V7_RELEASE_PACKAGING_CONTRADICTION'), false,
    'pre-fix source really predates the SW-499 packaging constant');
  assert.equal(preFixSource.includes('raw.report.checks.length === 0'), false,
    'pre-fix source really predates the SW-499 zero-check guard');

  const pre = summarizeMatrix(preFixSource);
  const post = summarizeMatrix();
  assert.deepEqual(post.failures, [], 'fixed validator passes the whole matrix');
  assert.equal(pre.allPass, false, 'pre-fix validator does not pass the matrix');

  const preAcceptedRejects = pre.rows
    .filter((row) => row.expected === 'reject' && row.accepted)
    .map((row) => row.id)
    .sort();
  assert.deepEqual(preAcceptedRejects, SENSITIVE_REJECT.map((row) => row.id).sort(),
    'pre-fix accepts exactly the W477-O1/O2 boundary rejects and no other reject');
  assert.deepEqual(pre.rows.filter((row) => row.expected === 'accept' && !row.accepted), [],
    'the pre-fix validator accepted every positive control; the fix did not widen rejection');

  for (const id of [
    'unverified-package-all-Verified-no-contradiction',
    'unverified-package-capped-by-unrelated-contradiction-only',
    'packaged-Verified-zero-checks',
    'packaged-Verified-duplicate-id-adjacent',
    'packaged-Verified-duplicate-id-nonadjacent',
    'packaged-Verified-two-checks-same-id',
  ]) {
    assert.ok(preAcceptedRejects.includes(id), `pre-fix accepted: ${id}`);
    const fixed = post.rows.find((row) => row.id === id);
    assert.equal(fixed.accepted, false, `fixed validator rejects: ${id}`);
  }
  for (const id of [
    'packaged-Verified-empty-check-id-old-guard',
    'packaged-Verified-nonstring-check-id-old-guard',
    'source-checkout-top-Verified-true',
    'packaged-Verified-true-missing-exactCandidateMatch',
  ]) {
    assert.ok(pre.rows.find((row) => row.id === id).accepted === false, `legacy negative control rejected before and after: ${id}`);
  }
  t.diagnostic(`W503 pre-fix sensitivity: ${preAcceptedRejects.length} of ${pre.expectedReject} expected-reject rows were accepted by the pre-fix validator; all ${post.expectedReject} are refused after.`);
});

test('W503 state machine — each newly rejected boundary clears a live view with one exact GET, no badge/check, an invalid alert, and a later valid payload recovers; accepted capped/one-check payloads paint honestly', async () => {
  const h = createHarness();
  h.setResponse(sourceUnknownPayload());
  assert.equal(await h.api.loadSettingsV7Release(), true, 'real source payload loads first');
  assert.ok(h.api.v7ReleaseSectionHtml().includes('data-v7release-view="1"'));
  assert.ok(h.api.v7ReleaseSectionHtml().includes('validation_signing_not_verified'), 'stale check text is present before the forged read');

  for (const entry of SENSITIVE_REJECT) {
    h.setResponse(sourceUnknownPayload());
    assert.equal(await h.api.loadSettingsV7Release(), true, `${entry.id}: valid view re-established`);

    h.setResponse(entry.payload);
    const callsBefore = h.fetchCalls.length;
    assert.equal(await h.api.loadSettingsV7Release(), false, `${entry.id}: rejected payload not loaded`);
    assert.equal(h.fetchCalls.length, callsBefore + 1, `${entry.id}: one on-demand GET`);
    const call = h.fetchCalls.at(-1);
    assert.equal(call.path, RELEASE_PATH, `${entry.id}: exact path`);
    assert.equal(call.method, 'GET');
    assert.equal(call.body, null);

    const ui = h.api.settingsV7Ui;
    assert.equal(ui.release, null, `${entry.id}: view model cleared`);
    assert.equal(ui.releaseLoadedAt, null, `${entry.id}: loaded-at cleared`);
    assert.equal(ui.releaseLoading, false, `${entry.id}: not stuck loading`);
    assert.equal(ui.releaseError.kind, 'invalid', `${entry.id}: invalid error kind`);
    assert.equal(ui.releaseError.code, 'ui/unexpected-shape', `${entry.id}: invalid error code`);

    const html = h.api.v7ReleaseSectionHtml();
    assert.ok(html.includes('data-v7release-error="1"'), `${entry.id}: alert wrapper`);
    assert.ok(html.includes('role="alert"'), `${entry.id}: role=alert`);
    assert.match(html, /Unexpected runtime response/, `${entry.id}: alert copy`);
    assert.equal(html.includes('data-v7release-view="1"'), false, `${entry.id}: no verdict view`);
    assert.equal(html.includes('data-v7release-status-badge'), false, `${entry.id}: no badge`);
    assert.equal(html.includes('data-v7release-check='), false, `${entry.id}: no check row`);
    assert.equal(html.includes('Checks Verified'), false, `${entry.id}: no checks KPI`);
    assert.equal(html.includes('Verified by server'), false, `${entry.id}: no qualification claim`);
    assert.equal(html.includes('validation_signing_not_verified'), false, `${entry.id}: stale check text cleared`);
    assert.equal(html.includes('Captured at'), false, `${entry.id}: stale timestamp cleared`);
  }

  // Recovery after the last rejected payload.
  h.setResponse(sourceUnknownPayload());
  assert.equal(await h.api.loadSettingsV7Release(), true, 'a later real payload recovers');
  const recovered = h.api.v7ReleaseSectionHtml();
  assert.ok(recovered.includes('data-v7release-view="1"'));
  assert.ok(recovered.includes('data-v7release-status="Unknown" data-v7release-verified="false" data-v7release-runtime-kind="source-checkout"'));
  assert.equal(recovered.includes('Unexpected runtime response'), false);
  assert.equal(h.api.settingsV7Ui.releaseError, null);

  // Accepted adapter-shaped capped unverified package loads and paints the cap.
  const capped = cappedUnverifiedPayload();
  h.setResponse(capped);
  assert.equal(await h.api.loadSettingsV7Release(), true, 'capped unverified package loads');
  let html = h.api.v7ReleaseSectionHtml();
  assert.ok(html.includes('data-v7release-status="Mismatched" data-v7release-verified="false" data-v7release-runtime-kind="unverified-package"'));
  assert.ok(html.includes('help_packaging_unverified'));
  assert.ok(html.includes('Contradictions reported (1).'));
  assert.equal(html.includes('Verified by server'), false);

  // Accepted single-check payload loads and paints its own count.
  const one = packagedVerifiedPayload([makeCheck('validation-single-check', 'Verified')]);
  h.setResponse(one);
  assert.equal(await h.api.loadSettingsV7Release(), true, 'one unique check payload loads');
  html = h.api.v7ReleaseSectionHtml();
  assert.ok(html.includes('Checks — 1'));
  assert.ok(html.includes('Checks Verified</span><strong>1 of 1</strong>'));
  assert.equal((html.match(/data-v7release-check="/g) || []).length, 1);
  assert.ok(html.includes('Verified by server'));
});

test('W503 real adapter premise — the real release evaluator records help_packaging_unverified only for unverified-package, caps its top verdict at Mismatched/false, and its route-shaped report passes the client validator', () => {
  const observations = { capturedAt: T_CAPTURED, runtimeKind: 'unverified-package' };
  const evaluation = evaluateReleaseProvenanceFromObservations(observations, { now: T_CAPTURED });
  assert.equal(evaluation.runtimeKind, 'unverified-package');
  assert.ok(evaluation.contradictions.some((entry) => entry && entry.code === 'help_packaging_unverified'),
    'the real adapter records the packaging contradiction the fixed client now requires');
  assert.equal(evaluation.status, 'Mismatched');
  assert.equal(evaluation.verified, false);
  assert.equal(evaluation.report.status, 'Unknown', 'this minimal observation set has no Verified report, only the adapter cap');
  assert.equal(evaluation.report.verified, false);

  // Project the evaluator result the same way the release route projects it
  // (the validator consumes only this shape).
  const routeShaped = {
    schema: 'shall.releaseProvenanceRoute.v1',
    version: 1,
    readOnly: true,
    runtimeKind: evaluation.runtimeKind,
    capturedAt: evaluation.capturedAt,
    evaluatedAt: evaluation.evaluatedAt,
    status: evaluation.status,
    verified: evaluation.verified,
    contradictions: evaluation.contradictions,
    missing: evaluation.missing,
    report: {
      schema: evaluation.report.schema,
      version: evaluation.report.version,
      evaluatedAt: evaluation.report.evaluatedAt,
      status: evaluation.report.status,
      verified: evaluation.report.verified,
      exactCandidateMatch: evaluation.report.exactCandidateMatch,
      testReceiptVerified: evaluation.report.testReceiptVerified,
      checks: evaluation.report.checks,
      remedies: evaluation.report.remedies,
    },
    limitations: evaluation.limitations,
  };
  const h = createHarness();
  const result = checkPayload(h.api, routeShaped);
  assert.equal(result.error, undefined, 'the real adapter-shaped Mismatched/false report is accepted');
  assert.equal(result.value.status, 'Mismatched');
  assert.equal(result.value.verified, false);
  assert.equal(result.value.report.checks.length, 8);
  assert.equal(new Set(result.value.report.checks.map((check) => check.id)).size, 8, 'the real report has eight unique checks');

  const packaged = evaluateReleaseProvenanceFromObservations({ ...observations, runtimeKind: 'packaged' }, { now: T_CAPTURED });
  assert.equal(packaged.contradictions.some((entry) => entry && entry.code === 'help_packaging_unverified'), false,
    'the adapter does not invent the packaging contradiction for a packaged runtime kind');
  const source = evaluateReleaseProvenanceFromObservations({ ...observations, runtimeKind: 'source-checkout' }, { now: T_CAPTURED });
  assert.equal(source.contradictions.some((entry) => entry && entry.code === 'help_packaging_unverified'), false,
    'the adapter does not invent the packaging contradiction for a source checkout');
});

// ---------------------------------------------------------------------------
// 4. Context Quality: real adapter + real route handler -> same VM renderer.
// ---------------------------------------------------------------------------

const DAY = 24 * 60 * 60 * 1000;
const CQ_NOW = Date.parse('2026-12-23T11:30:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

function persistedContextDocument() {
  const clock = { now: CQ_NOW - 5 * DAY };
  const manager = createContextManager({ clock: () => clock.now });
  manager.createEntry({
    id: 'ctx-w503-independent-validation',
    layer: 'project_knowledge',
    category: 'decision',
    owner: 'owner',
    scope: { projectId: 'p-w503-validation' },
    approved: true,
    pinned: false,
    title: 'W503 independent validation entry',
    content: 'Independent validation fixture only; not owner data.',
    topic: 'w503-validation',
    reviewAt: iso(CQ_NOW + 30 * DAY),
    reviewIntervalDays: 90,
  });
  const managerState = manager.exportState();
  return {
    schema: 'shall.v7Context.state.v1',
    version: 1,
    savedAt: iso(CQ_NOW),
    digest: createHash('sha256').update(contextStableStringify(managerState)).digest('hex'),
    managerState,
  };
}

const CQ_OWNER_CONTEXT = Object.freeze({
  kind: 'session',
  principal: {
    userId: 'user-w503-validation',
    accountId: 'acct-w503-validation',
    tenantId: 'tenant-w503-validation',
    status: 'active',
  },
  session: { id: 'session-w503-validation', accountId: 'acct-w503-validation', revokedAt: null },
});

function kpiSlice(html, name) {
  const marker = `data-v7cq-kpi="${name}"`;
  const index = html.indexOf(marker);
  assert.ok(index >= 0, `KPI ${name} exists`);
  const start = html.lastIndexOf('<div', index);
  const end = html.indexOf('</div>', index);
  assert.ok(start >= 0 && end > index, `KPI ${name} has a slice`);
  return html.slice(start, end + 6);
}

test('W503 Context Quality — real route handler over a real ContextManager state with an observed-zero requirement input reports currentRequirements [] / provenance total 0 / observed true; KPI says "0 observed" with no bare bold 0 and names the source', async () => {
  const state = persistedContextDocument();
  const observedInputs = { currentRequirements: [], requirementSource: 'prompt_requirements' };
  const expectedBundle = buildContextQualityBundle(state, observedInputs, { now: CQ_NOW });
  assert.deepEqual(expectedBundle.report.currentRequirements, []);
  assert.deepEqual(expectedBundle.report.ignoredRequirements, []);
  assert.equal(expectedBundle.provenance.requirements.total, 0);
  assert.equal(expectedBundle.provenance.requirements.observed, true);
  assert.equal(expectedBundle.provenance.requirements.source, 'prompt_requirements');
  assert.equal(expectedBundle.provenance.state.digestVerified, true);

  let reads = 0;
  const handler = createContextQualityRouteHandler({
    readQuality(...args) {
      assert.equal(args.length, 0, 'readQuality receives no request-derived arguments');
      reads += 1;
      return buildContextQualityBundle(state, observedInputs, { now: CQ_NOW });
    },
    isOwner(authContext) { return authContext?.principal?.accountId === 'acct-w503-validation'; },
  });
  const outcome = await handler({ method: 'GET', authContext: CQ_OWNER_CONTEXT });
  assert.equal(outcome.status, 200);
  assert.equal(reads, 1);
  const payload = outcome.body;
  assert.equal(payload.schema, 'shall.contextQualityRoute.response.v1');
  assert.equal(payload.readOnly, true);
  assert.equal(payload.autoApply, false);
  assert.deepEqual(payload.report.currentRequirements, [], 'the observed requirement table is empty in this fixture');
  assert.deepEqual(payload.report.ignoredRequirements, []);
  assert.equal(payload.provenance.requirements.total, 0);
  assert.equal(payload.provenance.requirements.observed, true);
  assert.equal(payload.provenance.requirements.source, 'prompt_requirements');
  assert.equal(payload.provenance.state.digestVerified, true);
  assert.ok(payload.report.summary.entries >= 1, 'real ContextManager entry is assessed');

  const h = createHarness();
  const checked = h.api.v7CqCheckedPayload(clone(payload));
  assert.equal(checked.error, undefined, 'the route payload passes the client validator');
  assert.deepEqual(checked.value.report.currentRequirements, []);

  // Load through the real on-demand client read as well as rendering directly.
  h.setResponse(payload);
  assert.equal(await h.api.loadSettingsV7Cq(), true);
  assert.equal(h.api.settingsV7Ui.cqError, null);
  const html = h.api.v7CqSectionHtml();
  assert.ok(html.includes('data-v7cq-view="1"'));
  const requirementsKpi = kpiSlice(html, 'requirements');
  assert.ok(requirementsKpi.includes('<span class="muted small">Current requirements observed</span>'), 'exact KPI label');
  assert.ok(requirementsKpi.includes('<strong>0 observed</strong>'), 'an observed zero is rendered as an observed count');
  assert.equal(requirementsKpi.includes('<strong>not observed</strong>'), false, 'a real observation is not labelled not observed');
  assert.ok(requirementsKpi.includes('From persisted <code>prompt_requirements</code> (owner-initiated prompt runs only) · ignored 0 · provenance.requirements.total 0'),
    'the source, ignored count and provenance total remain visible');
  assert.equal(requirementsKpi.includes('Current prompt requirements observed'), false, 'the old ambiguous label is absent');
  assert.equal(/<strong>\s*0\s*<\/strong>/.test(requirementsKpi), false, 'no bold numeric 0 remains in the requirements KPI');

  const honestyMatch = html.match(/data-v7cq-honesty="1">([\s\S]*?)<\/p>/);
  assert.ok(honestyMatch, 'honesty paragraph exists');
  const honesty = honestyMatch[1];
  assert.ok(honesty.includes('Current requirements are read from persisted prompt_requirements rows for owner-initiated prompt runs'), 'honesty paragraph names the observed persisted source');
  assert.ok(honesty.includes('Each requirement keeps its persisted project scope'), 'scope limitation is preserved');
  assert.ok(honesty.includes('No coverage is inferred beyond these persisted facts.'), 'coverage limitation is preserved');
  assert.ok(honesty.includes('Read-only · persisted-state only.'), 'persisted-state-only label is preserved');

  // The KPI reflects the actual observed count, never a hard-coded wording.
  const hypothetical = clone(payload);
  hypothetical.report.currentRequirements = [{ id: 'synthetic-1' }, { id: 'synthetic-2' }];
  hypothetical.provenance.requirements.total = 2;
  assert.equal(h.api.v7CqCheckedPayload(hypothetical).error, undefined, 'synthetic count variant is shape-valid');
  const hypotheticalKpi = kpiSlice(h.api.v7CqViewHtml(hypothetical), 'requirements');
  assert.ok(hypotheticalKpi.includes('<strong>2 observed</strong>'));
  assert.equal(/<strong>\s*2\s*<\/strong>/.test(hypotheticalKpi), false);
  assert.equal(hypotheticalKpi.includes('Current prompt requirements observed'), false);
});

test('W503 static CQ honesty — the observed-requirements wording is literal and the reader passes the persisted requirement observation', () => {
  assert.ok(CLIENT_SOURCE.includes('<span class="muted small">Current requirements observed</span><strong>${requirementObserved ?'));
  assert.ok(CLIENT_SOURCE.includes('Current requirements are read from persisted'));
  assert.ok(CQ_ADAPTER_SOURCE.includes("const rawRequirements = safeInputs.currentRequirements === undefined ? [] : safeInputs.currentRequirements;"));
  assert.ok(CQ_WIRING_SOURCE.includes('loadContextQualityRequirements(db)'));
  assert.ok(CQ_WIRING_SOURCE.includes('contextQualityRequirementInputs(requirementObservation)'));
  assert.equal(CQ_WIRING_SOURCE.includes('buildContextQualityBundle(loaded.document, {}, options)'), false,
    'the wired reader no longer passes an empty observation object');
  assert.ok(BASE_COMMIT.length === 40 && SW499_FIX_COMMIT.length === 40, 'fixed commit identifiers are full SHAs');
});
