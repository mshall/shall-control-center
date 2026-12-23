// V10 R04 / SW-390 — refreshed deterministic per-scenario evidence traceability audit test
// (refresh of SW-385/R04 at base 3f8665b on current main).
//
// Independent traceability audit only: NO source edits, NO live test authorization.
// The matrix file is reports/evidence/v10-r04-scenario-evidence-traceability-2026-12-23.json.
// This test proves the audit's arithmetic and references are internally consistent:
//   * all 68 permissionRehearsal catalog scenarios present exactly once;
//   * every evidence ref resolves to a real file + a literal test name in that file;
//   * counts add up to 68 and agree with the rows;
//   * the merged w374 permission-matrix and w377 direct-execute spending/stop fixtures
//     are counted as runtime_fixture evidence (fixture only — never a live pass);
//   * no scenario is a live pass and no live evidence/authorization exists;
//   * the matrix digest is deterministic over canonical JSON.
// It does NOT re-run the cited runtime tests and does NOT certify R04.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PERMISSION_REHEARSAL_SCENARIO_IDS,
  PERMISSION_REHEARSAL_SCENARIOS,
  PERMISSION_REHEARSAL_VERSION,
  PERMISSION_REHEARSAL_MATRIX_SCHEMA,
} from '../../../packages/shall-product/src/permissionRehearsal.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');
const MATRIX_REL = 'reports/evidence/v10-r04-scenario-evidence-traceability-2026-12-23.json';
const MATRIX_PATH = path.join(REPO_ROOT, MATRIX_REL);
const DOC_REL = 'docs/implementation/workstreams/v10-r04-scenario-evidence-traceability.md';
const DOC_PATH = path.join(REPO_ROOT, DOC_REL);
const TEST_REL = 'apps/local-runtime/test/v10-r04-scenario-evidence-traceability.test.js';

const RAW = readFileSync(MATRIX_PATH, 'utf8');
const MATRIX = JSON.parse(RAW);

const COVERAGE = new Set(['runtime_fixture', 'pure_unit_only', 'pending']);
const MATCH = new Set(['direct', 'partial', 'none']);

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

