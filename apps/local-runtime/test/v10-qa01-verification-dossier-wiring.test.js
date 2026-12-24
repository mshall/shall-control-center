// V10 QA-01 / SW-357-F2 — third pure core wiring: verificationDossier.
//
// GET /api/v1/v7/qualification/evidence now reads ONE persisted bundle at
// workforce_settings key `v7.qualification.dossier.v1` (schema
// shall.v7QualificationDossierInput.v1) and evaluates it through the pure
// verificationDossier core with the injected runtime clock.
//
// This suite covers the persisted input contract only (the full createApp
// route/auth/no-write case lives in v10-qa01-qualification-evidence-wiring):
//   - absent row -> wired:false, status not_run, report:null (no seeding);
//   - valid sealed GO bundle -> wired:true, status pass, verified report,
//     sanitized compact summary (never user text / evidence / signatures);
//   - LIMITED / pending(NO-GO) / blocked(NO-GO) verdicts map honestly;
//   - malformed JSON, schema drift, missing/mismatched digest, invalid plan
//     and evaluation throws are blocked, unwired, report:null, safe reason,
//     never revisited or repaired;
//   - canonical digest is order-independent and strict;
//   - reads are deterministic and the persisted row is byte-identical.
//
// No real accounts/devices/network; every DB is an in-memory or temp SQLite
// file; no Keychain / SecureStore code is loaded.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA,
  V7_QUALIFICATION_DOSSIER_INPUT_VERSION,
  V7_QUALIFICATION_DOSSIER_STATE_KEY,
  createV7QualificationEvidenceReader,
  digestV7QualificationDossierInput,
} from '../src/v7QualificationWiring.js';
import {
  VERIFICATION_DOSSIER_AREAS,
  canonicalJson,
  evaluateVerificationDossier,
  predeclareVerificationDossierPlan,
  verifyVerificationDossierReport,
} from '../../../packages/shall-product/src/verificationDossier.js';

const T0 = Date.parse('2026-12-23T10:00:00.000Z');
const T_BUILD = Date.parse('2026-12-23T10:05:00.000Z');
const T_EVIDENCE = Date.parse('2026-12-23T10:10:00.000Z');
const T_ATTEST = Date.parse('2026-12-23T10:12:00.000Z');
const T_NOW = Date.parse('2026-12-23T10:20:00.000Z');
const NOW_ISO = new Date(T_NOW).toISOString();
const BUILD_HASH = `sha256:${'a'.repeat(64)}`;

const SENTINELS = Object.freeze({
  dossierId: 'W630_DOSSIER_ID_SENTINEL_MUST_NOT_ECHO',
  candidateId: 'W630_CANDIDATE_ID_SENTINEL_MUST_NOT_ECHO',
  buildId: 'W630_BUILD_ID_SENTINEL_MUST_NOT_ECHO',
  candidateLabel: 'W630_CANDIDATE_LABEL_SENTINEL_MUST_NOT_ECHO',
  sourceRevision: 'W630_SOURCE_REVISION_SENTINEL_MUST_NOT_ECHO',
  candidateVersion: 'W630_CANDIDATE_VERSION_SENTINEL_MUST_NOT_ECHO',
  scopeLabel: 'W630_SCOPE_LABEL_SENTINEL_MUST_NOT_ECHO',
  scopeLimitation: 'W630_SCOPE_LIMITATION_SENTINEL_MUST_NOT_ECHO',
  evidenceNote: 'W630_EVIDENCE_NOTE_SENTINEL_MUST_NOT_ECHO',
  evidenceRef: 'W630_EVIDENCE_REF_SENTINEL_MUST_NOT_ECHO',
  attestationName: 'W630_ATTESTATION_NAME_SENTINEL_MUST_NOT_ECHO',
  attestationNotes: 'W630_ATTESTATION_NOTES_SENTINEL_MUST_NOT_ECHO',
  signature: 'W630_SIGNATURE_SENTINEL_MUST_NOT_ECHO',
  assignmentRef: 'W630_ASSIGNMENT_REF_SENTINEL_MUST_NOT_ECHO',
  defectTitle: 'W630_DEFECT_TITLE_SENTINEL_MUST_NOT_ECHO',
  findingTitle: 'W630_FINDING_TITLE_SENTINEL_MUST_NOT_ECHO',
  gateReason: 'W630_GATE_REASON_SENTINEL_MUST_NOT_ECHO',
});
const SENTINEL_VALUES = Object.freeze(Object.values(SENTINELS));

