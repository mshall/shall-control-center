// Tests for the pure deterministic CI cache policy planner (DEVICE-B-CI-CACHE-POLICY).
// Deterministic: every timestamp is a literal; no clock, randomness, fs or network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import planCICacheDefault, {
  CI_CACHE_ARCHITECTURE_INDEPENDENT,
  CI_CACHE_ARTIFACT_CLASSES,
  CI_CACHE_DEFAULT_POLICY,
  CI_CACHE_KEY_PREFIX,
  CI_CACHE_REPORT_SCHEMA,
  CI_CACHE_REPORT_VERSION,
  CICachePolicyError,
  ciCacheEntryMetadata,
  computeCICacheEntryMetadataHash,
  computeCICacheKey,
  deriveCICacheKey,
  planCICache,
  sha256Hex,
} from '../src/ciCachePolicy.js';

const NOW = '2026-12-26T01:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const HOUR = 3_600_000;

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* ------------------------------------------------------------------------- */

function baseJob(overrides = {}) {
  return {
    id: 'job-1',
    repoId: 'repo-alpha',
    scopeId: 'ws-1',
    commitSha: 'a'.repeat(40),
    treeHash: 'b'.repeat(40),
    sourceHashes: { 'src/a.js': 'c'.repeat(64), 'src/b.js': 'd'.repeat(64) },
    dependencyLockfileHashes: { 'package-lock.json': 'e'.repeat(64) },
    toolchainVersions: { node: '24.15.0', git: '2.50.1' },
    runtimeVersions: { node: '24.15.0' },
    os: 'macos',
    arch: 'x86_64',
    buildFlags: ['--production', '--no-source-maps'],
    configHashes: { 'tsconfig.json': 'f'.repeat(64) },
    suiteId: 'unit',
    artifactClass: 'test-result',
    outputHash: '1'.repeat(64),
    sizeBytes: 4096,
    createdAt: '2026-12-26T00:00:00.000Z',
    ttlMs: 6 * HOUR,
    inFlight: false,
    ...overrides,
  };
}

// Build a cache entry that passes metadata integrity validation for `job`.
function makeEntry(job, overrides = {}) {
  const merged = {
    key: computeCICacheKey(job),
    repoId: job.repoId,
    scopeId: job.scopeId ?? null,
    artifactClass: job.artifactClass,
    arch: job.arch,
    os: job.os,
    suiteId: job.suiteId,
    sizeBytes: job.sizeBytes,
    createdAt: job.createdAt,
    ttlMs: job.ttlMs,
    lastAccessedAt: '2026-12-26T00:30:00.000Z',
    integrityHash: job.outputHash,
    hits: 2,
    misses: 1,
    protected: false,
    activeRefs: [],
    ...overrides,
  };
  if (overrides.metadataHash === undefined) {
    merged.metadataHash = computeCICacheEntryMetadataHash(merged);
  }
  return merged;
}

function plan(jobs, entries = [], policy) {
  return planCICache({ now: NOW, jobs, entries, policy });
}

function decisionById(report, id) {
  return report.decisions.find((d) => d.jobId === id);
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

function shuffled(list) {
  // Deterministic reversal/rotation rather than a random shuffle.
  return list.slice().reverse();
}

/* ------------------------------------------------------------------------- */
/* Exports, hashing, key shape and stability                                  */
/* ------------------------------------------------------------------------- */

test('exports: default planner, schema, version and constants', () => {
  assert.equal(typeof planCICache, 'function');
  assert.equal(planCICacheDefault, planCICache);
  assert.equal(CI_CACHE_REPORT_SCHEMA, 'shall.ci-cache-policy.report.v1');
  assert.equal(CI_CACHE_REPORT_VERSION, 1);
  assert.equal(CI_CACHE_KEY_PREFIX, 'ci1:');
  assert.equal(CI_CACHE_ARCHITECTURE_INDEPENDENT, 'architecture-independent');
  assert.deepEqual(Array.from(CI_CACHE_ARTIFACT_CLASSES), [
    'package-download',
    'build-intermediate',
    'test-result',
    'static-analysis',
    'architecture-independent',
  ]);
  assert.equal(CI_CACHE_DEFAULT_POLICY.maxCacheBytes, null);
  assert.equal(CI_CACHE_DEFAULT_POLICY.maxEntries, null);
  assert.equal(CI_CACHE_DEFAULT_POLICY.protectActiveRefs, true);
  assert.equal(Object.isFrozen(CI_CACHE_DEFAULT_POLICY), true);
});

test('self-contained sha256Hex matches node crypto vectors', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  for (const fixture of ['ci cache policy fixture', 'x'.repeat(1000), 'Zažôľ']) {
    assert.equal(sha256Hex(fixture), createHash('sha256').update(fixture, 'utf8').digest('hex'));
  }
});

test('content-addressed key has ci1:<64 hex> shape and is stable across map key order', () => {
  const job = baseJob();
  const key = computeCICacheKey(job);
  assert.match(key, /^ci1:[0-9a-f]{64}$/);
  assert.equal(key.length, 68);
  const reordered = {
    ...job,
    sourceHashes: { 'src/b.js': job.sourceHashes['src/b.js'], 'src/a.js': job.sourceHashes['src/a.js'] },
    configHashes: { 'tsconfig.json': job.configHashes['tsconfig.json'] },
    toolchainVersions: { git: '2.50.1', node: '24.15.0' },
    runtimeVersions: { node: '24.15.0' },
  };
  assert.equal(computeCICacheKey(reordered), key);
  assert.equal(computeCICacheKey(baseJob()), key);
});

test('equivalent hash spellings (sha256: prefix, uppercase) derive the same key', () => {
  const job = baseJob();
  const upper = baseJob({
    commitSha: `sha256:${'A'.repeat(40)}`,
    sourceHashes: { 'src/a.js': `sha256:${'C'.repeat(64)}`, 'src/b.js': 'D'.repeat(64) },
    configHashes: { 'tsconfig.json': `sha256:${'F'.repeat(64)}` },
  });
  assert.equal(computeCICacheKey(upper), computeCICacheKey(job));
});

const FIELD_MUTATIONS = [
  ['repoId', { repoId: 'repo-beta' }],
  ['scopeId', { scopeId: 'ws-2' }],
  ['commitSha', { commitSha: `${'a'.repeat(39)}b` }],
  ['treeHash', { treeHash: `${'b'.repeat(39)}c` }],
  ['sourceHashes', { sourceHashes: { 'src/a.js': 'c'.repeat(64) } }],
  ['dependencyLockfileHashes', { dependencyLockfileHashes: { 'package-lock.json': `${'e'.repeat(63)}0` } }],
  ['toolchainVersions', { toolchainVersions: { node: '24.15.1', git: '2.50.1' } }],
  ['runtimeVersions', { runtimeVersions: { node: '24.16.0' } }],
  ['os', { os: 'linux' }],
  ['arch', { arch: 'arm64' }],
  ['buildFlags', { buildFlags: ['--production'] }],
  ['buildFlags order', { buildFlags: ['--no-source-maps', '--production'] }],
  ['configHashes', { configHashes: { 'tsconfig.json': `${'f'.repeat(63)}0` } }],
  ['suiteId', { suiteId: 'e2e' }],
  ['artifactClass', { artifactClass: 'static-analysis' }],
];

