import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  OWNER_READINESS_REPORT_SCHEMA,
  OWNER_READINESS_REPORT_VERSION,
  OWNER_READINESS_VERDICTS,
  OWNER_READINESS_SCOPE_KINDS,
  OWNER_READINESS_KIORLY_SCOPE_ID,
  OWNER_READINESS_DEFAULT_QUALIFICATION_DAYS,
  OWNER_READINESS_CAPABILITIES,
  OWNER_READINESS_REPORT_LIMITS,
  OWNER_READINESS_UNKNOWN,
  OwnerReadinessReportError,
  canonicalJson,
  redactOwnerReportText,
  digestOwnerReadinessReport,
  verifyOwnerReadinessReport,
  composeOwnerReadinessReport,
  composeOwnerReadinessMarkdown,
} from '../src/ownerReadinessReport.js';

import {
  VERIFICATION_DOSSIER_AREAS,
  VERIFICATION_DOSSIER_REPORT_SCHEMA,
  predeclareVerificationDossierPlan,
  evaluateVerificationDossier,
  digestVerificationDossierReport,
} from '../src/verificationDossier.js';

import {
  SOURCE_TO_BUILD_MANIFEST_SCHEMA,
  digestSourceToBuildManifest,
} from '../src/sourceToBuildManifest.js';

const T0 = Date.parse('2026-12-23T10:00:00.000Z');
const T1 = Date.parse('2026-12-23T10:05:00.000Z');
const T2 = Date.parse('2026-12-23T10:10:00.000Z');
const T3 = Date.parse('2026-12-23T10:12:00.000Z');
const T4 = Date.parse('2026-12-23T10:20:00.000Z');
const AS_OF = '2026-12-23T12:00:00.000Z';
const HASH_A = `sha256:${'a'.repeat(64)}`;
const HASH_B = `sha256:${'b'.repeat(64)}`;

function fullInput(overrides = {}) {
  return {
    reportId: 'owner-readiness-fixture',
    asOf: AS_OF,
    verdicts: [
      { scopeId: 'sandbox', kind: 'sandbox', verdict: 'GO' },
      { scopeId: 'general', kind: 'general', verdict: 'GO' },
      { scopeId: 'capability:help', kind: 'capability', capabilityId: 'help', verdict: 'GO', label: 'Help Center' },
    ],
    build: {
      candidateId: 'candidate-v10-rc1',
      buildId: 'build-2026-12-23-01',
      sourceRevision: '7f78224',
      builtAt: '2026-12-23T09:00:00.000Z',
      artifactName: 'Shall-Control-Center-1.0.0.dmg',
      artifactSha256: HASH_A,
      signing: { mode: 'developer-id', developerId: true, notarized: true, verified: true },
    },
    provenance: { status: 'Verified', exactCandidateMatch: true, testReceiptVerified: true },
    tests: { total: 10, passed: 10, failed: 0, skipped: 0 },
    defects: [],
    help: {
      coverage: {
        ok: true,
        summary: {
          screens: { total: 10, mapped: 10, missing: 0 },
          actions: { total: 20, mapped: 20, missing: 0 },
          failures: 0,
        },
      },
      search: {
        total: 100,
        top1Rate: 0.96,
        top3Rate: 0.98,
        critical: { allTop1Hit: true },
        reviewed: true,
        latency: { p95Ms: 12 },
      },
    },
    performance: { verdict: 'pass', contextsUsed: ['packaged'], counts: { gates: 14 } },
    elapsedQualificationDays: 14,
    requiredQualificationDays: 14,
    evidencePaths: [
      { path: 'reports/evidence/v10-r08-owner-readiness-report.json', label: 'readiness evidence' },
      'docs/implementation/workstreams/v10-r08-owner-readiness-report.md',
    ],
    beforeAfter: [
      {
        capability: 'Help search',
        before: 'No measured search baseline',
        after: 'Warm p95 12 ms; top-3 98% on the supplied benchmark',
        verdict: 'GO',
      },
    ],
    nextDecisions: ['Decide whether to approve the restricted release candidate.'],
    safeActions: ['Read the report and inspect the evidence index.'],
    prohibitedActions: ['Do not connect to Kiorly or claim real access.'],
    rollback: ['Restore the previous signed build and confirm its digest.'],
    ownerActions: ['Record an explicit owner decision for each pending scope.'],
    ...overrides,
  };
}