function sha256(text) {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

function derivedByArea() {
  const out = {};
  for (const s of MATRIX.scenarios) out[s.area] = (out[s.area] ?? 0) + 1;
  return out;
}

// ---------------------------------------------------------------------------
test('traceability matrix: audit-only schema, refreshed base 3f8665b and untouched live flag', () => {
  assert.equal(MATRIX.schema, 'shall.v10.r04ScenarioEvidenceTraceability.v1');
  assert.equal(MATRIX.kind, 'v10-r04-scenario-evidence-traceability');
  assert.equal(MATRIX.task, 'SW-390/R04');
  assert.equal(MATRIX.previousTask, 'SW-385/R04');
  assert.equal(MATRIX.auditOnly, true);
  assert.equal(MATRIX.sourceEdits, 0);
  assert.equal(MATRIX.liveTestAuthorized, false);
  assert.equal(MATRIX.asOf, '2026-12-23');
  assert.equal(MATRIX.base.commit, '3f8665bff4e13925f3508bb6cd037574b127a5c4');
  assert.equal(MATRIX.base.commitShort, '3f8665b');
  assert.equal(MATRIX.base.branch, 'swarm/v10-r04-traceability-refresh');
  assert.equal(MATRIX.base.mainTipObserved, '53f860b19d0ff3cbaef052a324594d66c1c0cec8');
  assert.equal(MATRIX.base.mainAheadBy, 6);
  assert.equal(MATRIX.base.previousAuditBase, '945f81d3729e34020c7fa163b8f832517f2af7a5');
  assert.equal(MATRIX.base.previousAuditBaseShort, '945f81d');
  assert.equal(MATRIX.base.previousMainAheadBy, 6);

  expectFile(DOC_PATH, DOC_REL);
  expectFile(MATRIX_PATH, MATRIX_REL);
  expectFile(path.join(REPO_ROOT, TEST_REL), TEST_REL);
});

// ---------------------------------------------------------------------------
test('refresh provenance: w374 permission matrix and w377 direct-execute fixtures are counted as fixture evidence only', () => {
  assert.equal(MATRIX.refresh.task, 'SW-390/R04');
  assert.equal(MATRIX.refresh.previousTask, 'SW-385/R04');
  assert.equal(MATRIX.refresh.previousBaseCommit, '945f81d3729e34020c7fa163b8f832517f2af7a5');
  assert.equal(MATRIX.refresh.assignedBaseCommit, '3f8665bff4e13925f3508bb6cd037574b127a5c4');
  assert.equal(MATRIX.refresh.observedMainTip, '53f860b19d0ff3cbaef052a324594d66c1c0cec8');
  assert.equal(MATRIX.refresh.observedMainAheadBy, 6);

  assert.ok(Array.isArray(MATRIX.refresh.integratedUpstream));
  assert.equal(MATRIX.refresh.integratedUpstream.length, 2);
  const up = new Map(MATRIX.refresh.integratedUpstream.map((u) => [u.id, u]));
  assert.equal(up.get('UP-W374').file, 'apps/local-runtime/test/v7-p003-runtime-permission-matrix.test.js');
  assert.equal(up.get('UP-W374').tests, 10);
  assert.equal(up.get('UP-W374').pass, 10);
  assert.equal(up.get('UP-W374').fail, 0);
  assert.equal(up.get('UP-W377').file, 'apps/local-runtime/test/v7-direct-execute-spending.test.js');
  assert.equal(up.get('UP-W377').tests, 13);
  assert.equal(up.get('UP-W377').pass, 13);
  assert.equal(up.get('UP-W377').fail, 0);
  for (const u of MATRIX.refresh.integratedUpstream) {
    expectFile(path.join(REPO_ROOT, u.file), u.file);
    assert.ok(u.mappedEvidenceIds.length > 0);
  }

  const w374Evidence = MATRIX.evidenceIndex.filter((e) => e.file === up.get('UP-W374').file);
  const w377Evidence = MATRIX.evidenceIndex.filter((e) => e.file === up.get('UP-W377').file);
  assert.equal(w374Evidence.length, 7, '7 genuinely matching w374 tests are indexed');
  assert.equal(w377Evidence.length, 13, 'all 13 w377 direct-execute spending/stop tests are indexed');
  for (const ev of [...w374Evidence, ...w377Evidence]) {
    assert.equal(ev.kind, 'fixture', `${ev.id} must stay fixture evidence`);
    assert.equal(ev.level, 'runtime', `${ev.id} must be runtime-level`);
  }
  for (const id of up.get('UP-W374').mappedEvidenceIds) assert.ok(w374Evidence.some((e) => e.id === id));
  for (const id of up.get('UP-W377').mappedEvidenceIds) assert.ok(w377Evidence.some((e) => e.id === id));

  // W374-D1 is fixed at this base; the other w374 findings stay recorded as open/observed.
  assert.match(MATRIX.refresh.upstreamFindings['W374-D1'], /FIXED/);
  assert.match(MATRIX.refresh.upstreamFindings['W374-F2'], /OPEN/);
  assert.match(MATRIX.refresh.upstreamFindings['W374-O1'], /OPEN/);
  assert.match(MATRIX.refresh.upstreamFindings['W374-O2'], /OPEN/);
  assert.match(MATRIX.refresh.upstreamFindings['W374-O3'], /OPEN/);
  assert.equal(MATRIX.outOfBaseEvidence.entries.length, 0, 'former out-of-base evidence is now in base and counted');
  assert.equal(MATRIX.outOfBaseEvidence.mainOnlyCommits.length, 0);

  // The refresh never creates a live claim.
  assert.equal(MATRIX.liveTestAuthorized, false);
  assert.equal(MATRIX.liveClaim.liveScenariosPassed, 0);
  assert.equal(MATRIX.liveClaim.liveScenariosRequired, 68);
});

// ---------------------------------------------------------------------------
test('all 68 catalog scenarios are present exactly once, in catalog order, with matching catalog metadata', () => {
  assert.equal(PERMISSION_REHEARSAL_SCENARIO_IDS.length, 68);
  assert.equal(MATRIX.catalog.scenarioCount, 68);
  assert.equal(MATRIX.catalog.version, PERMISSION_REHEARSAL_VERSION);
  assert.equal(MATRIX.catalog.matrixSchema, PERMISSION_REHEARSAL_MATRIX_SCHEMA);
  assert.equal(MATRIX.catalog.file, 'packages/shall-product/src/permissionRehearsal.js');
  assert.equal(MATRIX.catalog.liveRequiredCount, 68);

  assert.ok(Array.isArray(MATRIX.scenarios));
  assert.equal(MATRIX.scenarios.length, 68);

  const ids = MATRIX.scenarios.map((s) => s.scenarioId);
  assert.equal(new Set(ids).size, 68, 'every scenario id must be present once (no duplicate)');
  assert.deepEqual(ids, [...PERMISSION_REHEARSAL_SCENARIO_IDS], 'rows must be the exact 68 catalog ids in catalog order');

  for (let i = 0; i < 68; i += 1) {
    const row = MATRIX.scenarios[i];
    const cat = PERMISSION_REHEARSAL_SCENARIOS[i];
    assert.equal(row.scenarioId, cat.scenarioId);
    assert.equal(row.area, cat.area, `${row.scenarioId} area`);
    assert.equal(row.level, cat.level ?? null, `${row.scenarioId} level`);
    assert.equal(row.requirementIntent, cat.title, `${row.scenarioId} requirementIntent is the catalog title`);
    assert.equal(row.expectedOutcome, cat.expectedOutcome, `${row.scenarioId} expectedOutcome`);
    assert.deepEqual(row.requiredReasonCodes, [...cat.requiredReasonCodes], `${row.scenarioId} requiredReasonCodes`);
    assert.deepEqual(row.requiredEffects, [...cat.requiredEffects], `${row.scenarioId} requiredEffects`);
    assert.deepEqual(row.allowedEffects, [...cat.allowedEffects], `${row.scenarioId} allowedEffects`);
    assert.equal(row.liveRequired, cat.liveRequired, `${row.scenarioId} liveRequired`);
    assert.equal(row.liveRequired, true, `${row.scenarioId} must remain live-required`);
  }

  assert.equal(MATRIX.catalog.scenarioIdsDigest, sha256(JSON.stringify([...PERMISSION_REHEARSAL_SCENARIO_IDS])));
});

// ---------------------------------------------------------------------------
test('evidence index: unique ids, real files, literal test names present, fixture-only (no live kind)', () => {
  assert.ok(Array.isArray(MATRIX.evidenceIndex));
  assert.ok(MATRIX.evidenceIndex.length > 0);

  const ids = MATRIX.evidenceIndex.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, 'evidence ids unique');

  const cache = new Map();
  for (const ev of MATRIX.evidenceIndex) {
    assert.match(ev.id, /^EV-[A-Z0-9-]+$/);
    assert.ok(['fixture', 'live'].includes(ev.kind), `${ev.id} kind`);
    assert.ok(['runtime', 'pure_unit'].includes(ev.level), `${ev.id} level`);
    assert.equal(ev.kind, 'fixture', `${ev.id} must be fixture evidence (no live evidence exists)`);
    assert.equal(ev.level === 'runtime' ? ev.kind === 'fixture' : true, true);

    assert.equal(typeof ev.file, 'string');
    assert.ok(ev.file.endsWith('.test.js'), `${ev.id} file must be a test file`);
    assert.equal(path.isAbsolute(ev.file), false, `${ev.id} file must be repo-relative`);
    assert.equal(ev.file.includes('..'), false, `${ev.id} file must not escape the repo`);

    const abs = path.join(REPO_ROOT, ev.file);
    expectFile(abs, ev.file);
    if (!cache.has(abs)) cache.set(abs, readFileSync(abs, 'utf8'));
    const source = cache.get(abs);

    assert.equal(typeof ev.testName, 'string');
    assert.ok(ev.testName.length > 20, `${ev.id} testName must be a real test title`);
    assert.ok(source.includes(ev.testName), `${ev.id}: literal test name not found in ${ev.file}`);
  }

  // every indexed entry must be cited by a scenario or a high-risk area (no orphans)
  const cited = new Set();
  for (const s of MATRIX.scenarios) for (const ref of s.evidenceRefs) cited.add(ref);
  for (const h of MATRIX.highRiskAreas) for (const ref of h.evidenceRefs) cited.add(ref);
  for (const id of ids) assert.ok(cited.has(id), `evidence ${id} is never cited`);
});