for (const [label, patch] of FIELD_MUTATIONS) {
  test(`cache key changes when ${label} changes`, () => {
    const baseKey = computeCICacheKey(baseJob());
    assert.notEqual(computeCICacheKey(baseJob(patch)), baseKey);
  });
}

test('lifecycle and verification metadata are not part of the address (binary class)', () => {
  const baseKey = computeCICacheKey(baseJob());
  for (const patch of [
    { sizeBytes: 999999 },
    { createdAt: '2026-12-25T23:00:00.000Z' },
    { ttlMs: 1000 },
    { outputHash: '9'.repeat(64) },
    { hashVerified: true },
    { inFlight: true },
  ]) {
    assert.equal(computeCICacheKey(baseJob(patch)), baseKey);
  }
});

test('array-form hash maps derive a stable, order-insensitive key', () => {
  const arrayed = baseJob({
    sourceHashes: ['c'.repeat(64), 'd'.repeat(64)],
    dependencyLockfileHashes: ['e'.repeat(64)],
    configHashes: ['f'.repeat(64)],
  });
  const key = computeCICacheKey(arrayed);
  assert.match(key, /^ci1:[0-9a-f]{64}$/);
  assert.equal(computeCICacheKey(arrayed), key);
  const reversed = { ...arrayed, sourceHashes: ['d'.repeat(64), 'c'.repeat(64)] };
  assert.equal(computeCICacheKey(reversed), key, 'set-like array order is canonicalized');
  assert.notEqual(key, computeCICacheKey(baseJob()), 'array and named-map forms are distinct key documents');
});

test('deriveCICacheKey reports the canonical key document', () => {
  const derived = deriveCICacheKey(baseJob());
  assert.equal(derived.key, computeCICacheKey(baseJob()));
  assert.equal(derived.reason, null);
  assert.equal(derived.document.schema, 'shall.ci-cache-key.v1');
  assert.equal(derived.document.repoId, 'repo-alpha');
  assert.equal(derived.document.arch, 'x86_64');
  assert.equal(derived.document.artifactClass, 'test-result');
  assert.deepEqual(derived.missingFields, []);
  assert.deepEqual(derived.invalidFields, []);
});

/* ------------------------------------------------------------------------- */
/* Architecture isolation                                                    */
/* ------------------------------------------------------------------------- */

test('binary artifact arch is part of the key: arm64 and x86_64 never share', () => {
  const x86 = baseJob({ arch: 'x86_64' });
  const arm = baseJob({ id: 'job-2', arch: 'arm64' });
  assert.notEqual(computeCICacheKey(x86), computeCICacheKey(arm));
  const report = plan([x86], [makeEntry(arm)]);
  assert.equal(report.decisions[0].status, 'miss');
  assert.equal(report.decisions[0].reason, 'no_matching_entry');
});

test('a same-key entry that claims the other arch is refused with architecture_mismatch', () => {
  const job = baseJob({ arch: 'x86_64' });
  const foreign = makeEntry(baseJob({ arch: 'arm64' }), { key: computeCICacheKey(job), arch: 'arm64' });
  const report = plan([job], [foreign]);
  assert.equal(report.decisions[0].status, 'miss');
  assert.equal(report.decisions[0].reason, 'architecture_mismatch');
});

test('architecture-independent jobs derive the same key across architectures', () => {
  const x86 = baseJob({
    artifactClass: 'architecture-independent',
    hashVerified: true,
    outputHash: '2'.repeat(64),
    arch: 'x86_64',
  });
  const arm = { ...x86, id: 'job-2', arch: 'arm64' };
  assert.equal(computeCICacheKey(x86), computeCICacheKey(arm));
  const entry = makeEntry(x86, { arch: 'x86_64', hashVerified: true });
  const report = plan([x86, arm], [entry]);
  assert.deepEqual(report.decisions.map((d) => d.status), ['hit', 'hit']);
  assert.equal(report.summary.estimatedBytesSaved, 4096, 'a repeated hit on one entry is credited once');
});

test('architecture-independent without hashVerified fails closed (no key, miss)', () => {
  const job = baseJob({ artifactClass: 'architecture-independent', hashVerified: false });
  const d = plan([job], []).decisions[0];
  assert.equal(d.status, 'miss');
  assert.equal(d.reason, 'architecture_independent_unverified');
  assert.equal(d.cacheKey, null);
  assert.equal(computeCICacheKey(job), null);
});

test('architecture-independent entry without hashVerified is quarantined', () => {
  const job = baseJob({ artifactClass: 'architecture-independent', hashVerified: true, outputHash: '2'.repeat(64) });
  const entry = makeEntry(job, { arch: 'x86_64', hashVerified: false });
  const report = plan([job], [entry]);
  assert.equal(report.decisions[0].status, 'miss');
  assert.equal(report.decisions[0].reason, 'entry_quarantined');
  assert.ok(report.cache.quarantined[0].reasons.includes('architecture_independent_unverified'));
  assert.equal(report.cache.usableEntryCount, 0);
});

test('architecture-independent hit still requires the integrity hash to match', () => {
  const job = baseJob({ artifactClass: 'architecture-independent', hashVerified: true, outputHash: '2'.repeat(64) });
  const entry = makeEntry(job, { arch: 'x86_64', hashVerified: true, integrityHash: '3'.repeat(64) });
  const report = plan([job], [entry]);
  assert.equal(report.decisions[0].status, 'miss');
  assert.equal(report.decisions[0].reason, 'integrity_mismatch');
});

/* ------------------------------------------------------------------------- */
/* Baseline hit, TTL staleness, integrity                                     */
/* ------------------------------------------------------------------------- */

test('a valid, fresh, hash-matching entry is a cache hit', () => {
  const job = baseJob();
  const entry = makeEntry(job);
  const report = plan([job], [entry]);
  const d = report.decisions[0];
  assert.equal(d.status, 'hit');
  assert.equal(d.reason, 'cache_hit');
  assert.equal(d.cacheKey, computeCICacheKey(job));
  assert.match(d.matchedEntryRef, /^e:[0-9a-f]{64}$/);
  assert.equal(d.matchedEntrySizeBytes, 4096);
  assert.equal(d.estimatedBytesSaved, 4096);
  assert.equal(report.summary.hitCount, 1);
  assert.equal(report.summary.missCount, 0);
  assert.equal(report.summary.estimatedBytesSaved, 4096);
});

test('entry TTL expiry makes the entry stale (miss)', () => {
  const job = baseJob();
  const entry = makeEntry(job, { createdAt: '2026-12-25T18:00:00.000Z', ttlMs: 6 * HOUR });
  const report = plan([job], [entry]);
  assert.equal(report.decisions[0].status, 'miss');
  assert.equal(report.decisions[0].reason, 'entry_stale');
});

test('stale boundary: now equal to createdAt + ttlMs is stale', () => {
  const job = baseJob();
  const entry = makeEntry(job, { createdAt: new Date(NOW_MS - 6 * HOUR).toISOString(), ttlMs: 6 * HOUR });
  assert.equal(plan([job], [entry]).decisions[0].reason, 'entry_stale');
});

test('a ttlMs of zero is instantly stale', () => {
  const job = baseJob({ ttlMs: 6 * HOUR });
  const entry = makeEntry(job, { ttlMs: 0 });
  assert.equal(plan([job], [entry]).decisions[0].reason, 'entry_stale');
});

