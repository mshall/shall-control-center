// SW-477 / P0-10 / H05 / R05 — INDEPENDENT validation of the W468 fix for
// W454-F1 (forged nested evaluator report in the Release Provenance UI).
//
// NO source is edited by this file. It only adds:
//   - an independent payload matrix over the REAL apps/local-runtime/src/v3-client.js
//     source in a Node VM (always run, no browser);
//   - pre-fix sensitivity: the same matrix against b6d4f358^:v3-client.js;
//   - one OPT-IN real Chromium audit over a real temp createApp runtime, a
//     loopback IdP, a real signed-in owner and a real signed-in non-owner.
//
// Run the always-run matrix:
//   node --test --test-reporter=spec \
//     apps/local-runtime/test/v10-p010-release-ui-nested-forgery-validation.test.js
//
// Run the opt-in live Chromium gate (writes the evidence JSON):
//   SHALL_V7_P010_RELEASE_UI_NESTED_FORGERY_VALIDATION=1 \
//   node --test --test-reporter=spec \
//     apps/local-runtime/test/v10-p010-release-ui-nested-forgery-validation.test.js
//
// Optional overrides:
//   SHALL_V7_P010_RELEASE_UI_NESTED_FORGERY_VALIDATION_EVIDENCE=<path>
//   SHALL_V7_P010_RELEASE_UI_NESTED_FORGERY_VALIDATION_SCREENSHOT_DIR=<dir>
//   SHALL_V7_P010_RELEASE_UI_NESTED_FORGERY_VALIDATION_COMMIT=<sha>
//   SHALL_PLAYWRIGHT_CORE_PATH=<module dir>
//
// The matrix is built from the route/evaluator contract, not from the W468
// fixtures: check.ok === (status === 'Verified'); report.status is the
// severity-max of the check statuses (Verified 0 < Limited 1 < Unknown 2 <
// Mismatched 3 < Blocked 4); report.verified requires status Verified plus an
// exact candidate match and a verified test receipt; top-level status/verified
// are report.status/report.verified capped at Mismatched/false by adapter
// contradictions; a source checkout stays Unknown/false at BOTH levels.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const CLIENT_SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const STYLE_SOURCE = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');

const RUN = process.env.SHALL_V7_P010_RELEASE_UI_NESTED_FORGERY_VALIDATION === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const EVIDENCE_RAW = process.env.SHALL_V7_P010_RELEASE_UI_NESTED_FORGERY_VALIDATION_EVIDENCE || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V7_P010_RELEASE_UI_NESTED_FORGERY_VALIDATION_SCREENSHOT_DIR || '';
const COMMIT_RAW = process.env.SHALL_V7_P010_RELEASE_UI_NESTED_FORGERY_VALIDATION_COMMIT || '';
const DEFAULT_EVIDENCE = join(REPO_ROOT, 'reports/evidence/v7-p010-release-ui-nested-forgery-validation-2026-12-23.json');
const RELEASE_PATH = '/api/v1/v7/release/provenance';
const V7_STATUS_PATH = '/api/v1/v7/status';
// The W468 fix commit whose parent is the last pre-fix validator (b93e035b is
// the merge of the fix; b6d4f358 is the fix itself).
const W468_FIX_COMMIT = 'b6d4f358b8800cb6d0e84a777940b63f817f2f0b';
const V7_RELEASE_STATUS_RANK = Object.freeze({ Verified: 0, Limited: 1, Unknown: 2, Mismatched: 3, Blocked: 4 });
const V7_RELEASE_STATUSES = Object.freeze(['Verified', 'Limited', 'Unknown', 'Mismatched', 'Blocked']);
const T_CAPTURED = '2026-12-23T09:00:00.000Z';
const T_EVALUATED = '2026-12-23T09:00:00.120Z';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean);
  for (const candidate of attempts) {
    try {
      const mod = req(candidate);
      if (mod && mod.chromium) return mod;
    } catch { /* try the next candidate */ }
  }
  return null;
}

const playwright = RUN ? loadPlaywright() : null;
const SKIP = !RUN
  ? 'opt-in V7 P0-10 Release UI nested-forgery validation: set SHALL_V7_P010_RELEASE_UI_NESTED_FORGERY_VALIDATION=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const liveSleep = sleep;

// ---------------------------------------------------------------------------
// 1. Independent fixture builders (derived from the real evaluator contract).
// ---------------------------------------------------------------------------

function clone(value) { return JSON.parse(JSON.stringify(value)); }

const CHECK_IDS = Object.freeze([
  'observations', 'identity', 'testReceipt', 'channelIsolation',
  'database', 'source', 'signing', 'update',
]);
const SOURCE_STATUS_BY_ID = Object.freeze({ database: 'Verified' });

function checkFor(id, status) {
  const ok = status === 'Verified';
  return {
    id,
    label: `${id} check`,
    status,
    ok,
    reasonCode: ok ? null : `${id}_state_unknown`,
    reason: ok ? `${id} is consistent.` : `${id} evidence is missing or unverified.`,
    remedy: ok ? null : { code: `${id}_state_unknown`, message: `Supply ${id} evidence.` },
    findings: ok ? [] : [{ code: `${id}_state_unknown`, status, message: `${id} evidence is missing or unverified.` }],
  };
}

function remediesFor(checks) {
  return checks
    .filter((check) => check.status !== 'Verified' && check.remedy)
    .map((check) => ({ checkId: check.id, code: check.remedy.code, message: check.remedy.message }));
}

function sourcePayload() {
  const checks = CHECK_IDS.map((id) => checkFor(id, SOURCE_STATUS_BY_ID[id] || 'Unknown'));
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
    limitations: ['A source checkout can never be Verified.', 'Read-only collector.'],
  };
}

// A consistent packaged payload for every status: the first check carries the
// worst status, the other seven are Verified (so non-Verified aggregates really
// are the severity-max of mixed check statuses).
function packagedPayload(status) {
  const checks = CHECK_IDS.map((id, index) => checkFor(id, index === 0 ? status : 'Verified'));
  const verified = status === 'Verified';
  return {
    ...clone(sourcePayload()),
    runtimeKind: 'packaged',
    status,
    verified,
    missing: { records: [], fields: {} },
    report: {
      schema: 'shall.releaseProvenance.report.v1',
      version: 1,
      evaluatedAt: T_EVALUATED,
      status,
      verified,
      exactCandidateMatch: verified,
      testReceiptVerified: verified,
      checks,
      remedies: remediesFor(checks),
    },
  };
}

function worstOf(statuses) {
  let worst = 'Verified';
  for (const status of statuses) {
    if ((V7_RELEASE_STATUS_RANK[status] ?? -1) > (V7_RELEASE_STATUS_RANK[worst] ?? -1)) worst = status;
  }
  return worst;
}

// Recompute report.status from the checks and top-level from report +
// contradictions. Every payload below starts from a consistent base and mutates
// exactly one aspect so each matrix row proves one boundary.
function cappedFromVerified(contradictions) {
  const payload = packagedPayload('Verified');
  payload.contradictions = contradictions;
  payload.status = 'Mismatched';
  payload.verified = false;
  return payload;
}