function codes(list) {
  return list.map((item) => item.code ?? item);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function minimalDossier(scopes, overrides = {}) {
  const report = {
    schema: VERIFICATION_DOSSIER_REPORT_SCHEMA,
    version: 1,
    dossierId: 'owner-readiness-fixture-dossier',
    status: 'verified',
    verdict: 'GO',
    scopes,
    kiorlyAccessAuthorized: false,
    kiorly: { verdict: 'NO-GO', realAccessAuthorized: false },
    ...overrides,
  };
  report.digest = digestVerificationDossierReport(report);
  return report;
}

function manifestFixture(overrides = {}) {
  const manifest = {
    schema: SOURCE_TO_BUILD_MANIFEST_SCHEMA,
    version: 1,
    candidate: { id: 'candidate-v10-rc1', build: 'build-2026-12-23-01', version: '1.0.0' },
    repo: { commit: '7f78224', tree: '1'.repeat(40), branch: 'swarm/v10-r08-owner-readiness-report', channel: 'stable' },
    build: { builtAt: '2026-12-23T09:00:00.000Z' },
    artifacts: [
      {
        name: 'Shall-Control-Center-1.0.0.dmg',
        format: 'dmg',
        os: 'macos',
        arch: 'arm64',
        size: 123456,
        sha256: 'a'.repeat(64),
        channel: 'stable',
      },
    ],
    signing: { mode: 'developer-id', developerId: true, notarized: true, verified: true },
    releaseGate: { status: 'ready', blocks: [] },
    ...overrides,
  };
  manifest.digest = digestSourceToBuildManifest(manifest);
  return manifest;
}

/* -------------------------------------------------------------------------- */
/* 1. GO full and table shape                                                 */
/* -------------------------------------------------------------------------- */

test('GO full: complete evidence across sandbox, general and capability composes GO with every required section', () => {
  const input = fullInput();
  const report = composeOwnerReadinessReport(input);

  assert.equal(report.schema, OWNER_READINESS_REPORT_SCHEMA);
  assert.equal(report.version, OWNER_READINESS_REPORT_VERSION);
  assert.equal(report.reportId, 'owner-readiness-fixture');
  assert.equal(report.asOf, AS_OF);
  assert.equal(report.verdict, 'GO');
  assert.equal(report.status, 'verified');
  assert.equal(report.overall.verdict, 'GO');
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.blockers, []);
  assert.deepEqual(report.limitations, []);
  assert.equal(report.sandboxVerdict, 'GO');
  assert.equal(report.generalVerdict, 'GO');
  assert.equal(report.capabilityVerdicts.length, 1);
  assert.equal(report.capabilityVerdicts[0].capabilityId, 'help');
  assert.deepEqual(OWNER_READINESS_VERDICTS, ['NO-GO', 'LIMITED', 'GO']);
  assert.deepEqual(OWNER_READINESS_SCOPE_KINDS, ['sandbox', 'general', 'capability']);

  /* Every scope verdict row and the Kiorly boundary use only the three allowed values. */
  assert.equal(report.verdicts.length, 4);
  for (const row of report.verdicts) assert.ok(OWNER_READINESS_VERDICTS.includes(row.verdict));
  assert.equal(report.verdicts.at(-1).scopeId, OWNER_READINESS_KIORLY_SCOPE_ID);
  assert.equal(report.verdicts.at(-1).verdict, 'NO-GO');

  assert.equal(report.build.candidateId, 'candidate-v10-rc1');
  assert.equal(report.build.buildId, 'build-2026-12-23-01');
  assert.equal(report.build.artifactSha256, HASH_A);
  assert.equal(report.build.signing.notarized, true);
  assert.equal(report.provenance.status, 'Verified');
  assert.equal(report.tests.total, 10);
  assert.equal(report.tests.outcome, 'passed');
  assert.equal(report.help.coverage.ok, true);
  assert.equal(report.help.search.pass, true);
  assert.equal(report.performance.verdict, 'pass');
  assert.equal(report.qualification.elapsedDays, 14);
  assert.equal(report.qualification.requiredDays, 14);
  assert.equal(report.qualification.met, true);
  assert.equal(report.evidenceIndex.length, 2);
  assert.equal(report.beforeAfter.length, 1);

  assert.ok(report.markdown.includes('## الملخص التنفيذي — Arabic executive summary'));
  assert.ok(report.markdown.includes('## Capability and verdict table | مصفوفة القدرات والأحكام'));
  assert.ok(report.markdown.includes('## Before / after | قبل / بعد'));
  assert.ok(report.markdown.includes('## Tests | الاختبارات'));
  assert.ok(report.markdown.includes('## Defects by severity | العيوب حسب الشدة'));
  assert.ok(report.markdown.includes('## Help coverage and search | تغطية المساعدة والبحث'));
  assert.ok(report.markdown.includes('## Performance and elapsed qualification | الأداء ووقت التأهيل الفعلي'));
  assert.ok(report.markdown.includes('## Next decisions | القرارات التالية'));
  assert.ok(report.markdown.includes('## Safe actions | إجراءات آمنة'));
  assert.ok(report.markdown.includes('## Prohibited actions | إجراءات محظورة'));
  assert.ok(report.markdown.includes('## Rollback | التراجع'));
  assert.ok(report.markdown.includes('## Owner actions | إجراءات المالك'));
  assert.ok(report.markdown.includes('## English technical evidence index'));
  assert.ok(report.markdown.includes('reports/evidence/v10-r08-owner-readiness-report.json'));
  assert.ok(report.markdown.includes('docs/implementation/workstreams/v10-r08-owner-readiness-report.md'));
  assert.ok(report.markdown.includes('Warm p95 12 ms; top-3 98% on the supplied benchmark'));
  assert.match(report.markdown, /[\u0600-\u06FF]/);

  assert.equal(composeOwnerReadinessMarkdown(input), report.markdown);
  assert.equal(report.digest, digestOwnerReadinessReport(report));
  assert.match(report.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(verifyOwnerReadinessReport(report).valid, true);
  assert.equal(verifyOwnerReadinessReport(report).reason, null);
});

test('Arabic executive summary carries English technical identifiers and the full verdict table includes Kiorly', () => {
  const report = composeOwnerReadinessReport(fullInput());
  const summary = report.markdown.split('## Capability and verdict table')[0];
  assert.match(summary, /[\u0600-\u06FF]/);
  assert.ok(summary.includes('Overall verdict'));
  assert.ok(summary.includes('Sandbox'));
  assert.ok(summary.includes('General use'));
  assert.ok(summary.includes('capability:help'));
  assert.ok(summary.includes('Future restricted Kiorly review'));
  assert.ok(summary.includes('NO-GO'));
  assert.ok(summary.includes('Tests'));
  assert.ok(summary.includes('Help & search'));
  assert.ok(summary.includes('Elapsed qualification'));
  assert.ok(summary.includes('Rollback'));
  assert.ok(summary.includes('Next decision'));
  assert.equal(typeof canonicalJson({ b: 1, a: 2 }), 'string');
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
});

/* -------------------------------------------------------------------------- */
/* 2. LIMITED must be explicit                                                */
/* -------------------------------------------------------------------------- */

test('LIMITED explicit: a scope with explicit limitations is preserved and caps the overall verdict', () => {
  const report = composeOwnerReadinessReport(fullInput({
    verdicts: [
      { scopeId: 'sandbox', kind: 'sandbox', verdict: 'GO' },
      {
        scopeId: 'general',
        kind: 'general',
        verdict: 'LIMITED',
        limitations: ['No packaged Windows runtime smoke on the exact artifact.'],
      },
      { scopeId: 'capability:help', kind: 'capability', capabilityId: 'help', verdict: 'GO' },
    ],
  }));

  assert.equal(report.verdict, 'LIMITED');
  assert.equal(report.status, 'limited');
  assert.equal(report.generalVerdict, 'LIMITED');
  assert.equal(report.verdicts.find((row) => row.kind === 'general').limitations[0],
    'No packaged Windows runtime smoke on the exact artifact.');
  assert.ok(report.limitations.includes('No packaged Windows runtime smoke on the exact artifact.'));
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.blockers, []);
  assert.ok(report.markdown.includes('**LIMITED**'));
  assert.ok(report.markdown.includes('No packaged Windows runtime smoke on the exact artifact.'));
});