test('job TTL accepts only fresher entries (entry_exceeds_job_ttl)', () => {
  const job = baseJob({ ttlMs: 5 * 60_000 });
  const entry = makeEntry(baseJob(), { createdAt: '2026-12-26T00:50:00.000Z' });
  const report = plan([job], [entry]);
  assert.equal(report.decisions[0].status, 'miss');
  assert.equal(report.decisions[0].reason, 'entry_exceeds_job_ttl');
});

test('an entry created in the future relative to now is refused', () => {
  const job = baseJob();
  const entry = makeEntry(job, { createdAt: '2026-12-26T02:00:00.000Z' });
  const report = plan([job], [entry]);
  assert.equal(report.decisions[0].status, 'miss');
  assert.equal(report.decisions[0].reason, 'entry_in_future');
});

test('integrity hash mismatch is a miss, not a hit', () => {
  const job = baseJob();
  const entry = makeEntry(job, { integrityHash: '4'.repeat(64) });
  const report = plan([job], [entry]);
  assert.equal(report.decisions[0].status, 'miss');
  assert.equal(report.decisions[0].reason, 'integrity_mismatch');
  assert.equal(report.cache.quarantined.length, 0, 'a well-formed but mismatching digest is not corruption');
});

test('a matching entry plus a corrupt duplicate still hits the valid entry', () => {
  const job = baseJob();
  const good = makeEntry(job);
  const bad = { ...good, metadataHash: '0'.repeat(64) };
  const report = plan([job], [bad, good]);
  assert.equal(report.decisions[0].status, 'hit');
  assert.equal(report.cache.quarantined.length, 1);
  assert.equal(report.cache.usableEntryCount, 1);
});

/* ------------------------------------------------------------------------- */
/* Corruption quarantine and required metadata                                */
/* ------------------------------------------------------------------------- */

test('tampered metadataHash is quarantined and never used', () => {
  const job = baseJob();
  const entry = makeEntry(job);
  const tampered = { ...entry, metadataHash: '0'.repeat(64) };
  const report = plan([job], [tampered]);
  assert.equal(report.decisions[0].status, 'miss');
  assert.equal(report.decisions[0].reason, 'entry_quarantined');
  assert.ok(report.cache.quarantined[0].reasons.includes('metadata_hash_mismatch'));
  assert.equal(report.cache.usableEntryCount, 0);
});

test('an entry flagged corrupt is quarantined', () => {
  const job = baseJob();
  const entry = { ...makeEntry(job), corrupt: true };
  const report = plan([job], [entry]);
  assert.equal(report.decisions[0].status, 'miss');
  assert.equal(report.decisions[0].reason, 'entry_quarantined');
  assert.ok(report.cache.quarantined[0].reasons.includes('flagged_corrupt'));
});

test('an entry with state corrupt is quarantined', () => {
  const job = baseJob();
  const entry = { ...makeEntry(job), state: 'corrupt' };
  assert.ok(plan([job], [entry]).cache.quarantined[0].reasons.includes('flagged_corrupt'));
});

test('missing metadataHash is quarantined (metadata required)', () => {
  const job = baseJob();
  const { metadataHash, ...entry } = makeEntry(job);
  void metadataHash;
  const report = plan([job], [entry]);
  assert.equal(report.decisions[0].status, 'miss');
  assert.equal(report.decisions[0].reason, 'entry_quarantined');
  assert.ok(report.cache.quarantined[0].reasons.includes('metadata_hash_missing'));
});

test('malformed integrity hash is quarantined', () => {
  const job = baseJob();
  const entry = makeEntry(job, { integrityHash: 'not-a-hash' });
  const report = plan([job], [entry]);
  assert.equal(report.decisions[0].reason, 'entry_quarantined');
  assert.ok(report.cache.quarantined[0].reasons.includes('invalid_integrity_hash'));
});

test('missing integrity hash is quarantined', () => {
  const job = baseJob();
  const { integrityHash, ...entry } = makeEntry(job);
  void integrityHash;
  const report = plan([job], [entry]);
  assert.equal(report.decisions[0].reason, 'entry_quarantined');
  assert.ok(report.cache.quarantined[0].reasons.includes('integrity_hash_missing'));
});

test('entry missing required metadata fields is quarantined with explicit reasons', () => {
  const job = baseJob();
  const base = makeEntry(job);
  const broken = { ...base, repoId: undefined, suiteId: undefined, sizeBytes: -5 };
  delete broken.repoId;
  delete broken.suiteId;
  broken.metadataHash = computeCICacheEntryMetadataHash(broken);
  const report = plan([job], [broken]);
  assert.equal(report.decisions[0].status, 'miss');
  const reasons = report.cache.quarantined[0].reasons;
  for (const code of ['missing_repo_id', 'missing_suite_id', 'invalid_size']) {
    assert.ok(reasons.includes(code), `expected quarantine reason ${code}`);
  }
});

test('entry missing createdAt / lastAccessedAt / counters is quarantined', () => {
  const job = baseJob();
  const broken = { ...makeEntry(job) };
  delete broken.createdAt;
  delete broken.lastAccessedAt;
  delete broken.hits;
  broken.metadataHash = computeCICacheEntryMetadataHash(broken);
  const reasons = plan([job], [broken]).cache.quarantined[0].reasons;
  for (const code of ['invalid_created_at', 'invalid_last_accessed_at', 'invalid_counters']) {
    assert.ok(reasons.includes(code), `expected quarantine reason ${code}`);
  }
});

test('entry with invalid key format is quarantined', () => {
  const job = baseJob();
  const entry = { ...makeEntry(job), key: 'plain-string-key' };
  const report = plan([job], [entry]);
  assert.ok(report.cache.quarantined[0].reasons.includes('invalid_key'));
  assert.equal(report.decisions[0].cacheKey, computeCICacheKey(job));
});

test('entry with a well-formed key and metadataHash cannot be altered without detection', () => {
  const job = baseJob();
  const entry = makeEntry(job);
  const mutated = { ...entry, sizeBytes: 999999 };
  // Mutating sizeBytes changes the metadataHash input, so the old metadataHash is now wrong.
  const report = plan([job], [mutated]);
  assert.equal(report.decisions[0].status, 'miss');
  assert.ok(report.cache.quarantined[0].reasons.includes('metadata_hash_mismatch'));
});

test('job missing outputHash fails closed with missing_output_hash', () => {
  const job = baseJob({ outputHash: undefined });
  const report = plan([job], []);
  const d = report.decisions[0];
  assert.equal(d.status, 'miss');
  assert.equal(d.reason, 'missing_output_hash');
  assert.ok(d.invalidFields.includes('outputHash'));
  assert.notEqual(d.cacheKey, null, 'the build-input key is still computable');
});

test('job with invalid lifecycle inputs (bad createdAt / ttlMs) fails closed', () => {
  const badDate = plan([baseJob({ createdAt: 'not-a-date' })], []).decisions[0];
  assert.equal(badDate.reason, 'invalid_lifecycle_inputs');
  assert.ok(badDate.invalidFields.includes('createdAt'));
  const badTtl = plan([baseJob({ ttlMs: -1 })], []).decisions[0];
  assert.equal(badTtl.reason, 'invalid_lifecycle_inputs');
  assert.ok(badTtl.invalidFields.includes('ttlMs'));
});