// ---------------------------------------------------------------------------
test('scenario rows: only known evidence refs, coverage/level consistent, liveRequired true and livePassed false', () => {
  const byId = new Map(MATRIX.evidenceIndex.map((e) => [e.id, e]));

  for (const row of MATRIX.scenarios) {
    assert.ok(COVERAGE.has(row.coverage), `${row.scenarioId} coverage must be a known vocabulary value`);
    assert.ok(MATCH.has(row.matchStrength), `${row.scenarioId} matchStrength`);
    assert.ok(Array.isArray(row.evidenceRefs));
    assert.equal(new Set(row.evidenceRefs).size, row.evidenceRefs.length, `${row.scenarioId} duplicate refs`);

    for (const ref of row.evidenceRefs) {
      assert.ok(byId.has(ref), `${row.scenarioId} cites unknown evidence ref ${ref}`);
    }
    const levels = row.evidenceRefs.map((ref) => byId.get(ref).level);

    if (row.coverage === 'runtime_fixture') {
      assert.ok(levels.includes('runtime'), `${row.scenarioId} runtime_fixture needs >=1 runtime-level ref`);
      assert.ok(row.matchStrength === 'direct' || row.matchStrength === 'partial');
    } else if (row.coverage === 'pure_unit_only') {
      assert.ok(row.evidenceRefs.length > 0, `${row.scenarioId} pure_unit_only needs refs`);
      assert.ok(levels.every((l) => l === 'pure_unit'), `${row.scenarioId} pure_unit_only must not cite runtime evidence`);
      assert.notEqual(row.matchStrength, 'none');
    } else {
      assert.equal(row.coverage, 'pending');
      assert.equal(row.evidenceRefs.length, 0, `${row.scenarioId} pending must have no evidence`);
      assert.equal(row.matchStrength, 'none');
    }

    assert.equal(row.liveRequired, true, `${row.scenarioId} liveRequired`);
    assert.equal(row.livePassed, false, `${row.scenarioId} must never be marked as a live pass`);
    assert.equal(row.liveStatus, 'not_run_not_authorized');
    assert.equal(typeof row.note, 'string');
    assert.ok(row.note.length > 10);
  }
});

