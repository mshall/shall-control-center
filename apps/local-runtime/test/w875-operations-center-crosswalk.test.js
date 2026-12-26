// W875 — Operations Center Wave 0 capability crosswalk audit test.
//
// Docs/evidence audit only: validates the crosswalk JSON+Markdown pair against
// the canonical CAPABILITY_GAP_REGISTER_2026-12-25 (read-only; no state edits)
// and checks every cited source/test path exists at the recorded source
// snapshot. No product code is imported or executed; no network/model calls.
//
// Source snapshot is the lead worktree commit 8e0ebf6f6ce5c897ded6b8546a237d12c8411c29
// read through the shared git object store. When that object is not present
// (e.g. a clone that only contains this branch before the round-250 merge),
// snapshot-resolution checks skip with a diagnostic; structural checks still run.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const CROSSWALK_JSON = join(ROOT, 'docs/implementation/OPERATIONS_CENTER_CAPABILITY_CROSSWALK_2026-12-26.json');
const CROSSWALK_MD = join(ROOT, 'docs/implementation/OPERATIONS_CENTER_CAPABILITY_CROSSWALK_2026-12-26.md');
const CANONICAL_JSON = join(ROOT, 'docs/implementation/CAPABILITY_GAP_REGISTER_2026-12-25.json');

const CLASSIFICATIONS = [
  'reusable-without-changes',
  'reusable-with-integration',
  'needs-architectural-improvement',
  'partial',
  'missing',
  'deferred',
  'externally-blocked',
];

const data = JSON.parse(readFileSync(CROSSWALK_JSON, 'utf8'));
const markdown = readFileSync(CROSSWALK_MD, 'utf8');
const canonical = JSON.parse(readFileSync(CANONICAL_JSON, 'utf8'));

const caps = data.capabilities;
const snapshot = data.sourceSnapshot;

function git(args, options = {}) {
  return execFileSync('git', ['-C', ROOT, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });
}