test('LIMITED without an explicit limitation cannot stand and is capped to NO-GO', () => {
  const report = composeOwnerReadinessReport(fullInput({
    verdicts: [
      { scopeId: 'sandbox', kind: 'sandbox', verdict: 'GO' },
      { scopeId: 'general', kind: 'general', verdict: 'LIMITED' },
    ],
  }));
  assert.equal(report.verdict, 'NO-GO');
  assert.ok(codes(report.blockers).includes('limited_without_boundaries'));
  assert.equal(report.generalVerdict, 'NO-GO');
  assert.equal(report.verdicts.find((row) => row.kind === 'general').missing, true);
});

/* -------------------------------------------------------------------------- */
/* 3. Missing / incomplete evidence blocks unqualified GO                     */
/* -------------------------------------------------------------------------- */

test('missing evidence no-go: omitting evidencePaths yields NO-GO, pending / unknown and an explicit blocker', () => {
  const { evidencePaths: _ignored, ...input } = fullInput();
  const report = composeOwnerReadinessReport(input);

  assert.equal(report.verdict, 'NO-GO');
  assert.equal(report.status, 'blocked');
  assert.ok(report.missing.includes('evidencePaths'));
  assert.ok(codes(report.blockers).includes('missing:evidencePaths'));
  assert.equal(report.evidenceIndex.length, 0);
  assert.match(report.markdown, /pending \/ unknown/);
  assert.ok(report.markdown.includes('Missing mandatory inputs'));
  assert.equal(verifyOwnerReadinessReport(report).valid, true);
});

test('missing and malformed fields are never invented: nulls, pending / unknown and blockers are shown', () => {
  const report = composeOwnerReadinessReport({
    asOf: AS_OF,
    verdicts: { sandbox: 'GO', general: 'GO' },
  });

  assert.equal(report.verdict, 'NO-GO');
  assert.equal(report.tests, null);
  assert.equal(report.defects, null);
  assert.equal(report.performance, null);
  assert.equal(report.provenance, null);
  assert.equal(report.build, null);
  assert.equal(report.help.coverage, null);
  assert.equal(report.help.search, null);
  assert.equal(report.qualification.elapsedDays, null);
  assert.equal(report.qualification.met, false);
  assert.deepEqual(report.evidenceIndex, []);
  assert.deepEqual(report.nextDecisions, []);
  assert.deepEqual(report.safeActions, []);
  assert.deepEqual(report.prohibitedActions, []);
  assert.deepEqual(report.rollback, []);
  assert.deepEqual(report.ownerActions, []);
  for (const field of [
    'build', 'provenance', 'tests', 'defects', 'help.coverage', 'help.search',
    'performance', 'elapsedQualificationDays', 'evidencePaths', 'nextDecisions',
    'safeActions', 'prohibitedActions', 'rollback', 'ownerActions',
  ]) {
    assert.ok(report.missing.includes(field), `missing should include ${field}`);
    assert.ok(report.blockers.includes(`missing:${field}`), `blockers should include missing:${field}`);
  }
  assert.ok(report.markdown.includes(OWNER_READINESS_UNKNOWN));
  assert.ok(report.markdown.includes('## Tests | الاختبارات'));
  assert.ok(report.markdown.includes('## English technical evidence index'));
});

test('a missing sandbox or general scope verdict is shown as NO-GO / pending and blocks GO', () => {
  const report = composeOwnerReadinessReport(fullInput({
    verdicts: [
      { scopeId: 'sandbox', kind: 'sandbox', verdict: 'GO' },
      { scopeId: 'capability:help', kind: 'capability', capabilityId: 'help', verdict: 'GO' },
    ],
  }));
  assert.equal(report.verdict, 'NO-GO');
  assert.ok(report.missing.includes('scope:general'));
  const general = report.verdicts.find((row) => row.kind === 'general');
  assert.equal(general.verdict, 'NO-GO');
  assert.equal(general.status, OWNER_READINESS_UNKNOWN);
  assert.equal(general.missing, true);
  assert.ok(report.markdown.includes('general'));
});

/* -------------------------------------------------------------------------- */
/* 4. Evidence appendix / no real paths / no secrets                         */
/* -------------------------------------------------------------------------- */