// ---------------------------------------------------------------------------
test('counts: every breakdown sums to 68 and agrees with the 68 scenario rows', () => {
  const c = MATRIX.counts;
  assert.equal(c.total, 68);
  assert.equal(MATRIX.scenarios.length, 68);
  assert.equal(c.liveRequired, 68);
  assert.equal(c.livePassed, 0);

  const derive = (key) => {
    const out = {};
    for (const s of MATRIX.scenarios) out[s[key]] = (out[s[key]] ?? 0) + 1;
    return out;
  };

  assert.deepEqual(c.byCoverage, derive('coverage'));
  assert.deepEqual(c.byMatch, derive('matchStrength'));
  assert.deepEqual(c.byExpectedOutcome, derive('expectedOutcome'));
  assert.deepEqual(c.byArea, derive('area'));
  assert.deepEqual(c.byArea, derivedByArea());

  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  assert.equal(sum(c.byCoverage), 68);
  assert.equal(sum(c.byMatch), 68);
  assert.equal(sum(c.byExpectedOutcome), 68);
  assert.equal(sum(c.byArea), 68);
  assert.equal(c.byCoverage.runtime_fixture + c.byCoverage.pure_unit_only + c.byCoverage.pending, 68);

  // Catalog truth: 19 allow / 49 deny; 68 liveRequired (all critical).
  assert.equal(c.byExpectedOutcome.allow, 19);
  assert.equal(c.byExpectedOutcome.deny, 49);

  // Refreshed counts: 26 runtime-fixture + 41 pure-unit-only + 1 pending = 68.
  // (w374 adds runtime fixture evidence to 2 owner role rows; effect.background_write
  // becomes direct; all other scenario intents keep their existing coverage.)
  assert.equal(c.byCoverage.runtime_fixture, 26);
  assert.equal(c.byCoverage.pure_unit_only, 41);
  assert.equal(c.byCoverage.pending, 1);
  assert.equal(c.byMatch.direct, 46);
  assert.equal(c.byMatch.partial, 21);
  assert.equal(c.byMatch.none, 1);

  assert.equal(c.evidenceEntries, MATRIX.evidenceIndex.length);
  assert.equal(c.evidenceEntries, 77);
  assert.equal(c.evidenceLevels.runtime + c.evidenceLevels.pure_unit, c.evidenceEntries);
  assert.equal(c.evidenceLevels.runtime, 74);
  assert.equal(c.evidenceLevels.pure_unit, 3);
  assert.equal(c.evidenceKinds.fixture + c.evidenceKinds.live, c.evidenceEntries);
  assert.equal(c.evidenceKinds.fixture, 77);
  assert.equal(c.evidenceKinds.live, 0);
  assert.equal(
    c.evidenceLevels.runtime,
    MATRIX.evidenceIndex.filter((e) => e.level === 'runtime').length,
  );
  assert.equal(c.scenarioEvidenceRefs, MATRIX.scenarios.reduce((n, s) => n + s.evidenceRefs.length, 0));
  assert.equal(c.scenarioEvidenceRefs, 140);
  const scenarioCited = new Set();
  for (const s of MATRIX.scenarios) for (const ref of s.evidenceRefs) scenarioCited.add(ref);
  assert.equal(c.citedEvidenceEntries, scenarioCited.size, 'citedEvidenceEntries = distinct evidence ids cited by scenario rows');
  assert.equal(c.citedEvidenceEntries, 54);
  assert.equal(c.gaps, MATRIX.gaps.length);
  assert.equal(c.highRiskAreas, MATRIX.highRiskAreas.length);
});

