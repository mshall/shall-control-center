// VANTHOR-TESTS-COMPAT — policy guard for reviewed test compatibility fixtures.
//
// The legacy-brand guard reports every retired product-identity literal in
// tracked text. This pass migrated test assertions that still described the
// current product (appName/product/health/copy) to the canonical Vanthor name
// and recorded the remaining test-only stable identifiers, negative brand
// guards and explicit backward-compat fixtures as exact-file
// `compatibility-fixture` entries. These tests pin that boundary read-only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWLIST_SCHEMA,
  evaluateGuard,
  scanText,
} from '../../../scripts/branding/check-legacy-branding.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const ALLOWLIST_REL = 'scripts/branding/allowlist.json';
const TEST_PATH = /^(?:apps|packages)\/.+\/test\//;
const allowlistRaw = readFileSync(path.join(ROOT, ALLOWLIST_REL), 'utf8');
const allowlist = JSON.parse(allowlistRaw);
const byId = new Map(allowlist.entries.map((entry) => [entry.id, entry]));
const compatibility = allowlist.entries.filter((entry) => entry.category === 'compatibility-fixture');
const compatibilityBlock = allowlist.entries.filter((entry) => Number(entry.id.split('-')[1]) >= 201 && Number(entry.id.split('-')[1]) <= 355);
const baseline = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 356 && n <= 466;
});
const followUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 467 && n <= 475;
});
const diskAuditFollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 476 && n <= 478;
});
const capabilityGapFollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 479 && n <= 485;
});
const finalIntegrationFollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 486 && n <= 503;
});
const round230FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 504 && n <= 516;
});
const finalRound230FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 517 && n <= 517;
});
const round231FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 518 && n <= 521;
});
const round232FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 522 && n <= 523;
});
const round233FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 524 && n <= 528;
});
const round234FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 529 && n <= 537;
});
const round235FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 538 && n <= 545;
});
const round236FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 546 && n <= 550;
});
const round237FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 551 && n <= 556;
});
const round238FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 557 && n <= 563;
});
const round239FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 564 && n <= 570;
});
const round240FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 571 && n <= 579;
});
const round241FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 580 && n <= 585;
});
const round243FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 586 && n <= 596;
});
const round244FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 597 && n <= 606;
});
const round245FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 607 && n <= 621;
});
const round246FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 622 && n <= 628;
});
const round246AuditFixFollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 629 && n <= 630;
});
const round247FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 631 && n <= 633;
});
const round248FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 634 && n <= 645;
});
const round249FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 646 && n <= 656;
});
const round250FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 657 && n <= 660;
});
const round251FollowUp = allowlist.entries.filter((entry) => {
  const n = Number(entry.id.split('-')[1]);
  return n >= 661 && n <= 664;
});
const round252FollowUp = allowlist.entries.filter((entry) => Number(entry.id.split('-')[1]) >= 665);
const PRUNED_UNUSED_IDS = new Set(['BG-207', 'BG-282', 'BG-376', 'BG-440', 'BG-443', 'BG-457', 'BG-150', 'BG-141']);

function lineAt(filePath, line) {
  return readFileSync(path.join(ROOT, filePath), 'utf8').split('\n')[line - 1] ?? '';
}

test('compatibility-fixture entries are exact-path, reviewed and confined to test directories', () => {
  assert.equal(allowlist.schema, ALLOWLIST_SCHEMA);
  assert.equal(compatibility.length, 163, 'reviewed test compatibility-fixture entries (153 reviewed after prune + 2 round251 + BG-665 round252 + 4 final integration fixtures + 1 W761 source-parser anchor + 1 W852 packaged-layout fixture + 1 W859 packaged-store fixture)');
  assert.equal(new Set(compatibility.map((entry) => entry.id)).size, compatibility.length);
  for (const entry of compatibility) {
    assert.match(entry.path, TEST_PATH, entry.id);
    assert.ok(!/[*?[\]{}]/.test(entry.path), entry.id);
    assert.ok(!entry.path.endsWith('/') && !entry.path.includes('..'), entry.id);
    assert.ok(!/^(?:docs|scripts|packaging|reports|brand|infrastructure|patches|\.github)\//.test(entry.path), entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const field of ['reason', 'risk', 'migrationStrategy', 'reviewCondition']) {
      assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= 8, `${entry.id}.${field}`);
    }
  }
});

