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
} from '../../../scripts/branding/check-legacy-branding.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const ALLOWLIST_REL = 'scripts/branding/allowlist.json';
const TEST_PATH = /^(?:apps|packages)\/.+\/test\//;
const allowlist = JSON.parse(readFileSync(path.join(ROOT, ALLOWLIST_REL), 'utf8'));
const byId = new Map(allowlist.entries.map((entry) => [entry.id, entry]));
const compatibility = allowlist.entries.filter((entry) => entry.category === 'compatibility-fixture');
const added = allowlist.entries.filter((entry) => Number(entry.id.split('-')[1]) >= 201);

function lineAt(filePath, line) {
  return readFileSync(path.join(ROOT, filePath), 'utf8').split('\n')[line - 1] ?? '';
}

test('compatibility-fixture entries are exact-path, reviewed and confined to test directories', () => {
  assert.equal(allowlist.schema, ALLOWLIST_SCHEMA);
  assert.equal(compatibility.length, 154, 'reviewed test compatibility-fixture entries (153 original pass + 1 follow-up migration E2E test)');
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

test('compatibility-fixture ids are contiguous BG-201..BG-354 and sorted by exact path', () => {
  assert.equal(added.length, compatibility.length);
  assert.deepEqual(added.map((entry) => entry.id), added.map((_, index) => `BG-${String(index + 201)}`));
  assert.deepEqual(
    added.map((entry) => entry.path),
    [...added.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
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