function assertSanitized(bundle, label = 'response') {
  const serialized = JSON.stringify(bundle);
  for (const sentinel of SENTINEL_VALUES) {
    assert.equal(serialized.includes(sentinel), false, `${label} must not echo ${sentinel}`);
  }
}

function makePlan(scopes = [{ kind: 'general', label: SENTINELS.scopeLabel }]) {
  return predeclareVerificationDossierPlan(
    { dossierId: SENTINELS.dossierId, scopes },
    { now: T0 },
  );
}

function makeCandidate() {
  return {
    candidateId: SENTINELS.candidateId,
    buildId: SENTINELS.buildId,
    buildHash: BUILD_HASH,
    builtAt: T_BUILD,
    implementerIds: ['impl-alice', 'impl-bob'],
    sourceRevision: SENTINELS.sourceRevision,
    label: SENTINELS.candidateLabel,
    version: SENTINELS.candidateVersion,
  };
}

function binding() {
  return {
    candidateId: SENTINELS.candidateId,
    buildId: SENTINELS.buildId,
    buildHash: BUILD_HASH,
  };
}

function evidenceId(scopeId, area) {
  return `ev:${scopeId}:${area}`;
}

function evidenceFor(plan) {
  const out = [];
  for (const scope of plan.scopes) {
    for (const area of VERIFICATION_DOSSIER_AREAS) {
      out.push({
        evidenceId: evidenceId(scope.scopeId, area),
        scopeId: scope.scopeId,
        area,
        ...binding(),
        status: 'passed',
        observedAt: T_EVIDENCE,
        evidenceRefs: [`receipt:${SENTINELS.evidenceRef}:${scope.scopeId}:${area}`],
        checks: [{ checkId: 'core', status: 'passed' }],
        notes: SENTINELS.evidenceNote,
      });
    }
  }
  return out;
}

function attestationsFor(plan) {
  const out = [];
  for (const scope of plan.scopes) {
    for (const area of VERIFICATION_DOSSIER_AREAS) {
      out.push({
        attestationId: `att:${scope.scopeId}:${area}`,
        reviewerId: 'vendor-reviewer-w630',
        reviewerName: SENTINELS.attestationName,
        vendorId: 'independent-vendor-w630',
        independent: true,
        cleanContext: true,
        scopeId: scope.scopeId,
        area,
        ...binding(),
        verdict: 'approved',
        attestedAt: T_ATTEST,
        signature: SENTINELS.signature,
        evidenceRefs: [evidenceId(scope.scopeId, area)],
        assignmentRef: SENTINELS.assignmentRef,
        notes: SENTINELS.attestationNotes,
      });
    }
  }
  return out;
}

function lowDefect() {
  return {
    defectId: 'defect-w630-low',
    severity: 'low',
    status: 'open',
    scopeId: null,
    area: null,
    title: SENTINELS.defectTitle,
    evidenceRefs: [`defect:${SENTINELS.evidenceRef}`],
  };
}

function lowFinding() {
  return {
    findingId: 'finding-w630-low',
    severity: 'low',
    scopeId: null,
    area: 'recovery',
    title: SENTINELS.findingTitle,
    recheck: null,
  };
}

function priorGateGo() {
  return {
    gateId: 'gate-w630-go',
    verdict: 'GO',
    scopeId: '*',
    reason: SENTINELS.gateReason,
  };
}

function makeDossierInput(overrides = {}, plan = makePlan()) {
  const bundle = {
    schema: V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA,
    version: V7_QUALIFICATION_DOSSIER_INPUT_VERSION,
    plan,
    candidate: makeCandidate(),
    evidence: evidenceFor(plan),
    attestations: attestationsFor(plan),
    defects: [lowDefect()],
    priorFindings: [lowFinding()],
    priorGates: [priorGateGo()],
    ...overrides,
  };
  bundle.digest = digestV7QualificationDossierInput(bundle);
  return bundle;
}