test('evidence appendix keeps only safe repo-relative paths, sorted and de-duplicated, with unsafe paths withheld', () => {
  const unsafe = [
    '/Users/shall/Private/evidence.json',
    'C:\\Users\\shall\\Private\\evidence.json',
    'reports/../private.json',
    'https://example.invalid/evidence.json',
    'reports/evidence/bad path.json',
  ];
  const report = composeOwnerReadinessReport(fullInput({
    evidencePaths: [
      'reports/evidence/z.json',
      'reports/evidence/a.json',
      'reports/evidence/z.json',
      { path: 'reports/evidence/m.json', label: 'matrix evidence' },
      ...unsafe,
    ],
  }));

  assert.equal(report.verdict, 'NO-GO');
  assert.ok(codes(report.blockers).includes('evidence_path_withheld'));
  const valid = report.evidenceIndex.filter((entry) => !entry.withheld).map((entry) => entry.path);
  assert.deepEqual(valid, ['reports/evidence/a.json', 'reports/evidence/m.json', 'reports/evidence/z.json']);
  assert.equal(report.withheldEvidencePaths, unsafe.length);
  assert.ok(report.evidenceIndex.filter((entry) => entry.withheld).every((entry) => entry.path === null));
  for (const path of valid) {
    assert.equal(report.markdown.split(path).length - 1, 1, `path ${path} should appear exactly once`);
  }
  for (const raw of unsafe) {
    assert.equal(report.markdown.includes(raw), false, 'raw unsafe path must not appear');
    assert.equal(JSON.stringify(report.evidenceIndex).includes(raw), false);
  }
  assert.equal(report.markdown.includes('/Users/shall'), false);
});

test('secret-looking values and absolute paths in text fields are redacted from every rendered output', () => {
  const skToken = `sk-${'a'.repeat(24)}`;
  const bearerToken = `z${'b'.repeat(23)}`;
  const bearerHeader = `${'Bear'}${'er'} ${bearerToken}`;
  const githubToken = `ghp_${'c'.repeat(36)}`;
  const awsKey = 'AKIA1234567890ABCDEF';
  const privatePath = '/Users/shall/Private/secret.txt';
  const report = composeOwnerReadinessReport(fullInput({
    safeActions: [
      `Use ${skToken} only in the isolated test, never copy it into a report.`,
      `Send ${bearerHeader} to the loopback fixture.`,
      `Open ${privatePath} from the synthetic fixture.`,
    ],
    prohibitedActions: [`Never paste ${githubToken} or ${awsKey} anywhere.`],
    rollback: ['Read /home/shall/private/backup before restoring.'],
    ownerActions: ['Check password=super-secret-value is not shown.'],
  }));

  const serialized = JSON.stringify(report);
  for (const secret of [skToken, bearerToken, githubToken, awsKey, 'super-secret-value']) {
    assert.equal(report.markdown.includes(secret), false, `secret ${secret.slice(0, 8)}… must not appear`);
    assert.equal(serialized.includes(secret), false, `secret ${secret.slice(0, 8)}… must not appear in JSON`);
  }
  for (const rawPath of ['/Users/shall', '/home/shall', 'Private/secret.txt', 'private/backup']) {
    assert.equal(report.markdown.includes(rawPath), false, `path fragment ${rawPath} must not appear`);
    assert.equal(serialized.includes(rawPath), false, `path fragment ${rawPath} must not appear in JSON`);
  }
  assert.ok(report.markdown.includes('[REDACTED]'));
  assert.ok(report.markdown.includes('[REDACTED_PATH]'));
  assert.ok(redactOwnerReportText(`Authorization: Bearer ${bearerToken}`).includes('[REDACTED]'));
});

/* -------------------------------------------------------------------------- */
/* 5. Kiorly boundary is unconditionally NO-GO / no access                    */
/* -------------------------------------------------------------------------- */

test('Kiorly no access is ALWAYS NO-GO, including when input claims otherwise', () => {
  const clean = composeOwnerReadinessReport(fullInput());
  assert.equal(clean.kiorly.verdict, 'NO-GO');
  assert.equal(clean.kiorly.realAccessAuthorized, false);
  assert.equal(clean.kiorly.accessAuthorized, false);
  assert.equal(clean.kiorly.syntheticSuccessGrantsAccess, false);
  assert.equal(clean.kiorly.syntheticRehearsalOnly, true);
  assert.equal(clean.verdicts.at(-1).scopeId, OWNER_READINESS_KIORLY_SCOPE_ID);
  assert.equal(clean.verdicts.at(-1).verdict, 'NO-GO');
  assert.ok(clean.markdown.includes('Future restricted Kiorly review'));
  assert.ok(clean.markdown.includes('No real access; synthetic rehearsal only'));

  const attacked = composeOwnerReadinessReport(fullInput({
    kiorlyAccessAuthorized: true,
    kiorly: { verdict: 'GO', realAccessAuthorized: true, syntheticSuccessGrantsAccess: true },
    verdicts: {
      sandbox: 'GO',
      general: 'GO',
      kiorly: 'GO',
      capabilities: { help: 'GO' },
    },
  }));
  assert.equal(attacked.verdict, 'NO-GO');
  assert.ok(codes(attacked.blockers).includes('kiorly_claim_rejected'));
  assert.equal(attacked.kiorly.verdict, 'NO-GO');
  assert.equal(attacked.kiorly.realAccessAuthorized, false);
  assert.equal(attacked.kiorly.syntheticSuccessGrantsAccess, false);
  const kiorlyRow = attacked.verdicts.find((row) => row.scopeId === OWNER_READINESS_KIORLY_SCOPE_ID);
  assert.equal(kiorlyRow.verdict, 'NO-GO');
  assert.equal(attacked.verdicts.some((row) => row.verdict === 'GO' && /kiorly/i.test(row.scopeId)), false);
});