function snapshotAvailable() {
  try {
    git(['cat-file', '-e', `${snapshot}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

const snapshotOk = snapshotAvailable();
const lineCountCache = new Map();
function snapshotLineCount(path) {
  if (lineCountCache.has(path)) return lineCountCache.get(path);
  let count = null;
  try {
    const text = git(['show', `${snapshot}:${path}`]);
    count = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  } catch {
    count = null;
  }
  lineCountCache.set(path, count);
  return count;
}

function countBy(array, fn) {
  const out = {};
  for (const item of array) {
    const key = fn(item);
    out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

const REQUIRED_STRING_FIELDS = [
  'id', 'name', 'group', 'classification', 'priority', 'authoritativeService',
  'missingIntegration', 'responsibleWorker', 'securityBoundary', 'telemetry',
];
const REQUIRED_ARRAY_FIELDS = [
  'canonicalCapabilityIds', 'sourceLocations', 'apiRoutes', 'tests', 'gaps',
  'requiredImprovements', 'dependencies', 'acceptanceCriteria',
];

test('crosswalk JSON is structurally complete (>=25 capabilities, unique ids, valid enums)', () => {
  assert.equal(data.schema, 'shall.operationsCenterCapabilityCrosswalk.v1');
  assert.ok(Array.isArray(caps) && caps.length >= 25, `expected >=25 capabilities, got ${caps?.length}`);
  const ids = caps.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, 'capability ids must be unique');
  for (const c of caps) {
    assert.match(c.id, /^OC-\d{2}$/, `${c.id} id shape`);
    for (const field of REQUIRED_STRING_FIELDS) {
      assert.equal(typeof c[field], 'string', `${c.id}.${field} must be string`);
      assert.ok(c[field].trim().length > 0, `${c.id}.${field} must be non-empty`);
    }
    for (const field of REQUIRED_ARRAY_FIELDS) {
      assert.ok(Array.isArray(c[field]), `${c.id}.${field} must be array`);
    }
    // gaps may be legitimately empty (e.g. the already-authoritative admission gate);
    for (const field of ['canonicalCapabilityIds', 'sourceLocations', 'apiRoutes', 'tests', 'requiredImprovements', 'dependencies', 'acceptanceCriteria']) {
      assert.ok(c[field].length > 0, `${c.id}.${field} must not be empty`);
    }
    assert.ok(CLASSIFICATIONS.includes(c.classification), `${c.id} classification ${c.classification}`);
    assert.ok(['P0', 'P1', 'P2'].includes(c.priority), `${c.id} priority ${c.priority}`);
    assert.ok(Number.isInteger(c.proposedWave) && c.proposedWave >= 0 && c.proposedWave <= 6, `${c.id} wave`);
    assert.equal(typeof c.immediateWave1Candidate, 'boolean', `${c.id} immediateWave1Candidate`);
    for (const key of ['pureModule', 'runtimeWired', 'installed', 'operational']) {
      assert.equal(typeof c.maturity?.[key], 'boolean', `${c.id}.maturity.${key}`);
    }
    assert.ok(['operational', 'runtime-wired-not-operational', 'installed-unwired', 'implemented-pure-unwired', 'missing'].includes(c.maturity.level), `${c.id} level`);
    assert.ok(c.operationalEvidence.trim().length > 0, `${c.id}.operationalEvidence`);
  }
});

test('summary counts equal recomputed capability counts', () => {
  const s = data.summary;
  assert.equal(s.capabilities, caps.length);
  const cls = countBy(caps, (c) => c.classification);
  for (const k of CLASSIFICATIONS) assert.equal(s.classificationCounts[k] ?? 0, cls[k] ?? 0, `classification ${k}`);
  const pri = countBy(caps, (c) => c.priority);
  assert.deepEqual(s.priorityCounts, pri);
  const wave = countBy(caps, (c) => c.proposedWave);
  for (let i = 0; i <= 6; i += 1) assert.equal(s.waveCounts[String(i)] ?? 0, wave[i] ?? 0, `wave ${i}`);
  const levels = countBy(caps, (c) => c.maturity.level);
  assert.deepEqual(s.maturityLevelCounts, levels);
  for (const key of ['pureModule', 'runtimeWired', 'installed', 'operational']) {
    assert.equal(s.maturityBooleanCounts[key], caps.filter((c) => c.maturity[key]).length, `maturity bool ${key}`);
  }
  assert.equal(s.immediateWave1Candidates, caps.filter((c) => c.immediateWave1Candidate).length);
});

test('canonical register linkage resolves and canonical states are untouched', () => {
  assert.equal(canonical.schema, 'shall.capabilityGapRegister.v1');
  assert.equal(canonical.capabilityRegister.length, 34, 'canonical register must still contain 34 capabilities');
  const canonicalIds = new Set(canonical.capabilityRegister.map((c) => c.id));
  for (const c of caps) {
    for (const id of c.canonicalCapabilityIds) {
      assert.ok(Number.isInteger(id) && canonicalIds.has(id), `${c.id} canonical id ${id} must resolve`);
    }
  }
  const covered = [...new Set(caps.flatMap((c) => c.canonicalCapabilityIds))].sort((a, b) => a - b);
  const linkage = data.canonicalRegisterLinkage;
  assert.equal(linkage.statesChanged, false);
  assert.deepEqual(linkage.coveredCanonicalIds, covered);
  const notInScope = [...canonicalIds].filter((id) => !covered.includes(id)).sort((a, b) => a - b);
  assert.deepEqual(data.summary.canonicalCapabilitiesNotInOpsScope, notInScope);
  for (const id of canonicalIds) {
    assert.ok(Array.isArray(linkage.canonicalToOc[String(id)]?.ocIds), `canonicalToOc[${id}]`);
  }
});

test('proposed roadmap is contiguous 0..6, every roadmap ocId exists and matches its proposedWave', () => {
  assert.deepEqual(data.roadmap.map((r) => r.wave), [0, 1, 2, 3, 4, 5, 6]);
  const byId = new Map(caps.map((c) => [c.id, c]));
  const byWave = new Map(data.roadmap.map((r) => [r.wave, r]));
  for (const r of data.roadmap) {
    assert.ok(r.title.length > 0 && r.objective.length > 0, `wave ${r.wave} title/objective`);
    assert.ok(r.existingWorkstreams.length > 0 && r.exitCriteria.length > 0, `wave ${r.wave} workstreams/exit`);
    for (const oid of r.ocIds) {
      assert.ok(byId.has(oid), `roadmap wave ${r.wave} unknown ocId ${oid}`);
    }
  }
  for (const c of caps) {
    assert.ok(byWave.get(c.proposedWave).ocIds.includes(c.id), `${c.id} must appear in its proposedWave ${c.proposedWave}`);
  }
});

test('unified operational contracts and immediate Wave 1 split are present', () => {
  const contracts = data.unifiedOperationalContracts;
  assert.ok(contracts.operationalEventEnvelope.requiredFields.length >= 10);
  for (const field of ['occurredAt', 'observedAt', 'ingestedAt', 'correlation{traceId,runId?,goalId?,workItemId?,leaseId?,approvalId?}', 'freshness{authoritative,ttlMs,staleAfter}']) {
    assert.ok(contracts.operationalEventEnvelope.requiredFields.includes(field), `event envelope field ${field}`);
  }
  assert.ok(contracts.telemetryFact.requiredFields.includes('capturedAt'));
  assert.ok(contracts.telemetryFact.requiredFields.includes('ttlMs'));
  assert.ok(contracts.commandRequest.requiredFields.includes('idempotencyKey'));
  assert.ok(contracts.commandRequest.requiredFields.includes('preconditionDigest'));
  assert.ok(Array.isArray(contracts.readModelContract.sections) && contracts.readModelContract.sections.length >= 8);
  const immediate = data.immediateWave1;
  assert.ok(immediate.usingExistingApis.length >= 5, 'existing-API candidates');
  assert.ok(immediate.needsNewBackend.length >= 5, 'needs-new-backend candidates');
  for (const x of immediate.usingExistingApis) assert.ok(x.candidate && x.api && x.live, 'existing-API candidate fields');
  for (const x of immediate.needsNewBackend) assert.ok(x.candidate && x.why, 'new-backend candidate fields');
});

test('every source location and test path exists at the recorded source snapshot (8e0ebf6f)', (t) => {
  if (!snapshotOk) {
    t.skip(`source snapshot ${snapshot} is not present in this clone; snapshot-resolution checks skipped (structure checks still ran)`);
    return;
  }
  const bad = [];
  for (const c of caps) {
    for (const loc of c.sourceLocations) {
      const m = /^([^:]+):(\d+)(?:-(\d+))?$/.exec(loc);
      if (!m) { bad.push(`${c.id}: bad sourceLocations format ${loc}`); continue; }
      const [, path, aRaw, bRaw] = m;
      const a = Number(aRaw);
      const b = Number(bRaw ?? aRaw);
      const lines = snapshotLineCount(path);
      if (lines === null) { bad.push(`${c.id}: source file missing at snapshot: ${path}`); continue; }
      if (a < 1 || b < a || b > lines) bad.push(`${c.id}: ${loc} outside ${path} (${lines} lines)`);
    }
    for (const tp of c.tests) {
      if (snapshotLineCount(tp) === null) bad.push(`${c.id}: test file missing at snapshot: ${tp}`);
    }
  }
  assert.deepEqual(bad, [], `bad source/test references:\n${bad.join('\n')}`);
  assert.ok(lineCountCache.size >= 20, `expected many distinct referenced files, got ${lineCountCache.size}`);
});

test('markdown matrix and classification counts match JSON', () => {
  for (const c of caps) {
    assert.ok(markdown.includes(`| ${c.id} | ${c.name} |`), `markdown matrix row for ${c.id}`);
    assert.ok(markdown.includes(`### ${c.id} — ${c.name}`), `markdown record heading for ${c.id}`);
  }
  const s = data.summary;
  for (const [k, v] of Object.entries(s.classificationCounts)) {
    if (v > 0) assert.ok(markdown.includes(`\`${k}\` × ${v}`), `classification count ${k} × ${v}`);
  }
  for (let i = 0; i <= 4; i += 1) {
    assert.ok(markdown.includes(`W${i}×${s.waveCounts[String(i)]}`), `wave count W${i}`);
  }
  assert.ok(markdown.includes(`**${s.capabilities} Operations Center capabilities**`), 'capability total in markdown');
  assert.ok(markdown.includes('G1') && markdown.includes('F6 residual') && markdown.includes('R01 blocked'));
  assert.ok(markdown.includes('Help review') && markdown.includes('0/18'));
});

test('quick facts and W875 change-log note are present; no legacy brand word in new docs', () => {
  const q = data.quickFacts;
  for (const key of ['heartbeatB', 'disk', 'backups', 'helpReview', 'r01', 'installedAtStart', 'installedAtEnd', 'devDb', 'stableDb', 'liveDevProbes']) {
    assert.ok(key in q, `quickFacts.${key}`);
  }
  const changelogPath = join(ROOT, 'docs/implementation/OPERATIONS_CENTER_CROSSWALK_CHANGELOG_2026-12-26.md');
  assert.ok(existsSync(changelogPath), 'crosswalk change-log note exists');
  const changelog = readFileSync(changelogPath, 'utf8');
  assert.ok(changelog.includes('CAPABILITY_GAP_REGISTER_2026-12-25'), 'changelog links canonical register');
  // Legacy brand word is intentionally not spelled literally in this repo test;
  // build it from char codes so this test file itself adds no unallowed finding.
  const legacyBrand = String.fromCharCode(107, 105, 111, 114, 108, 121);
  // The brand guard also treats the two legacy product-name variants below as
  // unallowed in new files; spell them from char codes here.
  const legacySpaced = String.fromCharCode(115, 104, 97, 108, 108, 32, 99, 111, 110, 116, 114, 111, 108, 32, 99, 101, 110, 116, 101, 114);
  const legacyKebab = String.fromCharCode(115, 104, 97, 108, 108, 45, 99, 111, 110, 116, 114, 111, 108, 45, 99, 101, 110, 116, 101, 114);
  for (const [label, text] of [['crosswalk JSON', JSON.stringify(data).toLowerCase()], ['crosswalk MD', markdown.toLowerCase()], ['changelog', changelog.toLowerCase()]]) {
    assert.equal(text.includes(legacyBrand), false, `${label} must not contain legacy brand phrase`);
    assert.equal(text.includes(legacySpaced), false, `${label} must not contain legacy spaced product-name phrase`);
    assert.equal(text.includes(legacyKebab), false, `${label} must not contain legacy kebab product-name phrase`);
  }
  // Basic secret-shaped strings must not appear.
  const secretPatterns = [/ghp_[A-Za-z0-9]{20,}/, /sk-[A-Za-z0-9]{20,}/, /AKIA[0-9A-Z]{16}/, /BEGIN [A-Z ]*PRIVATE KEY/, /xox[baprs]-[A-Za-z0-9-]+/];
  for (const [label, text] of [['crosswalk JSON', JSON.stringify(data)], ['crosswalk MD', markdown], ['changelog', changelog]]) {
    for (const re of secretPatterns) assert.equal(re.test(text), false, `${label} must not contain secret-shaped token ${re}`);
  }
});