test('compatibility-fixture block is BG-201..BG-355 minus pruned BG-207/BG-282 and sorted by exact path', () => {
  assert.equal(compatibilityBlock.length, 153);
  const expectedIds = [];
  for (let n = 201; n <= 355; n += 1) if (!PRUNED_UNUSED_IDS.has(`BG-${n}`)) expectedIds.push(`BG-${n}`);
  assert.deepEqual(compatibilityBlock.map((entry) => entry.id), expectedIds);
  assert.deepEqual(
    compatibilityBlock.map((entry) => entry.path),
    [...compatibilityBlock.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
});

test('no unallowed legacy-brand findings remain under apps/**/test or packages/**/test', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(report.errors.length, 0, JSON.stringify(report.errors.slice(0, 5)));
  assert.equal(report.summary.allowlistErrors, 0);
  assert.equal(report.summary.expiredEntries, 0);
  assert.equal(report.summary.allowlistUnusedEntries, 0, JSON.stringify(report.allowlist.unusedEntryIds.slice(0, 10)));
  assert.equal(report.summary.allowlistMatchedEntries, report.summary.allowlistEntries);

  const testFindings = report.findings.filter((finding) => TEST_PATH.test(finding.path));
  assert.ok(testFindings.length > 0, 'sanity: the guard scanned test files');
  assert.deepEqual(testFindings.filter((finding) => !finding.allowlisted), []);
  for (const finding of testFindings) {
    const entry = byId.get(finding.allowlistId);
    assert.ok(entry, `${finding.path}:${finding.line} has an attributed allowlist entry`);
    assert.equal(entry.path, finding.path);
    assert.ok(
      entry.category === 'compatibility-fixture' || entry.category === 'guard-self-test',
      `${finding.path}: ${entry.category}`,
    );
  }
});

test('every compatibility-fixture entry is matched by findings of its own exact path', () => {
  const { report } = evaluateGuard({ root: ROOT });
  for (const entry of compatibility) {
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(
      findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id),
      `${entry.id}: ${entry.path}`,
    );
  }
});

test('legacy display-label fixtures remain only in explicit backward-compat acceptance tests', () => {
  const { report } = evaluateGuard({ root: ROOT });
  const retired = ['Shall', 'Control', 'Center'].join(' ');
  const legacyDisplay = new RegExp(`\\b(?:appName|product)\\s*:\\s*['"]${retired}(?: Dev| Beta)?['"]`);
  const hits = new Set();
  for (const finding of report.findings) {
    if (!TEST_PATH.test(finding.path)) continue;
    if (legacyDisplay.test(lineAt(finding.path, finding.line))) hits.add(finding.path);
  }
  assert.deepEqual([...hits].sort(), [
    'apps/local-runtime/test/v64-windows-package.test.js',
    'apps/local-runtime/test/vanthor-data-cli.test.js',
    'apps/local-runtime/test/vanthor-data-compat.test.js',
  ]);
  for (const filePath of hits) {
    assert.ok(
      report.findings.filter((finding) => finding.path === filePath).every((finding) => finding.allowlisted),
      `${filePath} must be covered by its compatibility-fixture entry`,
    );
  }
});


test('the reviewed non-test baseline is fully allowlisted with exact-path, reviewed entries', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(report.summary.unallowed, 0, 'reviewed baseline: every remaining finding is allowlisted');
  assert.deepEqual(report.findings.filter((finding) => !finding.allowlisted), []);
  assert.equal(baseline.length, 107);
  assert.equal(baseline.filter((entry) => entry.category === 'migration').length, 81);
  assert.equal(baseline.filter((entry) => entry.category === 'historical-evidence').length, 26);
  const expectedBaselineIds = [];
  for (let n = 356; n <= 466; n += 1) if (!PRUNED_UNUSED_IDS.has(`BG-${n}`)) expectedBaselineIds.push(`BG-${n}`);
  assert.deepEqual(baseline.map((entry) => entry.id), expectedBaselineIds);
  assert.deepEqual(
    baseline.map((entry) => entry.path),
    [...baseline.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  for (const entry of baseline) {
    assert.ok(!TEST_PATH.test(entry.path), `${entry.id} is a non-test baseline entry`);
    assert.ok(['migration', 'historical-evidence'].includes(entry.category), entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    assert.ok(!/[*?[\]{}]/.test(entry.path), entry.id);
    for (const field of ['reason', 'risk', 'migrationStrategy', 'reviewCondition']) {
      assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= 8, `${entry.id}.${field}`);
    }
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(
      findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id),
      `${entry.id}: ${entry.path}`,
    );
  }
  for (const entry of baseline.filter((candidate) => candidate.category === 'historical-evidence')) {
    assert.ok(entry.path.startsWith('docs/implementation/'), entry.id);
  }
});