function reseal(bundle) {
  const copy = { ...bundle };
  copy.digest = digestV7QualificationDossierInput(copy);
  return copy;
}

function pureInputOf(bundle) {
  return {
    plan: bundle.plan,
    candidate: bundle.candidate,
    evidence: bundle.evidence,
    attestations: bundle.attestations,
    defects: bundle.defects,
    priorFindings: bundle.priorFindings,
    priorGates: bundle.priorGates,
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  return db;
}

function seedDossierRow(db, valueJson) {
  db.prepare(
    'INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?) '
    + 'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
  ).run(V7_QUALIFICATION_DOSSIER_STATE_KEY, valueJson, NOW_ISO);
}

function workforceSnapshot(db) {
  return db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
}

function readAt(db, now = T_NOW) {
  return createV7QualificationEvidenceReader({ db, now: () => now })();
}

function readWithRow(valueJson) {
  const db = makeDb();
  seedDossierRow(db, valueJson);
  return { db, bundle: readAt(db) };
}

function createTempDossierDb() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w630-dossier-'));
  const db = new DatabaseSync(join(dir, 'runtime.sqlite'));
  db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  return {
    db,
    cleanup() {
      try { db.close(); } catch { /* already closed */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    },
  };
}

// ===========================================================================
// T1 — absent persisted bundle stays honest not_run / unwired, never seeded
// ===========================================================================
test('W630 reader (empty store): verificationDossier is not_run/unwired, report null, only the no-input reason added; no row is seeded', () => {
  const db = makeDb();
  const before = JSON.stringify(workforceSnapshot(db));
  const reader = createV7QualificationEvidenceReader({ db, now: () => T_NOW });
  const bundle = reader();

  assert.equal(bundle.status, 'not_run');
  assert.deepEqual(bundle.statusReasons, [
    'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans', 'no_verification_dossier_input',
  ]);
  const vd = bundle.verificationDossier;
  assert.equal(vd.wired, false);
  assert.equal(vd.status, 'not_run');
  assert.deepEqual(vd.statusReasons, ['no_verification_dossier_input']);
  assert.equal(vd.report, null);
  assert.equal(vd.reportStatus, null);
  assert.equal(vd.verdict, null);
  assert.equal(vd.corruptionReason, null);
  assert.equal(vd.evaluationErrorCode, null);
  assert.deepEqual(vd.source, {
    key: V7_QUALIFICATION_DOSSIER_STATE_KEY,
    schema: V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA,
    statePresent: false,
    inputDigest: null,
    inputIntegrityVerified: false,
  });

  const core = bundle.cores.find((item) => item.id === 'verificationDossier');
  assert.equal(core.wired, false);
  assert.equal(core.status, 'not_run');
  assert.equal(core.via, 'evaluateVerificationDossier');
  assert.deepEqual(core.statusReasons, ['no_verification_dossier_input']);
  assert.equal(core.reportDigest, null);
  assert.equal(core.verdict, null);
  assert.equal(core.corruptionReason, null);
  assert.equal(core.evaluationErrorCode, null);
  assert.equal(typeof core.note, 'string');
  assert.deepEqual(core.sizes, { areas: 10, verdicts: ['NO-GO', 'LIMITED', 'GO'] });

  assert.equal(bundle.provenance.verificationDossierStateKey, V7_QUALIFICATION_DOSSIER_STATE_KEY);
  assert.equal(bundle.provenance.verificationDossierStateSchema, V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA);
  assert.equal(
    bundle.provenance.source,
    'persisted_v7_lifecycle_runs_qualification_state_dossier_permission_rehearsal_and_fault_lab_input',
  );
  assert.equal(bundle.provenance.permissionRehearsalStateKey, 'v7.qualification.permissionRehearsal.v1');
  assert.equal(bundle.provenance.permissionRehearsalStateSchema, 'shall.v7QualificationPermissionRehearsalInput.v1');
  assert.ok(bundle.limitations.some((line) => /all five wired cores to be evaluated/.test(line)));
  assert.ok(bundle.limitations.some((line) => /faultLab full-catalog coverage/.test(line)));
  assert.equal(bundle.limitations.some((line) => /faultLab is reported not wired/.test(line)), false);
  assert.ok(bundle.gaps.some((line) => /verificationDossier: wired only when/.test(line)));
  assert.ok(bundle.gaps.some((line) => /permissionRehearsal: wired only when/.test(line)));
  assert.ok(bundle.gaps.some((line) => /faultLab: wired only when/.test(line)));

  // Read-only + deterministic: no row appears and repeated reads are identical.
  assert.deepEqual(reader(), bundle);
  assert.equal(JSON.stringify(workforceSnapshot(db)), before);
  assert.deepEqual(workforceSnapshot(db), []);
});

// ===========================================================================
// T2 — real temp-file DB, valid sealed synthetic GO bundle => wired true
// ===========================================================================
test('W630 reader (valid sealed GO bundle, real temp-file DB): verificationDossier evaluates wired true/pass, report verified and sanitized; overall stays blocked because the other wired cores are not_run', () => {
  const tmp = createTempDossierDb();
  try {
    const plan = makePlan();
    const input = makeDossierInput({}, plan);
    seedDossierRow(tmp.db, JSON.stringify(input));
    const before = JSON.stringify(workforceSnapshot(tmp.db));

    const pure = evaluateVerificationDossier(pureInputOf(input), { now: T_NOW });
    assert.equal(pure.status, 'verified');
    assert.equal(pure.verdict, 'GO');
    assert.equal(verifyVerificationDossierReport(pure).valid, true);

    const reader = createV7QualificationEvidenceReader({ db: tmp.db, now: () => T_NOW });
    const bundle = reader();
    assert.equal(bundle.evaluatedAt, NOW_ISO);
    assert.equal(bundle.status, 'blocked', 'a GO dossier alone cannot be an overall pass: lifecycle + owner cores are not_run');
    assert.deepEqual(bundle.statusReasons, [
      'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans',
    ]);
    assert.equal(bundle.summary.lifecycleRunCount, 0);
    assert.equal(bundle.summary.evaluatedRunCount, 0);

    const vd = bundle.verificationDossier;
    assert.equal(vd.wired, true);
    assert.equal(vd.status, 'pass');
    assert.deepEqual(vd.statusReasons, []);
    assert.equal(vd.reportStatus, 'verified');
    assert.equal(vd.verdict, 'GO');
    assert.equal(vd.corruptionReason, null);
    assert.equal(vd.evaluationErrorCode, null);
    assert.deepEqual(vd.source, {
      key: V7_QUALIFICATION_DOSSIER_STATE_KEY,
      schema: V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA,
      statePresent: true,
      inputDigest: input.digest,
      inputIntegrityVerified: true,
    });

    const report = vd.report;
    assert.equal(report.schema, 'shall.verificationDossier.report.v1');
    assert.equal(report.version, 1);
    assert.equal(report.planDigest, plan.digest);
    assert.equal(report.digest, pure.digest);
    assert.equal(report.reportVerified, true);
    assert.equal(report.evaluatedAt, NOW_ISO);
    assert.equal(report.status, 'verified');
    assert.equal(report.verdict, 'GO');
    assert.equal(report.kiorlyAccessAuthorized, false);
    assert.equal(report.blockerCount, 0);
    assert.deepEqual(report.blockerCodes, []);
    assert.equal(report.pendingCount, 0);
    assert.deepEqual(report.pendingCodes, []);
    assert.deepEqual(report.counts, {
      scopes: 1,
      scopesByStatus: { pending: 0, blocked: 0, limited: 0, verified: 1 },
      scopesByVerdict: { 'NO-GO': 0, LIMITED: 0, GO: 1 },
      areasRequired: 10,
      areasVerified: 10,
      areasPending: 0,
      areasBlocked: 0,
      evidenceRecords: 10,
      acceptedEvidenceRecords: 10,
      attestations: 10,
      acceptedAttestations: 10,
      rejectedAttestations: 0,
      blockers: 0,
      pending: 0,
      defects: 1,
      openDefects: 1,
      blockingDefects: 0,
      priorFindings: 1,
      requiredPriorFindings: 0,
      satisfiedPriorFindings: 0,
      blockingPriorFindings: 0,
      priorGates: 1,
      appliedPriorGates: 0,
    });

    // Compact summary only: the full report (user text, scopes, evidence,
    // attestations, defects, prior records, boundary, kiorly block) is not copied.
    for (const key of [
      'dossierId', 'candidate', 'scopes', 'blockers', 'pending', 'attestationRejections',
      'evidence', 'attestations', 'defects', 'priorFindings', 'priorGates', 'kiorly', 'boundary',
    ]) {
      assert.equal(Object.prototype.hasOwnProperty.call(report, key), false, `compact summary must not copy report.${key}`);
    }
    assertSanitized(bundle, 'GO response');

    const core = bundle.cores.find((item) => item.id === 'verificationDossier');
    assert.equal(core.wired, true);
    assert.equal(core.status, 'pass');
    assert.equal(core.via, 'evaluateVerificationDossier');
    assert.equal(core.reportStatus, 'verified');
    assert.equal(core.verdict, 'GO');
    assert.equal(core.inputDigest, input.digest);
    assert.equal(core.planDigest, plan.digest);
    assert.equal(core.reportDigest, pure.digest);
    assert.equal(core.blockerCount, 0);
    assert.equal(core.pendingCount, 0);
    assert.equal(core.corruptionReason, null);
    assert.equal(core.evaluationErrorCode, null);
    assert.equal(core.counts.areasVerified, 10);
    assert.equal(typeof core.note, 'string');
    assert.match(core.note, /verified persisted/i);

    // Other cores are unchanged and still honest about their persisted inputs.
    const byId = Object.fromEntries(bundle.cores.map((item) => [item.id, item]));
    assert.equal(byId.evidenceGate.wired, false);
    assert.equal(byId.evidenceGate.status, 'not_run');
    assert.equal(byId.ownerReadinessReport.wired, false);
    assert.equal(byId.ownerReadinessReport.status, 'not_run');
    assert.equal(byId.permissionRehearsal.wired, false);
    assert.equal(byId.faultLab.wired, false);

    // Read-only + deterministic: the seeded row is byte-identical across reads.
    assert.equal(JSON.stringify(workforceSnapshot(tmp.db)), before);
    assert.deepEqual(reader(), bundle);
    assert.equal(JSON.stringify(workforceSnapshot(tmp.db)), before);
  } finally { tmp.cleanup(); }
});

// ===========================================================================
// T3 — digest helper: canonical, order-independent, strict
// ===========================================================================
test('W630 digest: canonical JSON ignores object key order, matches the pure canonical digest recomputation, changes on any content change and is strict sha256', () => {
  const input = makeDossierInput();
  const payload = {};
  for (const key of Object.keys(input)) if (key !== 'digest') payload[key] = input[key];
  const expected = `sha256:${createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex')}`;
  assert.equal(input.digest, expected);
  assert.match(input.digest, /^sha256:[0-9a-f]{64}$/);

  const reordered = Object.fromEntries(Object.entries(input).reverse());
  assert.equal(digestV7QualificationDossierInput(reordered), input.digest,
    'digest does not depend on JSON key order');

  const changed = { ...input, candidate: { ...input.candidate, label: 'changed' } };
  assert.notEqual(digestV7QualificationDossierInput(changed), input.digest);

  // A JSON text whose object key order is reversed still validates: the
  // digest is computed over canonical JSON, not over the raw text.
  const { bundle } = readWithRow(JSON.stringify(reordered));
  const pure = evaluateVerificationDossier(pureInputOf(input), { now: T_NOW });
  assert.equal(bundle.verificationDossier.wired, true);
  assert.equal(bundle.verificationDossier.status, 'pass');
  assert.equal(bundle.verificationDossier.report.digest, pure.digest);
  assert.equal(bundle.verificationDossier.source.inputDigest, input.digest);
  assert.equal(bundle.verificationDossier.verdict, 'GO');

  assert.throws(() => digestV7QualificationDossierInput(null), TypeError);
  assert.throws(() => digestV7QualificationDossierInput([]), TypeError);
});

// ===========================================================================
// T4 — LIMITED maps honestly to blocked (not pass)
// ===========================================================================
test('W630 reader (valid sealed LIMITED bundle): verificationDossier is wired true, status blocked, reportStatus limited and verdict LIMITED; never pass', () => {
  const plan = makePlan([{
    kind: 'sandbox',
    limited: true,
    limitations: [SENTINELS.scopeLimitation],
    label: SENTINELS.scopeLabel,
  }]);
  const input = makeDossierInput({}, plan);
  const pure = evaluateVerificationDossier(pureInputOf(input), { now: T_NOW });
  assert.equal(pure.status, 'limited');
  assert.equal(pure.verdict, 'LIMITED');

  const { bundle } = readWithRow(JSON.stringify(input));
  assert.equal(bundle.status, 'blocked');
  assert.deepEqual(bundle.statusReasons, [
    'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans', 'verification_dossier_limited',
  ]);
  const vd = bundle.verificationDossier;
  assert.equal(vd.wired, true);
  assert.equal(vd.status, 'blocked');
  assert.deepEqual(vd.statusReasons, ['verification_dossier_limited']);
  assert.equal(vd.reportStatus, 'limited');
  assert.equal(vd.verdict, 'LIMITED');
  assert.equal(vd.report.status, 'limited');
  assert.equal(vd.report.verdict, 'LIMITED');
  assert.equal(vd.report.reportVerified, true);
  assert.equal(vd.report.digest, pure.digest);
  assert.equal(vd.report.counts.scopesByStatus.limited, 1);
  assert.equal(vd.report.counts.scopesByVerdict.LIMITED, 1);
  assert.equal(vd.report.counts.areasVerified, 10, 'a limited scope can still have every area verified');
  assertSanitized(bundle, 'LIMITED response');
});

// ===========================================================================
// T5 — NO-GO: pending (missing independent review) and blocked (critical defect)
// ===========================================================================
test('W630 reader (valid sealed pending NO-GO bundle): missing independent review stays wired true but blocked with the pending reason and pure pending codes', () => {
  const plan = makePlan();
  const input = makeDossierInput({ attestations: attestationsFor(plan).slice(1) }, plan);
  const pure = evaluateVerificationDossier(pureInputOf(input), { now: T_NOW });
  assert.equal(pure.status, 'pending');
  assert.equal(pure.verdict, 'NO-GO');

  const { bundle } = readWithRow(JSON.stringify(input));
  assert.equal(bundle.status, 'blocked');
  assert.deepEqual(bundle.statusReasons, [
    'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans', 'verification_dossier_pending',
  ]);
  const vd = bundle.verificationDossier;
  assert.equal(vd.wired, true);
  assert.equal(vd.status, 'blocked');
  assert.deepEqual(vd.statusReasons, ['verification_dossier_pending']);
  assert.equal(vd.reportStatus, 'pending');
  assert.equal(vd.verdict, 'NO-GO');
  assert.equal(vd.report.status, 'pending');
  assert.equal(vd.report.verdict, 'NO-GO');
  assert.equal(vd.report.reportVerified, true);
  assert.equal(vd.report.digest, pure.digest);
  assert.equal(vd.report.counts.acceptedAttestations, 9);
  assert.equal(vd.report.counts.pending, 1);
  assert.equal(vd.report.counts.blockers, 0);
  assert.ok(vd.report.pendingCodes.includes('independent_review_missing'));
  assert.deepEqual(vd.report.blockerCodes, []);
  assertSanitized(bundle, 'pending NO-GO response');
});

test('W630 reader (valid sealed blocked NO-GO bundle): an open critical defect blocks the pure verdict, and its title is never echoed', () => {
  const input = makeDossierInput({
    defects: [{
      defectId: 'defect-w630-critical',
      severity: 'critical',
      status: 'open',
      scopeId: null,
      area: null,
      title: SENTINELS.defectTitle,
    }],
  });
  const pure = evaluateVerificationDossier(pureInputOf(input), { now: T_NOW });
  assert.equal(pure.status, 'blocked');
  assert.equal(pure.verdict, 'NO-GO');

  const { bundle } = readWithRow(JSON.stringify(input));
  assert.equal(bundle.status, 'blocked');
  assert.deepEqual(bundle.statusReasons, [
    'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans', 'verification_dossier_no_go',
  ]);
  const vd = bundle.verificationDossier;
  assert.equal(vd.wired, true);
  assert.equal(vd.status, 'blocked');
  assert.deepEqual(vd.statusReasons, ['verification_dossier_no_go']);
  assert.equal(vd.reportStatus, 'blocked');
  assert.equal(vd.verdict, 'NO-GO');
  assert.equal(vd.report.status, 'blocked');
  assert.equal(vd.report.verdict, 'NO-GO');
  assert.equal(vd.report.reportVerified, true);
  assert.equal(vd.report.digest, pure.digest);
  assert.equal(vd.report.counts.blockingDefects, 1);
  assert.equal(vd.report.counts.blockers, pure.counts.blockers);
  assert.ok(vd.report.blockerCodes.includes('critical_defect_open'));
  assert.ok(vd.report.blockerCount >= 1);
  assertSanitized(bundle, 'blocked NO-GO response');
});

// ===========================================================================
// T6 — corrupt input: blocked, unwired, report null, safe reason, never repaired
// ===========================================================================
test('W630 reader (corrupt/malformed/duplicate-member/digest-mismatched/invalid-plan/throw): blocked with wired:false, report:null, a fixed corruptionReason and no echo or repair', () => {
  const valid = makeDossierInput();
  const validText = JSON.stringify(valid);
  const withoutDigest = { ...valid };
  delete withoutDigest.digest;
  const invalidPlan = { ...valid, plan: { ...valid.plan, requiredAreas: valid.plan.requiredAreas.slice(0, 3) } };
  invalidPlan.digest = digestV7QualificationDossierInput(invalidPlan);
  const duplicateScopeId = valid.plan.scopes[0].scopeId;

  const cases = [
    {
      label: 'invalid JSON',
      raw: '{W630_RAW_CORRUPT_SENTINEL_MUST_NOT_ECHO',
      reason: 'input_parse',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'duplicate top-level plan member (valid sealed plan last)',
      raw: validText.replace('"plan":', `"plan":${JSON.stringify(invalidPlan.plan)},"plan":`),
      reason: 'input_duplicate_member',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'duplicate schema member with an escaped spelling',
      raw: validText.replace(
        `"schema":${JSON.stringify(V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA)}`,
        `"\\u0073chema":${JSON.stringify(V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA)},"schema":${JSON.stringify(V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA)}`,
      ),
      reason: 'input_duplicate_member',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'duplicate member in a nested plan scope object',
      raw: validText.replace(
        `"scopeId":${JSON.stringify(duplicateScopeId)}`,
        `"scopeId":${JSON.stringify(duplicateScopeId)},"scopeId":${JSON.stringify(duplicateScopeId)}`,
      ),
      reason: 'input_duplicate_member',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'malformed JSON that also repeats a member name (malformed wins)',
      raw: `${validText.slice(0, -1)},"plan":${JSON.stringify(invalidPlan.plan)},}`,
      reason: 'input_parse',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'non-object JSON',
      raw: JSON.stringify(['W630_ARRAY_SENTINEL_MUST_NOT_ECHO']),
      reason: 'input_schema',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'wrong schema',
      raw: JSON.stringify({ ...valid, schema: 'shall.wrong.v1' }),
      reason: 'input_schema',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'wrong version',
      raw: JSON.stringify({ ...valid, version: 2 }),
      reason: 'input_schema',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'extra top-level field',
      raw: JSON.stringify({ ...valid, extra: 'W630_EXTRA_SENTINEL_MUST_NOT_ECHO' }),
      reason: 'input_schema',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'missing digest',
      raw: JSON.stringify(withoutDigest),
      reason: 'input_digest',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'malformed digest',
      raw: JSON.stringify({ ...valid, digest: 'sha256:W630_BAD_DIGEST_SENTINEL' }),
      reason: 'input_digest',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'digest mismatch',
      raw: JSON.stringify({
        ...valid,
        candidate: { ...valid.candidate, label: 'W630_DIGEST_TAMPER_SENTINEL_MUST_NOT_ECHO' },
      }),
      reason: 'input_digest_mismatch',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'invalid sealed plan with valid bundle digest',
      raw: JSON.stringify(invalidPlan),
      reason: 'plan_invalid',
      integrity: true,
      errorCode: 'verificationDossier/plan-tampered',
    },
  ];

  for (const item of cases) {
    const db = makeDb();
    seedDossierRow(db, item.raw);
    const before = JSON.stringify(workforceSnapshot(db));
    const reader = createV7QualificationEvidenceReader({ db, now: () => T_NOW });
    const bundle = reader();
    const vd = bundle.verificationDossier;
    const core = bundle.cores.find((entry) => entry.id === 'verificationDossier');

    assert.equal(bundle.status, 'blocked', item.label);
    assert.equal(vd.wired, false, item.label);
    assert.equal(vd.status, 'blocked', item.label);
    assert.equal(vd.report, null, item.label);
    assert.equal(vd.reportStatus, null, item.label);
    assert.equal(vd.verdict, null, item.label);
    assert.equal(vd.corruptionReason, item.reason, item.label);
    assert.equal(vd.evaluationErrorCode, item.errorCode, item.label);
    assert.equal(vd.source.statePresent, true, item.label);
    assert.equal(vd.source.inputIntegrityVerified, item.integrity, item.label);
    assert.equal(vd.statusReasons.length, 1, item.label);
    assert.match(vd.statusReasons[0], /^verification_dossier_[a-z_]+$/, item.label);
    assert.equal(core.wired, false, item.label);
    assert.equal(core.status, 'blocked', item.label);
    assert.equal(core.corruptionReason, item.reason, item.label);
    assert.equal(core.reportDigest, null, item.label);
    assert.equal(core.verdict, null, item.label);
    assert.equal(JSON.stringify(bundle).includes(item.raw), false, `${item.label}: raw bundle text must not be echoed`);
    assert.equal(JSON.stringify(bundle).includes('W630_RAW_CORRUPT_SENTINEL'), false, item.label);
    assert.equal(JSON.stringify(bundle).includes('W630_DIGEST_TAMPER_SENTINEL'), false, item.label);
    // The corrupt row is left exactly as written: never repaired, reset or rewritten.
    assert.equal(JSON.stringify(workforceSnapshot(db)), before, `${item.label}: row is unchanged`);
    assert.deepEqual(reader(), bundle, `${item.label}: deterministic`);
  }

  // A valid, self-consistent bundle can still throw inside the pure core when
  // evaluated against the injected runtime clock (candidate built after now).
  {
    const db = makeDb();
    seedDossierRow(db, JSON.stringify(valid));
    const before = JSON.stringify(workforceSnapshot(db));
    const bundle = createV7QualificationEvidenceReader({ db, now: () => T_BUILD - 1 })();
    const vd = bundle.verificationDossier;
    assert.equal(bundle.status, 'blocked');
    assert.equal(vd.wired, false);
    assert.equal(vd.status, 'blocked');
    assert.equal(vd.report, null);
    assert.equal(vd.corruptionReason, 'evaluate_failed');
    assert.deepEqual(vd.statusReasons, ['verification_dossier_evaluation_failed']);
    assert.equal(vd.evaluationErrorCode, 'verificationDossier/candidate-from-future');
    assert.equal(vd.source.statePresent, true);
    assert.equal(vd.source.inputIntegrityVerified, true);
    assert.equal(vd.source.inputDigest, valid.digest);
    const core = bundle.cores.find((entry) => entry.id === 'verificationDossier');
    assert.equal(core.wired, false);
    assert.equal(core.status, 'blocked');
    assert.equal(core.corruptionReason, 'evaluate_failed');
    assert.equal(core.evaluationErrorCode, 'verificationDossier/candidate-from-future');
    assert.equal(core.reportDigest, null);
    assert.equal(JSON.stringify(bundle).includes('candidate-from-future'), true,
      'only the safe pure error code is reported');
    assert.equal(JSON.stringify(bundle).includes('later than the evaluation time'), false,
      'the pure error message and raw input are never echoed');
    assertSanitized(bundle, 'evaluation-failed response');
    assert.equal(JSON.stringify(workforceSnapshot(db)), before);
  }
});