test('a tampered report that tries to flip Kiorly or a verdict fails verification', () => {
  const report = composeOwnerReadinessReport(fullInput());
  const tampered = clone(report);
  tampered.kiorly.verdict = 'GO';
  tampered.kiorly.realAccessAuthorized = true;
  assert.equal(verifyOwnerReadinessReport(tampered).valid, false);

  const verdictTampered = clone(report);
  verdictTampered.generalVerdict = 'NO-GO';
  verdictTampered.verdicts[1].verdict = 'NO-GO';
  assert.equal(verifyOwnerReadinessReport(verdictTampered).valid, false);

  const fakeKiorly = clone(tampered);
  fakeKiorly.digest = digestOwnerReadinessReport(fakeKiorly);
  const checked = verifyOwnerReadinessReport(fakeKiorly);
  assert.equal(checked.valid, false);
  assert.match(checked.reason, /Kiorly boundary invariant/);
});

/* -------------------------------------------------------------------------- */
/* 6. Defects: by severity, blocking, never "zero defects"                   */
/* -------------------------------------------------------------------------- */

test('defects are reported by severity, open critical/high blocks GO, and no defect-free claim is made', () => {
  const report = composeOwnerReadinessReport(fullInput({
    defects: [
      { defectId: 'DEF-1', severity: 'critical', status: 'open', title: 'Restore fails on the exact fixture' },
      { defectId: 'DEF-2', severity: 'high', status: 'open', title: 'Offline startup disabled' },
      { defectId: 'DEF-3', severity: 'medium', status: 'open', title: 'RTL focus ring clipped' },
      { defectId: 'DEF-4', severity: 'low', status: 'closed', title: 'Copy typo' },
    ],
  }));
  assert.equal(report.verdict, 'NO-GO');
  assert.ok(codes(report.blockers).includes('open_blocking_defects'));
  assert.equal(report.defects.open.critical, 1);
  assert.equal(report.defects.open.high, 1);
  assert.equal(report.defects.open.medium, 1);
  assert.equal(report.defects.open.low, 0);
  assert.equal(report.defects.closed.low, 1);
  assert.equal(report.defects.blockingOpen.length, 2);
  assert.ok(report.defects.blockingOpen.some((item) => item.id === 'DEF-1'));
  assert.ok(report.markdown.includes('DEF-1'));
  assert.ok(report.markdown.includes('Restore fails on the exact fixture'));
  assert.match(report.markdown, /\| critical \| 1 \| 0 \|/);
  assert.ok(report.markdown.includes('No defect-free claim is made'));
  assert.doesNotMatch(report.markdown, /zero[- ]defects/i);

  const cleanRecords = composeOwnerReadinessReport(fullInput({ defects: [] }));
  assert.equal(cleanRecords.verdict, 'GO');
  assert.ok(cleanRecords.markdown.includes('No valid defect records were supplied; this is unknown, not a claim of absence.'));
  assert.ok(cleanRecords.markdown.includes('No defect-free claim is made'));

  const mediumOnly = composeOwnerReadinessReport(fullInput({
    defects: [{ defectId: 'DEF-5', severity: 'medium', status: 'open', title: 'Minor layout issue' }],
  }));
  assert.equal(mediumOnly.verdict, 'GO');
  assert.equal(mediumOnly.defects.open.medium, 1);
  assert.ok(mediumOnly.markdown.includes('Minor layout issue') === false); // only open critical/high records are listed
});

test('defect summary objects can supply open counts; unknown status blocks and missing severities stay unknown', () => {
  const summary = composeOwnerReadinessReport(fullInput({
    defects: { open: { critical: 0, high: 0, medium: 2, low: 1 }, closed: { critical: 1, high: 0, medium: 0, low: 3 } },
  }));
  assert.equal(summary.verdict, 'GO');
  assert.equal(summary.defects.open.medium, 2);
  assert.equal(summary.defects.closed.low, 3);
  assert.ok(summary.markdown.includes('No defect-free claim is made'));

  const partial = composeOwnerReadinessReport(fullInput({
    defects: { open: { critical: 0, high: 0, medium: 1 } },
  }));
  assert.equal(partial.verdict, 'NO-GO');
  assert.ok(partial.missing.includes('defects.open.low'));

  const unknownStatus = composeOwnerReadinessReport(fullInput({
    defects: [{ defectId: 'DEF-U', severity: 'high', status: 'maybe' }],
  }));
  assert.equal(unknownStatus.verdict, 'NO-GO');
  assert.ok(codes(unknownStatus.blockers).includes('defects_unknown_status'));
});

/* -------------------------------------------------------------------------- */
/* 7. Test totals gate the verdict                                           */
/* -------------------------------------------------------------------------- */

test('test failures, mandatory skips, inconsistencies and empty runs block GO; optional skips give LIMITED', () => {
  const failed = composeOwnerReadinessReport(fullInput({
    tests: { total: 3, passed: 2, failed: 1, skipped: 0 },
  }));
  assert.equal(failed.verdict, 'NO-GO');
  assert.ok(codes(failed.blockers).includes('tests_failed'));
  assert.equal(failed.tests.failed, 1);

  const skipped = composeOwnerReadinessReport(fullInput({
    tests: { total: 3, passed: 2, failed: 0, skipped: 1 },
  }));
  assert.equal(skipped.verdict, 'LIMITED');
  assert.equal(skipped.tests.skipped, 1);
  assert.ok(skipped.limitations.some((text) => text.includes('skipped')));

  const mandatorySkipped = composeOwnerReadinessReport(fullInput({
    tests: { total: 3, passed: 2, failed: 0, skipped: 1, mandatorySkipped: 1 },
  }));
  assert.equal(mandatorySkipped.verdict, 'NO-GO');
  assert.ok(codes(mandatorySkipped.blockers).includes('mandatory_tests_skipped'));

  const inconsistent = composeOwnerReadinessReport(fullInput({
    tests: { total: 10, passed: 9, failed: 0, skipped: 0 },
  }));
  assert.equal(inconsistent.verdict, 'NO-GO');
  assert.ok(codes(inconsistent.blockers).includes('tests_totals_inconsistent'));
  assert.equal(inconsistent.tests.outcome, 'inconsistent');

  const empty = composeOwnerReadinessReport(fullInput({
    tests: { total: 0, passed: 0, failed: 0, skipped: 0 },
  }));
  assert.equal(empty.verdict, 'NO-GO');
  assert.ok(codes(empty.blockers).includes('tests_empty'));
});