test('the follow-up steer allowlist block is exact-path, reviewed, contiguous BG-467..BG-475 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  const followUpHistorical = followUp.filter((entry) => entry.category === 'historical-evidence');
  const followUpMigration = followUp.filter((entry) => entry.category === 'migration');
  assert.equal(followUp.length, 9);
  assert.equal(followUpHistorical.length, 8);
  assert.equal(followUpMigration.length, 1);
  assert.deepEqual(followUp.map((entry) => entry.id), followUp.map((_, index) => `BG-${String(467 + index)}`));
  assert.deepEqual(
    followUp.map((entry) => entry.path),
    [...followUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  assert.deepEqual(
    followUp.map((entry) => entry.path),
    [
      'docs/implementation/L4_SKIPPED_TEST_CLASSIFICATION_2026-12-25.md',
      'docs/implementation/MACOS_NATIVE_SKIPPED_TEST_LANE_2026-12-25.md',
      'docs/implementation/workstreams/d03-operational-observation-start.md',
      'reports/evidence/d03-operational-observation-baseline-2026-12-25.json',
      'reports/evidence/l4-skipped-test-classification-2026-12-25.json',
      'reports/evidence/worktree-hygiene-2026-12-25.json',
      'reports/evidence/worktree-hygiene-plan-2026-12-25.json',
      'reports/help-review-prep-2026-12-25.md',
      'scripts/local/operational-observation.mjs',
    ],
  );
  assert.deepEqual(followUpMigration.map((entry) => entry.path), ['scripts/local/operational-observation.mjs']);
  for (const entry of followUpHistorical) {
    assert.ok(
      entry.path.startsWith('docs/implementation/') || entry.path.startsWith('reports/'),
      entry.id,
    );
  }
  for (const entry of followUp) {
    assert.ok(!TEST_PATH.test(entry.path), `${entry.id} is a non-test entry`);
    assert.ok(['migration', 'historical-evidence'].includes(entry.category), entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    assert.ok(!/[*?[\]{}]/.test(entry.path), entry.id);
    assert.ok(!entry.path.endsWith('/') && !entry.path.includes('..'), entry.id);
    for (const field of ['reason', 'risk', 'migrationStrategy', 'reviewCondition']) {
      assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= 8, `${entry.id}.${field}`);
    }
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(
      findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id),
      `${entry.id}: ${entry.path}`,
    );
  }
});


test('the disk-pressure audit allowlist block is exact-path, reviewed, contiguous BG-476..BG-478 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  const secondHistorical = diskAuditFollowUp.filter((entry) => entry.category === 'historical-evidence');
  const secondCompatibility = diskAuditFollowUp.filter((entry) => entry.category === 'compatibility-fixture');
  assert.equal(diskAuditFollowUp.length, 3);
  assert.equal(secondHistorical.length, 2);
  assert.equal(secondCompatibility.length, 1);
  assert.deepEqual(diskAuditFollowUp.map((entry) => entry.id), diskAuditFollowUp.map((_, index) => `BG-${String(476 + index)}`));
  assert.deepEqual(
    diskAuditFollowUp.map((entry) => entry.path),
    [...diskAuditFollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  assert.deepEqual(diskAuditFollowUp.map((entry) => entry.path), [
    'apps/local-runtime/test/v10-w761-owner-only-load-gating.test.js',
    'docs/implementation/DISK_PRESSURE_AUDIT_2026-12-25.md',
    'reports/evidence/disk-pressure-audit-2026-12-25.json',
  ]);
  assert.deepEqual(
    secondCompatibility.map((entry) => entry.path),
    ['apps/local-runtime/test/v10-w761-owner-only-load-gating.test.js'],
  );
  for (const entry of secondHistorical) {
    assert.ok(
      entry.path.startsWith('docs/implementation/') || entry.path.startsWith('reports/'),
      entry.id,
    );
  }
  for (const entry of diskAuditFollowUp) {
    assert.ok(['migration', 'historical-evidence', 'compatibility-fixture'].includes(entry.category), entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    assert.ok(!/[*?[\]{}]/.test(entry.path), entry.id);
    assert.ok(!entry.path.endsWith('/') && !entry.path.includes('..'), entry.id);
    for (const field of ['reason', 'risk', 'migrationStrategy', 'reviewCondition']) {
      assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= 8, `${entry.id}.${field}`);
    }
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(
      findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id),
      `${entry.id}: ${entry.path}`,
    );
  }
});


