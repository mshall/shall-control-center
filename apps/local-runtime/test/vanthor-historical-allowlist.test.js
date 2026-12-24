// Focused, offline policy tests for the VANTHOR historical-evidence allowlist.
// Reads the committed allowlist and runs the real guard read-only over this
// checkout. No network, live data, credentials or external services are used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWLIST_SCHEMA,
  evaluateGuard,
} from '../../../scripts/branding/check-legacy-branding.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const ALLOWLIST_REL = 'scripts/branding/allowlist.json';
const allowlist = JSON.parse(readFileSync(path.join(ROOT, ALLOWLIST_REL), 'utf8'));
const historical = allowlist.entries.filter((entry) => entry.category === 'historical-evidence');
const compatibility = allowlist.entries.filter((entry) => entry.category === 'compatibility-fixture');
const otherReviewed = allowlist.entries.filter((entry) => entry.id === 'BG-001' || entry.id === 'BG-002');

// Reviewed historical scope only. Everything else stays unallowed.
const ACTIVE_DOCS_KEPT_UNALLOWED = [
  'docs/implementation/CURRENT_CHECKPOINT.md',
  'docs/implementation/MASTER_SPECIFICATION.md',
  'docs/implementation/ARCHITECTURE_DECISIONS.md',
  'docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md',
  'docs/implementation/IMPLEMENTATION_BACKLOG.md',
  'docs/implementation/IMPLEMENTATION_PROGRESS.md',
  'docs/implementation/NEXT_ACTIONS.md',
  'docs/implementation/REQUIREMENTS_REGISTER.md',
  'docs/implementation/SWARM_TASK_BOARD.md',
  'docs/implementation/UNIFIED_PRODUCT_ARCHITECTURE.md',
  'docs/implementation/V5_ROADMAP.md',
  'docs/implementation/V6_OWNER_REPORT.md',
  'docs/implementation/V7_REQUIREMENTS_REGISTER.md',
  'docs/implementation/WORKFORCE_EXTENSION_SPEC.md',
  'docs/implementation/workstreams/v10-local-first-steer-2026-12-24.md',
  'docs/implementation/workstreams/v8-shall-marketplace-phase1-status-2026-12-25.md',
];
const ACTIVE_PREFIXES_KEPT_UNALLOWED = [
  'docs/guides/',
  'docs/help/',
  'docs/evaluation/',
  'packages/',
  'scripts/',
  'packaging/',
  '.github/',
  'infrastructure/',
  'patches/',
  'brand/',
];

function isReviewedHistoricalPath(filePath) {
  if (filePath.startsWith('reports/evidence/')) return true;
  if (/^reports\/[^/]+\.md$/.test(filePath)) return true;
  if (filePath === 'reports/screenshots/phase2-visual-qa.json') return true;
  if (filePath === 'docs/implementation/workstreams/vanthor-brand-guard.md') return true; // pre-existing BG-002
  if (filePath.startsWith('docs/implementation/workstreams/')) {
    return filePath.endsWith('.md')
      && !filePath.startsWith('docs/implementation/workstreams/v8-shall-marketplace-');
  }
  return /^docs\/implementation\/[A-Za-z0-9_-]+\.md$/.test(filePath);
}

test('the two pre-existing self-artifact entries are preserved and historical entries carry reviewed metadata', () => {
  assert.equal(allowlist.schema, ALLOWLIST_SCHEMA);
  assert.deepEqual(otherReviewed.map((entry) => entry.id), ['BG-001', 'BG-002']);
  assert.equal(otherReviewed[0].category, 'guard-self-test');
  assert.equal(otherReviewed[0].path, 'apps/local-runtime/test/vanthor-brand-guard.test.js');
  assert.equal(otherReviewed[1].category, 'migration');
  assert.equal(otherReviewed[1].path, 'docs/implementation/workstreams/vanthor-brand-guard.md');

  assert.ok(historical.length > 0, 'expected reviewed historical-evidence entries');
  assert.equal(new Set(allowlist.entries.map((entry) => entry.id)).size, allowlist.entries.length);
  for (const entry of historical) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    assert.equal(entry.migrationStrategy, 'preserve historical evidence; do not rewrite', entry.id);
    assert.match(entry.reviewCondition, /archived\/deprecated under records policy/i, entry.id);
    assert.ok(typeof entry.reason === 'string' && entry.reason.trim().length >= 8, entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.ok(!/[*?[\]{}]/.test(entry.path), entry.id);
    assert.ok(!entry.path.endsWith('/') && !entry.path.includes('..'), entry.id);
    assert.ok(isReviewedHistoricalPath(entry.path), `${entry.id}: ${entry.path}`);
  }
});