// ---------------------------------------------------------------------------
test('no live claim: zero live authorizations/observations/evidence/passes; fixture evidence is not a live pass', () => {
  assert.equal(MATRIX.liveClaim.authorized, false);
  assert.equal(MATRIX.liveClaim.liveAuthorizations, 0);
  assert.equal(MATRIX.liveClaim.liveObservations, 0);
  assert.equal(MATRIX.liveClaim.liveEvidenceRefs, 0);
  assert.equal(MATRIX.liveClaim.liveScenariosPassed, 0);
  assert.equal(MATRIX.liveClaim.liveScenariosRequired, 68);

  assert.equal(MATRIX.liveTestAuthorized, false);
  assert.equal(MATRIX.scenarios.filter((s) => s.livePassed === true).length, 0);
  assert.equal(MATRIX.scenarios.filter((s) => s.liveStatus !== 'not_run_not_authorized').length, 0);
  assert.equal(MATRIX.evidenceIndex.filter((e) => e.kind === 'live').length, 0);
  assert.equal(MATRIX.counts.evidenceKinds.live, 0);
  assert.equal(MATRIX.counts.livePassed, 0);

  // fixture evidence can never make a scenario a pass: every scenario is still live-required.
  for (const row of MATRIX.scenarios) {
    if (row.coverage === 'runtime_fixture') {
      assert.equal(row.livePassed, false, `${row.scenarioId} fixture evidence must not be reported as a live pass`);
    }
  }
  assert.match(MATRIX.liveClaim.note, /0\/68/);
  assert.match(MATRIX.auditDecision, /R04 NOT qualified/);
  assert.match(MATRIX.auditDecision, /live tests NOT authorized/);
});