test('the capability-gap audit allowlist block is exact-path, reviewed, contiguous BG-479..BG-485 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(capabilityGapFollowUp.length, 7);
  assert.ok(capabilityGapFollowUp.every((entry) => entry.category === 'historical-evidence'));
  assert.deepEqual(capabilityGapFollowUp.map((entry) => entry.id), capabilityGapFollowUp.map((_, index) => `BG-${String(479 + index)}`));
  assert.deepEqual(
    capabilityGapFollowUp.map((entry) => entry.path),
    [...capabilityGapFollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  assert.deepEqual(capabilityGapFollowUp.map((entry) => entry.path), [
    'docs/implementation/capability-gap-2026-12-25/B-governance-foundations.json',
    'docs/implementation/capability-gap-2026-12-25/B-governance-foundations.md',
    'docs/implementation/capability-gap-2026-12-25/C-compute-git-platform.json',
    'docs/implementation/capability-gap-2026-12-25/C-compute-git-platform.md',
    'docs/implementation/capability-gap-2026-12-25/D-experience-brand.json',
    'docs/implementation/capability-gap-2026-12-25/D-experience-brand.md',
    'docs/implementation/capability-gap-2026-12-25/E-ecosystem.json',
  ]);
  assert.deepEqual(
    capabilityGapFollowUp.map((entry) => report.findings.filter((finding) => finding.path === entry.path).length),
    [8, 8, 3, 3, 7, 6, 1],
  );
  for (const entry of capabilityGapFollowUp) {
    assert.ok(!TEST_PATH.test(entry.path), `${entry.id} is a non-test entry`);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    assert.ok(!/[*?[\]{}]/.test(entry.path), entry.id);
    assert.ok(!entry.path.endsWith('/') && !entry.path.includes('..'), entry.id);
    for (const field of ['reason', 'risk', 'migrationStrategy', 'reviewCondition']) {
      assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= 8, `${entry.id}.${field}`);
    }
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(
      findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id),
      `${entry.id}: ${entry.path}`,
    );
  }
});


test('the allowlist file itself is finding-free (escaped legacy bundle path still resolves exactly)', () => {
  assert.equal(scanText(allowlistRaw).length, 0, 'the allowlist adds no legacy-brand finding for itself');
  const special = allowlist.entries.find((entry) => entry.path.includes('.app/Contents/MacOS/Shall'));
  assert.ok(special, 'the stable macOS app-bundle launcher path entry is present after JSON parsing');
  const retired = ['Shall', 'Control', 'Center'].join(' ');
  assert.equal(special.path, 'packaging/macos/Vanthor.app/Contents/MacOS/Shall');
  assert.equal(special.category, 'migration');
  assert.equal(special.owner, 'Lead');
});


test('the 9ec22706 integration allowlist block is exact-path, reviewed, contiguous BG-486..BG-503 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(finalIntegrationFollowUp.length, 18);
  assert.deepEqual(finalIntegrationFollowUp.map((entry) => entry.id), finalIntegrationFollowUp.map((_, index) => `BG-${String(486 + index)}`));
  assert.deepEqual(
    finalIntegrationFollowUp.map((entry) => entry.path),
    [...finalIntegrationFollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  assert.equal(finalIntegrationFollowUp.filter((entry) => entry.category === 'compatibility-fixture').length, 3);
  assert.equal(finalIntegrationFollowUp.filter((entry) => entry.category === 'migration').length, 5);
  assert.equal(finalIntegrationFollowUp.filter((entry) => entry.category === 'historical-evidence').length, 10);
  for (const entry of finalIntegrationFollowUp) {
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    assert.ok(!/[*?[\]{}]/.test(entry.path), entry.id);
    assert.ok(!entry.path.endsWith('/') && !entry.path.includes('..'), entry.id);
    for (const field of ['reason', 'risk', 'migrationStrategy', 'reviewCondition']) {
      assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= 8, `${entry.id}.${field}`);
    }
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(
      findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id),
      `${entry.id}: ${entry.path}`,
    );
  }
});