function buildMatrix() {
  const M = [];
  const add = (group, id, expect, payload, note = '') => {
    M.push({ group, id, expect, payload, note });
  };

  // ---- valid baselines ------------------------------------------------
  add('valid-baseline', 'source-checkout-honest-Unknown-false-8-checks', 'accept', sourcePayload(),
    'real source route shape: Unknown/false at both levels, 8 checks, only database Verified, 7 remedies, missing records/fields');
  add('valid-baseline', 'source-checkout-all-Unknown-consistent', 'accept', (() => {
    const p = sourcePayload();
    p.report.checks = p.report.checks.map((c) => checkFor(c.id, 'Unknown'));
    p.report.remedies = remediesFor(p.report.checks);
    return p;
  })(), 'a source checkout whose database check is also Unknown is still a consistent Unknown/false payload');
  for (const status of V7_RELEASE_STATUSES) {
    add('valid-baseline', `packaged-${status}-consistent`, 'accept', packagedPayload(status),
      `packaged ${status}: report.status is the worst check status; verified only for Verified; mixed check severities`);
  }
  add('valid-baseline', 'packaged-Verified-true-all-8-Verified', 'accept', packagedPayload('Verified'),
    'pure packaged Verified/true with exactCandidateMatch and testReceiptVerified');

  // ---- contradiction cap (valid, capped) ------------------------------
  add('contradiction-cap-valid', 'packaged-Verified-report-capped-Mismatched', 'accept', cappedFromVerified([{ code: 'signing_claim_conflict' }]),
    'adapter contradiction caps a Verified report at Mismatched/false; report stays Verified/true');
  add('contradiction-cap-valid', 'packaged-Limited-report-capped-Mismatched', 'accept', (() => {
    const p = packagedPayload('Limited'); p.contradictions = [{ code: 'signing_claim_conflict' }];
    p.status = 'Mismatched'; p.verified = false; return p;
  })(), 'Mismatched is more severe than Limited, so the cap raises the effective verdict');
  add('contradiction-cap-valid', 'packaged-Unknown-report-capped-Mismatched', 'accept', (() => {
    const p = packagedPayload('Unknown'); p.contradictions = [{ code: 'version_disagreement' }];
    p.status = 'Mismatched'; p.verified = false; return p;
  })(), 'Mismatched is more severe than Unknown, so the cap raises the effective verdict');
  add('contradiction-cap-valid', 'packaged-Mismatched-report-with-contradiction', 'accept', (() => {
    const p = packagedPayload('Mismatched'); p.contradictions = [{ code: 'version_disagreement' }]; return p;
  })(), 'report Mismatched == derived top Mismatched');
  add('contradiction-cap-valid', 'packaged-Blocked-report-with-contradiction-keeps-Blocked', 'accept', (() => {
    const p = packagedPayload('Blocked'); p.contradictions = [{ code: 'version_disagreement' }]; return p;
  })(), 'the cap only raises to Mismatched; Blocked is already more severe');

  // ---- forged nested report (source checkout top unchanged) -----------
  const nested = (mutate) => { const p = sourcePayload(); mutate(p); return p; };
  add('forged-nested-report', 'W454-F1-source-top-Unknown-false-report-Verified-true-all-checks-Verified', 'reject', nested((p) => {
    p.missing = { records: [], fields: {} };
    p.report.status = 'Verified'; p.report.verified = true;
    p.report.exactCandidateMatch = true; p.report.testReceiptVerified = true;
    p.report.remedies = [];
    p.report.checks = p.report.checks.map((c) => checkFor(c.id, 'Verified'));
  }), 'the original W454-F1 forgery: top level stays source-checkout Unknown/false');
  add('forged-nested-report', 'source-report-Verified-true-exactCandidateMatch-false', 'reject', nested((p) => {
    p.report.status = 'Verified'; p.report.verified = true; p.report.exactCandidateMatch = false; p.report.testReceiptVerified = true;
    p.report.remedies = []; p.report.checks = p.report.checks.map((c) => checkFor(c.id, 'Verified'));
  }), 'nested verified without an exact candidate match');
  add('forged-nested-report', 'source-report-Verified-true-testReceiptVerified-false', 'reject', nested((p) => {
    p.report.status = 'Verified'; p.report.verified = true; p.report.exactCandidateMatch = true; p.report.testReceiptVerified = false;
    p.report.remedies = []; p.report.checks = p.report.checks.map((c) => checkFor(c.id, 'Verified'));
  }), 'nested verified without a verified test receipt');
  add('forged-nested-report', 'source-report-Verified-verified-false', 'reject', nested((p) => {
    p.report.status = 'Verified'; p.report.verified = false; p.report.exactCandidateMatch = true; p.report.testReceiptVerified = true;
    p.report.remedies = []; p.report.checks = p.report.checks.map((c) => checkFor(c.id, 'Verified'));
  }), 'report.status Verified requires report.verified true');
  add('forged-nested-report', 'source-report-Limited-false', 'reject', nested((p) => {
    p.report.checks[0] = checkFor('observations', 'Limited'); p.report.checks[0].ok = false;
    p.report.status = 'Limited'; p.report.verified = false;
  }), 'source checkout nested report may not be Limited');
  add('forged-nested-report', 'source-report-Mismatched-false', 'reject', nested((p) => {
    p.report.checks = p.report.checks.map((c) => checkFor(c.id, 'Mismatched'));
    p.report.status = 'Mismatched'; p.report.verified = false;
  }), 'source checkout nested report may not be Mismatched');
  add('forged-nested-report', 'source-report-Blocked-false', 'reject', nested((p) => {
    p.report.checks = p.report.checks.map((c) => checkFor(c.id, 'Blocked'));
    p.report.status = 'Blocked'; p.report.verified = false;
  }), 'source checkout nested report may not be Blocked');
  add('forged-nested-report', 'packaged-top-Unknown-false-report-Verified-true', 'reject', (() => {
    const p = packagedPayload('Verified'); p.status = 'Unknown'; p.verified = false; return p;
  })(), 'packaged top-level Unknown/false over a Verified/true report');
  add('forged-nested-report', 'packaged-top-Unknown-false-report-Limited-false', 'reject', (() => {
    const p = packagedPayload('Limited'); p.status = 'Unknown'; p.verified = false; return p;
  })(), 'top-level downgrade of a Limited report');
  add('forged-nested-report', 'packaged-top-Unknown-false-report-Blocked-false', 'reject', (() => {
    const p = packagedPayload('Blocked'); p.status = 'Unknown'; p.verified = false; return p;
  })(), 'top-level downgrade of a Blocked report');

  // ---- check.ok / check.status mismatches ------------------------------
  add('check-ok-status', 'source-Unknown-check-ok-true', 'reject', (() => {
    const p = sourcePayload(); p.report.checks[0].ok = true; return p;
  })(), 'check.ok true on an Unknown check');
  add('check-ok-status', 'source-Verified-database-check-ok-false', 'reject', (() => {
    const p = sourcePayload(); p.report.checks.find((c) => c.id === 'database').ok = false; return p;
  })(), 'check.ok false on a Verified check');
  add('check-ok-status', 'source-Limited-check-ok-true', 'reject', (() => {
    const p = sourcePayload(); p.report.checks[0].status = 'Limited'; p.report.checks[0].ok = true; return p;
  })(), 'check.ok true on a Limited check');
  add('check-ok-status', 'source-Mismatched-check-ok-true', 'reject', (() => {
    const p = packagedPayload('Mismatched'); p.report.checks[0].ok = true; return p;
  })(), 'check.ok true on a Mismatched check');
  add('check-ok-status', 'source-Blocked-check-ok-true', 'reject', (() => {
    const p = packagedPayload('Blocked'); p.report.checks[0].ok = true; return p;
  })(), 'check.ok true on a Blocked check');
  add('check-ok-status', 'packaged-Verified-one-check-ok-false', 'reject', (() => {
    const p = packagedPayload('Verified'); p.report.checks[2].ok = false; return p;
  })(), 'one Verified check with ok:false');
  add('check-ok-status', 'packaged-Blocked-one-check-ok-true', 'reject', (() => {
    const p = packagedPayload('Blocked'); p.report.checks[0].ok = true; return p;
  })(), 'one Blocked check with ok:true');
  add('check-ok-status', 'source-report-Unknown-all-checks-Verified-ok-true', 'reject', (() => {
    const p = sourcePayload();
    p.report.checks = p.report.checks.map((c) => checkFor(c.id, 'Verified'));
    p.report.remedies = []; return p;
  })(), 'checks all Verified but report.status stays Unknown');

  // ---- report.status must equal the worst check status -----------------
  add('report-worst', 'packaged-all-checks-Verified-report-Unknown', 'reject', (() => {
    const p = packagedPayload('Unknown');
    p.report.checks = p.report.checks.map((c) => checkFor(c.id, 'Verified'));
    p.report.remedies = []; return p;
  })(), 'report.status is less severe than the worst check');
  add('report-worst', 'packaged-all-checks-Verified-report-Limited', 'reject', (() => {
    const p = packagedPayload('Limited');
    p.report.checks = p.report.checks.map((c) => checkFor(c.id, 'Verified'));
    p.report.remedies = []; return p;
  })(), 'report.status Limited with every check Verified');
  add('report-worst', 'packaged-report-Verified-one-check-Unknown', 'reject', (() => {
    const p = packagedPayload('Verified'); p.report.checks[0] = checkFor('observations', 'Unknown'); return p;
  })(), 'report.status Verified is more severe than an Unknown check');
  add('report-worst', 'packaged-report-Blocked-all-checks-Unknown', 'reject', (() => {
    const p = packagedPayload('Blocked');
    p.report.checks = p.report.checks.map((c) => checkFor(c.id, 'Unknown'));
    p.report.remedies = remediesFor(p.report.checks); return p;
  })(), 'report.status Blocked with every check Unknown');
  add('report-worst', 'packaged-report-Unknown-one-check-Mismatched', 'reject', (() => {
    const p = packagedPayload('Unknown'); p.report.checks[0] = checkFor('observations', 'Mismatched'); return p;
  })(), 'report.status Unknown is less severe than a Mismatched check');
  add('report-worst', 'packaged-report-Limited-one-check-Blocked', 'reject', (() => {
    const p = packagedPayload('Limited'); p.report.checks[0] = checkFor('observations', 'Blocked'); return p;
  })(), 'report.status Limited is less severe than a Blocked check');
  add('report-worst', 'packaged-report-Mismatched-one-check-Blocked', 'reject', (() => {
    const p = packagedPayload('Mismatched'); p.report.checks[0] = checkFor('observations', 'Blocked'); return p;
  })(), 'report.status Mismatched is less severe than a Blocked check');
  add('report-worst', 'source-report-Unknown-one-check-Mismatched', 'reject', (() => {
    const p = sourcePayload(); p.report.checks[0] = checkFor('observations', 'Mismatched'); return p;
  })(), 'source checkout report.status Unknown is less severe than a Mismatched check');
  add('report-worst', 'source-report-Unknown-one-check-Blocked', 'reject', (() => {
    const p = sourcePayload(); p.report.checks[0] = checkFor('observations', 'Blocked'); return p;
  })(), 'source checkout report.status Unknown is less severe than a Blocked check');

  // ---- verified:true needs exactCandidateMatch + testReceiptVerified ----
  add('verified-evidence', 'packaged-Verified-true-exactCandidateMatch-false', 'reject', (() => {
    const p = packagedPayload('Verified'); p.report.exactCandidateMatch = false; return p;
  })(), 'report.verified true without an exact candidate match');
  add('verified-evidence', 'packaged-Verified-true-testReceiptVerified-false', 'reject', (() => {
    const p = packagedPayload('Verified'); p.report.testReceiptVerified = false; return p;
  })(), 'report.verified true without a verified test receipt');
  add('verified-evidence', 'packaged-Verified-true-both-flags-false', 'reject', (() => {
    const p = packagedPayload('Verified'); p.report.exactCandidateMatch = false; p.report.testReceiptVerified = false; return p;
  })(), 'report.verified true without both evidence flags');
  add('verified-evidence', 'packaged-report-verified-true-status-Limited', 'reject', (() => {
    const p = packagedPayload('Limited'); p.report.verified = true; return p;
  })(), 'report.verified true while report.status is Limited');
  add('verified-evidence', 'packaged-report-verified-true-status-Unknown', 'reject', (() => {
    const p = packagedPayload('Unknown'); p.report.verified = true; return p;
  })(), 'report.verified true while report.status is Unknown');
  add('verified-evidence', 'packaged-top-verified-true-status-Unknown', 'reject', (() => {
    const p = packagedPayload('Unknown'); p.verified = true; return p;
  })(), 'top-level verified true with top-level status Unknown');
  add('verified-evidence', 'packaged-top-verified-true-status-Limited', 'reject', (() => {
    const p = packagedPayload('Limited'); p.verified = true; return p;
  })(), 'top-level verified true with top-level status Limited');
  add('verified-evidence', 'packaged-top-status-Verified-verified-false-report-Verified-true', 'reject', (() => {
    const p = packagedPayload('Verified'); p.verified = false; return p;
  })(), 'top-level status Verified with verified:false while the report says verified:true');
  add('verified-evidence', 'packaged-top-verified-true-report-verified-false', 'reject', (() => {
    const p = packagedPayload('Verified'); p.report.verified = false; p.report.exactCandidateMatch = false; p.report.testReceiptVerified = false; return p;
  })(), 'top-level verified true while report.verified is false');
  add('verified-evidence', 'packaged-top-status-Verified-verified-false-and-report-verified-false', 'reject', (() => {
    const p = packagedPayload('Verified'); p.verified = false; p.report.verified = false; p.report.exactCandidateMatch = false; p.report.testReceiptVerified = false; return p;
  })(), 'report.status Verified with report.verified false (and top verified false)');

  // ---- contradiction-cap violations -------------------------------------
  add('contradiction-cap', 'capped-report-top-stays-Verified-true', 'reject', (() => {
    const p = packagedPayload('Verified'); p.contradictions = [{ code: 'signing_claim_conflict' }]; return p;
  })(), 'contradiction exists but the top-level verdict stays Verified/true');
  add('contradiction-cap', 'capped-report-top-Mismatched-true', 'reject', (() => {
    const p = cappedFromVerified([{ code: 'signing_claim_conflict' }]); p.verified = true; return p;
  })(), 'capped top-level Mismatched with verified:true');
  add('contradiction-cap', 'capped-report-top-Verified-false', 'reject', (() => {
    const p = cappedFromVerified([{ code: 'signing_claim_conflict' }]); p.status = 'Verified'; return p;
  })(), 'capped report but top-level status left Verified');
  add('contradiction-cap', 'packaged-Verified-no-contradictions-top-Mismatched-false', 'reject', (() => {
    const p = packagedPayload('Verified'); p.status = 'Mismatched'; p.verified = false; return p;
  })(), 'top-level Mismatched invented without an adapter contradiction');
  add('contradiction-cap', 'packaged-Unknown-contradiction-top-left-Unknown-false', 'reject', (() => {
    const p = packagedPayload('Unknown'); p.contradictions = [{ code: 'version_disagreement' }]; return p;
  })(), 'contradiction present but the cap was not applied (top stays Unknown/false)');
  add('contradiction-cap', 'packaged-Limited-contradiction-top-left-Limited-false', 'reject', (() => {
    const p = packagedPayload('Limited'); p.contradictions = [{ code: 'version_disagreement' }]; return p;
  })(), 'contradiction present but the cap was not applied (top stays Limited/false)');
  add('contradiction-cap', 'source-contradiction-top-Mismatched-false', 'reject', (() => {
    const p = sourcePayload(); p.contradictions = [{ code: 'source_claim_conflict' }]; p.status = 'Mismatched'; p.verified = false; return p;
  })(), 'a source checkout stays Unknown/false even when contradictions would cap it');
  add('contradiction-cap', 'source-no-contradiction-top-Mismatched-false', 'reject', (() => {
    const p = sourcePayload(); p.status = 'Mismatched'; p.verified = false; return p;
  })(), 'source checkout top Mismatched/false without any contradiction');
  add('contradiction-cap', 'packaged-Verified-contradiction-top-Blocked-false', 'reject', (() => {
    const p = packagedPayload('Verified'); p.contradictions = [{ code: 'signing_claim_conflict' }];
    p.status = 'Blocked'; p.verified = false; return p;
  })(), 'the contradiction cap stops at Mismatched, never Blocked');
  add('contradiction-cap', 'packaged-Limited-contradiction-capped-Mismatched-top-verified-true', 'reject', (() => {
    const p = packagedPayload('Limited'); p.contradictions = [{ code: 'signing_claim_conflict' }];
    p.status = 'Mismatched'; p.verified = true; return p;
  })(), 'capped top-level verified:true with a non-Verified report');

  // ---- W499 low cleanup: runtimeKind-implied contradiction / check identity ----
  add('runtime-kind-and-check-identity', 'unverified-package-Verified-no-contradiction', 'reject', (() => {
    const p = packagedPayload('Verified'); p.runtimeKind = 'unverified-package'; return p;
  })(), 'W477-O1: an unverified package cannot claim all-Verified without help_packaging_unverified');
  add('runtime-kind-and-check-identity', 'unverified-package-Verified-capped-by-unrelated-contradiction', 'reject', (() => {
    const p = packagedPayload('Verified'); p.runtimeKind = 'unverified-package';
    p.contradictions = [{ code: 'signing_claim_conflict' }]; p.status = 'Mismatched'; p.verified = false; return p;
  })(), 'W477-O1: the contradiction must be the packaging contradiction the real adapter records');
  add('runtime-kind-and-check-identity', 'packaged-Verified-zero-checks', 'reject', (() => {
    const p = packagedPayload('Verified'); p.report.checks = []; p.report.remedies = []; return p;
  })(), 'W477-O2: zero checks cannot be a consistent all-Verified report');
  add('runtime-kind-and-check-identity', 'packaged-Verified-duplicate-check-ids', 'reject', (() => {
    const p = packagedPayload('Verified'); p.report.checks[1].id = p.report.checks[0].id; return p;
  })(), 'W477-O2: check ids must be unique even when every status agrees');

  // ---- top-level status / verified inconsistencies ----------------------
  add('top-level-verdict', 'packaged-top-Verified-true-report-Blocked-false', 'reject', (() => {
    const p = packagedPayload('Blocked'); p.status = 'Verified'; p.verified = true; return p;
  })(), 'top-level upgrade to Verified/true over a Blocked report');
  add('top-level-verdict', 'packaged-top-Blocked-false-report-Verified-true', 'reject', (() => {
    const p = packagedPayload('Verified'); p.status = 'Blocked'; p.verified = false; return p;
  })(), 'top-level downgrade to Blocked/false over a Verified report');
  add('top-level-verdict', 'packaged-top-Limited-false-report-Verified-true', 'reject', (() => {
    const p = packagedPayload('Verified'); p.status = 'Limited'; p.verified = false; return p;
  })(), 'top-level downgrade to Limited/false over a Verified report');
  add('top-level-verdict', 'packaged-top-Unknown-false-report-Limited-false', 'reject', (() => {
    const p = packagedPayload('Limited'); p.status = 'Unknown'; return p;
  })(), 'top-level Unknown/false over a Limited report');
  add('top-level-verdict', 'packaged-top-Mismatched-false-report-Blocked-false', 'reject', (() => {
    const p = packagedPayload('Blocked'); p.status = 'Mismatched'; return p;
  })(), 'top-level Mismatched/false over a Blocked report');
  add('top-level-verdict', 'packaged-top-Blocked-false-report-Mismatched-false', 'reject', (() => {
    const p = packagedPayload('Mismatched'); p.status = 'Blocked'; return p;
  })(), 'top-level Blocked/false over a Mismatched report');
  add('top-level-verdict', 'packaged-top-Verified-true-report-Unknown-false', 'reject', (() => {
    const p = packagedPayload('Unknown'); p.status = 'Verified'; p.verified = true; return p;
  })(), 'top-level Verified/true over an Unknown/false report');
  add('top-level-verdict', 'source-top-Verified-true-report-Unknown-false', 'reject', (() => {
    const p = sourcePayload(); p.status = 'Verified'; p.verified = true; return p;
  })(), 'source checkout top-level Verified/true over its Unknown/false report');
  add('top-level-verdict', 'source-top-Unknown-true-report-Unknown-false', 'reject', (() => {
    const p = sourcePayload(); p.verified = true; return p;
  })(), 'source checkout top-level verified:true while status stays Unknown');
  add('top-level-verdict', 'source-top-Limited-false-report-Unknown-false', 'reject', (() => {
    const p = sourcePayload(); p.status = 'Limited'; return p;
  })(), 'source checkout top-level Limited/false over its Unknown/false report');
  add('top-level-verdict', 'source-top-Blocked-false-report-Unknown-false', 'reject', (() => {
    const p = sourcePayload(); p.status = 'Blocked'; return p;
  })(), 'source checkout top-level Blocked/false over its Unknown/false report');
  add('top-level-verdict', 'source-top-Unknown-false-report-Unknown-true', 'reject', (() => {
    const p = sourcePayload(); p.report.verified = true; return p;
  })(), 'source checkout report.verified true while report.status Unknown');

  return M;
}