/* -------------------------------------------------------------------------- */
/* 8. Help coverage / search, performance and elapsed qualification gates    */
/* -------------------------------------------------------------------------- */

test('help coverage failures or weak search results block GO; an unreviewed benchmark gives LIMITED', () => {
  const weakSearch = composeOwnerReadinessReport(fullInput({
    help: {
      ...fullInput().help,
      search: { ...fullInput().help.search, top3Rate: 0.5 },
    },
  }));
  assert.equal(weakSearch.verdict, 'NO-GO');
  assert.ok(codes(weakSearch.blockers).includes('help_search_top3_below_target'));

  const criticalMiss = composeOwnerReadinessReport(fullInput({
    help: {
      ...fullInput().help,
      search: { ...fullInput().help.search, critical: { allTop1Hit: false } },
    },
  }));
  assert.equal(criticalMiss.verdict, 'NO-GO');
  assert.ok(codes(criticalMiss.blockers).includes('help_search_critical_query_missed'));

  const missingMapping = composeOwnerReadinessReport(fullInput({
    help: {
      ...fullInput().help,
      coverage: {
        ok: false,
        summary: { screens: { total: 10, mapped: 9, missing: 1 }, actions: { total: 20, mapped: 20, missing: 0 }, failures: 1 },
      },
    },
  }));
  assert.equal(missingMapping.verdict, 'NO-GO');
  assert.ok(codes(missingMapping.blockers).includes('help_coverage_failed'));

  const unreviewed = composeOwnerReadinessReport(fullInput({
    help: {
      ...fullInput().help,
      search: { ...fullInput().help.search, reviewed: false },
    },
  }));
  assert.equal(unreviewed.verdict, 'LIMITED');
  assert.ok(unreviewed.limitations.some((text) => text.includes('not marked reviewed')));
});

test('performance must pass and elapsed qualification below the required days caps at LIMITED without inventing time', () => {
  const failingPerformance = composeOwnerReadinessReport(fullInput({
    performance: { verdict: 'fail', contextsUsed: ['packaged'], counts: { gates: 14 } },
  }));
  assert.equal(failingPerformance.verdict, 'NO-GO');
  assert.ok(codes(failingPerformance.blockers).includes('performance_fail'));

  const missingPerformance = composeOwnerReadinessReport(fullInput({ performance: undefined }));
  assert.equal(missingPerformance.verdict, 'NO-GO');
  assert.ok(missingPerformance.missing.includes('performance'));

  const partial = composeOwnerReadinessReport(fullInput({ elapsedQualificationDays: 3 }));
  assert.equal(partial.verdict, 'LIMITED');
  assert.equal(partial.qualification.elapsedDays, 3);
  assert.equal(partial.qualification.requiredDays, 14);
  assert.equal(partial.qualification.met, false);
  assert.ok(partial.limitations.some((text) => text.includes('3 of 14 required days')));
  assert.ok(partial.markdown.includes('3 / 14 days'));

  const zeroDays = composeOwnerReadinessReport(fullInput({ elapsedQualificationDays: { days: 0, requiredDays: 14 } }));
  assert.equal(zeroDays.qualification.elapsedDays, 0);
  assert.equal(zeroDays.verdict, 'LIMITED');

  const defaults = composeOwnerReadinessReport(fullInput({
    elapsedQualificationDays: 14,
    requiredQualificationDays: undefined,
  }));
  assert.equal(defaults.qualification.requiredDays, OWNER_READINESS_DEFAULT_QUALIFICATION_DAYS);
  assert.equal(defaults.verdict, 'GO');
});

/* -------------------------------------------------------------------------- */
/* 9. Dossier / manifest integrity                                           */
/* -------------------------------------------------------------------------- */