test('the round 230 allowlist block is exact-path, reviewed, contiguous BG-504..BG-516 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round230FollowUp.length, 13);
  assert.deepEqual(round230FollowUp.map((entry) => entry.id), round230FollowUp.map((_, index) => `BG-${String(504 + index)}`));
  assert.deepEqual(
    round230FollowUp.map((entry) => entry.path),
    [...round230FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  assert.equal(round230FollowUp.filter((entry) => entry.category === 'historical-evidence').length, 12);
  assert.equal(round230FollowUp.filter((entry) => entry.category === 'migration').length, 1);
  for (const entry of round230FollowUp) {
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    assert.ok(!/[*?[\]{}]/.test(entry.path), entry.id);
    assert.ok(!entry.path.endsWith('/') && !entry.path.includes('..'), entry.id);
    for (const field of ['reason', 'risk', 'migrationStrategy', 'reviewCondition']) {
      assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= 8, `${entry.id}.${field}`);
    }
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(
      findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id),
      `${entry.id}: ${entry.path}`,
    );
  }
});


test('the final round 230 allowlist entry is exact-path, reviewed and matched (BG-517)', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(finalRound230FollowUp.length, 1);
  assert.equal(finalRound230FollowUp[0].id, 'BG-517');
  assert.equal(finalRound230FollowUp[0].path, 'reports/evidence/device-b-git-gate-2026-12-25/integration-result.json');
  assert.equal(finalRound230FollowUp[0].category, 'historical-evidence');
  assert.equal(finalRound230FollowUp[0].owner, 'Lead');
  assert.equal(finalRound230FollowUp[0].variant, undefined);
  assert.equal(finalRound230FollowUp[0].expires, undefined);
  assert.match(finalRound230FollowUp[0].risk, /^low\b/i);
  const findings = report.findings.filter((finding) => finding.path === finalRound230FollowUp[0].path);
  assert.ok(findings.length > 0);
  assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === 'BG-517'));
});