/* ------------------------------------------------------------------------- */
/* Unknown / missing inputs fail closed                                       */
/* ------------------------------------------------------------------------- */

test('missing required build input -> miss with null key and missingFields', () => {
  const { commitSha, ...job } = baseJob();
  void commitSha;
  const d = plan([job], []).decisions[0];
  assert.equal(d.status, 'miss');
  assert.equal(d.reason, 'incomplete_key_inputs');
  assert.equal(d.cacheKey, null);
  assert.ok(d.missingFields.includes('commitSha'));
});

test('several missing inputs are all reported', () => {
  const job = baseJob({ treeHash: undefined, arch: undefined, sourceHashes: undefined });
  const d = plan([job], []).decisions[0];
  assert.equal(d.reason, 'incomplete_key_inputs');
  for (const field of ['treeHash', 'arch', 'sourceHashes']) assert.ok(d.missingFields.includes(field));
  assert.equal(d.cacheKey, null);
});

test('malformed build inputs -> invalid_key_inputs and null key', () => {
  const d = plan([baseJob({ commitSha: 'not-hex!' })], []).decisions[0];
  assert.equal(d.status, 'miss');
  assert.equal(d.reason, 'invalid_key_inputs');
  assert.equal(d.cacheKey, null);
  assert.ok(d.invalidFields.includes('commitSha'));
});

test('unknown artifactClass fails closed', () => {
  const d = plan([baseJob({ artifactClass: 'mystery-class' })], []).decisions[0];
  assert.equal(d.reason, 'invalid_key_inputs');
  assert.equal(d.cacheKey, null);
  assert.ok(d.invalidFields.includes('artifactClass'));
});

test('malformed source hash map fails closed', () => {
  const d = plan([baseJob({ sourceHashes: { 'src/a.js': 'nope' } })], []).decisions[0];
  assert.equal(d.reason, 'invalid_key_inputs');
  assert.equal(d.cacheKey, null);
  assert.ok(d.invalidFields.includes('sourceHashes'));
});

test('wrong buildFlags type fails closed', () => {
  const d = plan([baseJob({ buildFlags: '--production' })], []).decisions[0];
  assert.equal(d.reason, 'invalid_key_inputs');
  assert.ok(d.invalidFields.includes('buildFlags'));
});

test('non-object job and job without id fail closed', () => {
  const report = planCICache({ now: NOW, jobs: [null, baseJob({ id: '' })], entries: [] });
  assert.equal(report.decisions.length, 2);
  for (const d of report.decisions) {
    assert.equal(d.status, 'miss');
    assert.equal(d.cacheKey, null);
  }
  assert.ok(report.decisions.some((d) => d.reason === 'invalid_job'));
  assert.ok(report.decisions.some((d) => d.reason === 'missing_job_id'));
});

test('no fabricated keys: a plan where every job lacks inputs has zero cache keys', () => {
  const jobs = [
    baseJob({ id: 'job-a', runtimeVersions: undefined }),
    baseJob({ id: 'job-b', os: undefined }),
    baseJob({ id: 'job-c', configHashes: 'oops' }),
  ];
  const report = plan(jobs, []);
  assert.ok(report.decisions.every((d) => d.cacheKey === null && d.status === 'miss'));
  assert.equal(report.summary.distinctCacheKeyCount, 0);
});

/* ------------------------------------------------------------------------- */
/* Scope isolation                                                            */
/* ------------------------------------------------------------------------- */

test('different repoId derives a different key and never matches another repo entry', () => {
  const alpha = baseJob({ repoId: 'repo-alpha' });
  const beta = baseJob({ id: 'job-2', repoId: 'repo-beta' });
  assert.notEqual(computeCICacheKey(alpha), computeCICacheKey(beta));
  const report = plan([beta], [makeEntry(alpha)]);
  assert.equal(report.decisions[0].status, 'miss');
  assert.equal(report.decisions[0].reason, 'no_matching_entry');
});

test('a same-key entry from another repo is refused with scope_mismatch', () => {
  const alpha = baseJob();
  const entry = makeEntry(alpha, { repoId: 'repo-beta' });
  const d = plan([alpha], [entry]).decisions[0];
  assert.equal(d.status, 'miss');
  assert.equal(d.reason, 'scope_mismatch');
});

test('scopeId is part of the key and a same-key other-scope entry is refused', () => {
  const scopeA = baseJob({ scopeId: 'ws-1' });
  const scopeB = baseJob({ id: 'job-2', scopeId: 'ws-2' });
  assert.notEqual(computeCICacheKey(scopeA), computeCICacheKey(scopeB));
  const crafted = makeEntry(scopeA, { scopeId: 'ws-2' });
  const d = plan([scopeA], [crafted]).decisions[0];
  assert.equal(d.status, 'miss');
  assert.equal(d.reason, 'scope_mismatch');
});

test('scope null vs scoped are distinct keys', () => {
  const unscoped = baseJob({ scopeId: undefined });
  const scoped = baseJob({ scopeId: 'ws-1' });
  assert.notEqual(computeCICacheKey(unscoped), computeCICacheKey(scoped));
});

/* ------------------------------------------------------------------------- */
/* In-flight dedupe (attach only, never cancel)                               */
/* ------------------------------------------------------------------------- */

test('two identical misses: the in-flight job leads and the other attaches', () => {
  const leader = baseJob({ id: 'job-1', inFlight: true });
  const follower = baseJob({ id: 'job-2', inFlight: false, createdAt: '2026-12-26T00:05:00.000Z' });
  const report = plan([follower, leader], []);
  const byId = Object.fromEntries(report.decisions.map((d) => [d.jobId, d]));
  assert.equal(byId['job-1'].status, 'miss');
  assert.equal(byId['job-2'].status, 'attach');
  assert.equal(byId['job-2'].attachToJobId, 'job-1');
  assert.equal(byId['job-2'].attachLeaderInFlight, true);
  assert.equal(byId['job-2'].dedupeGroupKey, computeCICacheKey(leader));
  assert.equal(report.inFlightDedupe.groups.length, 1);
  assert.equal(report.inFlightDedupe.groups[0].leaderJobId, 'job-1');
  assert.equal(report.inFlightDedupe.groups[0].leaderInFlight, true);
  assert.deepEqual(report.inFlightDedupe.groups[0].attachedJobIds, ['job-2']);
  assert.equal(report.inFlightDedupe.cancellationSuggested, false);
  assert.equal(report.summary.attachCount, 1);
  assert.equal(report.summary.missCount, 1);
});

test('an in-flight job leads even when it was created after a queued duplicate', () => {
  const queued = baseJob({ id: 'job-1', inFlight: false, createdAt: '2026-12-26T00:00:00.000Z' });
  const running = baseJob({ id: 'job-2', inFlight: true, createdAt: '2026-12-26T00:10:00.000Z' });
  const report = plan([queued, running], []);
  assert.equal(decisionById(report, 'job-2').status, 'miss');
  assert.equal(decisionById(report, 'job-1').status, 'attach');
  assert.equal(decisionById(report, 'job-1').attachToJobId, 'job-2');
});