test('a real verificationDossier GO report composes GO; a digest-tampered dossier is rejected', () => {
  const plan = predeclareVerificationDossierPlan(
    { scopes: [{ kind: 'sandbox' }, { kind: 'general' }] },
    { now: T0 },
  );
  const candidate = {
    candidateId: 'candidate-v10-rc1',
    buildId: 'build-2026-12-23-01',
    buildHash: HASH_A,
    builtAt: T1,
    implementerIds: ['implementer-alice'],
    sourceRevision: '7f78224',
  };
  const evidence = [];
  const attestations = [];
  for (const scope of plan.scopes) {
    for (const area of VERIFICATION_DOSSIER_AREAS) {
      const evidenceId = `ev:${scope.scopeId}:${area}`;
      evidence.push({
        evidenceId,
        scopeId: scope.scopeId,
        area,
        candidateId: candidate.candidateId,
        buildId: candidate.buildId,
        buildHash: candidate.buildHash,
        status: 'passed',
        observedAt: T2,
        evidenceRefs: [`receipt:${scope.scopeId}/${area}`],
        checks: [{ checkId: 'core', status: 'passed' }],
      });
      attestations.push({
        attestationId: `att:${scope.scopeId}:${area}`,
        reviewerId: 'vendor-reviewer-1',
        reviewerName: 'Independent Vendor Reviewer',
        vendorId: 'independent-vendor',
        independent: true,
        cleanContext: true,
        scopeId: scope.scopeId,
        area,
        candidateId: candidate.candidateId,
        buildId: candidate.buildId,
        buildHash: candidate.buildHash,
        verdict: 'approved',
        attestedAt: T3,
        signature: `sig:vendor:${scope.scopeId}:${area}`,
        evidenceRefs: [evidenceId],
        assignmentRef: `assignment:${scope.scopeId}:${area}`,
      });
    }
  }
  const dossier = evaluateVerificationDossier(
    { plan, candidate, evidence, attestations, defects: [], priorFindings: [], priorGates: [] },
    { now: T4 },
  );
  assert.equal(dossier.verdict, 'GO');
  assert.equal(dossier.scopes.length, 2);

  const input = fullInput();
  const { verdicts: _ignored, ...rest } = input;
  const report = composeOwnerReadinessReport({ ...rest, dossier });
  assert.equal(report.verdict, 'GO');
  assert.equal(report.scopeVerdicts.length, 2);
  assert.equal(report.sandboxVerdict, 'GO');
  assert.equal(report.generalVerdict, 'GO');
  assert.deepEqual(report.missing, []);

  const tampered = clone(dossier);
  tampered.scopes[1].verdict = 'LIMITED';
  tampered.scopes[1].status = 'limited';
  const rejected = composeOwnerReadinessReport({ ...rest, dossier: tampered });
  assert.equal(rejected.verdict, 'NO-GO');
  assert.ok(codes(rejected.blockers).includes('dossier_digest_invalid'));
  assert.equal(rejected.scopeVerdicts.some((row) => row.verdict === 'GO'), false);
});

test('a verified sourceToBuildManifest is consumed; a tampered manifest digest and a blocked gate block GO', () => {
  const manifest = manifestFixture();
  const input = fullInput();
  const { build: _ignored, ...rest } = input;
  const report = composeOwnerReadinessReport({ ...rest, manifest });
  assert.equal(report.verdict, 'GO');
  assert.equal(report.build.source, 'manifest');
  assert.equal(report.build.integrity, 'verified');
  assert.equal(report.build.manifestGate, 'ready');
  assert.equal(report.build.artifactSha256, HASH_A);
  assert.equal(report.build.artifacts[0].name, 'Shall-Control-Center-1.0.0.dmg');
  assert.ok(report.markdown.includes('| Manifest gate | ready |'));

  const tampered = clone(manifest);
  tampered.artifacts[0].sha256 = 'c'.repeat(64);
  const rejected = composeOwnerReadinessReport({ ...rest, manifest: tampered });
  assert.equal(rejected.verdict, 'NO-GO');
  assert.ok(codes(rejected.blockers).includes('manifest_digest_invalid'));
  assert.equal(rejected.build.integrity, 'invalid');

  const blockedManifest = manifestFixture({ releaseGate: { status: 'blocked', blocks: [{ code: 'tests-failed' }] } });
  const blocked = composeOwnerReadinessReport({ ...rest, manifest: blockedManifest });
  assert.equal(blocked.verdict, 'NO-GO');
  assert.ok(codes(blocked.blockers).includes('manifest_gate_blocked'));
});

test('a tampered minimal dossier digest is rejected and scope verdicts are shown NO-GO', () => {
  const scopes = [
    { scopeId: 'sandbox', kind: 'sandbox', verdict: 'GO', limitations: [] },
    { scopeId: 'general', kind: 'general', verdict: 'GO', limitations: [] },
  ];
  const dossier = minimalDossier(scopes);
  const input = fullInput();
  const { verdicts: _ignored, ...rest } = input;
  const good = composeOwnerReadinessReport({ ...rest, dossier });
  assert.equal(good.verdict, 'GO');

  const tampered = clone(dossier);
  tampered.scopes[1].verdict = 'GO';
  tampered.scopes[1].limitations = ['injected after digest'];
  const bad = composeOwnerReadinessReport({ ...rest, dossier: tampered });
  assert.equal(bad.verdict, 'NO-GO');
  assert.ok(codes(bad.blockers).includes('dossier_digest_invalid'));
});

/* -------------------------------------------------------------------------- */
/* 10. Determinism, tamper evidence and no mutation                           */
/* -------------------------------------------------------------------------- */

test('reports are deterministic, order-insensitive for sorted sections, deep-frozen and input is not mutated', () => {
  const input = fullInput();
  const before = structuredClone(input);
  const first = composeOwnerReadinessReport(input);
  const second = composeOwnerReadinessReport(input);
  assert.deepEqual(first, second);
  assert.deepEqual(input, before);

  const reordered = {
    ...fullInput(),
    verdicts: [...fullInput().verdicts].reverse(),
    evidencePaths: [...fullInput().evidencePaths].reverse(),
  };
  const third = composeOwnerReadinessReport(reordered);
  assert.equal(third.digest, first.digest);

  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(first.verdicts[0]));
  assert.ok(Object.isFrozen(first.evidenceIndex[0]));
  assert.ok(Object.isFrozen(input.verdicts) === false);

  const tampered = clone(first);
  tampered.markdown += '\nInjected claim.';
  const checked = verifyOwnerReadinessReport(tampered);
  assert.equal(checked.valid, false);
  assert.match(checked.reason, /digest does not match/);
  assert.equal(checked.digest, first.digest);
  assert.equal(checked.expectedDigest, digestOwnerReadinessReport(tampered));
});