// ---------------------------------------------------------------------------
test('matrix is deterministic: canonical digest recomputes, canonical serialization is stable, file parses identically twice', () => {
  assert.match(MATRIX.matrixDigest, /^sha256:[0-9a-f]{64}$/);
  const { matrixDigest, ...payload } = MATRIX;
  assert.equal(sha256(canonicalJson(payload)), matrixDigest, 'matrixDigest must be sha256 of canonical JSON without matrixDigest');

  const a = canonicalJson(payload);
  const b = canonicalJson(payload);
  assert.equal(a, b, 'canonical serialization must be byte-identical on repeat');
  assert.equal(sha256(a), sha256(b));

  assert.deepEqual(JSON.parse(RAW), JSON.parse(readFileSync(MATRIX_PATH, 'utf8')), 're-read must parse identically');
  assert.equal(RAW.endsWith('\n'), true, 'matrix file must end with a newline');
  assert.equal(RAW.includes('\r'), false, 'matrix file must be LF-only');

  // No volatile values: no ISO timestamps with a clock time.
  assert.equal(/(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/.test(RAW), false, 'matrix must not embed wall-clock timestamps');
});

// ---------------------------------------------------------------------------
test('gaps and high-risk areas reference only known scenarios/evidence and cover the pending scenario', () => {
  const catalogIds = new Set(PERMISSION_REHEARSAL_SCENARIO_IDS);
  const evidenceIds = new Set(MATRIX.evidenceIndex.map((e) => e.id));

  assert.ok(MATRIX.gaps.length >= 1);
  const gapIds = MATRIX.gaps.map((g) => g.id);
  assert.equal(new Set(gapIds).size, gapIds.length, 'gap ids unique');
  for (const g of MATRIX.gaps) {
    assert.match(g.id, /^GAP-\d+$/);
    assert.ok(['high', 'medium', 'low'].includes(g.severity));
    assert.ok(typeof g.title === 'string' && g.title.length > 5);
    assert.ok(typeof g.detail === 'string' && g.detail.length > 20);
    assert.ok(Array.isArray(g.scenarioIds));
    for (const id of g.scenarioIds) assert.ok(catalogIds.has(id), `${g.id} cites unknown scenario ${id}`);
  }
  assert.ok(MATRIX.gaps.some((g) => g.scenarioIds.includes('plugin.untrusted_content.deny')), 'pending scenario must be recorded in a gap');

  const hrIds = MATRIX.highRiskAreas.map((h) => h.id);
  assert.equal(new Set(hrIds).size, hrIds.length, 'high-risk area ids unique');
  assert.ok(MATRIX.highRiskAreas.length >= 1);
  for (let n = 1; n <= 10; n += 1) {
    assert.ok(hrIds.includes(`HR-${String(n).padStart(2, '0')}`), `HR-${String(n).padStart(2, '0')} retained`);
  }
  for (const h of MATRIX.highRiskAreas) {
    assert.ok(['high', 'medium', 'low'].includes(h.severity));
    assert.equal(typeof h.assessment, 'string');
    assert.ok(h.assessment.length > 20);
    assert.equal(typeof h.inCatalog, 'boolean');
    for (const id of h.catalogScenarioIds) assert.ok(catalogIds.has(id), `${h.id} unknown catalog scenario ${id}`);
    for (const ref of h.evidenceRefs) assert.ok(evidenceIds.has(ref), `${h.id} unknown evidence ref ${ref}`);
  }

  // Named high-risk surfaces the brief explicitly asked to look for must be recorded.
  const blob = JSON.stringify(MATRIX.highRiskAreas).toLowerCase();
  for (const token of ['night shift', 'schedule', 'mobile', 'autopilot', 'lifecycle', 'shared']) {
    assert.ok(blob.includes(token), `high-risk areas must mention ${token}`);
  }

  // At the refreshed base nothing is out-of-base: w374/w377 are merged and counted.
  assert.ok(Array.isArray(MATRIX.outOfBaseEvidence.entries));
  assert.equal(MATRIX.outOfBaseEvidence.entries.length, 0);
  assert.equal(MATRIX.outOfBaseEvidence.mainOnlyCommits.length, 0);
});

// ---------------------------------------------------------------------------
test('scope: this refresh edits exactly the three existing audit files and no source (presence + base)', () => {
  // The two files besides the test must exist. The matrix pins refreshed base 3f8665b.
  expectFile(DOC_PATH, DOC_REL);
  expectFile(MATRIX_PATH, MATRIX_REL);
  assert.equal(MATRIX.sourceEdits, 0);
  const doc = readFileSync(DOC_PATH, 'utf8');
  assert.ok(doc.includes('SW-390/R04'));
  assert.ok(doc.includes('SW-385/R04'));
  assert.ok(doc.includes('livePassed: 0') || doc.includes('livePassed** 0') || doc.includes('0 live'));
  assert.ok(doc.includes('runtime_fixture'));
  assert.ok(doc.includes('pure_unit_only'));
  assert.ok(doc.includes('pending'));
});

// ---------------------------------------------------------------------------
function expectFile(abs, rel) {
  assert.ok(existsSync(abs), `missing ${rel}`);
  assert.ok(statSync(abs).isFile(), `${rel} must be a regular file`);
}
