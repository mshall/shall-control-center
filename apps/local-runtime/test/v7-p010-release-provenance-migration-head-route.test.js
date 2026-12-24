// W602 / P0-10 / R02 — the release-provenance route must pass the applied
// migration COUNT and the schema_migrations HEAD into the evaluator as distinct
// facts. After migration 0069 there are 70 migration files (0068 is unused)
// and the head is 0069: comparing the count 68 against head ordinal 69 would
// wrongly turn a valid database into a Mismatched verdict.
//
// Targeted, keychain-free: reads the migration filenames and evaluates the
// pure/route helper with a synthetic databaseReadiness array. No database,
// credentials, Keychain, browser or network is used.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildReleaseProvenanceResponse } from '../src/releaseRoute.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const MIGRATIONS_DIR = join(REPO_ROOT, 'packages/shall-store/migrations');
const MIGRATION_HEAD = '0071_v8_marketplace_favorites_collections';

function migrationVersions() {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => name.replace(/\.sql$/, ''));
}

const VERSIONS = migrationVersions();

function responseFor(migrations) {
  return buildReleaseProvenanceResponse({
    now: () => '2026-12-23T12:00:00.000Z',
    runtimeRoot: REPO_ROOT,
    databaseReadiness: () => ({ ready: true, migrations }),
    runtimeVersion: '0.1.0',
    packageVersion: '0.1.0',
  });
}

test('W602: 70 applied migrations with head 0069 are a valid database; the count is not compared to the head ordinal', () => {
  assert.equal(VERSIONS.length, 70, 'the post-0069 migration directory has 70 files');
  assert.equal(VERSIONS.at(-1), MIGRATION_HEAD, 'the 68th applied row is migration 0069 (0068 unused)');
  assert.equal(VERSIONS.includes('0068'), false);

  const body = responseFor(VERSIONS);
  const database = body.report.checks.find((entry) => entry.id === 'database');
  assert.equal(database.status, 'Verified');
  assert.deepEqual(database.findings, []);
  assert.equal(database.reasonCode, null);
  assert.equal((body.missing.fields.running ?? []).includes('databaseMigrationVersion'), false,
    'the route observed the 0069 head from the applied migration versions');
  assert.equal(body.contradictions.length, 0);
});

test('W602: a route-observed applied count above the head ordinal is still Mismatched (not silently accepted)', () => {
  // Same head 0069 but 70 applied-row entries is impossible for this history.
  const body = responseFor([...VERSIONS, '0069_v10_account_security', '0069_v10_account_security']);
  const database = body.report.checks.find((entry) => entry.id === 'database');
  assert.equal(database.status, 'Mismatched');
  assert.ok(database.findings.some((finding) => finding.code === 'database_migration_count_inconsistent'
    && finding.status === 'Mismatched'));
  assert.equal(body.report.verified, false);
});