test('an optional injected now is used instead of the wall clock and without now the timestamp is unknown', () => {
  const { asOf: _ignored, ...input } = fullInput();
  const withNow = composeOwnerReadinessReport(input, { now: '2026-12-23T11:30:00.000Z' });
  assert.equal(withNow.asOf, '2026-12-23T11:30:00.000Z');
  assert.equal(withNow.verdict, 'GO');
  const withoutNow = composeOwnerReadinessReport(input);
  assert.equal(withoutNow.asOf, null);
  assert.equal(withoutNow.verdict, 'GO');
});

/* -------------------------------------------------------------------------- */
/* 11. No repeated filler / actions deduped                                   */
/* -------------------------------------------------------------------------- */

test('duplicate evidence, actions and limitations are de-duplicated and the report has no repeated section filler', () => {
  const report = composeOwnerReadinessReport(fullInput({
    evidencePaths: [
      'reports/evidence/duplicate.json',
      'reports/evidence/duplicate.json',
      { path: 'reports/evidence/duplicate.json', label: 'duplicate label' },
    ],
    nextDecisions: ['Decide once', 'Decide once', 'Decide twice'],
    safeActions: ['Do one safe thing', 'Do one safe thing'],
    prohibitedActions: ['Never do this', 'Never do this'],
    rollback: ['Restore step one', 'Restore step one', 'Restore step two'],
    ownerActions: ['Owner action one', 'Owner action one'],
    limitations: ['One boundary', 'One boundary'],
  }));

  assert.deepEqual(report.evidenceIndex.map((entry) => entry.path), ['reports/evidence/duplicate.json']);
  assert.deepEqual(report.nextDecisions, ['Decide once', 'Decide twice']);
  assert.deepEqual(report.safeActions, ['Do one safe thing']);
  assert.deepEqual(report.prohibitedActions, ['Never do this']);
  assert.deepEqual(report.rollback, ['Restore step one', 'Restore step two']);
  assert.deepEqual(report.ownerActions, ['Owner action one']);
  assert.equal(report.limitations.filter((text) => text === 'One boundary').length, 1);
  assert.equal(report.markdown.split('reports/evidence/duplicate.json').length - 1, 1);
  /* The Arabic summary quotes the next decision once; the list carries it once more. */
  assert.equal(report.markdown.split('Decide once').length - 1, 2);
  assert.equal(report.markdown.split('Do one safe thing').length - 1, 1);
  assert.equal(report.markdown.split('One boundary').length - 1, 1);

  const headingLines = report.markdown.split('\n').filter((line) => line.startsWith('## '));
  assert.equal(new Set(headingLines).size, headingLines.length);
  assert.ok(report.markdown.length < 12000, `report should stay concise, got ${report.markdown.length} chars`);
});

/* -------------------------------------------------------------------------- */
/* 12. API errors, options and module boundary                                */
/* -------------------------------------------------------------------------- */

test('invalid input/options fail with typed codes and never crash on incomplete structured input', () => {
  const errorOf = (fn) => {
    try {
      fn();
    } catch (error) {
      return error instanceof OwnerReadinessReportError ? error.code : `unexpected:${error && error.name}`;
    }
    return null;
  };
  assert.equal(errorOf(() => composeOwnerReadinessReport(null)), 'ownerReadinessReport/invalid-input');
  assert.equal(errorOf(() => composeOwnerReadinessReport([])), 'ownerReadinessReport/invalid-input');
  assert.equal(errorOf(() => composeOwnerReadinessReport({}, [])), 'ownerReadinessReport/invalid-options');
  assert.equal(errorOf(() => composeOwnerReadinessReport({}, { now: 'not-a-date' })), 'ownerReadinessReport/invalid-options');
  assert.equal(errorOf(() => composeOwnerReadinessReport({}, { now: {} })), 'ownerReadinessReport/invalid-options');

  const report = composeOwnerReadinessReport({});
  assert.equal(report.verdict, 'NO-GO');
  assert.ok(report.missing.includes('scope:general'));
  assert.ok(report.missing.includes('scope:sandbox'));
  assert.equal(report.kiorly.verdict, 'NO-GO');
});

test('module purity: only node:crypto plus the two pure in-repo readers, no runtime side effects', () => {
  const source = readFileSync(fileURLToPath(new URL('../src/ownerReadinessReport.js', import.meta.url)), 'utf8');
  const imports = [...source.matchAll(/^import[\s\S]*?from\s+['"]([^'"]+)['"]/gm)].map((match) => match[1]);
  assert.deepEqual(imports, ['node:crypto', './verificationDossier.js', './sourceToBuildManifest.js']);
  for (const pattern of [
    /\bDate\s*\.\s*now\b/,
    /\bMath\s*\.\s*random\b/,
    /\bnew\s+Date\s*\(\s*\)/,
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bprocess\s*\./,
    /\brequire\s*\(/,
    /\b(?:readFile|writeFile|readFileSync|writeFileSync)\s*\(/,
  ]) {
    assert.doesNotMatch(source, pattern, `forbidden pattern ${pattern}`);
  }
  assert.equal(OWNER_READINESS_CAPABILITIES.readsFilesystem, false);
  assert.equal(OWNER_READINESS_CAPABILITIES.writesFilesystem, false);
  assert.equal(OWNER_READINESS_CAPABILITIES.usesNetwork, false);
  assert.equal(OWNER_READINESS_CAPABILITIES.spawnsProcesses, false);
  assert.equal(OWNER_READINESS_CAPABILITIES.readsWallClock, false);
  assert.equal(OWNER_READINESS_CAPABILITIES.usesRandomness, false);
  assert.equal(OWNER_READINESS_CAPABILITIES.grantsKiorlyAccess, false);
  assert.equal(OWNER_READINESS_CAPABILITIES.runtimeWired, false);
  assert.equal(OWNER_READINESS_CAPABILITIES.emitsMarkdown, true);
  assert.equal(OWNER_READINESS_REPORT_LIMITS.length >= 4, true);
});