const MATRIX = buildMatrix();
const MATRIX_GROUPS = [...new Set(MATRIX.map((entry) => entry.group))];
const EXPECTED_ACCEPT = MATRIX.filter((entry) => entry.expect === 'accept');
const EXPECTED_REJECT = MATRIX.filter((entry) => entry.expect === 'reject');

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
  const context = vmContext({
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
  const start = sourceText.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = sourceText.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const script = `${sourceText.slice(start, stop)}
;globalThis.__release = { V7_RELEASE_STATUSES, V7_RELEASE_RUNTIME_KINDS, v7CheckedReleasePayload, v7ReleaseViewHtml,
  v7ReleaseSectionHtml, v7ReleaseClearState, loadSettingsV7Release, settingsV7Ui, state,
  v7ReleaseWorstStatus: typeof v7ReleaseWorstStatus === 'function' ? v7ReleaseWorstStatus : null };`;
  vmContextRun(context, script, 'v3-client.js');
  const api = context.__release;
  api.state.auth.blocked = false;
  api.state.auth.locked = false;
  return {
    api, fetchCalls,
    setResponse(payload, status = 200) { response = { status, payload }; },
  };
}

function vmContext(sandbox) { return vm.createContext(sandbox); }
function vmContextRun(context, script, filename) { return vm.runInContext(script, context, { filename }); }

function checkPayload(api, payload) {
  return api.v7CheckedReleasePayload(clone(payload));
}

function summarizeMatrix(sourceText = CLIENT_SOURCE) {
  const h = createHarness(sourceText);
  const rows = [];
  for (const entry of MATRIX) {
    const result = checkPayload(h.api, entry.payload);
    const accepted = !result.error;
    rows.push({
      id: entry.id,
      group: entry.group,
      expected: entry.expect,
      accepted,
      pass: accepted === (entry.expect === 'accept'),
      errorKind: result.error ? result.error.kind : null,
      errorCode: result.error ? result.error.code : null,
    });
  }
  const byGroup = {};
  for (const group of MATRIX_GROUPS) {
    const rowsInGroup = rows.filter((row) => row.group === group);
    byGroup[group] = {
      total: rowsInGroup.length,
      expectedAccept: rowsInGroup.filter((row) => row.expected === 'accept').length,
      expectedReject: rowsInGroup.filter((row) => row.expected === 'reject').length,
      failures: rowsInGroup.filter((row) => !row.pass).map((row) => row.id),
    };
  }
  return {
    total: rows.length,
    expectedAccept: EXPECTED_ACCEPT.length,
    expectedReject: EXPECTED_REJECT.length,
    failures: rows.filter((row) => !row.pass).map((row) => row.id),
    allPass: rows.every((row) => row.pass),
    byGroup,
    rows,
  };
}

function readPreFixSource() {
  try {
    return execFileSync('git', ['show', `${W468_FIX_COMMIT}^:apps/local-runtime/src/v3-client.js`], {
      cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    }).toString();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 3. Always-run static anchors + VM matrix tests.
// ---------------------------------------------------------------------------

test('W477 static contract anchors: the W468 cross-field invariants and the severity rank are present in v3-client.js and mirror the evaluator', () => {
  const anchors = [
    "if (check.ok !== (check.status === 'Verified')) return bad();",
    "if (raw.report.status === 'Verified' && raw.report.verified !== true) return bad();",
    "if (raw.status === 'Verified' && raw.verified !== true) return bad();",
    "if (raw.report.status !== v7ReleaseWorstStatus(raw.report.checks.map((check) => check.status))) return bad();",
    "if (raw.report.verified === true && (raw.report.status !== 'Verified'",
    'const derivedStatus = raw.contradictions.length > 0',
    'const derivedVerified = raw.report.verified === true && raw.contradictions.length === 0;',
    'if (raw.status !== derivedStatus || raw.verified !== derivedVerified) return bad();',
    "if (raw.runtimeKind === 'source-checkout' && (raw.report.status !== 'Unknown' || raw.report.verified !== false)) return bad();",
    "if (raw.runtimeKind === 'source-checkout' && (raw.status !== 'Unknown' || raw.verified !== false)) return bad();",
    "const V7_RELEASE_PACKAGING_CONTRADICTION = 'help_packaging_unverified';",
    'if (!Array.isArray(raw.report.checks) || raw.report.checks.length === 0 || !Array.isArray(raw.report.remedies)) return bad();',
    'if (checkIds.has(check.id)) return bad();',
    '&& !raw.contradictions.some((entry) => v7IsRecord(entry) && entry.code === V7_RELEASE_PACKAGING_CONTRADICTION)) return bad();',
  ];
  for (const anchor of anchors) assert.ok(CLIENT_SOURCE.includes(anchor), `validator anchor present: ${anchor}`);
  assert.ok(CLIENT_SOURCE.includes("const V7_RELEASE_STATUS_RANK = Object.freeze({ Verified: 0, Limited: 1, Unknown: 2, Mismatched: 3, Blocked: 4 });"),
    'client severity rank literal present');

  // The client rank must mirror the real evaluator's worstStatus() rank.
  const evaluatorSource = readFileSync(new URL('../../../packages/shall-product/src/releaseProvenance.js', import.meta.url), 'utf8');
  const evaluatorRank = { Verified: 0, Limited: 1, Unknown: 2, Mismatched: 3, Blocked: 4 };
  assert.ok(/const STATUS_RANK = Object\.freeze\(\{[\s\S]*?Verified: 0,[\s\S]*?Blocked: 4,/.test(evaluatorSource),
    'evaluator STATUS_RANK still has Verified 0 < Limited 1 < Unknown 2 < Mismatched 3 < Blocked 4');
  const h = createHarness();
  assert.deepEqual(h.api.v7ReleaseWorstStatus([]), 'Verified', 'empty worst() mirrors the evaluator default Verified');
  for (const a of V7_RELEASE_STATUSES) {
    assert.equal(h.api.v7ReleaseWorstStatus([a]), a);
    for (const b of V7_RELEASE_STATUSES) {
      assert.equal(h.api.v7ReleaseWorstStatus([a, b]), worstOf([a, b]), `worst(${a},${b})`);
    }
  }
  for (const [status, rank] of Object.entries(evaluatorRank)) assert.equal(V7_RELEASE_STATUS_RANK[status], rank);

  // The one release call site stays a constant-path GET (no query/body input).
  const calls = CLIENT_SOURCE.match(/api\(V7_CONTROLS\.releaseProvenancePath[^)]*\)/g) || [];
  assert.deepEqual(calls, ['api(V7_CONTROLS.releaseProvenancePath)'], 'the single release request call site is unchanged');
  const viewStart = CLIENT_SOURCE.indexOf('function v7ReleaseViewHtml(');
  const viewEnd = CLIENT_SOURCE.indexOf('function v7ReleaseSectionHtml(', viewStart);
  assert.ok(viewStart > 0 && viewEnd > viewStart, 'release view/section boundaries found');
  const viewSource = CLIENT_SOURCE.slice(viewStart, viewEnd);
  assert.equal(/<button\b|<form\b|<input\b|<select\b|<textarea\b|<a\b/i.test(viewSource), false,
    'the verdict template still has no action control');
  assert.ok(STYLE_SOURCE.split('\n').filter((line) => line.includes('v7-release')).length >= 8, 'release styles unchanged in count');

  // The W468 fix is a validator-only change: no new request/write surface.
  assert.equal((CLIENT_SOURCE.match(/V7_CONTROLS\.releaseProvenancePath/g) || []).length, 1,
    'the release path constant is referenced exactly once (the single api() call)');
});

test('W477 payload matrix — every expected-accept payload is accepted unchanged and renders its own consistent verdict', () => {
  const h = createHarness();
  const summary = summarizeMatrix();
  assert.deepEqual(summary.failures, [], `matrix acceptance failures: ${JSON.stringify(summary.failures)}`);
  assert.equal(summary.total, MATRIX.length);
  assert.ok(summary.expectedAccept >= 12, 'valid baseline coverage is broad');
  assert.ok(summary.expectedReject >= 50, 'forged/inconsistent coverage is broad');

  for (const entry of EXPECTED_ACCEPT) {
    const result = checkPayload(h.api, entry.payload);
    assert.equal(result.error, undefined, `accepted: ${entry.id}`);
    assert.deepEqual(result.value, entry.payload, `accepted value is the payload unchanged: ${entry.id}`);
  }

  // Real source-checkout baseline: Unknown/false, 8 checks, only database
  // Verified, 7 remedies, 7 unknown checks, text not colour-only.
  const source = sourcePayload();
  const sourceResult = checkPayload(h.api, source);
  assert.equal(sourceResult.error, undefined);
  const sourceHtml = h.api.v7ReleaseViewHtml(source);
  assert.ok(sourceHtml.includes('data-v7release-status="Unknown"'));
  assert.ok(sourceHtml.includes('data-v7release-verified="false"'));
  assert.ok(sourceHtml.includes('data-v7release-runtime-kind="source-checkout"'));
  assert.equal((sourceHtml.match(/data-v7release-check="/g) || []).length, 8, '8 checks render');
  assert.ok(sourceHtml.includes('data-v7release-check="database" data-v7release-check-status="Verified" data-v7release-check-ok="true"'));
  for (const id of CHECK_IDS) {
    if (id === 'database') continue;
    assert.ok(sourceHtml.includes(`data-v7release-check="${id}" data-v7release-check-status="Unknown" data-v7release-check-ok="false"`), `${id} Unknown/ok:false`);
  }
  assert.equal((sourceHtml.match(/data-v7release-status-badge="Verified"/g) || []).length, 1, 'only the database check badge is Verified');
  assert.ok(sourceHtml.includes('Checks Verified</span><strong>1 of 8</strong>'));
  assert.ok(sourceHtml.includes('Not verified'));
  assert.equal(sourceHtml.includes('Verified by server'), false);
  assert.equal((sourceHtml.match(/data-v7release-remedy=/g) || []).length, 7, '7 remedies rendered');
  assert.ok(sourceHtml.includes('A source checkout can never be Verified.'), 'honesty copy present');

  // Pure packaged Verified/true: all 8 checks Verified/ok true, exactMatch and
  // receipt true, top-level and report agree -> accepted and paints Verified.
  const packaged = packagedPayload('Verified');
  const packagedResult = checkPayload(h.api, packaged);
  assert.equal(packagedResult.error, undefined, 'consistent packaged Verified/true accepted');
  const packagedHtml = h.api.v7ReleaseViewHtml(packaged);
  assert.ok(packagedHtml.includes('data-v7release-status="Verified"'));
  assert.ok(packagedHtml.includes('data-v7release-verified="true"'));
  assert.ok(packagedHtml.includes('data-v7release-runtime-kind="packaged"'));
  assert.equal((packagedHtml.match(/data-v7release-check-status="Verified" data-v7release-check-ok="true"/g) || []).length, 8);
  assert.ok(packagedHtml.includes('Checks Verified</span><strong>8 of 8</strong>'));
  assert.ok(packagedHtml.includes('Verified by server'));
  assert.equal((packagedHtml.match(/data-v7release-status-badge="Verified"/g) || []).length, 10, '8 check badges + top status + report status');

  // Non-Verified consistent aggregate: a Limited worst check must not paint
  // the top-level as Verified.
  const limitedHtml = h.api.v7ReleaseViewHtml(packagedPayload('Limited'));
  assert.ok(limitedHtml.includes('data-v7release-status="Limited"'));
  assert.ok(limitedHtml.includes('data-v7release-verified="false"'));
  assert.ok(limitedHtml.includes('Not verified'));

  // Contradiction-capped packaged Verified: the effective top-level is
  // Mismatched/false while the raw evaluator report stays Verified/true.
  const capped = cappedFromVerified([{ code: 'signing_claim_conflict' }]);
  assert.equal(checkPayload(h.api, capped).error, undefined);
  const cappedHtml = h.api.v7ReleaseViewHtml(capped);
  assert.ok(cappedHtml.includes('data-v7release-status="Mismatched"'));
  assert.ok(cappedHtml.includes('data-v7release-verified="false"'));
  assert.ok(cappedHtml.includes('data-v7release-kpi="report"'));
  assert.equal(cappedHtml.includes('Verified by server'), false, 'capped verdict is not painted as verified by server');
  assert.ok(cappedHtml.includes('Contradictions reported (1).'));
});

test('W477 payload matrix — forged nested report, ok/status mismatch, non-worst report, missing Verified evidence, contradiction-cap violation and top-level inconsistency are all refused', () => {
  const h = createHarness();
  const summary = summarizeMatrix();
  assert.deepEqual(summary.failures, [], `matrix rejection failures: ${JSON.stringify(summary.failures)}`);

  let acceptedForged = 0;
  const offending = [];
  for (const entry of EXPECTED_REJECT) {
    const result = checkPayload(h.api, entry.payload);
    if (!result.error) { acceptedForged += 1; offending.push(entry.id); continue; }
    assert.equal(result.error.kind, 'invalid', `${entry.id}: error kind invalid`);
    assert.equal(result.error.code, 'ui/unexpected-shape', `${entry.id}: error code ui/unexpected-shape`);
    assert.equal(result.value, undefined, `${entry.id}: rejected payload is not returned`);
  }
  assert.equal(acceptedForged, 0, `forged/inconsistent payloads accepted: ${JSON.stringify(offending)}`);

  // Coverage assertions: each required class is exercised by at least one
  // rejected row, and each has explicit expected counts.
  for (const group of ['forged-nested-report', 'check-ok-status', 'report-worst', 'verified-evidence', 'contradiction-cap', 'top-level-verdict']) {
    const rows = MATRIX.filter((entry) => entry.group === group);
    assert.ok(rows.length >= 8, `${group} has broad coverage`);
    assert.ok(rows.every((row) => row.expect === 'reject'), `${group} rows are all expected-reject`);
    assert.deepEqual(rows.filter((row) => checkPayload(h.api, row.payload).error === undefined).map((row) => row.id), [],
      `${group} rows are all refused`);
  }
  for (const group of ['runtime-kind-and-check-identity']) {
    const rows = MATRIX.filter((entry) => entry.group === group);
    assert.equal(rows.length, 4, `${group} covers both W477 lows`);
    assert.ok(rows.every((row) => row.expect === 'reject'), `${group} rows are all expected-reject`);
    assert.deepEqual(rows.filter((row) => checkPayload(h.api, row.payload).error === undefined).map((row) => row.id), [],
      `${group} rows are all refused`);
  }
  for (const sentinel of [
    'W454-F1-source-top-Unknown-false-report-Verified-true-all-checks-Verified',
    'source-Unknown-check-ok-true',
    'source-Verified-database-check-ok-false',
    'packaged-all-checks-Verified-report-Unknown',
    'packaged-report-Verified-one-check-Unknown',
    'packaged-Verified-true-exactCandidateMatch-false',
    'packaged-Verified-true-testReceiptVerified-false',
    'capped-report-top-stays-Verified-true',
    'capped-report-top-Mismatched-true',
    'source-contradiction-top-Mismatched-false',
    'packaged-top-Verified-true-report-Blocked-false',
    'source-top-Verified-true-report-Unknown-false',
    'unverified-package-Verified-no-contradiction',
    'packaged-Verified-zero-checks',
    'packaged-Verified-duplicate-check-ids',
  ]) {
    assert.ok(EXPECTED_REJECT.some((entry) => entry.id === sentinel), `sentinel row present: ${sentinel}`);
  }

  // No rejected payload renders anything (defense in depth: the error branch
  // clears the view before rendering, so even a non-checked renderer cannot
  // paint stale content here).
  const sourceHtml = h.api.v7ReleaseViewHtml(sourcePayload());
  assert.ok(sourceHtml.includes('data-v7release-view="1"'));
});

test('W477 state machine — every rejected payload class fails closed: one exact GET, no view/badges/stale text, invalid alert, then a later real payload recovers', async () => {
  const h = createHarness();
  h.setResponse(sourcePayload());
  assert.equal(await h.api.loadSettingsV7Release(), true, 'real source payload loads first');
  const before = h.api.v7ReleaseSectionHtml();
  assert.ok(before.includes('data-v7release-view="1"'));
  assert.ok(before.includes('signing_state_unknown'), 'the real source check text is on screen before the forgery');
  assert.ok(before.includes('data-v7release-check="database" data-v7release-check-status="Verified" data-v7release-check-ok="true"'));

  for (const entry of EXPECTED_REJECT) {
    // Re-establish a valid live view for each case, so stale-content clearing
    // is proven every time.
    h.setResponse(sourcePayload());
    assert.equal(await h.api.loadSettingsV7Release(), true, `${entry.id}: valid view re-established`);
    assert.ok(h.api.v7ReleaseSectionHtml().includes('data-v7release-view="1"'));

    h.setResponse(entry.payload);
    const callsBefore = h.fetchCalls.length;
    assert.equal(await h.api.loadSettingsV7Release(), false, `${entry.id}: forged payload not loaded`);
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
    assert.ok(html.includes('data-v7-error-kind="invalid"'), `${entry.id}: invalid kind in DOM`);
    assert.match(html, /Unexpected runtime response/, `${entry.id}: alert copy`);
    assert.ok(html.includes('Check release provenance'), `${entry.id}: control back to initial label`);
    assert.equal(html.includes('data-v7release-view="1"'), false, `${entry.id}: no verdict view`);
    assert.equal(html.includes('data-v7release-status-badge'), false, `${entry.id}: no badge`);
    assert.equal(html.includes('data-v7release-check='), false, `${entry.id}: no check row`);
    assert.equal(html.includes('Checks Verified'), false, `${entry.id}: no checks KPI`);
    assert.equal(html.includes('Evaluator report status'), false, `${entry.id}: no report KPI`);
    assert.equal(html.includes('Verified by server'), false, `${entry.id}: no qualification claim`);
    assert.equal(html.includes('signing_state_unknown'), false, `${entry.id}: stale check text cleared`);
    assert.equal(html.includes('Captured at'), false, `${entry.id}: stale timestamp cleared`);
  }

  // Recovery after the last rejected payload.
  h.setResponse(sourcePayload());
  assert.equal(await h.api.loadSettingsV7Release(), true, 'a later real payload recovers');
  const recovered = h.api.v7ReleaseSectionHtml();
  assert.ok(recovered.includes('data-v7release-view="1"'));
  assert.ok(recovered.includes('data-v7release-status="Unknown" data-v7release-verified="false" data-v7release-runtime-kind="source-checkout"'));
  assert.equal(recovered.includes('Unexpected runtime response'), false);
  assert.ok(recovered.includes('Checks Verified</span><strong>1 of 8</strong>'));
  assert.equal(h.api.settingsV7Ui.releaseError, null);
});

test('W477 non-owner gate — a signed-in non-owner still gets no release view and the validator is never reached', async () => {
  const h = createHarness();
  h.setResponse(sourcePayload());
  assert.equal(await h.api.loadSettingsV7Release(), true);
  assert.ok(h.api.v7ReleaseSectionHtml().includes('data-v7release-view="1"'));

  const auth = h.api.state.auth;
  const beforePhase = auth.phase;
  const beforeUser = auth.user;
  auth.phase = 'signed_in';
  auth.user = { isInstanceOwner: false };
  h.setResponse(packagedPayload('Verified'));
  const callsBefore = h.fetchCalls.length;
  assert.equal(await h.api.loadSettingsV7Release(), false, 'non-owner read is refused before any fetch');
  assert.equal(h.fetchCalls.length, callsBefore, 'non-owner sends zero release requests');
  assert.equal(h.api.settingsV7Ui.release, null, 'non-owner state has no release view');
  assert.equal(h.api.settingsV7Ui.releaseError, null, 'non-owner state has no release error');
  auth.phase = beforePhase;
  auth.user = beforeUser;
});

test('W477 pre-fix sensitivity — the same rejected matrix is accepted by the b6d4f358^ validator for the W468 boundary classes, and rejected after', (t) => {
  const preFixSource = readPreFixSource();
  if (!preFixSource) { t.skip('pre-fix v3-client.js not available from git history'); return; }
  assert.ok(!preFixSource.includes('const derivedVerified = raw.report.verified === true && raw.contradictions.length === 0;'),
    'pre-fix source really predates the W468 invariants');
  const pre = summarizeMatrix(preFixSource);
  const post = summarizeMatrix();
  assert.equal(pre.allPass, false, 'the pre-fix validator fails the forged matrix');
  assert.deepEqual(post.failures, [], 'the fixed validator passes the matrix');
  const preAcceptedRejected = pre.rows.filter((row) => row.expected === 'reject' && row.accepted);
  assert.ok(preAcceptedRejected.length >= 10,
    `pre-fix sensitivity: expected many forged rows accepted before the fix, got ${preAcceptedRejected.length}`);

  // Required pre-fix failures: each W468 class has at least one payload the
  // old validator accepted, and the exact W454-F1 nested forgery is one.
  const preAcceptedIds = new Set(preAcceptedRejected.map((row) => row.id));
  assert.ok(preAcceptedIds.has('W454-F1-source-top-Unknown-false-report-Verified-true-all-checks-Verified'),
    'W454-F1 nested-report forgery was accepted before the fix');
  for (const [label, sentinel] of [
    ['check.ok/status mismatch', 'source-Unknown-check-ok-true'],
    ['report.status not worst', 'packaged-all-checks-Verified-report-Unknown'],
    ['verified without exactCandidateMatch', 'packaged-Verified-true-exactCandidateMatch-false'],
    ['verified without testReceiptVerified', 'packaged-Verified-true-testReceiptVerified-false'],
    ['contradiction cap missing', 'capped-report-top-stays-Verified-true'],
    ['top-level status mismatch', 'packaged-top-Verified-true-report-Blocked-false'],
  ]) {
    assert.ok(preAcceptedIds.has(sentinel), `pre-fix accepted the ${label} sentinel: ${sentinel}`);
  }
  // Every row that was accepted pre-fix is now rejected (no widening of
  // acceptance): a payload the pre-fix validator refused must still be refused.
  for (const row of pre.rows.filter((r) => r.expected === 'reject' && !r.accepted)) {
    const fixed = post.rows.find((r) => r.id === row.id);
    assert.equal(fixed.accepted, false, `pre-fix rejection preserved: ${row.id}`);
  }
  // Rows that were already rejected pre-fix (shape/type/top-level source
  // guards) are rejected both before and after.
  const stillRejectedBefore = pre.rows.filter((r) => r.expected === 'reject' && !r.accepted).length;
  assert.equal(pre.rows.filter((r) => r.expected === 'reject').length, preAcceptedRejected.length + stillRejectedBefore);

  // Diagnostics are visible in the spec reporter when --test-reporter=spec is used.
  t.diagnostic(`W477 pre-fix sensitivity: ${preAcceptedRejected.length} of ${pre.expectedReject} expected-reject rows were ACCEPTED by the pre-fix validator; ${pre.expectedReject - preAcceptedRejected.length} were already rejected; all ${post.expectedReject} are rejected after the fix.`);
  t.diagnostic(`W477 pre-fix-accepted ids: ${preAcceptedRejected.map((row) => row.id).join(', ')}`);
});

test('W499 low cleanup — former W477 residual shapes are refused; a capped unverified package and unique check sets stay accepted', (t) => {
  const h = createHarness();

  // A. W477-O1: an unverified-package claiming Verified/true with no
  //    contradictions is refused. The real adapter always records
  //    help_packaging_unverified for this runtimeKind, which caps the
  //    effective verdict at Mismatched/false.
  const unverified = packagedPayload('Verified');
  unverified.runtimeKind = 'unverified-package';
  const unverifiedResult = checkPayload(h.api, unverified);
  assert.equal(unverifiedResult.error?.kind, 'invalid', 'unverified-package Verified/true without the packaging contradiction is refused');
  assert.equal(unverifiedResult.error?.code, 'ui/unexpected-shape');
  const unrelated = clone(unverified);
  unrelated.contradictions = [{ code: 'signing_claim_conflict' }];
  unrelated.status = 'Mismatched'; unrelated.verified = false;
  assert.equal(checkPayload(h.api, unrelated).error?.kind, 'invalid', 'an unrelated contradiction does not substitute for help_packaging_unverified');
  const capped = clone(unverified);
  capped.contradictions = [{ code: 'help_packaging_unverified', reason: null }];
  capped.status = 'Mismatched'; capped.verified = false;
  const cappedResult = checkPayload(h.api, capped);
  assert.equal(cappedResult.error, undefined, 'the real adapter-shaped capped unverified package is still accepted');
  assert.equal(cappedResult.value.status, 'Mismatched');
  assert.equal(cappedResult.value.verified, false);
  const cappedHtml = h.api.v7ReleaseViewHtml(capped);
  assert.ok(cappedHtml.includes('Contradictions reported (1).'));
  assert.equal(cappedHtml.includes('Verified by server'), false, 'a capped unverified package never paints a release qualification');

  // B. W477-O2: zero checks and duplicate check ids are refused even when the
  //    rest of the report would agree on Verified/true.
  const zeroChecks = packagedPayload('Verified');
  zeroChecks.report.checks = [];
  zeroChecks.report.remedies = [];
  assert.equal(checkPayload(h.api, zeroChecks).error?.kind, 'invalid', 'packaged Verified with zero checks is refused');
  const duplicateChecks = packagedPayload('Verified');
  duplicateChecks.report.checks[1].id = duplicateChecks.report.checks[0].id;
  assert.equal(checkPayload(h.api, duplicateChecks).error?.kind, 'invalid', 'duplicate check ids are refused');
  const oneCheck = packagedPayload('Verified');
  oneCheck.report.checks = [oneCheck.report.checks[0]];
  oneCheck.report.remedies = [];
  assert.equal(checkPayload(h.api, oneCheck).error, undefined, 'one unique check is the accepted lower bound (>=1, not exactly 8/9)');

  t.diagnostic('W499 low cleanup: W477-O1 unverified-package+Verified without help_packaging_unverified, W477-O2 zero checks and duplicate check ids are refused; a capped unverified package with the real contradiction and >=1 unique check are accepted.');
});

// ---------------------------------------------------------------------------
// 4. Opt-in real Chromium gate (real temp runtime + loopback IdP + owner).
//    The helper block below is local to this file; it does not import or call
//    the w439 / w454 tests.
// ---------------------------------------------------------------------------

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

async function settleNetwork(target, timeout = 5000) {
  try { await target.waitForLoadState('networkidle', { timeout }); } catch { /* bounded best effort */ }
}

function cookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), raw: line };
  }
  return null;
}

async function nodeSignIn(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `node start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = cookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'node start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `node IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `node callback failed: ${await callbackRes.clone().text()}`);
  const session = cookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'node callback must set a session cookie');
  return `shall_web_session=${session.value}`;
}

async function linkAccount(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const { AccountMigrationService } = await import('../../../packages/shall-product/src/accountMigration.js');
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w454-p010-validation-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: AUTH_ISSUER, subject, idempotencyKey: `w454-p010-validation-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w454-p010-validation-verified-identity' } });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run('o_w454_p010_second', owner.tenant_id, 'W454 P010 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run('u_w454_p010_second', owner.tenant_id, 'w454-p010-second@example.invalid', SECOND_DISPLAY_NAME, 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run('o_w454_p010_second', 'u_w454_p010_second', 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run('w_w454_p010_second', 'o_w454_p010_second', 'W454 P010 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run('p_w454_p010_second', 'w_w454_p010_second', 'W454 P010 Second Project', 'greenfield', 'active');
  return 'u_w454_p010_second';
}

// In-page independent accessibility collector over the Release Provenance
// section only. Contrast = WCAG AA relative luminance over alpha-composited
// ancestor backgrounds (light + dark measured separately); targets = rendered
// interactive controls (24 px minimum, 44 px advisory); aria references must
// resolve; heading levels, duplicate ids, accessible names, text badges.
async function collectReleaseA11y(page) {
  return page.evaluate(() => {
    const root = document.querySelector('[data-v7-section="release"]');
    if (!root) return { missing: true };
    const round = (n) => Math.round(n * 100) / 100;
    const shown = (el) => {
      if (!el || !el.isConnected) return false;
      if (el.closest && el.closest('[hidden]')) return false;
      if (el.closest && el.closest('[inert]')) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const escSel = (s) => ((window.CSS && CSS.escape) ? CSS.escape(s) : String(s));
    const cssPath = (el) => {
      if (!el || el.nodeType !== 1) return '';
      if (el.id) return '#' + escSel(el.id);
      const parts = [];
      let cur = el; let depth = 0;
      while (cur && cur.nodeType === 1 && depth < 5) {
        if (cur.id) { parts.unshift('#' + escSel(cur.id)); break; }
        let part = cur.tagName.toLowerCase();
        const cls = [...cur.classList].filter((c) => !/^(is-|has-)/.test(c)).slice(0, 3);
        if (cls.length) part += '.' + cls.map(escSel).join('.');
        const parent = cur.parentElement;
        if (parent) {
          const peers = [...parent.children].filter((p) => p.tagName === cur.tagName);
          if (peers.length > 1) part += ':nth-of-type(' + (peers.indexOf(cur) + 1) + ')';
        }
        parts.unshift(part);
        cur = cur.parentElement; depth += 1;
      }
      return parts.join(' > ');
    };
    const textOf = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    const parseColor = (s) => {
      if (!s) return null;
      let m = String(s).match(/rgba?\(([^)]+)\)/);
      if (m) {
        const a = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
        if (a.length >= 3) return { r: a[0], g: a[1], b: a[2], a: a.length > 3 ? a[3] : 1 };
      }
      m = String(s).match(/color\(srgb\s+([^)]+)\)/);
      if (m) {
        const a = m[1].split(/[ /]+/).filter(Boolean).map(Number);
        if (a.length >= 3) return { r: a[0] * 255, g: a[1] * 255, b: a[2] * 255, a: a.length > 3 ? a[3] : 1 };
      }
      return null;
    };
    const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
    const over = (top, bot) => ({ r: top.r * top.a + bot.r * (1 - top.a), g: top.g * top.a + bot.g * (1 - top.a), b: top.b * top.a + bot.b * (1 - top.a), a: 1 });
    const ratioOf = (a, b) => { const l1 = lum(a); const l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
    const backgroundOf = (el) => {
      const chain = []; for (let n = el; n && n.nodeType === 1; n = n.parentElement) chain.push(n);
      let bg = { r: 255, g: 255, b: 255, a: 1 };
      for (let i = chain.length - 1; i >= 0; i -= 1) {
        const b = parseColor(getComputedStyle(chain[i]).backgroundColor);
        if (b && b.a > 0) bg = over(b, bg);
      }
      return bg;
    };

    let checked = 0;
    const failures = [];
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (!shown(el)) continue;
      if (el.closest('.sr-only') || el.classList.contains('sr-only')) continue;
      const cs = getComputedStyle(el);
      const direct = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue.trim()).join(' ').trim();
      if (!direct) continue;
      const r0 = el.getBoundingClientRect();
      if (r0.width < 2 || r0.height < 2) continue;
      const fg0 = parseColor(cs.color); if (!fg0) continue;
      const bg = backgroundOf(el);
      const fg = fg0.a < 1 ? over(fg0, bg) : fg0;
      const ratio = ratioOf(fg, bg);
      const fontSize = parseFloat(cs.fontSize) || 16;
      const fontWeight = Number(cs.fontWeight) || 400;
      const large = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
      const need = large ? 3 : 4.5;
      checked += 1;
      if (ratio + 1e-9 < need) {
        failures.push({
          selector: cssPath(el), tag: el.tagName.toLowerCase(), text: direct.slice(0, 80),
          ratio: round(ratio), need, fontSize, fontWeight, color: cs.color,
          background: 'rgb(' + Math.round(bg.r) + ',' + Math.round(bg.g) + ',' + Math.round(bg.b) + ')',
        });
      }
    }

    const accName = (el) => {
      const aria = (el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
      if (aria) return aria;
      const lb = el.getAttribute('aria-labelledby');
      if (lb) {
        const txt = lb.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
        if (txt) return txt;
      }
      if (el.labels && el.labels.length) {
        const txt = [...el.labels].map((l) => l.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
        if (txt) return txt;
      }
      const own = textOf(el);
      if (own) return own;
      const title = (el.getAttribute('title') || '').trim();
      if (title) return title;
      const ph = (el.getAttribute('placeholder') || '').trim();
      if (ph) return ph;
      return '';
    };
    const interactiveSelector = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="switch"], [role="link"], [role="combobox"], [role="textbox"], [contenteditable="true"]';
    const interactives = [...new Set([...root.querySelectorAll(interactiveSelector)])].filter(shown);
    const nameless = interactives.filter((el) => !accName(el)).map((el) => ({ selector: cssPath(el), tag: el.tagName.toLowerCase(), html: el.outerHTML.slice(0, 200) }));

    const targets = { checked: 0, disabledSkipped: 0, under24: [], under44Count: 0, under44: [], items: [], minWidth: null, minHeight: null };
    for (const el of interactives) {
      const disabled = el.disabled === true || el.getAttribute('aria-disabled') === 'true';
      if (disabled) { targets.disabledSkipped += 1; continue; }
      const r = el.getBoundingClientRect();
      targets.checked += 1;
      const w = Math.round(r.width * 10) / 10; const h = Math.round(r.height * 10) / 10;
      targets.minWidth = targets.minWidth === null ? w : Math.min(targets.minWidth, w);
      targets.minHeight = targets.minHeight === null ? h : Math.min(targets.minHeight, h);
      const item = {
        selector: cssPath(el), tag: el.tagName.toLowerCase(), name: (accName(el) || '').slice(0, 80),
        width: w, height: h, id: el.id || null,
        helpTrigger: el.getAttribute('data-help-trigger'), className: typeof el.className === 'string' ? el.className.slice(0, 80) : '',
        text: textOf(el).slice(0, 80),
      };
      targets.items.push(item);
      if (w < 24 || h < 24) targets.under24.push(item);
      if (w < 44 || h < 44) { targets.under44Count += 1; if (targets.under44.length < 30) targets.under44.push(item); }
    }

    const vw = window.innerWidth;
    const view = document.querySelector('#v3-view');
    const overflow = {
      innerWidth: vw, innerHeight: window.innerHeight,
      docScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      viewScrollWidth: view ? view.scrollWidth : null,
      viewClientWidth: view ? view.clientWidth : null,
      horizontalOverflow: document.documentElement.scrollWidth > vw + 1
        || (view ? view.scrollWidth > view.clientWidth + 1 : false),
      offenders: [],
    };
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (!shown(el)) continue;
      if (el.closest('.sr-only')) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > vw + 1 || r.left < -1)) {
        overflow.offenders.push({ selector: cssPath(el), tag: el.tagName.toLowerCase(), left: Math.round(r.left), right: Math.round(r.right) });
        if (overflow.offenders.length >= 12) break;
      }
    }

    const unresolvedRefs = [];
    for (const el of [root, ...root.querySelectorAll('*')]) {
      for (const attr of ['aria-labelledby', 'aria-describedby']) {
        const value = el.getAttribute(attr);
        if (!value) continue;
        for (const id of value.split(/\s+/).filter(Boolean)) {
          const target = document.getElementById(id);
          if (!target) unresolvedRefs.push({ attr, id, from: cssPath(el) });
          else if (attr === 'aria-labelledby' && !(target.textContent || '').trim()) unresolvedRefs.push({ attr, id, from: cssPath(el), empty: true });
        }
      }
    }
    const idCounts = new Map();
    for (const el of root.querySelectorAll('[id]')) idCounts.set(el.id, (idCounts.get(el.id) || 0) + 1);
    const duplicateIds = [...idCounts.entries()].filter(([, count]) => count > 1).map(([id, count]) => ({ id, count }));
    const headings = [...root.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(shown)
      .map((h) => ({ level: Number(h.tagName[1]), text: textOf(h).slice(0, 100), id: h.id || null }));

    const rootsLabelId = root.getAttribute('aria-labelledby');
    const buttons = [...root.querySelectorAll('button, [role="button"], a[href]')].filter(shown).map((el) => ({
      id: el.id || null, tag: el.tagName.toLowerCase(), type: el.getAttribute('type'),
      text: textOf(el).slice(0, 80), ariaLabel: el.getAttribute('aria-label') || null,
      helpTrigger: el.getAttribute('data-help-trigger'), ariaDisabled: el.getAttribute('aria-disabled'),
      width: Math.round(el.getBoundingClientRect().width * 10) / 10,
      height: Math.round(el.getBoundingClientRect().height * 10) / 10,
    }));

    return {
      missing: false,
      theme: document.documentElement.dataset.theme || null,
      lang: document.documentElement.lang || null,
      dir: document.documentElement.dir || 'ltr',
      rootDirection: getComputedStyle(root).direction,
      rootTextColor: getComputedStyle(root).color,
      rootLabelId: rootsLabelId,
      rootLabelText: rootsLabelId ? (document.getElementById(rootsLabelId)?.textContent || '').trim() : '',
      sectionRole: root.tagName.toLowerCase(),
      contrast: { checked, failureCount: failures.length, failures: failures.slice(0, 20) },
      nameless,
      targets,
      overflow,
      unresolvedRefs,
      duplicateIds,
      headings,
      buttons,
      detailsCount: root.querySelectorAll('details').length,
      detailsOpenCount: root.querySelectorAll('details[open]').length,
      detailsSummaries: [...root.querySelectorAll('details > summary')].filter(shown).map((el) => textOf(el).slice(0, 100)),
      statusBadges: [...root.querySelectorAll('[data-v7release-status-badge]')].map((el) => el.textContent.trim()),
      viewButtons: root.querySelectorAll('[data-v7release-view="1"] button, [data-v7release-view="1"] [role="button"], [data-v7release-view="1"] a[href], [data-v7release-view="1"] input, [data-v7release-view="1"] select, [data-v7release-view="1"] textarea, [data-v7release-view="1"] form').length,
      liveRegions: [...root.querySelectorAll('[role="status"], [role="alert"], [aria-live]')].map((el) => ({ role: el.getAttribute('role'), text: textOf(el).slice(0, 120) })),
    };
  });
}


const AUTH_CLIENT_ID = '1234567890-w477p010.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w477-p010-nested-forgery-validation-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'W477 P010 Nested Forgery Audit Owner';
const SECOND_DISPLAY_NAME = 'W477 P010 Nested Forgery Audit Second';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w477-p010-owner', email: 'w477-p010-owner@example.invalid',
  email_verified: true, name: OWNER_DISPLAY_NAME,
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w477-p010-second', email: 'w477-p010-second@example.invalid',
  email_verified: true, name: SECOND_DISPLAY_NAME,
});
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

test('V7.1 P0-10 independent nested-forgery validation — real Chromium + temp runtime + loopback owner: one exact on-demand GET, real source Unknown/false 8 checks/7 remedies, W454-F1 forged nested report + other forged classes all → invalid alert / 0 badges / no stale, real recovers, pure packaged Verified accepted, non-owner zero requests, prior Release UI flow/a11y unchanged, no external network', { skip: SKIP, timeout: 600000 }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : DEFAULT_EVIDENCE;
  const screenshotDir = SCREENSHOT_DIR_RAW
    ? resolve(process.cwd(), SCREENSHOT_DIR_RAW)
    : join(tmpdir(), 'w477-p010-release-nested-forgery-validation');
  mkdirSync(dirname(evidencePath), { recursive: true });
  mkdirSync(screenshotDir, { recursive: true });

  let testedCommit = COMMIT_RAW || null;
  if (!testedCommit) {
    try { testedCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT }).toString().trim(); } catch { testedCommit = null; }
  }

  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const matrix = summarizeMatrix();
  const preFixSource = readPreFixSource();
  const preFix = preFixSource ? summarizeMatrix(preFixSource) : null;

  const evidence = {
    schema: 'shall.v7.p010.release-ui-nested-forgery-validation.evidence.v1',
    id: 'v7-p010-release-ui-nested-forgery-validation-2026-12-23',
    kind: 'v7-p010-release-ui-nested-forgery-independent-validation',
    task: 'SW-477/P0-10/H05/R05',
    worker: 'w477-release-forgery-audit',
    branch: 'swarm/v7-p010-release-ui-nested-forgery-validation',
    baseCommit: 'b93e035b1aee61d46d9322d8727f34b4bb68caad',
    fixCommit: W468_FIX_COMMIT,
    w468FixParent: '25413db8c6b7c12309c0b7ef49a54181be4e720f',
    testedCommit: testedCommit || null,
    asOf: null,
    timezone: 'Asia/Dubai',
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    envGate: 'SHALL_V7_P010_RELEASE_UI_NESTED_FORGERY_VALIDATION=1',
    evidenceLabel: 'INDEPENDENT_FIXTURE_TESTED — matrix over the real v3-client.js source + temp runtime + loopback IdP + real headless Chromium; source checkout Unknown/verified:false; not a release qualification',
    startedAt,
    finishedAt: null,
    ok: false,
    browser: null,
    screenshots: [],
    runtime: {
      mode: 'createApp temp in-memory SQLite through all migrations + fresh temp dataDir + dynamic loopback port + gated loopback test IdP',
      port: null,
    },
    route: { path: RELEASE_PATH, method: 'GET' },
    matrix: {
      total: matrix.total,
      expectedAccept: matrix.expectedAccept,
      expectedReject: matrix.expectedReject,
      allPass: matrix.allPass,
      failures: matrix.failures,
      byGroup: matrix.byGroup,
      rows: matrix.rows,
    },
    preFixSensitivity: preFix ? {
      available: true,
      fixCommit: W468_FIX_COMMIT,
      parent: '25413db8c6b7c12309c0b7ef49a54181be4e720f',
      expectedReject: preFix.expectedReject,
      acceptedByPreFixValidator: preFix.rows.filter((row) => row.expected === 'reject' && row.accepted).length,
      alreadyRejectedByPreFixValidator: preFix.rows.filter((row) => row.expected === 'reject' && !row.accepted).length,
      allExpectedRejectRefusedAfterFix: matrix.failures.length === 0,
      acceptedAfterFix: matrix.rows.filter((row) => row.expected === 'reject' && row.accepted).length,
      samplePreFixAccepted: preFix.rows
        .filter((row) => row.expected === 'reject' && row.accepted).slice(0, 12).map((row) => row.id),
    } : { available: false, note: 'pre-fix v3-client.js not available from local git history' },
    residualObservations: [
      {
        id: 'W477-O1', severity: 'low', status: 'fixed-in-w499', area: 'client payload validation (defense in depth)',
        title: 'unverified-package with a self-consistent all-Verified report/top-level is now refused without help_packaging_unverified',
        detail: 'The real adapter always records help_packaging_unverified (a contradiction) for runtimeKind unverified-package. W499 requires that contradiction, so the all-Verified form is refused while the real Mismatched/false capped form remains accepted.',
      },
      {
        id: 'W477-O2', severity: 'low', status: 'fixed-in-w499', area: 'client payload validation (defense in depth)',
        title: 'zero checks and duplicate check ids are now refused',
        detail: 'W499 requires at least one check and unique check ids. Actual honest payloads with 8 unique checks (9 with a dockPin check) stay accepted, as does any >=1 unique-check set with a consistent verdict.',
      },
    ],
    emulatedResponses: [
      { kind: 'emulated-forged-nested-report', how: 'Playwright context.route fulfill: real source payload with the nested report flipped to Verified/true + all checks Verified', why: 'W454-F1 fix gate' },
      { kind: 'emulated-forged-matrix-classes', how: 'Playwright context.route fulfill: check.ok mismatch, report-not-worst, verified-without-exact-match, top-level inconsistency, contradiction-cap violation, top-level source Verified, unverified-package without help_packaging_unverified, zero checks, duplicate check ids', why: 'validate the whole matrix and W499 low cleanup through the real browser state machine' },
      { kind: 'emulated-valid-packaged-verified', how: 'Playwright context.route fulfill: a self-consistent packaged Verified/true payload', why: 'control: no over-rejection; not a real packaged candidate' },
    ],
    checks: {},
    accessibility: {},
    findings: [],
    errors: null,
    limits: [
      'Matrix/default tests run in a Node VM over the real v3-client.js source; the live gate uses real headless Chromium over a real temp runtime and loopback IdP.',
      'The real temp runtime is a source checkout: status Unknown, verified:false. The forged payloads and the pure packaged Verified/true control are explicitly labelled Playwright-fulfilled emulated responses. No real packaged candidate, signature, notarization, installer or release GO exists in this audit.',
      'Headless Chromium viewport emulation only (1440x900 desktop, 390x844 mobile); no physical phone, native WKWebView, screen-reader certification or Arabic translation audit is claimed. RTL is a layout-direction check.',
      'Contrast is computed for visible direct text inside the Release Provenance section over alpha-composited solid ancestor backgrounds; text inside closed <details> is not measured. No screenshot pixel audit is claimed.',
      'No external network, real credential, real installer, codesign/notarytool, owner data or secret is used. The only origins contacted are 127.0.0.1 loopback.',
      'W499 changes v3-client.js validation for W477-O1/O2; it does not alter the prior W454-F1 fix or Release UI behavior. The original W477 validation slice made no source change.',
      'The pre-fix sensitivity row reads b6d4f358^:v3-client.js from local git history; skipped gracefully if the history is unavailable.',
      'The former residual boundary observations (W477-O1/O2) are now refused in v3-client.js; the authoritative source-checkout verdict stays Unknown/false and no release qualification is implied.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    evidence.asOf = new Date().toISOString();
    evidence.ok = evidence.ok === true;
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };

  const errors = {
    consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [],
    externalRequests: [], origins: [], releaseResponses: [],
  };
  evidence.errors = errors;

  let browser = null;
  let server = null;
  let runtime = null;
  let idp = null;
  let tempBase = null;
  let context = null;
  let context2 = null;
  const netHandlers = { owner: null, nonowner: null };

  const guardContext = async (ctx, label) => {
    await ctx.route('**/*', async (route) => {
      const req = route.request();
      const raw = req.url();
      let parsed = null;
      try { parsed = new URL(raw); } catch { /* non-URL scheme */ }
      if (!parsed || ['data:', 'blob:', 'about:'].includes(parsed.protocol)) return route.continue();
      if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
        errors.externalRequests.push({ label, url: raw });
        return route.abort('blockedbyclient');
      }
      if (!errors.origins.includes(parsed.origin)) errors.origins.push(parsed.origin);
      if (netHandlers[label]) {
        const handled = await netHandlers[label](route, parsed);
        if (handled) return;
      }
      return route.continue();
    });
  };

  try {
    browser = await chromium.launch({ headless: true });
    evidence.browser = { name: 'Chromium', version: browser.version(), headless: true, via: 'playwright-core' };
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w477-p010-nested-forgery-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    evidence.runtime.port = port;

    const { startLoopbackTestIdentityProvider } = await import('../../../packages/shall-product/src/authIdentity.js');
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID, clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`,
        users: [OWNER_USER, SECOND_USER], issuer: AUTH_ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }
    process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE; delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;
    process.env.SHALL_OWNER_EMAIL = 'w477-p010-owner@shall.test';
    process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

    const { createApp } = await import('../src/app.js');
    runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false, authTestIdp: idp });
    await linkAccount(runtime, { subject: OWNER_USER.sub });
    const secondUserId = createSecondAccount(runtime);
    await linkAccount(runtime, { subject: SECOND_USER.sub, ownerUserId: secondUserId });
    const { serve } = await import('@hono/node-server');
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    // ---- real node-level oracle: the owner payload the browser will render ----
    const ownerCookie = await nodeSignIn(runtime.app);
    const otherCookie = await nodeSignIn(runtime.app, { params: { test_user: '1' } });
    let apiRes = await runtime.app.request(`http://localhost${RELEASE_PATH}`, { headers: { cookie: ownerCookie } });
    assert.equal(apiRes.status, 200, await apiRes.clone().text());
    assert.equal(apiRes.headers.get('cache-control'), 'no-store');
    const realPayload = await apiRes.json();
    assert.equal(realPayload.schema, 'shall.releaseProvenanceRoute.v1');
    assert.equal(realPayload.readOnly, true);
    assert.equal(realPayload.runtimeKind, 'source-checkout');
    assert.equal(realPayload.status, 'Unknown');
    assert.equal(realPayload.verified, false);
    assert.equal(realPayload.report.status, 'Unknown');
    assert.equal(realPayload.report.verified, false);
    assert.equal(realPayload.report.checks.length, 8, 'real route report has 8 checks');
    assert.equal(realPayload.report.remedies.length, 7, 'real route report has 7 remedies');
    assert.equal(realPayload.report.checks.filter((c) => c.status === 'Verified' && c.ok === true).length, 1, 'real route has exactly one Verified check');
    assert.equal(realPayload.report.checks.find((c) => c.id === 'database').ok, true, 'database check is the Verified one');
    for (const record of ['installed', 'available', 'tested', 'testReceipt']) {
      assert.ok(realPayload.missing.records.includes(record), `real payload missing record ${record}`);
    }
    for (const field of ['build', 'commit', 'channel', 'artifactSha256', 'packageManifestSha256', 'effectiveFlags', 'signing']) {
      assert.ok(realPayload.missing.fields.running.includes(field), `real payload missing running field ${field}`);
    }
    apiRes = await runtime.app.request(`http://localhost${RELEASE_PATH}`, { headers: { cookie: otherCookie } });
    assert.equal(apiRes.status, 403, 'real signed-in non-owner is refused by the route');
    const forbidden = await apiRes.json();
    assert.equal(forbidden.code, 'authz/route-not-wired');
    assert.equal('report' in forbidden, false, '403 has no report');
    evidence.checks.realRoute = {
      ownerGet: 200,
      nonOwnerGet: 403,
      schema: realPayload.schema,
      runtimeKind: realPayload.runtimeKind,
      status: realPayload.status,
      verified: realPayload.verified,
      reportStatus: realPayload.report.status,
      reportVerified: realPayload.report.verified,
      checks: realPayload.report.checks.map((check) => ({ id: check.id, status: check.status, ok: check.ok })),
      remedyCount: realPayload.report.remedies.length,
      remedyKeys: realPayload.report.remedies.map((remedy) => `${remedy.checkId}:${remedy.code}`),
      missingRecords: realPayload.missing.records,
      missingRunningFields: realPayload.missing.fields.running,
      limitationsCount: realPayload.limitations.length,
    };

    // ---- owner browser context: track every request, block non-loopback ----
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await guardContext(context, 'owner');
    const page = await context.newPage();
    const releaseRequests = [];
    const v7Requests = [];
    let statusRequests = 0;
    page.on('request', (req) => {
      let u = null;
      try { u = new URL(req.url()); } catch { /* ignore */ }
      if (!u) return;
      if (u.pathname === RELEASE_PATH) {
        releaseRequests.push({ url: req.url(), pathname: u.pathname, search: u.search, method: req.method(), postData: req.postData() });
      }
      if (u.pathname.startsWith('/api/v1/v7/')) v7Requests.push({ pathname: u.pathname, search: u.search, method: req.method() });
      if (u.pathname === V7_STATUS_PATH) statusRequests += 1;
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.consoleErrors.push({ label: 'owner', text: msg.text(), url: (msg.location() && msg.location().url) || '' });
    });
    page.on('pageerror', (err) => errors.pageErrors.push({ label: 'owner', message: err.message }));
    page.on('response', (res) => {
      if (res.status() >= 400) errors.serverErrors.push({ label: 'owner', status: res.status(), url: res.url() });
      if (res.url() === `${base}${RELEASE_PATH}`) errors.releaseResponses.push({ status: res.status() });
    });
    page.on('requestfailed', (req) => errors.requestFailures.push({ label: 'owner', url: req.url(), failure: (req.failure() && req.failure().errorText) || '' }));

    const shot = async (name) => {
      await scrollReleaseIntoView();
      await page.screenshot({ path: join(screenshotDir, name) });
      evidence.screenshots.push(name);
    };
    const scrollReleaseIntoView = async () => {
      await page.evaluate(() => {
        const view = document.querySelector('#v3-view');
        const target = document.querySelector('[data-v7-section="release"]');
        if (view && target) {
          const previous = view.style.scrollBehavior;
          view.style.scrollBehavior = 'auto';
          view.scrollTop += target.getBoundingClientRect().top - view.getBoundingClientRect().top - 8;
          view.style.scrollBehavior = previous;
        }
        window.scrollTo(0, 0);
      });
      await liveSleep(150);
    };

    // ---- 1. real browser sign-in + boot (zero release requests) ----
    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('[data-auth-action="signin"]').click();
    await page.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
    }, null, { timeout: 30000 });
    await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), OWNER_DISPLAY_NAME, { timeout: 30000 });
    await settleNetwork(page);
    const zero = { afterBootSignIn: releaseRequests.length };
    assert.equal(zero.afterBootSignIn, 0, 'boot + real sign-in make zero release requests');

    // ---- 2. Settings open -> V7 Controls load -> nav: still zero ----
    await page.locator('#v3-account-gear').click();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'settings', null, { timeout: 20000 });
    await page.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('[data-settings-card="v7-controls"]', { state: 'attached', timeout: 30000 });
    await page.waitForSelector('#v3-settings-v7-body [data-v7-readiness-refresh]', { state: 'attached', timeout: 30000 });
    await settleNetwork(page);
    zero.afterSettingsOpenV7Load = releaseRequests.length;
    assert.equal(zero.afterSettingsOpenV7Load, 0, 'Settings open + pinned V7 load make zero release requests');

    await page.locator('[data-v7-settings-nav="v7-controls"]').click();
    await page.waitForFunction(() => document.activeElement?.id === 'v3-settings-v7-controls', null, { timeout: 10000 });
    await page.waitForSelector('[data-v7-section="release"]', { state: 'attached', timeout: 20000 });
    await settleNetwork(page);
    zero.afterNav = releaseRequests.length;
    assert.equal(zero.afterNav, 0, 'V7 nav makes zero release requests');

    // ---- 3. idle state before any owner read ----
    await scrollReleaseIntoView();
    await shot('w477-p010-release-nested-forgery-idle.png');
    const idle = await page.evaluate(() => ({
      view: Boolean(document.querySelector('[data-v7release-view="1"]')),
      empty: Boolean(document.querySelector('[data-v7release-empty="1"]')),
      button: Boolean(document.querySelector('[data-v7release-refresh]')),
      buttonLabel: (document.querySelector('[data-v7release-refresh]')?.innerText || '').trim(),
    }));
    assert.equal(idle.view, false);
    assert.equal(idle.empty, true);
    assert.equal(idle.button, true);
    assert.match(idle.buttonLabel, /Check release provenance/);
    evidence.checks.zeroRequestsBeforeOwnerClick = zero;
    evidence.checks.idle = { ...idle, releaseRequests: releaseRequests.length };

    // ---- 4. first owner read via keyboard: exactly ONE exact GET ----------
    const beforeFirstRead = releaseRequests.length;
    const firstRespPromise = page.waitForResponse((res) => res.url() === `${base}${RELEASE_PATH}` && res.request().method() === 'GET', { timeout: 30000 });
    await page.locator('#v3-v7-release-refresh').focus();
    await page.keyboard.press('Enter');
    const firstResp = await firstRespPromise;
    assert.equal(firstResp.status(), 200);
    const uiPayload = await firstResp.json();
    await page.waitForSelector('[data-v7release-view="1"]', { state: 'visible', timeout: 20000 });
    await liveSleep(250);
    assert.equal(releaseRequests.length, beforeFirstRead + 1, 'the first owner activation sends exactly one release request');
    assert.deepEqual(releaseRequests[beforeFirstRead], { url: `${base}${RELEASE_PATH}`, pathname: RELEASE_PATH, search: '', method: 'GET', postData: null }, 'exact GET path, empty query, no request body');
    assert.equal(v7Requests.filter((r) => r.method !== 'GET').length, 0, 'no V7 write request was made in the owner flow');
    assert.equal(uiPayload.status, 'Unknown');
    assert.equal(uiPayload.verified, false);
    assert.equal(uiPayload.report.checks.length, 8);
    evidence.checks.firstReadRequest = {
      ...releaseRequests[beforeFirstRead],
      responseStatus: firstResp.status(),
      delta: releaseRequests.length - beforeFirstRead,
      activation: 'keyboard-Enter on focused #v3-v7-release-refresh',
    };

    // ---- 5. rendered source-checkout view equals the real route payload ----
    const view = await page.evaluate(() => {
      const root = document.querySelector('[data-v7release-view="1"]');
      const q = (sel) => document.querySelector(sel);
      const all = (sel) => [...document.querySelectorAll(sel)];
      const section = document.querySelector('[data-v7-section="release"]');
      return {
        status: root.getAttribute('data-v7release-status'),
        verified: root.getAttribute('data-v7release-verified'),
        runtimeKind: root.getAttribute('data-v7release-runtime-kind'),
        statusKpiText: q('[data-v7release-kpi="status"]')?.innerText || '',
        stateKpiText: q('[data-v7release-kpi="state"]')?.innerText || '',
        checksKpiText: q('[data-v7release-kpi="checks"]')?.innerText || '',
        reportKpiText: q('[data-v7release-kpi="report"]')?.innerText || '',
        checks: all('[data-v7release-check]').map((el) => ({
          id: el.getAttribute('data-v7release-check'),
          status: el.getAttribute('data-v7release-check-status'),
          ok: el.getAttribute('data-v7release-check-ok'),
        })),
        checkRemedyCount: all('[data-v7release-check-remedy]').length,
        remedyItems: all('[data-v7release-remedies="1"] li').map((el) => ({
          checkId: el.getAttribute('data-v7release-remedy'),
          code: el.getAttribute('data-v7release-remedy-code'),
          text: el.innerText,
        })),
        remedyHeading: q('#v3-v7-release-remedies-title')?.textContent || '',
        checksHeading: q('#v3-v7-release-checks-title')?.textContent || '',
        missingRecords: all('[data-v7release-missing-records="1"] li').map((el) => el.textContent.trim()),
        honestyText: q('[data-v7release-honesty="1"]')?.innerText || '',
        caveatText: q('[data-v7release-caveat="1"]')?.innerText || '',
        captured: q('[data-v7release-captured]')?.getAttribute('datetime') || '',
        evaluated: q('[data-v7release-evaluated]')?.getAttribute('datetime') || '',
        headingText: q('#v3-v7-release-title')?.textContent || '',
        activeId: document.activeElement?.id || '',
        sectionButtons: [...section.querySelectorAll('button')].map((el) => ({
          id: el.id || null, text: (el.innerText || '').trim().slice(0, 60), helpTrigger: el.getAttribute('data-help-trigger'),
        })),
        viewButtons: root.querySelectorAll('button, [role="button"], form, input, select, textarea, a[href]').length,
        buttonLabel: (q('[data-v7release-refresh]')?.innerText || '').trim(),
        verifiedBadgeTexts: [...section.querySelectorAll('[data-v7release-status-badge]')].map((el) => el.textContent.trim()).filter((text) => text === 'Verified'),
        verificationWordInSectionText: section.innerText.includes('Verified by server'),
      };
    });
    assert.equal(view.status, 'Unknown');
    assert.equal(view.verified, 'false');
    assert.equal(view.runtimeKind, 'source-checkout');
    assert.equal(view.statusKpiText.includes('Verified'), false, 'source-checkout status KPI never says Verified');
    assert.match(view.stateKpiText, /Not verified/);
    assert.equal(view.checks.length, 8, '8 checks rendered');
    for (const check of uiPayload.report.checks) {
      const shown = view.checks.find((entry) => entry.id === check.id);
      assert.ok(shown, `check ${check.id} rendered`);
      assert.equal(shown.status, check.status, `check ${check.id} status matches the server`);
      assert.equal(shown.ok, String(check.ok === true), `check ${check.id} ok matches the server`);
    }
    assert.equal(view.checkRemedyCount, 7, '7 per-check remedies rendered');
    assert.equal(view.remedyItems.length, 7, '7 remedy list items rendered');
    for (let i = 0; i < uiPayload.report.remedies.length; i += 1) {
      const expected = uiPayload.report.remedies[i];
      assert.equal(view.remedyItems[i].checkId, expected.checkId);
      assert.equal(view.remedyItems[i].code, expected.code);
      assert.ok(expected.message && view.remedyItems[i].text.includes(expected.message));
    }
    assert.equal(view.remedyHeading, 'Remedies — 7');
    assert.equal(view.checksHeading, 'Checks — 8');
    assert.deepEqual(view.missingRecords, uiPayload.missing.records);
    assert.ok(view.checksKpiText.includes('1 of 8'));
    assert.equal(view.captured, uiPayload.capturedAt);
    assert.equal(view.evaluated, uiPayload.evaluatedAt);
    assert.equal(view.headingText, 'Release Provenance');
    assert.match(view.honestyText, /Source checkout/);
    assert.match(view.honestyText, /can never be Verified/);
    assert.match(view.caveatText, /Ad-hoc and unsigned builds are not verified releases/);
    assert.equal(view.viewButtons, 0, 'the verdict has zero action controls');
    const nonHelpButtons = view.sectionButtons.filter((button) => !button.helpTrigger);
    assert.deepEqual(nonHelpButtons.map((button) => button.id), ['v3-v7-release-refresh'], 'only the read control is a non-help button');
    assert.match(view.buttonLabel, /Refresh release provenance/);
    assert.equal(view.activeId, 'v3-v7-release-refresh', 'focus returns to the read control after the verdict repaint');
    assert.equal(view.verifiedBadgeTexts.length, 1, 'only the database check badge is Verified');
    assert.equal(view.verificationWordInSectionText, false);
    evidence.checks.rendered = {
      status: view.status, verified: view.verified, runtimeKind: view.runtimeKind,
      checkCount: view.checks.length,
      checkStatuses: Object.fromEntries(view.checks.map((check) => [check.id, check.status])),
      checkOk: Object.fromEntries(view.checks.map((check) => [check.id, check.ok])),
      remedyCount: view.remedyItems.length, checkRemedyCount: view.checkRemedyCount,
      missingRecords: view.missingRecords, captureEvaluatedMatch: view.captured === uiPayload.capturedAt && view.evaluated === uiPayload.evaluatedAt,
      viewButtons: view.viewButtons, sectionButtons: view.sectionButtons, activeIdAfterLoad: view.activeId,
      verifiedBadgeCount: view.verifiedBadgeTexts.length,
    };

    // ---- 6. prior Release UI a11y is unaffected (light, details, dark, RTL, mobile) ----
    const a11yLight = await collectReleaseA11y(page);
    evidence.accessibility.light = a11yLight;
    assert.equal(a11yLight.missing, false);
    assert.deepEqual(a11yLight.contrast.failures, [], `light contrast failures: ${JSON.stringify(a11yLight.contrast.failures.slice(0, 3))}`);
    assert.equal(a11yLight.nameless.length, 0, 'every interactive control in the section has an accessible name');
    assert.equal(a11yLight.targets.under24.length, 0, `targets under 24px: ${JSON.stringify(a11yLight.targets.under24.slice(0, 5))}`);
    assert.ok(a11yLight.targets.checked >= 2, 'read control + details summaries + help trigger measured');
    assert.deepEqual(a11yLight.unresolvedRefs, [], 'all aria-labelledby/aria-describedby references resolve');
    assert.deepEqual(a11yLight.duplicateIds, [], 'no duplicate ids inside the release section');
    assert.equal(a11yLight.rootLabelText, 'Release Provenance');
    assert.equal(a11yLight.overflow.horizontalOverflow, false, 'desktop: no horizontal overflow');
    assert.equal(a11yLight.headings[0].level, 4, 'section heading is h4 under the V7 h3');
    assert.ok(a11yLight.headings.slice(1).every((heading) => heading.level === 5), 'subsections stay h5');
    assert.ok(a11yLight.statusBadges.includes('Unknown'), 'status badge is text, not colour-only');
    assert.ok(a11yLight.statusBadges.includes('Verified'), 'Verified check badge is text');
    assert.ok(a11yLight.detailsSummaries.some((text) => text.includes('Findings')), 'details summaries are visible controls');
    await shot('w477-p010-release-nested-forgery-desktop-light.png');

    await page.evaluate(() => { for (const d of document.querySelectorAll('[data-v7-section="release"] details')) d.open = true; });
    await liveSleep(200);
    const a11yDetailsOpen = await collectReleaseA11y(page);
    assert.deepEqual(a11yDetailsOpen.contrast.failures, [], 'details-open contrast');
    assert.equal(a11yDetailsOpen.overflow.horizontalOverflow, false, 'details open: no horizontal overflow');
    assert.deepEqual(a11yDetailsOpen.targets.under24, [], 'details open: targets stay >=24px');
    assert.equal(a11yDetailsOpen.nameless.length, 0, 'details open: controls keep accessible names');
    assert.equal(a11yDetailsOpen.detailsOpenCount, 8, 'all 8 details can be opened');
    evidence.accessibility.detailsOpen = a11yDetailsOpen;
    await page.evaluate(() => { for (const d of document.querySelectorAll('[data-v7-section="release"] details')) d.open = false; });
    await liveSleep(100);

    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await liveSleep(200);
    const a11yDark = await collectReleaseA11y(page);
    assert.equal(a11yDark.theme, 'dark');
    assert.notEqual(a11yDark.rootTextColor, a11yLight.rootTextColor, 'dark theme changes the computed section text colour');
    assert.deepEqual(a11yDark.contrast.failures, [], 'dark contrast');
    assert.deepEqual(a11yDark.unresolvedRefs, []);
    assert.equal(a11yDark.overflow.horizontalOverflow, false, 'dark desktop: no horizontal overflow');
    evidence.accessibility.dark = a11yDark;
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await liveSleep(150);

    await page.evaluate(() => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; });
    await liveSleep(200);
    const a11yRtl = await collectReleaseA11y(page);
    assert.equal(a11yRtl.rootDirection, 'rtl');
    assert.equal(a11yRtl.overflow.horizontalOverflow, false, 'RTL desktop: no horizontal overflow');
    assert.deepEqual(a11yRtl.targets.under24, [], 'RTL desktop: targets stay >=24px');
    evidence.accessibility.rtlDesktop = a11yRtl;
    await page.evaluate(() => { document.documentElement.dir = 'ltr'; document.documentElement.lang = 'en'; });
    await liveSleep(100);

    await page.setViewportSize({ width: 390, height: 844 });
    await liveSleep(300);
    const a11yMobile = await collectReleaseA11y(page);
    assert.equal(a11yMobile.overflow.horizontalOverflow, false, 'mobile 390: no horizontal overflow');
    assert.deepEqual(a11yMobile.overflow.offenders, []);
    assert.deepEqual(a11yMobile.targets.under24, [], 'mobile targets stay >=24px');
    assert.deepEqual(a11yMobile.contrast.failures, [], 'mobile contrast');
    assert.deepEqual(a11yMobile.unresolvedRefs, []);
    assert.deepEqual(a11yMobile.nameless, []);
    await shot('w477-p010-release-nested-forgery-mobile-390.png');
    evidence.accessibility.mobile390 = a11yMobile;
    await page.setViewportSize({ width: 1440, height: 900 });
    await liveSleep(250);

    evidence.accessibility.methods = {
      contrast: 'WCAG AA relative luminance over alpha-composited ancestor solid backgrounds; visible direct text nodes in the release section only; large text 3:1 else 4.5:1',
      targets: 'rendered interactive controls in the release section (button, summary, a[href], inputs, role buttons) measured; 24px WCAG 2.2 AA minimum',
      dark: 'document.documentElement.dataset.theme="dark" block (computed colour change + contrast)',
      rtl: 'document.documentElement.dir="rtl" (layout direction proof only; no Arabic translation audit)',
      mobile: 'viewport 390x844 emulation (no physical device claim)',
    };
    evidence.checks.accessibility = {
      lightContrastPass: a11yLight.contrast.failureCount === 0,
      darkContrastPass: a11yDark.contrast.failureCount === 0,
      lightContrastChecked: a11yLight.contrast.checked,
      darkContrastChecked: a11yDark.contrast.checked,
      targetsChecked: a11yLight.targets.checked,
      targetsUnder24: a11yLight.targets.under24.length,
      mobileTargetsUnder24: a11yMobile.targets.under24.length,
      mobileOverflow: a11yMobile.overflow.horizontalOverflow,
      rtlOverflow: a11yRtl.overflow.horizontalOverflow,
      unresolvedAriaRefs: a11yLight.unresolvedRefs.length,
      namelessControls: a11yLight.nameless.length,
      headingLevels: a11yLight.headings.map((heading) => heading.level),
      detailsCount: a11yLight.detailsCount,
      sectionButtons: a11yLight.buttons,
    };

    // ---- 7. emulated fulfilled forgeries through the real browser state ----
    const readProbe = async () => page.evaluate(() => {
      const root = document.querySelector('[data-v7release-view="1"]');
      const section = document.querySelector('[data-v7-section="release"]');
      const err = document.querySelector('[data-v7release-error="1"]');
      return {
        view: Boolean(root),
        rejected: Boolean(err),
        errorKind: err?.querySelector('[data-v7-error]')?.getAttribute('data-v7-error-kind') || '',
        errorText: err?.innerText || '',
        hasAlert: Boolean(err?.querySelector('[role="alert"]')),
        status: root?.getAttribute('data-v7release-status') || null,
        verified: root?.getAttribute('data-v7release-verified') || null,
        verifiedBadges: [...(section?.querySelectorAll('[data-v7release-status-badge]') || [])].map((el) => el.textContent.trim()).filter((text) => text === 'Verified').length,
        badgeCount: section?.querySelectorAll('[data-v7release-status-badge]').length || 0,
        checkStatuses: [...(section?.querySelectorAll('[data-v7release-check]') || [])].map((el) => ({
          id: el.getAttribute('data-v7release-check'), status: el.getAttribute('data-v7release-check-status'), ok: el.getAttribute('data-v7release-check-ok'),
        })),
        reportKpiText: document.querySelector('[data-v7release-kpi="report"]')?.innerText || '',
        checksKpiText: document.querySelector('[data-v7release-kpi="checks"]')?.innerText || '',
        stateKpiText: document.querySelector('[data-v7release-kpi="state"]')?.innerText || '',
        statusKpiText: document.querySelector('[data-v7release-kpi="status"]')?.innerText || '',
        buttonLabel: (document.querySelector('[data-v7release-refresh]')?.innerText || '').trim(),
        activeId: document.activeElement?.id || '',
        sectionText: section?.innerText || '',
      };
    });
    const staleNeedle = String((realPayload.report.checks.find((check) => typeof check.reasonCode === 'string' && check.reasonCode) || {}).reasonCode || 'signing_state_unknown');
    const beforeProbe = await readProbe();
    assert.ok(beforeProbe.sectionText.includes(staleNeedle), 'the real check text is on screen before the forged responses');

    const forgedNested = clone(realPayload);
    forgedNested.missing = { records: [], fields: {} };
    forgedNested.report.status = 'Verified';
    forgedNested.report.verified = true;
    forgedNested.report.exactCandidateMatch = true;
    forgedNested.report.testReceiptVerified = true;
    forgedNested.report.remedies = [];
    forgedNested.report.checks = forgedNested.report.checks.map((check) => ({
      ...check, status: 'Verified', ok: true, reasonCode: null, reason: null, remedy: null, findings: [],
    }));

    const forgedCheckOk = clone(realPayload);
    const unknownCheck = forgedCheckOk.report.checks.find((check) => check.status === 'Unknown');
    assert.ok(unknownCheck, 'real payload has an Unknown check to flip');
    unknownCheck.ok = true;

    const forgedWorst = clone(realPayload);
    forgedWorst.report.checks = forgedWorst.report.checks.map((check) => ({
      ...check, status: 'Verified', ok: true, reasonCode: null, reason: null, remedy: null, findings: [],
    }));
    forgedWorst.report.remedies = [];

    const forgedEvidence = clone(realPayload);
    forgedEvidence.runtimeKind = 'packaged';
    forgedEvidence.status = 'Verified';
    forgedEvidence.verified = true;
    forgedEvidence.missing = { records: [], fields: {} };
    forgedEvidence.report.status = 'Verified';
    forgedEvidence.report.verified = true;
    forgedEvidence.report.exactCandidateMatch = false;
    forgedEvidence.report.testReceiptVerified = true;
    forgedEvidence.report.remedies = [];
    forgedEvidence.report.checks = forgedEvidence.report.checks.map((check) => ({
      ...check, status: 'Verified', ok: true, reasonCode: null, reason: null, remedy: null, findings: [],
    }));

    const forgedTop = clone(realPayload);
    forgedTop.status = 'Verified';
    forgedTop.verified = true;
    forgedTop.missing = { records: [], fields: {} };
    forgedTop.report.status = 'Verified';
    forgedTop.report.verified = true;
    forgedTop.report.exactCandidateMatch = true;
    forgedTop.report.testReceiptVerified = true;
    forgedTop.report.remedies = [];
    forgedTop.report.checks = forgedTop.report.checks.map((check) => ({
      ...check, status: 'Verified', ok: true, reasonCode: null, reason: null, remedy: null, findings: [],
    }));

    const purePackagedVerified = clone(forgedTop);
    purePackagedVerified.runtimeKind = 'packaged';
    const cappedViolation = clone(purePackagedVerified);
    cappedViolation.contradictions = [{ code: 'signing_claim_conflict' }];
    // W499 low cleanup: these three were accepted before the validator fix.
    const forgedUnverifiedPackage = clone(forgedTop);
    forgedUnverifiedPackage.runtimeKind = 'unverified-package';
    const forgedZeroChecks = clone(purePackagedVerified);
    forgedZeroChecks.report.checks = [];
    forgedZeroChecks.report.remedies = [];
    const forgedDuplicateCheckIds = clone(purePackagedVerified);
    forgedDuplicateCheckIds.report.checks[1].id = forgedDuplicateCheckIds.report.checks[0].id;

    const forgedCases = [
      { id: 'W454-F1-forged-nested-report-source-top-Unknown-false', payload: forgedNested },
      { id: 'check-ok-status-mismatch-real-source-payload', payload: forgedCheckOk },
      { id: 'report-status-not-worst-all-checks-Verified-report-Unknown', payload: forgedWorst },
      { id: 'verified-true-without-exactCandidateMatch', payload: forgedEvidence },
      { id: 'source-top-level-Verified-true', payload: forgedTop },
      { id: 'contradiction-cap-violation-top-stays-Verified-true', payload: cappedViolation },
      { id: 'W477-O1-unverified-package-Verified-without-packaging-contradiction', payload: forgedUnverifiedPackage },
      { id: 'W477-O2-packaged-Verified-zero-checks', payload: forgedZeroChecks },
      { id: 'W477-O2-packaged-Verified-duplicate-check-ids', payload: forgedDuplicateCheckIds },
    ];

    evidence.checks.forgedFulfilled = [];
    let forgedIndex = 0;
    for (const forgedCase of forgedCases) {
      netHandlers.owner = async (route, url) => {
        if (url.pathname !== RELEASE_PATH || route.request().method() !== 'GET') return false;
        await route.fulfill({
          status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' },
          body: JSON.stringify(forgedCase.payload),
        });
        return true;
      };
      const before = releaseRequests.length;
      const respPromise = page.waitForResponse((res) => res.url() === `${base}${RELEASE_PATH}` && res.request().method() === 'GET', { timeout: 20000 });
      await page.locator('#v3-v7-release-refresh').click();
      assert.equal((await respPromise).status(), 200, `${forgedCase.id}: forged response is a 200`);
      await page.waitForFunction(() => document.querySelector('[data-v7release-view="1"]') || document.querySelector('[data-v7release-error="1"]'), null, { timeout: 20000 });
      await liveSleep(200);
      const observed = await readProbe();
      assert.equal(observed.view, false, `${forgedCase.id}: forged payload paints no view`);
      assert.equal(observed.rejected, true, `${forgedCase.id}: forged payload is rejected`);
      assert.equal(observed.errorKind, 'invalid', `${forgedCase.id}: invalid error kind`);
      assert.match(observed.errorText, /Unexpected runtime response/, `${forgedCase.id}: invalid alert copy`);
      assert.equal(observed.hasAlert, true, `${forgedCase.id}: rejection is a role=alert`);
      assert.equal(observed.verifiedBadges, 0, `${forgedCase.id}: no Verified badge painted`);
      assert.equal(observed.badgeCount, 0, `${forgedCase.id}: no status badge painted`);
      assert.equal(observed.checkStatuses.length, 0, `${forgedCase.id}: no check rows painted`);
      assert.equal(observed.statusKpiText, '', `${forgedCase.id}: no status KPI text`);
      assert.equal(observed.stateKpiText, '', `${forgedCase.id}: no release qualification text`);
      assert.equal(observed.checksKpiText, '', `${forgedCase.id}: no checks KPI text`);
      assert.equal(observed.reportKpiText, '', `${forgedCase.id}: no report KPI text`);
      assert.match(observed.buttonLabel, /Check release provenance/, `${forgedCase.id}: control back to initial label`);
      assert.equal(observed.activeId, 'v3-v7-release-refresh', `${forgedCase.id}: focus returns after rejected payload`);
      assert.equal(observed.sectionText.includes(staleNeedle), false, `${forgedCase.id}: stale real check text cleared`);
      assert.equal(observed.sectionText.includes('Captured at'), false, `${forgedCase.id}: stale captured text cleared`);
      assert.equal(observed.sectionText.includes('Verified by server'), false, `${forgedCase.id}: no Verified by server claim`);
      assert.equal(releaseRequests.length, before + 1, `${forgedCase.id}: one exact GET for the emulated response`);
      if (forgedIndex === 0) await shot('w477-p010-release-nested-forgery-forged-rejected.png');

      // Real recovery after every forged response.
      netHandlers.owner = null;
      const recoverPromise = page.waitForResponse((res) => res.url() === `${base}${RELEASE_PATH}` && res.request().method() === 'GET', { timeout: 20000 });
      await page.locator('#v3-v7-release-refresh').click();
      assert.equal((await recoverPromise).status(), 200, `${forgedCase.id}: real recovery read is 200`);
      await page.waitForSelector('[data-v7release-view="1"]', { state: 'visible', timeout: 20000 });
      await liveSleep(150);
      const recovered = await readProbe();
      assert.equal(recovered.view, true, `${forgedCase.id}: real payload recovers the view`);
      assert.equal(recovered.rejected, false, `${forgedCase.id}: error cleared by real payload`);
      assert.equal(recovered.status, 'Unknown', `${forgedCase.id}: recovered status Unknown`);
      assert.equal(recovered.verified, 'false', `${forgedCase.id}: recovered verified false`);
      assert.equal(recovered.checkStatuses.length, 8, `${forgedCase.id}: 8 checks recovered`);
      assert.equal(recovered.verifiedBadges, 1, `${forgedCase.id}: 1 Verified badge recovered (database)`);
      assert.ok(recovered.sectionText.includes(staleNeedle), `${forgedCase.id}: real check text is painted again`);

      const { sectionText: _sectionText, ...observedForEvidence } = observed;
      evidence.checks.forgedFulfilled.push({
        id: forgedCase.id,
        emulated: true,
        responseStatus: 200,
        requestDelta: releaseRequests.length - before,
        observed: observedForEvidence,
        recovered: {
          view: recovered.view, rejected: recovered.rejected, status: recovered.status, verified: recovered.verified,
          checkCount: recovered.checkStatuses.length, verifiedBadges: recovered.verifiedBadges,
        },
      });
      forgedIndex += 1;
    }

    // ---- 8. control: a self-consistent pure packaged Verified/true payload is accepted and painted ----
    netHandlers.owner = async (route, url) => {
      if (url.pathname !== RELEASE_PATH || route.request().method() !== 'GET') return false;
      await route.fulfill({
        status: 200, contentType: 'application/json', headers: { 'cache-control': 'no-store' },
        body: JSON.stringify(purePackagedVerified),
      });
      return true;
    };
    const packagedRespPromise = page.waitForResponse((res) => res.url() === `${base}${RELEASE_PATH}` && res.request().method() === 'GET', { timeout: 20000 });
    await page.locator('#v3-v7-release-refresh').click();
    assert.equal((await packagedRespPromise).status(), 200);
    await page.waitForSelector('[data-v7release-view="1"]', { state: 'visible', timeout: 20000 });
    await liveSleep(200);
    const packagedView = await readProbe();
    assert.equal(packagedView.view, true, 'consistent packaged Verified/true is accepted (no over-rejection)');
    assert.equal(packagedView.rejected, false);
    assert.equal(packagedView.status, 'Verified');
    assert.equal(packagedView.verified, 'true');
    assert.equal(packagedView.checkStatuses.length, 8);
    assert.equal(packagedView.verifiedBadges, 10, '8 check badges + top status + report status');
    assert.ok(packagedView.sectionText.includes('Verified by server'));
    const { sectionText: _packagedSectionText, ...packagedProbe } = packagedView;
    evidence.checks.acceptedPackagedControl = { emulated: true, ...packagedProbe };
    netHandlers.owner = null;
    const afterControlPromise = page.waitForResponse((res) => res.url() === `${base}${RELEASE_PATH}` && res.request().method() === 'GET', { timeout: 20000 });
    await page.locator('#v3-v7-release-refresh').click();
    assert.equal((await afterControlPromise).status(), 200);
    await page.waitForSelector('[data-v7release-view="1"]', { state: 'visible', timeout: 20000 });
    await liveSleep(150);
    const afterControl = await readProbe();
    assert.equal(afterControl.status, 'Unknown');
    assert.equal(afterControl.verified, 'false');
    assert.equal(afterControl.verifiedBadges, 1);
    await shot('w477-p010-release-nested-forgery-recovered.png');

    // ---- 9. every owner release request stayed an exact GET, no query/body ----
    for (const detail of releaseRequests) {
      assert.equal(detail.url, `${base}${RELEASE_PATH}`, 'every release request URL is the exact path with no query string');
      assert.equal(detail.search, '');
      assert.equal(detail.method, 'GET');
      assert.equal(detail.postData, null);
    }
    evidence.checks.releaseRequests = releaseRequests;
    evidence.checks.releaseRequestCount = releaseRequests.length;
    evidence.checks.allReleaseRequestsExactGetNoQueryNoBody = true;
    evidence.checks.noV7Writes = v7Requests.filter((r) => r.method !== 'GET').length === 0;

    // ---- 10. real signed-in non-owner: no section, zero release/V7 requests ----
    const otherValue = otherCookie.slice(otherCookie.indexOf('=') + 1);
    context2 = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    await guardContext(context2, 'nonowner');
    await context2.addCookies([{ name: 'shall_web_session', value: otherValue, url: base, httpOnly: true, sameSite: 'Lax' }]);
    const page2 = await context2.newPage();
    const nonOwnerReleaseRequests = [];
    const nonOwnerV7Requests = [];
    page2.on('request', (req) => {
      let u = null;
      try { u = new URL(req.url()); } catch { /* ignore */ }
      if (!u) return;
      if (u.pathname === RELEASE_PATH) nonOwnerReleaseRequests.push({ url: req.url(), method: req.method() });
      if (u.pathname.startsWith('/api/v1/v7/')) nonOwnerV7Requests.push({ pathname: u.pathname, method: req.method() });
    });
    page2.on('console', (msg) => {
      if (msg.type() === 'error') errors.consoleErrors.push({ label: 'nonowner', text: msg.text(), url: (msg.location() && msg.location().url) || '' });
    });
    page2.on('pageerror', (err) => errors.pageErrors.push({ label: 'nonowner', message: err.message }));
    page2.on('response', (res) => {
      if (res.status() >= 400) errors.serverErrors.push({ label: 'nonowner', status: res.status(), url: res.url() });
    });
    page2.on('requestfailed', (req) => errors.requestFailures.push({ label: 'nonowner', url: req.url(), failure: (req.failure() && req.failure().errorText) || '' }));
    await page2.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page2.waitForSelector('#v3-account-gear', { state: 'visible', timeout: 30000 });
    await page2.waitForFunction(() => (document.querySelector('#v3-account-button')?.innerText || '').trim().length > 0, null, { timeout: 30000 });
    await settleNetwork(page2);
    await page2.locator('#v3-account-gear').click();
    await liveSleep(400);
    await page2.waitForSelector('#v3-settings-search', { state: 'visible', timeout: 20000 });
    await page2.waitForSelector('#v3-settings-v7-body [data-v7-blocked="1"]', { state: 'attached', timeout: 30000 });
    await liveSleep(300);
    const nonOwnerUi = await page2.evaluate(() => ({
      blocked: Boolean(document.querySelector('#v3-settings-v7-body [data-v7-blocked="1"]')),
      blockedText: document.querySelector('#v3-settings-v7-body [data-v7-blocked="1"]')?.innerText || '',
      releaseSection: Boolean(document.querySelector('[data-v7-section="release"]')),
      releaseButton: Boolean(document.querySelector('[data-v7release-refresh]')),
      openAboutLink: Boolean(document.querySelector('[data-v7release-open]')),
    }));
    assert.equal(nonOwnerUi.blocked, true);
    assert.match(nonOwnerUi.blockedText, /Owner-only/i);
    assert.equal(nonOwnerUi.releaseSection, false, 'non-owner sees no Release Provenance section');
    assert.equal(nonOwnerUi.releaseButton, false, 'non-owner sees no release read control');
    assert.equal(nonOwnerReleaseRequests.length, 0, 'non-owner browser sends zero release-provenance requests');
    assert.equal(nonOwnerV7Requests.length, 0, 'non-owner browser sends zero V7 requests');
    let nonOwnerAboutClick = null;
    if (nonOwnerUi.openAboutLink) {
      await page2.locator('[data-v7release-open]').click();
      await liveSleep(500);
      nonOwnerAboutClick = await page2.evaluate(() => ({
        blocked: Boolean(document.querySelector('#v3-settings-v7-body [data-v7-blocked="1"]')),
        releaseSection: Boolean(document.querySelector('[data-v7-section="release"]')),
        releaseButton: Boolean(document.querySelector('[data-v7release-refresh]')),
        heading: Boolean(document.getElementById('v3-v7-release-title')),
      }));
      assert.equal(nonOwnerAboutClick.releaseSection, false);
      assert.equal(nonOwnerAboutClick.releaseButton, false);
      assert.equal(nonOwnerAboutClick.blocked, true);
      assert.equal(nonOwnerReleaseRequests.length, 0);
      assert.equal(nonOwnerV7Requests.length, 0);
    }
    evidence.checks.nonOwner = {
      ...nonOwnerUi,
      aboutEntryLinkClick: nonOwnerAboutClick,
      releaseRequests: nonOwnerReleaseRequests.length,
      v7Requests: nonOwnerV7Requests.length,
      v7RequestPaths: [...new Set(nonOwnerV7Requests.map((request) => request.pathname))],
    };

    // ---- 11. error / external-network hygiene ------------------------------
    assert.deepEqual(errors.externalRequests, [], 'no external (non-loopback) network requests');
    assert.deepEqual(errors.pageErrors, [], 'no page errors');
    assert.deepEqual(errors.requestFailures, [], 'no failed requests');
    assert.ok(errors.origins.length >= 1 && errors.origins.every((origin) => {
      const u = new URL(origin); return LOOPBACK_HOSTS.has(u.hostname);
    }), 'all request origins are loopback');
    const allowedServerError = (entry) => {
      if (entry.status === 503 && entry.label === 'owner') {
        return entry.url === `${base}/api/v1/updates/status` || entry.url === `${base}${RELEASE_PATH}`;
      }
      return entry.label === 'nonowner' && entry.status === 403 && entry.url === `${base}/api/v1/auth/migration/status`;
    };
    const unexpectedServer = errors.serverErrors.filter((entry) => !allowedServerError(entry));
    assert.deepEqual(unexpectedServer, [], `unexpected server errors: ${JSON.stringify(unexpectedServer.slice(0, 5))}`);
    const allowedConsole = (entry) => {
      if (!entry.text.startsWith('Failed to load resource')) return false;
      if (entry.url === `${base}/api/v1/updates/status`) return true;
      if (entry.url === `${base}${RELEASE_PATH}`) return true;
      if (entry.url === `${base}/api/v1/auth/migration/status`) return true;
      return entry.url === '' || entry.url.startsWith(`${base}/`);
    };
    const unexpectedConsole = errors.consoleErrors.filter((entry) => !allowedConsole(entry));
    assert.deepEqual(unexpectedConsole, [], `unexpected console errors: ${JSON.stringify(unexpectedConsole.slice(0, 5))}`);
    evidence.errors.summary = {
      consoleErrorCount: errors.consoleErrors.length,
      pageErrorCount: errors.pageErrors.length,
      serverErrorCount: errors.serverErrors.length,
      requestFailureCount: errors.requestFailures.length,
      externalRequestCount: errors.externalRequests.length,
      origins: errors.origins,
      baselineUpdates503: errors.serverErrors.filter((entry) => entry.url === `${base}/api/v1/updates/status` && entry.status === 503).length,
      baselineNonOwnerMigrationStatus403: errors.serverErrors.filter((entry) => entry.url === `${base}/api/v1/auth/migration/status` && entry.status === 403).length,
      toleratedBaselineNote: 'owner /api/v1/updates/status 503 is a pre-existing temp-runtime baseline; non-owner GET /api/v1/auth/migration/status 403 migration/owner-required is the documented auth gate. No other error is allowed. The forged release responses are 200 by design.',
      toleratedConsole: errors.consoleErrors,
    };
    evidence.checks.noExternalNetwork = errors.externalRequests.length === 0;
    evidence.checks.noPageErrors = errors.pageErrors.length === 0;
    evidence.checks.noRequestFailures = errors.requestFailures.length === 0;
    evidence.checks.noUnexpectedServerOrConsoleErrors = true;

    // ---- 12. findings -------------------------------------------------------
    const preAcceptedRows = preFix ? preFix.rows.filter((row) => row.expected === 'reject' && row.accepted) : [];
    evidence.findings = [
      {
        id: 'W477-P1', status: 'pass', severity: 'none',
        title: 'Independent payload matrix: valid baselines accepted; all forged/inconsistent classes rejected',
        detail: JSON.stringify({ total: matrix.total, expectedAccept: matrix.expectedAccept, expectedReject: matrix.expectedReject, allPass: matrix.allPass, byGroup: matrix.byGroup }),
      },
      {
        id: 'W477-P2', status: 'pass', severity: 'none',
        title: 'Pre-fix sensitivity: the pre-W468 validator accepted the same forged rows; the fixed validator rejects them throughout',
        detail: JSON.stringify({ acceptedByPreFixValidator: preAcceptedRows.length, expectedReject: matrix.expectedReject, acceptedAfterFix: matrix.failures.length, sample: preAcceptedRows.slice(0, 12).map((row) => row.id) }),
      },
      {
        id: 'W477-P3', status: 'pass', severity: 'none',
        title: 'Real Chromium + temp runtime: zero release requests before owner keyboard activation; exactly one exact GET; real source Unknown/false 8 checks / 7 remedies renders',
        detail: JSON.stringify({ zero, firstRead: evidence.checks.firstReadRequest, rendered: evidence.checks.rendered }),
      },
      {
        id: 'W477-P4', status: 'pass', severity: 'none',
        title: 'All emulated fulfilled forgeries in Chromium are rejected (invalid alert, 0 badges, no stale text, focus returns); every real read recovers',
        detail: JSON.stringify(evidence.checks.forgedFulfilled.map((entry) => ({ id: entry.id, observed: entry.observed, recovered: entry.recovered }))),
      },
      {
        id: 'W477-P5', status: 'pass', severity: 'none',
        title: 'Control: a self-consistent pure packaged Verified/true payload is accepted and painted (no over-rejection); real read restores source Unknown/false',
        detail: JSON.stringify(evidence.checks.acceptedPackagedControl),
      },
      {
        id: 'W477-P6', status: 'pass', severity: 'none',
        title: 'Real signed-in non-owner: no release section/read control and zero release/V7 requests',
        detail: JSON.stringify(evidence.checks.nonOwner),
      },
      {
        id: 'W477-P7', status: 'pass', severity: 'none',
        title: 'Prior Release UI flow/a11y unaffected: contrast, names, aria refs, heading order, target sizes, dark/RTL/mobile no overflow',
        detail: JSON.stringify(evidence.checks.accessibility),
      },
      {
        id: 'W454-F1', status: 'fixed-confirmed', severity: 'none',
        title: 'W468 nested-report forgery fix independently confirmed: top-level Unknown/false + nested Verified/true is now refused and clears the stale view',
        detail: JSON.stringify(evidence.checks.forgedFulfilled[0]),
      },
      {
        id: 'W477-O1', status: 'fixed-in-w499', severity: 'low',
        title: 'unverified-package + self-consistent Verified/true without help_packaging_unverified is now refused',
        detail: 'W499 requires the real adapter contradiction for runtimeKind unverified-package; the capped Mismatched/false fixture remains accepted.',
      },
      {
        id: 'W477-O2', status: 'fixed-in-w499', severity: 'low',
        title: 'zero checks and duplicate check ids are now refused',
        detail: 'W499 requires >=1 check with unique ids while preserving prior consistent packaged Verified payloads with 8 unique checks.',
      },
    ];

    evidence.ok = true;
    evidence.status = 'INDEPENDENT_FIXTURE_TESTED — PASS (W468 W454-F1 nested-report forgery fix independently confirmed by payload matrix + real Chromium gate; W499 adds refusal for W477-O1/O2 low boundary shapes); not a release qualification';
    writeEvidence();
    assert.equal(evidence.ok, true);
  } catch (error) {
    evidence.error = String(error && error.stack ? error.stack : error);
    evidence.ok = false;
    writeEvidence();
    throw error;
  } finally {
    try { if (context2) await context2.close(); } catch { /* best effort */ }
    try { if (context) await context.close(); } catch { /* best effort */ }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* best effort */ }
    try { if (idp && typeof idp.close === 'function') await idp.close(); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    if (evidence.finishedAt === null) writeEvidence();
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});