test('the round 231 allowlist block is exact-path, reviewed, contiguous BG-518..BG-521 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round231FollowUp.length, 4);
  assert.deepEqual(round231FollowUp.map((entry) => entry.id), round231FollowUp.map((_, index) => `BG-${String(518 + index)}`));
  assert.deepEqual(
    round231FollowUp.map((entry) => entry.path),
    [...round231FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  for (const entry of round231FollowUp) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const field of ['reason', 'risk', 'migrationStrategy', 'reviewCondition']) {
      assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= 8, `${entry.id}.${field}`);
    }
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 232 allowlist block is exact-path, reviewed, contiguous BG-522..BG-523 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round232FollowUp.length, 2);
  assert.deepEqual(round232FollowUp.map((entry) => entry.id), ['BG-522', 'BG-523']);
  assert.deepEqual(round232FollowUp.map((entry) => entry.path), [
    'reports/evidence/device-b-git-gate-2026-12-25-r232/arm64/host-facts.json',
    'reports/evidence/device-b-git-gate-2026-12-25-r232/integration-result.json',
  ]);
  for (const entry of round232FollowUp) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const field of ['reason', 'risk', 'migrationStrategy', 'reviewCondition']) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= 8, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 233 allowlist block is exact-path, reviewed, contiguous BG-524..BG-528 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round233FollowUp.length, 5);
  assert.deepEqual(round233FollowUp.map((entry) => entry.id), round233FollowUp.map((_, index) => `BG-${String(524 + index)}`));
  assert.deepEqual(round233FollowUp.map((entry) => entry.path), [
    'apps/local-runtime/test/w808-merge-train-provider.test.js',
    'reports/evidence/device-b-dev-r233-change-impact/local-verify.txt',
    'reports/evidence/device-b-git-gate-2026-12-25-r233/arm64/host-facts.json',
    'reports/evidence/device-b-git-gate-2026-12-25-r233/integration-result.json',
    'reports/evidence/device-b-git-gate-2026-12-25-r233/x86_64/raw/local-verify.txt',
  ]);
  assert.equal(round233FollowUp.filter((entry) => entry.category === 'compatibility-fixture').length, 1);
  assert.equal(round233FollowUp.filter((entry) => entry.category === 'historical-evidence').length, 4);
  for (const entry of round233FollowUp) {
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 234 allowlist block is exact-path, reviewed, contiguous BG-529..BG-537 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round234FollowUp.length, 9);
  assert.deepEqual(round234FollowUp.map((entry) => entry.id), round234FollowUp.map((_, index) => `BG-${String(529 + index)}`));
  assert.deepEqual(round234FollowUp.map((entry) => entry.path), [...round234FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  for (const entry of round234FollowUp) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 235 allowlist block is exact-path, reviewed, contiguous BG-538..BG-545 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round235FollowUp.length, 8);
  assert.deepEqual(round235FollowUp.map((entry) => entry.id), round235FollowUp.map((_, index) => `BG-${String(538 + index)}`));
  assert.deepEqual(round235FollowUp.map((entry) => entry.path), [...round235FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  assert.equal(round235FollowUp.filter((entry) => entry.category === 'historical-evidence').length, 7);
  assert.equal(round235FollowUp.filter((entry) => entry.category === 'migration').length, 1);
  assert.equal(round235FollowUp.filter((entry) => entry.path === 'scripts/local/distributed-ci-runner.mjs').length, 1);
  for (const entry of round235FollowUp) {
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 236 allowlist block is exact-path, reviewed, contiguous BG-546..BG-550 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round236FollowUp.length, 5);
  assert.deepEqual(round236FollowUp.map((entry) => entry.id), round236FollowUp.map((_, index) => `BG-${String(546 + index)}`));
  assert.deepEqual(round236FollowUp.map((entry) => entry.path), [...round236FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  for (const entry of round236FollowUp) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 237 allowlist block is exact-path, reviewed, contiguous BG-551..BG-556 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round237FollowUp.length, 6);
  assert.deepEqual(round237FollowUp.map((entry) => entry.id), round237FollowUp.map((_, index) => `BG-${String(551 + index)}`));
  assert.deepEqual(round237FollowUp.map((entry) => entry.path), [...round237FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  for (const entry of round237FollowUp) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 238 allowlist block is exact-path, reviewed, contiguous BG-557..BG-563 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round238FollowUp.length, 7);
  assert.deepEqual(round238FollowUp.map((entry) => entry.id), round238FollowUp.map((_, index) => `BG-${String(557 + index)}`));
  assert.deepEqual(round238FollowUp.map((entry) => entry.path), [...round238FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  for (const entry of round238FollowUp) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 239 allowlist block is exact-path, reviewed, contiguous BG-564..BG-570 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round239FollowUp.length, 7);
  assert.deepEqual(round239FollowUp.map((entry) => entry.id), round239FollowUp.map((_, index) => `BG-${String(564 + index)}`));
  assert.deepEqual(round239FollowUp.map((entry) => entry.path), [...round239FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  for (const entry of round239FollowUp) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 240 allowlist block is exact-path, reviewed, contiguous BG-571..BG-579 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round240FollowUp.length, 9);
  assert.deepEqual(round240FollowUp.map((entry) => entry.id), round240FollowUp.map((_, index) => `BG-${String(571 + index)}`));
  assert.deepEqual(round240FollowUp.map((entry) => entry.path), [...round240FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  for (const entry of round240FollowUp) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 241 allowlist block is exact-path, reviewed, contiguous BG-580..BG-585 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round241FollowUp.length, 6);
  assert.deepEqual(round241FollowUp.map((entry) => entry.id), round241FollowUp.map((_, index) => `BG-${String(580 + index)}`));
  assert.deepEqual(round241FollowUp.map((entry) => entry.path), [...round241FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  for (const entry of round241FollowUp) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 243 allowlist block is exact-path, reviewed, contiguous BG-586..BG-596 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round243FollowUp.length, 11);
  assert.deepEqual(round243FollowUp.map((entry) => entry.id), round243FollowUp.map((_, index) => `BG-${String(586 + index)}`));
  assert.deepEqual(round243FollowUp.map((entry) => entry.path), [...round243FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  for (const entry of round243FollowUp) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 244 allowlist block is exact-path, contiguous BG-597..BG-606, mixed-category and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round244FollowUp.length, 10);
  assert.deepEqual(round244FollowUp.map((entry) => entry.id), round244FollowUp.map((_, index) => `BG-${String(597 + index)}`));
  assert.deepEqual(round244FollowUp.map((entry) => entry.path), [...round244FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  assert.equal(round244FollowUp.filter((entry) => entry.category === 'compatibility-fixture').length, 1);
  assert.equal(round244FollowUp.filter((entry) => entry.category === 'migration').length, 2);
  assert.equal(round244FollowUp.filter((entry) => entry.category === 'historical-evidence').length, 7);
  for (const entry of round244FollowUp) {
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 245 allowlist block is exact-path, contiguous BG-607..BG-621, narrow migration + evidence and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round245FollowUp.length, 15);
  assert.deepEqual(round245FollowUp.map((entry) => entry.id), round245FollowUp.map((_, index) => `BG-${String(607 + index)}`));
  assert.deepEqual(round245FollowUp.map((entry) => entry.path), [...round245FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  assert.equal(round245FollowUp.filter((entry) => entry.category === 'migration').length, 2);
  assert.equal(round245FollowUp.filter((entry) => entry.category === 'historical-evidence').length, 13);
  assert.ok(round245FollowUp.filter((entry) => entry.category === 'migration').every((entry) => entry.id === 'BG-607' || entry.id === 'BG-621'));
  for (const entry of round245FollowUp) {
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 246 allowlist block is exact-path, contiguous BG-622..BG-628 and fully matched', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round246FollowUp.length, 7);
  assert.deepEqual(round246FollowUp.map((entry) => entry.id), round246FollowUp.map((_, index) => `BG-${String(622 + index)}`));
  assert.deepEqual(round246FollowUp.map((entry) => entry.path), [...round246FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  assert.equal(round246FollowUp.filter((entry) => entry.category === 'compatibility-fixture').length, 1);
  assert.equal(round246FollowUp.filter((entry) => entry.category === 'historical-evidence').length, 6);
  for (const entry of round246FollowUp) {
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 246 audit-fix allowlist block is exact-path, contiguous BG-629..BG-630 and historical-evidence only', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round246AuditFixFollowUp.length, 2);
  assert.deepEqual(round246AuditFixFollowUp.map((entry) => entry.id), round246AuditFixFollowUp.map((_, index) => `BG-${String(629 + index)}`));
  assert.deepEqual(round246AuditFixFollowUp.map((entry) => entry.path), [...round246AuditFixFollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  for (const entry of round246AuditFixFollowUp) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 247 allowlist block is exact-path, contiguous BG-631..BG-633 and historical-evidence only', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round247FollowUp.length, 3);
  assert.deepEqual(round247FollowUp.map((entry) => entry.id), round247FollowUp.map((_, index) => `BG-${String(631 + index)}`));
  assert.deepEqual(round247FollowUp.map((entry) => entry.path), [...round247FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  for (const entry of round247FollowUp) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 248 allowlist block is exact-path, contiguous BG-634..BG-645 and historical-evidence only', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round248FollowUp.length, 12);
  assert.deepEqual(round248FollowUp.map((entry) => entry.id), round248FollowUp.map((_, index) => `BG-${String(634 + index)}`));
  assert.deepEqual(round248FollowUp.map((entry) => entry.path), [...round248FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  for (const entry of round248FollowUp) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 249 allowlist block is exact-path, contiguous BG-646..BG-656, one narrow migration doc + historical evidence', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round249FollowUp.length, 11);
  assert.deepEqual(round249FollowUp.map((entry) => entry.id), round249FollowUp.map((_, index) => `BG-${String(646 + index)}`));
  assert.deepEqual(round249FollowUp.map((entry) => entry.path), [...round249FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  assert.equal(round249FollowUp.filter((entry) => entry.category === 'migration').length, 1);
  assert.equal(round249FollowUp.filter((entry) => entry.category === 'historical-evidence').length, 10);
  assert.equal(round249FollowUp.find((entry) => entry.category === 'migration').path, 'docs/implementation/workstreams/w868-runtime-integration-audit.md');
  for (const entry of round249FollowUp) {
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 250 allowlist block is exact-path, contiguous BG-657..BG-660 and historical-evidence only', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round250FollowUp.length, 4);
  assert.deepEqual(round250FollowUp.map((entry) => entry.id), round250FollowUp.map((_, index) => `BG-${String(657 + index)}`));
  assert.deepEqual(round250FollowUp.map((entry) => entry.path), [...round250FollowUp.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  for (const entry of round250FollowUp) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    for (const [field, len] of [['reason', 8], ['risk', 8], ['migrationStrategy', 8], ['reviewCondition', 8]]) assert.ok(typeof entry[field] === 'string' && entry[field].trim().length >= len, `${entry.id}.${field}`);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('round 251 reconcile: six unused entries are pruned, BG-431 is repointed, docs identity edits add no unallowed finding', () => {
  const { report } = evaluateGuard({ root: ROOT });
  for (const id of PRUNED_UNUSED_IDS) assert.equal(byId.has(id), false, `${id} must be pruned`);
  assert.equal(report.summary.allowlistUnusedEntries, 0);
  assert.equal(report.summary.allowlistErrors, 0);
  assert.equal(report.summary.findings, 4332);
  assert.equal(report.summary.allowlisted, 4332);
  assert.equal(report.summary.unallowed, 0);
  assert.equal(report.summary.allowlistEntries, 658);
  assert.equal(report.summary.allowlistMatchedEntries, 658);
  const bg431 = byId.get('BG-431');
  assert.equal(bg431.path, 'packaging/macos/Vanthor.app/Contents/MacOS/Shall');
  assert.equal(bg431.category, 'migration');
  const launcherFindings = report.findings.filter((finding) => finding.path === bg431.path);
  assert.ok(launcherFindings.some((finding) => finding.line === 49 && finding.allowlisted && finding.allowlistId === 'BG-431'));
  assert.ok(launcherFindings.every((finding) => finding.allowlisted && finding.allowlistId === 'BG-431'));

  assert.equal(round251FollowUp.length, 4);
  assert.deepEqual(round251FollowUp.map((entry) => entry.id), ['BG-661', 'BG-662', 'BG-663', 'BG-664']);
  assert.deepEqual(round251FollowUp.map((entry) => entry.path), [
    'apps/local-runtime/test/w876-vanthor-appjs-brand-followups.test.js',
    'apps/local-runtime/test/w877-ops-center-ui.test.js',
    'docs/implementation/workstreams/w876-g1-local-ai-app-injection.md',
    'reports/evidence/w877-ops-center-ui-overview/live-run.txt',
  ]);
  assert.deepEqual(round251FollowUp.map((entry) => entry.category), ['compatibility-fixture', 'compatibility-fixture', 'historical-evidence', 'historical-evidence']);
  for (const entry of round251FollowUp) {
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
});


test('the round 252 allowlist block is exact-path BG-665..BG-666: one Ops Approvals test fixture + one historical live-run record', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(round252FollowUp.length, 2);
  assert.deepEqual(round252FollowUp.map((entry) => entry.id), ['BG-665', 'BG-666']);
  assert.deepEqual(round252FollowUp.map((entry) => entry.path), [
    'apps/local-runtime/test/w891-ops-approvals-center.test.js',
    'reports/evidence/w891-ops-approvals-center/live-run.txt',
  ]);
  assert.deepEqual(round252FollowUp.map((entry) => entry.category), ['compatibility-fixture', 'historical-evidence']);
  for (const entry of round252FollowUp) {
    assert.equal(entry.owner, 'Lead', entry.id);
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), `${entry.id}: ${entry.path}`);
  }
  assert.equal(report.summary.findings, 4332);
  assert.equal(report.summary.allowlisted, 4332);
  assert.equal(report.summary.unallowed, 0);
  assert.equal(report.summary.allowlistEntries, 658);
  assert.equal(report.summary.allowlistMatchedEntries, 658);
  assert.equal(report.summary.allowlistUnusedEntries, 0);
  assert.equal(report.summary.allowlistErrors, 0);
});