test('historical entries are sorted by exact repo-relative path with deterministic contiguous ids', () => {
  const added = historical;
  assert.deepEqual(
    added.map((entry) => entry.path),
    [...added.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  assert.deepEqual(
    added.map((entry) => entry.id),
    added.map((_, index) => `BG-${String(index + 3).padStart(3, '0')}`),
  );
});

test('current product, status, spec and guide documents are never allowlisted', () => {
  const allowedPaths = new Set(allowlist.entries.map((entry) => entry.path));
  for (const filePath of ACTIVE_DOCS_KEPT_UNALLOWED) {
    assert.ok(!allowedPaths.has(filePath), `${filePath} must remain unallowed`);
  }
  for (const entry of allowlist.entries) {
    const filePath = entry.path;
    assert.ok(!filePath.startsWith('docs/guides/'), filePath);
    for (const prefix of ACTIVE_PREFIXES_KEPT_UNALLOWED) {
      // VANTHOR-TESTS-COMPAT: reviewed compatibility-fixture entries may live
      // only under apps/**/test or packages/**/test; product src and docs stay excluded.
      if (prefix === 'packages/'
        && entry.category === 'compatibility-fixture'
        && /^(apps|packages)\/.+\/test\//.test(filePath)) continue;
      assert.ok(!filePath.startsWith(prefix), `${filePath} must not be allowlisted`);
    }
    assert.notEqual(filePath, 'README.md');
    assert.notEqual(filePath, 'AGENTS.md');
    if (filePath.startsWith('apps/')) {
      assert.ok(
        filePath === 'apps/local-runtime/test/vanthor-brand-guard.test.js'
          || (entry.category === 'compatibility-fixture' && /^apps\/.+\/test\//.test(filePath)),
        `${filePath} must be the guard self-test or a reviewed compatibility test fixture`,
      );
    }
    if (filePath.startsWith('packages/')) {
      assert.equal(entry.category, 'compatibility-fixture', filePath);
      assert.match(filePath, /^packages\/.+\/test\//, filePath);
    }
  }
  assert.ok(compatibility.length > 0, 'expected reviewed compatibility-fixture entries');
  assert.ok(compatibility.every((entry) => /^(apps|packages)\/.+\/test\//.test(entry.path)));
});

test('the real guard accepts every allowlist entry with zero errors, errors on nothing, and no unused entry', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(report.summary.allowlistErrors, 0, JSON.stringify(report.errors.slice(0, 5)));
  assert.equal(report.errors.length, 0);
  assert.equal(report.summary.expiredEntries, 0);
  assert.equal(report.summary.allowlistEntries, allowlist.entries.length);
  assert.equal(report.summary.allowlistMatchedEntries, allowlist.entries.length);
  assert.equal(report.summary.allowlistUnusedEntries, 0, JSON.stringify(report.allowlist.unusedEntryIds.slice(0, 10)));
  assert.equal(report.summary.allowlistCategories['historical-evidence'], historical.length);
  assert.ok(report.summary.unallowed > 0, 'product migration is not claimed complete');
});

test('all reports evidence and reviewed historical records are covered while current docs remain flagged', () => {
  const { report } = evaluateGuard({ root: ROOT });

  const unallowedReports = report.findings.filter(
    (finding) => !finding.allowlisted && finding.path.startsWith('reports/'),
  );
  assert.deepEqual(unallowedReports, []);

  for (const entry of historical) {
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(
      findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id),
      `${entry.id}: ${entry.path}`,
    );
  }

  for (const filePath of [
    'docs/implementation/CURRENT_CHECKPOINT.md',
    'docs/implementation/MASTER_SPECIFICATION.md',
  ]) {
    const findings = report.findings.filter((finding) => finding.path === filePath);
    assert.ok(findings.length > 0, `${filePath} expected to remain flagged`);
    assert.ok(findings.every((finding) => !finding.allowlisted), `${filePath} must not be allowlisted`);
  }
});