test('without an in-flight job the earliest createdAt leads, ties broken by id', () => {
  const late = baseJob({ id: 'job-1', createdAt: '2026-12-26T00:10:00.000Z' });
  const early = baseJob({ id: 'job-2', createdAt: '2026-12-26T00:00:00.000Z' });
  const report = plan([late, early], []);
  assert.equal(decisionById(report, 'job-2').status, 'miss');
  assert.equal(decisionById(report, 'job-1').status, 'attach');
  assert.equal(decisionById(report, 'job-1').attachToJobId, 'job-2');

  const tieA = baseJob({ id: 'job-a', createdAt: '2026-12-26T00:00:00.000Z' });
  const tieB = baseJob({ id: 'job-b', createdAt: '2026-12-26T00:00:00.000Z' });
  const tied = plan([tieB, tieA], []);
  assert.equal(decisionById(tied, 'job-a').status, 'miss');
  assert.equal(decisionById(tied, 'job-b').status, 'attach');
});

test('evidence required by an active candidate is flagged and the job is only attached', () => {
  const active = baseJob({ id: 'job-1', inFlight: true });
  const provider = baseJob({ id: 'job-2', evidenceRequiredBy: ['job-1'] });
  const report = plan([provider, active], []);
  const attached = decisionById(report, 'job-2');
  assert.equal(attached.status, 'attach');
  assert.equal(attached.attachToJobId, 'job-1');
  assert.equal(attached.evidenceRequiredByActiveCandidates, true);
  assert.equal(attached.cancellationSuggested, false);
  const group = report.inFlightDedupe.groups[0];
  assert.deepEqual(group.evidenceProtectedJobIds, ['job-2']);
  assert.equal(group.cancellationSuggested, false);
});

test('history: evidence required only by a queued (non-active) job is not flagged', () => {
  const queued = baseJob({ id: 'job-1', inFlight: false });
  const provider = baseJob({ id: 'job-2', evidenceRequiredBy: ['job-1'] });
  const report = plan([queued, provider], []);
  assert.equal(decisionById(report, 'job-2').evidenceRequiredByActiveCandidates, false);
});

test('three identical misses elect one leader and attach two followers; no cancel action exists', () => {
  const a = baseJob({ id: 'job-a', inFlight: true, createdAt: '2026-12-26T00:20:00.000Z' });
  const b = baseJob({ id: 'job-b', inFlight: true, createdAt: '2026-12-26T00:10:00.000Z' });
  const c = baseJob({ id: 'job-c', inFlight: false });
  const report = plan([c, a, b], []);
  assert.equal(decisionById(report, 'job-b').status, 'miss', 'earliest in-flight leader');
  assert.equal(decisionById(report, 'job-a').status, 'attach');
  assert.equal(decisionById(report, 'job-c').status, 'attach');
  assert.equal(decisionById(report, 'job-a').attachToJobId, 'job-b');
  assert.equal(decisionById(report, 'job-c').attachToJobId, 'job-b');
  assert.equal(report.summary.attachCount, 2);
  assert.equal(report.inFlightDedupe.cancellationSuggested, false);
  for (const d of report.decisions) assert.equal(d.cancellationSuggested, false);
});

test('jobs with different keys are never deduped together', () => {
  const a = baseJob({ id: 'job-a', suiteId: 'unit' });
  const b = baseJob({ id: 'job-b', suiteId: 'e2e' });
  const report = plan([a, b], []);
  assert.equal(report.inFlightDedupe.groups.length, 0);
  assert.equal(report.summary.attachCount, 0);
  assert.equal(report.summary.missCount, 2);
});

test('a duplicate of a hitting job is not turned into an attach', () => {
  const a = baseJob({ id: 'job-a' });
  const b = baseJob({ id: 'job-b', createdAt: '2026-12-26T00:05:00.000Z' });
  const report = plan([a, b], [makeEntry(a)]);
  assert.deepEqual(report.decisions.map((d) => d.status), ['hit', 'hit']);
  assert.equal(report.inFlightDedupe.groups.length, 0);
});

/* ------------------------------------------------------------------------- */
/* Secrets                                                                    */
/* ------------------------------------------------------------------------- */

test('a plaintext token in buildFlags rejects the job without echoing the value', () => {
  const sentinel = 'ghp_SENTINELSECRETVALUE0123456789';
  const job = baseJob({ id: 'job-secret', buildFlags: ['--production', `--token=${sentinel}`] });
  const report = plan([job], []);
  const d = report.decisions[0];
  assert.equal(d.status, 'rejected');
  assert.equal(d.reason, 'secret_material');
  assert.equal(d.cacheKey, null);
  assert.ok(d.secretPaths.length > 0);
  assert.equal(JSON.stringify(report).includes(sentinel), false);
});

test('a secret-like field name (apiKey) rejects the job', () => {
  const job = baseJob({ id: 'job-secret', apiKey: 'plain-value' });
  const d = plan([job], []).decisions[0];
  assert.equal(d.status, 'rejected');
  assert.equal(d.reason, 'secret_material');
  assert.equal(d.cacheKey, null);
  assert.equal(JSON.stringify(plan([job], [])).includes('plain-value'), false);
});

test('a private key marker rejects the job', () => {
  const job = baseJob({ id: 'job-secret', configHashes: { note: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc' } });
  const d = plan([job], []).decisions[0];
  assert.equal(d.status, 'rejected');
  assert.equal(d.reason, 'secret_material');
});

test('a secret in an entry quarantines it and is not echoed', () => {
  const job = baseJob();
  const sentinel = 'ghp_SENTINELSECRETVALUE0123456789';
  const entry = makeEntry(job, { repoId: sentinel });
  const report = plan([job], [entry]);
  assert.equal(report.decisions[0].status, 'miss');
  assert.ok(report.cache.quarantined[0].reasons.includes('secret_material'));
  assert.equal(JSON.stringify(report).includes(sentinel), false);
});

test('a secret-looking key is rejected/quarantined and never accepted as a key', () => {
  const job = baseJob();
  const entry = makeEntry(job, { key: 'sk-SENTINELSECRETVALUE0123456789' });
  const report = plan([job], [entry]);
  assert.equal(report.decisions[0].status, 'miss');
  const reasons = report.cache.quarantined[0].reasons;
  assert.ok(reasons.includes('invalid_key'));
  assert.ok(reasons.includes('secret_material'));
  assert.equal(JSON.stringify(report).includes('sk-SENTINELSECRETVALUE0123456789'), false);
});

test('clean flags and hashes do not trigger secret detection', () => {
  const report = plan([baseJob()], [makeEntry(baseJob())]);
  assert.equal(report.decisions[0].status, 'hit');
  assert.equal(report.summary.rejectedCount, 0);
  assert.equal(report.cache.quarantined.length, 0);
});

/* ------------------------------------------------------------------------- */
/* Eviction planning (size caps, LRU, TTL, protected refs)                    */
/* ------------------------------------------------------------------------- */

function suiteJob(suiteId) {
  return baseJob({ id: `job-${suiteId}`, suiteId });
}

test('size cap evicts least-recently-used entries first and reports bytes after', () => {
  const eOld = makeEntry(suiteJob('s1'), { sizeBytes: 400, lastAccessedAt: '2026-12-26T00:10:00.000Z' });
  const eMid = makeEntry(suiteJob('s2'), { sizeBytes: 400, lastAccessedAt: '2026-12-26T00:20:00.000Z' });
  const eNew = makeEntry(suiteJob('s3'), { sizeBytes: 400, lastAccessedAt: '2026-12-26T00:40:00.000Z' });
  const report = plan([], [eNew, eOld, eMid], { maxCacheBytes: 800 });
  assert.equal(report.eviction.totalBytesBefore, 1200);
  assert.equal(report.eviction.evictedCount, 1);
  assert.equal(report.eviction.evicted[0].key, computeCICacheKey(suiteJob('s1')));
  assert.equal(report.eviction.evicted[0].reason, 'size_cap_lru');
  assert.equal(report.eviction.totalBytesAfter, 800);
  assert.equal(report.eviction.bytesFreed, 400);
  assert.equal(report.eviction.capSatisfied, true);
  assert.equal(report.summary.evictedEntryCount, 1);
});

test('TTL-expired, unprotected entries are evicted before any LRU choice', () => {
  const expired = makeEntry(suiteJob('old'), {
    sizeBytes: 300,
    createdAt: '2026-12-25T00:00:00.000Z',
    ttlMs: HOUR,
    lastAccessedAt: '2026-12-26T00:55:00.000Z',
  });
  const fresh = makeEntry(suiteJob('new'), { sizeBytes: 300, lastAccessedAt: '2026-12-26T00:10:00.000Z' });
  const report = plan([], [fresh, expired], {});
  assert.equal(report.eviction.evictedCount, 1);
  assert.equal(report.eviction.evicted[0].key, computeCICacheKey(suiteJob('old')));
  assert.equal(report.eviction.evicted[0].reason, 'ttl_expired');
  assert.equal(report.eviction.totalBytesAfter, 300);
});

test('protected active refs are never evicted; the plan reports the over-cap state', () => {
  const refs = makeEntry(suiteJob('refs'), {
    sizeBytes: 500,
    lastAccessedAt: '2026-12-26T00:10:00.000Z',
    activeRefs: ['job-consumer'],
  });
  const free = makeEntry(suiteJob('free'), { sizeBytes: 500, lastAccessedAt: '2026-12-26T00:20:00.000Z' });
  const report = plan([], [refs, free], { maxCacheBytes: 0 });
  assert.equal(report.eviction.evictedCount, 1);
  assert.equal(report.eviction.evicted[0].key, computeCICacheKey(suiteJob('free')));
  assert.equal(report.eviction.capSatisfied, false);
  assert.equal(report.eviction.overByBytes, 500);
  assert.equal(report.eviction.retainedProtectedCount, 1);
  assert.ok(report.eviction.retainedProtectedReasons[report.eviction.retainedProtectedEntryRefs[0]].includes('active_refs'));
  assert.equal(report.eviction.totalBytesAfter, 500);
});

test('explicit protected entries survive a zero cap', () => {
  const pinned = makeEntry(suiteJob('pinned'), { sizeBytes: 700, protected: true });
  const report = plan([], [pinned], { maxCacheBytes: 0 });
  assert.equal(report.eviction.evictedCount, 0);
  assert.equal(report.eviction.capSatisfied, false);
  assert.equal(report.eviction.overByBytes, 700);
  assert.ok(report.eviction.retainedProtectedReasons[report.eviction.retainedProtectedEntryRefs[0]].includes('explicit'));
});

test('entries matched as plan hits are protected from eviction', () => {
  const job = suiteJob('hit');
  const entry = makeEntry(job, { sizeBytes: 600, lastAccessedAt: '2026-12-26T00:05:00.000Z' });
  const report = plan([job], [entry], { maxCacheBytes: 0 });
  assert.equal(report.decisions[0].status, 'hit');
  assert.equal(report.eviction.evictedCount, 0);
  assert.equal(report.eviction.capSatisfied, false);
  assert.equal(report.eviction.overByBytes, 600);
  const ref = report.decisions[0].matchedEntryRef;
  assert.ok(report.eviction.retainedProtectedReasons[ref].includes('plan_hit'));
});

test('maxEntries cap evicts LRU entries until the count fits', () => {
  const entries = [
    makeEntry(suiteJob('a'), { lastAccessedAt: '2026-12-26T00:01:00.000Z' }),
    makeEntry(suiteJob('b'), { lastAccessedAt: '2026-12-26T00:02:00.000Z' }),
    makeEntry(suiteJob('c'), { lastAccessedAt: '2026-12-26T00:03:00.000Z' }),
  ];
  const report = plan([], entries, { maxEntries: 1 });
  assert.equal(report.eviction.evictedCount, 2);
  assert.equal(report.eviction.entryCountAfter, 1);
  assert.equal(report.eviction.capSatisfied, true);
  assert.deepEqual(
    report.eviction.evicted.map((e) => e.key),
    [computeCICacheKey(suiteJob('a')), computeCICacheKey(suiteJob('b'))],
  );
  assert.ok(report.eviction.evicted.every((e) => e.reason === 'max_entries_lru'));
});

test('no size cap and fresh entries: nothing is evicted', () => {
  const report = plan([], [makeEntry(suiteJob('a')), makeEntry(suiteJob('b'))], {});
  assert.equal(report.eviction.evictedCount, 0);
  assert.equal(report.eviction.totalBytesAfter, report.eviction.totalBytesBefore);
  assert.equal(report.eviction.capSatisfied, true);
});

test('sizeCapBytes alias behaves like maxCacheBytes', () => {
  const entries = [
    makeEntry(suiteJob('a'), { sizeBytes: 400, lastAccessedAt: '2026-12-26T00:01:00.000Z' }),
    makeEntry(suiteJob('b'), { sizeBytes: 400, lastAccessedAt: '2026-12-26T00:02:00.000Z' }),
  ];
  const report = plan([], entries, { sizeCapBytes: 400 });
  assert.equal(report.policy.maxCacheBytes, 400);
  assert.equal(report.eviction.evictedCount, 1);
  assert.equal(report.eviction.totalBytesAfter, 400);
});

test('quarantined entries are excluded from eviction sizing', () => {
  const good = makeEntry(suiteJob('good'), { sizeBytes: 100 });
  const bad = { ...makeEntry(suiteJob('bad'), { sizeBytes: 999 }), corrupt: true };
  const report = plan([], [good, bad], { maxCacheBytes: 500 });
  assert.equal(report.eviction.totalBytesBefore, 100);
  assert.equal(report.eviction.evictedCount, 0);
  assert.equal(report.cache.quarantined.length, 1);
});

/* ------------------------------------------------------------------------- */
/* Metrics and actual bytes saved                                             */
/* ------------------------------------------------------------------------- */

test('supplied counters are aggregated from entry hits/misses only', () => {
  const entries = [
    makeEntry(suiteJob('a'), { hits: 5, misses: 3 }),
    makeEntry(suiteJob('b'), { hits: 1, misses: 1 }),
  ];
  const report = plan([], entries, {});
  const c = report.metrics.suppliedCounters;
  assert.equal(c.hits, 6);
  assert.equal(c.misses, 4);
  assert.equal(c.hitRate, 0.6);
  assert.equal(c.complete, true);
  assert.equal(c.entriesCounted, 2);
  assert.equal(c.entriesSkipped, 0);
  assert.equal(c.byEntry.length, 2);
});

test('missing counters are skipped and never fabricated as zero', () => {
  const entry = makeEntry(suiteJob('a'));
  delete entry.hits;
  const report = plan([], [entry], {});
  const c = report.metrics.suppliedCounters;
  assert.equal(c.hits, null);
  assert.equal(c.misses, null);
  assert.equal(c.hitRate, null);
  assert.equal(c.complete, false);
  assert.equal(c.entriesCounted, 0);
  assert.equal(c.entriesSkipped, 1);
  assert.equal(report.summary.hitCount, 0);
});

test('empty entries produce null supplied counters (not zero) and a null hitRate', () => {
  const report = plan([], [], {});
  const c = report.metrics.suppliedCounters;
  assert.equal(c.hits, null);
  assert.equal(c.misses, null);
  assert.equal(c.hitRate, null);
  assert.equal(c.entriesCounted, 0);
  assert.equal(c.complete, true);
  assert.equal(report.summary.estimatedBytesSaved, 0);
  assert.equal(report.summary.jobCount, 0);
});

test('zero total supplied counters yield a null hitRate', () => {
  const report = plan([], [makeEntry(suiteJob('a'), { hits: 0, misses: 0 })], {});
  assert.equal(report.metrics.suppliedCounters.hits, 0);
  assert.equal(report.metrics.suppliedCounters.misses, 0);
  assert.equal(report.metrics.suppliedCounters.hitRate, null);
});

test('plan decision metrics count actual decision statuses', () => {
  const hitJob = baseJob({ id: 'job-hit' });
  const missJob = baseJob({ id: 'job-miss', suiteId: 'e2e' });
  const report = plan([hitJob, missJob], [makeEntry(hitJob)], {});
  assert.equal(report.metrics.planDecisions.hits, 1);
  assert.equal(report.metrics.planDecisions.misses, 1);
  assert.equal(report.metrics.planDecisions.attaches, 0);
  assert.equal(report.metrics.planDecisions.rejected, 0);
  assert.equal(report.metrics.planDecisions.hitRate, 0.5);
});

test('estimatedBytesSaved is the actual supplied entry size of distinct matched entries', () => {
  const a = baseJob({ id: 'job-a', suiteId: 'a', sizeBytes: 4096 });
  const b = baseJob({ id: 'job-b', suiteId: 'b', sizeBytes: 2048 });
  const c = baseJob({ id: 'job-c', suiteId: 'c', sizeBytes: 8192 });
  const report = plan([a, b, c], [makeEntry(a), makeEntry(b)], {});
  assert.equal(report.summary.hitCount, 2);
  assert.equal(report.summary.missCount, 1);
  assert.equal(report.summary.estimatedBytesSaved, 4096 + 2048);
  assert.equal(report.decisions.find((d) => d.jobId === 'job-c').estimatedBytesSaved, 0);
});

test('repeated hits on the same entry are credited once (no double counting)', () => {
  const a = baseJob({ id: 'job-a' });
  const b = baseJob({ id: 'job-b' });
  const report = plan([a, b], [makeEntry(a)], {});
  assert.equal(report.summary.hitCount, 2);
  assert.equal(report.summary.estimatedBytesSaved, 4096);
});

test('a zero-size hit reports zero bytes saved (never invents a size)', () => {
  const job = baseJob({ sizeBytes: 0 });
  const report = plan([job], [makeEntry(job)], {});
  assert.equal(report.decisions[0].status, 'hit');
  assert.equal(report.summary.estimatedBytesSaved, 0);
});

test('the report never claims a speedup', () => {
  const report = plan([baseJob()], [makeEntry(baseJob())], {});
  assert.equal(report.speedupClaimed, false);
  assert.equal(report.summary.speedupClaimed, false);
  assert.equal(report.sideEffects, false);
  assert.equal('speedup' in report, false);
  assert.equal(JSON.stringify(report).includes('speedupPercent'), false);
});

/* ------------------------------------------------------------------------- */
/* Determinism, freezing, no mutation                                         */
/* ------------------------------------------------------------------------- */

function determinismFixture() {
  const a = baseJob({ id: 'job-a', inFlight: true, suiteId: 'unit' });
  const b = baseJob({ id: 'job-b', inFlight: false, createdAt: '2026-12-26T00:05:00.000Z', suiteId: 'unit' });
  const c = baseJob({ id: 'job-c', suiteId: 'e2e' });
  const entries = [
    makeEntry(a, { lastAccessedAt: '2026-12-26T00:30:00.000Z' }),
    makeEntry(c, { integrityHash: '9'.repeat(64), hits: 4, misses: 0 }),
    { ...makeEntry(c, { corrupt: true }), hits: 4, misses: 0 },
  ];
  return { jobs: [c, a, b], entries, policy: { maxCacheBytes: 5000, maxEntries: 3 } };
}

test('reordering jobs and entries produces a byte-identical JSON report', () => {
  const f = determinismFixture();
  const first = JSON.stringify(planCICache({ now: NOW, jobs: f.jobs, entries: f.entries, policy: f.policy }));
  const second = JSON.stringify(planCICache({
    now: NOW,
    jobs: shuffled(f.jobs),
    entries: shuffled(f.entries),
    policy: f.policy,
  }));
  assert.equal(second, first);
  const third = JSON.stringify(planCICache({
    now: NOW,
    jobs: [f.jobs[1], f.jobs[2], f.jobs[0]],
    entries: [f.entries[2], f.entries[0], f.entries[1]],
    policy: f.policy,
  }));
  assert.equal(third, first);
});

test('decisions are sorted by jobId regardless of input order', () => {
  const f = determinismFixture();
  const report = planCICache({ now: NOW, jobs: f.jobs, entries: f.entries, policy: f.policy });
  assert.deepEqual(report.decisions.map((d) => d.jobId), ['job-a', 'job-b', 'job-c']);
});

test('the report is deeply frozen', () => {
  const report = plan([baseJob()], [makeEntry(baseJob())], {});
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.summary), true);
  assert.equal(Object.isFrozen(report.decisions), true);
  assert.equal(Object.isFrozen(report.decisions[0]), true);
  assert.equal(Object.isFrozen(report.decisions[0].missingFields), true);
  assert.equal(Object.isFrozen(report.eviction), true);
  assert.equal(Object.isFrozen(report.eviction.evicted), true);
  assert.equal(Object.isFrozen(report.metrics), true);
  assert.equal(Object.isFrozen(report.cache.quarantined), true);
  assert.throws(() => { report.summary.hitCount = 99; });
  assert.throws(() => { report.decisions[0].status = 'miss'; });
});

test('inputs are never mutated, even when deeply frozen', () => {
  const job = baseJob();
  const entry = makeEntry(job);
  const jobs = deepFreeze([job]);
  const entries = deepFreeze([entry]);
  const jobsBefore = JSON.stringify(jobs);
  const entriesBefore = JSON.stringify(entries);
  const report = planCICache({ now: NOW, jobs, entries, policy: { maxCacheBytes: 1 } });
  assert.equal(report.sideEffects, false);
  assert.equal(JSON.stringify(jobs), jobsBefore);
  assert.equal(JSON.stringify(entries), entriesBefore);
});

test('the report is JSON-serializable and contains no Date instances', () => {
  const report = plan([baseJob()], [makeEntry(baseJob())], {});
  const parsed = JSON.parse(JSON.stringify(report));
  assert.equal(parsed.schema, report.schema);
  assert.equal(parsed.summary.hitCount, 1);
  const walk = (v) => {
    if (v === null || typeof v !== 'object') return;
    assert.equal(v instanceof Date, false);
    for (const key of Object.keys(v)) walk(v[key]);
  };
  walk(report);
});

test('now accepts Date and epoch ms with the same result as an ISO string', () => {
  const job = baseJob();
  const entry = makeEntry(job);
  const fromString = JSON.stringify(planCICache({ now: NOW, jobs: [job], entries: [entry] }));
  const fromDate = JSON.stringify(planCICache({ now: new Date(NOW_MS), jobs: [job], entries: [entry] }));
  const fromMs = JSON.stringify(planCICache({ now: NOW_MS, jobs: [job], entries: [entry] }));
  assert.equal(fromDate, fromString);
  assert.equal(fromMs, fromString);
});

/* ------------------------------------------------------------------------- */
/* Policy and argument validation                                             */
/* ------------------------------------------------------------------------- */

test('a missing or invalid now throws CICachePolicyError', () => {
  assert.throws(() => planCICache({ jobs: [], entries: [] }), (err) => {
    assert.ok(err instanceof CICachePolicyError);
    assert.equal(err.code, 'invalid_now');
    return true;
  });
  assert.throws(() => planCICache({ now: 'not-a-date', jobs: [], entries: [] }), /now is required/);
});

test('invalid policy values throw CICachePolicyError', () => {
  assert.throws(() => planCICache({ now: NOW, jobs: [], entries: [], policy: { maxCacheBytes: -1 } }),
    (err) => err instanceof CICachePolicyError && err.code === 'invalid_policy');
  assert.throws(() => planCICache({ now: NOW, jobs: [], entries: [], policy: { maxEntries: 1.5 } }),
    (err) => err instanceof CICachePolicyError && err.code === 'invalid_policy');
  assert.throws(() => planCICache({ now: NOW, jobs: [], entries: [], policy: 'nope' }),
    (err) => err instanceof CICachePolicyError && err.code === 'invalid_policy');
  assert.throws(() => planCICache({
    now: NOW, jobs: [], entries: [], policy: { maxCacheBytes: 10, sizeCapBytes: 20 },
  }), (err) => err instanceof CICachePolicyError && err.code === 'invalid_policy');
});

test('non-array jobs or entries throw CICachePolicyError', () => {
  assert.throws(() => planCICache({ now: NOW, jobs: null, entries: [] }),
    (err) => err instanceof CICachePolicyError && err.code === 'invalid_jobs');
  assert.throws(() => planCICache({ now: NOW, jobs: [], entries: undefined }),
    (err) => err instanceof CICachePolicyError && err.code === 'invalid_entries');
  assert.throws(() => planCICache(null), (err) => err instanceof CICachePolicyError && err.code === 'invalid_input');
});

test('empty plan: schema present, sideEffects false, zero counts', () => {
  const report = plan([], [], {});
  assert.equal(report.schema, CI_CACHE_REPORT_SCHEMA);
  assert.equal(report.sideEffects, false);
  assert.equal(report.summary.jobCount, 0);
  assert.equal(report.summary.hitCount, 0);
  assert.equal(report.summary.missCount, 0);
  assert.equal(report.summary.estimatedBytesSaved, 0);
  assert.equal(report.decisions.length, 0);
  assert.equal(report.eviction.evictedCount, 0);
  assert.deepEqual(report.inFlightDedupe.groups, []);
  assert.equal(report.inFlightDedupe.cancellationSuggested, false);
});

/* ------------------------------------------------------------------------- */
/* Metadata-hash helper correctness                                           */
/* ------------------------------------------------------------------------- */

test('metadata hash is deterministic and matches node sha256 of the canonical metadata JSON', () => {
  const job = baseJob();
  const entry = makeEntry(job);
  const computed = computeCICacheEntryMetadataHash(entry);
  assert.equal(computed, entry.metadataHash);
  assert.equal(computed, computeCICacheEntryMetadataHash(entry));
  assert.match(computed, /^[0-9a-f]{64}$/);
  // Mutation of a counter (not part of immutable metadata) does not change the hash.
  assert.equal(computeCICacheEntryMetadataHash({ ...entry, hits: 9999, lastAccessedAt: NOW }), computed);
  // Mutation of an immutable metadata field does change it.
  assert.notEqual(computeCICacheEntryMetadataHash({ ...entry, sizeBytes: 4097 }), computed);
  const meta = ciCacheEntryMetadata(entry);
  assert.equal(meta.integrityHash, entry.integrityHash);
  assert.equal(meta.hashVerified, false);
  assert.equal(meta.createdAtMs, Date.parse(entry.createdAt));
});

test('metadata hash accepts a sha256: prefix on metadataHash', () => {
  const job = baseJob();
  const entry = makeEntry(job);
  const prefixed = { ...entry, metadataHash: `sha256:${entry.metadataHash}` };
  const report = plan([job], [prefixed]);
  assert.equal(report.decisions[0].status, 'hit');
  assert.equal(report.cache.quarantined.length, 0);
});

/* ------------------------------------------------------------------------- */
/* Static purity check                                                        */
/* ------------------------------------------------------------------------- */

test('purity static scan: zero imports, no clock, no randomness, no timers/IO', () => {
  const src = readFileSync(fileURLToPath(new URL('../src/ciCachePolicy.js', import.meta.url)), 'utf8');
  assert.equal(/^\s*import\s/m.test(src), false, 'no static import statements');
  assert.equal(/\brequire\s*\(/.test(src), false, 'no require calls');
  assert.equal(/\bimport\s*\(/.test(src), false, 'no dynamic import calls');
  assert.equal(/\bMath\s*\.\s*random\b/.test(src), false, 'no randomness');
  assert.equal(/\bDate\s*\.\s*now\b/.test(src), false, 'no wall clock read');
  assert.equal(/new\s+Date\s*\(\s*\)/.test(src), false, 'no zero-argument Date construction');
  assert.equal(/\b(?:setTimeout|setInterval|setImmediate|queueMicrotask)\b/.test(src), false, 'no timers');
  assert.equal(/\b(?:fetch|XMLHttpRequest|WebSocket)\b/.test(src), false, 'no network APIs');
  assert.equal(/\bprocess\s*\.\s*(?:env|argv|exit)\b/.test(src), false, 'no process access');
  assert.equal(/\bfrom\s+['"]node:/.test(src), false, 'no node builtin imports');
  assert.ok(src.includes('sideEffects: false'), 'sideEffects:false literal present');
  assert.ok(/export function planCICache\b/.test(src), 'planCICache export present');
  assert.ok(/export default planCICache\b/.test(src), 'default export present');
  assert.ok(src.includes('export function deriveCICacheKey'), 'key derivation export present');
});

test('every artifact class is accepted for a valid keyed job', () => {
  for (const artifactClass of CI_CACHE_ARTIFACT_CLASSES) {
    const job = baseJob({ artifactClass });
    if (artifactClass === CI_CACHE_ARCHITECTURE_INDEPENDENT) {
      job.hashVerified = true;
    }
    assert.match(computeCICacheKey(job), /^ci1:[0-9a-f]{64}$/, `class ${artifactClass}`);
  }
});
