import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  SOURCE_TO_BUILD_MANIFEST_SCHEMA,
  SOURCE_TO_BUILD_MANIFEST_VERSION,
  SOURCE_TO_BUILD_VALIDATION_SCHEMA,
  SOURCE_TO_BUILD_DIFF_SCHEMA,
  SOURCE_TO_BUILD_CHANNELS,
  SOURCE_TO_BUILD_CHANNEL_PLAN,
  SOURCE_TO_BUILD_SIGNING_MODES,
  SOURCE_TO_BUILD_ARTIFACT_FORMATS,
  SOURCE_TO_BUILD_PLATFORM_SUPPORT,
  SOURCE_TO_BUILD_RELEASE_GATE_STATUSES,
  SOURCE_TO_BUILD_MANIFEST_LIMITS,
  SOURCE_TO_BUILD_CAPABILITIES,
  SourceToBuildManifestError,
  canonicalJson,
  redactBuildEnvironment,
  redactBuildEnvironmentWithReport,
  assembleSourceToBuildManifest,
  createSourceToBuildManifestAssembler,
  validateSourceToBuildManifest,
  digestSourceToBuildManifest,
  diffSourceToBuildManifests,
} from '../src/sourceToBuildManifest.js';

const NOW = '2026-12-23T10:00:00.000Z';
const LATER = '2026-12-23T10:00:01.000Z';
const BUILT_AT = '2026-12-23T09:00:00.000Z';

// Test secrets are assembled at run time from parts so no token-shaped literal
// is stored in the tracked tree (the repository secret scan stays clean).
const FAKE_GITHUB_TOKEN = ['ghp_', 'A'.repeat(30)].join('');
const FAKE_BEARER = ['Bearer ', 'b'.repeat(24)].join('');

function hex(char) {
  return String(char).repeat(64);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

function reorderKeys(value) {
  if (Array.isArray(value)) return value.map(reorderKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).reverse().map((key) => [key, reorderKeys(value[key])]));
  }
  return value;
}

function baseCandidate() {
  return {
    candidate: { id: 'v10-r01-candidate-a', version: '10.0.0', build: '1000' },
    repo: {
      commit: '1'.repeat(40),
      tree: '2'.repeat(40),
      branch: 'maturation/safety-foundation-2026-12-21',
      channel: 'stable',
    },
    channelPlacement: {
      channel: 'stable',
      bundleId: 'com.shall.controlcenter.personal',
      profileName: 'shall-control-center',
      port: 3995,
    },
    buildInstructions: [
      { step: 'install', command: 'npm ci' },
      { step: 'test', command: 'node --test' },
      'bash scripts/package-macos-dmg.sh',
    ],
    builtAt: BUILT_AT,
    runtime: { node: 'v24.15.0', npm: '11.4.2' },
    toolchain: { swift: '6.0', xcodebuild: '16.1' },
    dependencies: {
      packages: [
        { name: '@shall/shall-product', version: '0.1.0' },
        { name: 'hono', version: '4.9.0' },
      ],
      lock: { path: 'package-lock.json', sha256: '3'.repeat(64) },
    },
    schemaState: {
      schemaVersion: 'shall-store.v1',
      head: '0002_two',
      migrations: [
        { id: '0001_init', ordinal: 1, sha256: '4'.repeat(64) },
        { id: '0002_two', ordinal: 2, sha256: '5'.repeat(64) },
      ],
    },
    platforms: [
      { os: 'darwin', arch: 'arm64', support: 'supported' },
      { os: 'win32', arch: 'x64', support: 'supported' },
    ],
    hardware: { os: 'darwin', arch: 'arm64', cpu: 'Apple M3', memoryBytes: 34359738368 },
    testProfile: {
      id: 'v10-r01-tier0-in-memory',
      kind: 'fixture',
      command: 'node --test test/sourceToBuildManifest.test.js',
    },
    effectiveFlags: { 'v10.help.center': true, 'v10.remote': false },
    source: {
      files: [
        { path: 'apps/local-runtime/src/server.js', size: 1234, sha256: '6'.repeat(64) },
        { path: 'packages/shall-product/src/sourceToBuildManifest.js', size: 4567, sha256: '7'.repeat(64) },
      ],
    },
    artifacts: [
      { name: 'Shall-Control-Center-10.0.0-arm64.dmg', format: 'dmg', os: 'darwin', arch: 'arm64', size: 123456789, sha256: '8'.repeat(64) },
      { name: 'Shall-Control-Center-10.0.0-win-x64.zip', format: 'zip', os: 'win32', arch: 'x64', size: 98765432, sha256: '9'.repeat(64) },
    ],
    signing: { mode: 'developer-id', developerId: true, notarized: true, verified: true },
    buildEnvironment: {
      os: 'darwin',
      arch: 'arm64',
      node: 'v24.15.0',
      env: {
        HOME: '/Users/alice',
        PATH: '/usr/local/bin:/Users/alice/.nvm/bin',
        GITHUB_TOKEN: FAKE_GITHUB_TOKEN,
        CI: '1',
      },
    },
    releaseGates: [
      { id: 'h08-help-coverage', status: 'passed', required: true, evidence: 'reports/evidence/v10-h08-help-coverage-2026-12-23.json' },
      { id: 'r01-candidate-freeze', status: 'passed', required: true, evidence: 'reports/evidence/v10-r01-candidate-freeze.json' },
    ],
  };
}

function assemble(candidate = baseCandidate(), now = NOW) {
  return assembleSourceToBuildManifest(candidate, { now });
}

function codes(report) {
  return report.findings.map((finding) => finding.code);
}

function isCode(code) {
  return (error) => {
    assert.equal(error.name, 'SourceToBuildManifestError');
    assert.equal(error.code, code);
    return true;
  };
}

function attestationsFor(manifest) {
  return {
    source: manifest.source.files.map((file) => ({ path: file.path, size: file.size, sha256: file.sha256 })),
    artifacts: manifest.artifacts.map((artifact) => ({ name: artifact.name, size: artifact.size, sha256: artifact.sha256 })),
    dependencies: {
      lock: { sha256: manifest.dependencies.lock.sha256 },
      packages: manifest.dependencies.packages.map((pkg) => ({ name: pkg.name, version: pkg.version })),
    },
    schema: {
      head: manifest.schemaState.head,
      migrations: manifest.schemaState.migrations.map((migration) => ({ id: migration.id, sha256: migration.sha256 })),
    },
    flags: { ...manifest.effectiveFlags },
  };
}

/* ------------------------------------------------------------------------- */
/* Complete manifest, digest, determinism                                    */
/* ------------------------------------------------------------------------- */

test('a complete candidate assembles into a ready, deep-frozen manifest with a canonical digest', () => {
  const manifest = assemble();

  assert.equal(manifest.schema, SOURCE_TO_BUILD_MANIFEST_SCHEMA);
  assert.equal(manifest.version, SOURCE_TO_BUILD_MANIFEST_VERSION);
  assert.equal(manifest.candidate.id, 'v10-r01-candidate-a');
  assert.equal(manifest.candidate.version, '10.0.0');
  assert.equal(manifest.candidate.build, '1000');
  assert.equal(manifest.repo.commit, '1'.repeat(40));
  assert.equal(manifest.repo.tree, '2'.repeat(40));
  assert.equal(manifest.repo.branch, 'maturation/safety-foundation-2026-12-21');
  assert.equal(manifest.repo.channel, 'stable');
  assert.equal(manifest.build.builtAt, BUILT_AT);
  assert.equal(manifest.assembledAt, NOW);
  assert.equal(manifest.build.instructions.length, 3);
  assert.deepEqual(manifest.build.instructions[0], { step: 'install', command: 'npm ci' });
  assert.equal(manifest.source.fileCount, 2);
  assert.equal(manifest.source.totalBytes, 1234 + 4567);
  assert.deepEqual(manifest.effectiveFlags, { 'v10.help.center': true, 'v10.remote': false });
  assert.equal(manifest.artifacts.length, 2);
  assert.equal(manifest.signing.mode, 'developer-id');
  assert.deepEqual(manifest.releaseGate, { status: 'ready', blocks: [] });

  assert.equal(manifest.digest, digestSourceToBuildManifest(manifest));
  assert.match(manifest.digest, /^sha256:[0-9a-f]{64}$/);

  assert.equal(Object.isFrozen(manifest), true);
  assert.equal(Object.isFrozen(manifest.source.files[0]), true);
  assert.equal(Object.isFrozen(manifest.releaseGate), true);

  const report = validateSourceToBuildManifest(manifest);
  assert.equal(report.schema, SOURCE_TO_BUILD_VALIDATION_SCHEMA);
  assert.equal(report.valid, true);
  assert.equal(report.digestValid, true);
  assert.equal(report.gateStatus, 'ready');
  assert.equal(report.releaseReady, true);
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.summary, { errors: 0, pending: 0, info: 0 });
  assert.equal(report.recomputedDigest, manifest.digest);
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.findings), true);
});

test('canonical digest is deterministic: repeated assembly, reordered keys, and injected time only from the clock', () => {
  const first = assemble();
  const second = assemble();
  assert.deepEqual(first, second);
  assert.equal(first.digest, second.digest);

  const reordered = reorderKeys(baseCandidate());
  const third = assemble(reordered);
  assert.equal(third.digest, first.digest);
  assert.equal(canonicalJson(third.source.files), canonicalJson(first.source.files));

  const later = assemble(baseCandidate(), LATER);
  assert.equal(later.assembledAt, LATER);
  assert.notEqual(later.digest, first.digest);

  assert.equal(SOURCE_TO_BUILD_CHANNELS.includes('stable'), true);
  assert.equal(SOURCE_TO_BUILD_CHANNELS.includes('development'), true);
  assert.equal(SOURCE_TO_BUILD_CHANNEL_PLAN.stable.appName, 'Vanthor');
  assert.equal(SOURCE_TO_BUILD_CHANNEL_PLAN.development.appName, 'Vanthor Dev');
  assert.deepEqual(SOURCE_TO_BUILD_CHANNEL_PLAN.stable.port, 3995);
  assert.deepEqual(SOURCE_TO_BUILD_CHANNEL_PLAN.development.port, 3996);
  assert.ok(SOURCE_TO_BUILD_SIGNING_MODES.includes('ad-hoc'));
  assert.ok(SOURCE_TO_BUILD_ARTIFACT_FORMATS.includes('dmg'));
  assert.ok(SOURCE_TO_BUILD_ARTIFACT_FORMATS.includes('zip'));
  assert.ok(SOURCE_TO_BUILD_PLATFORM_SUPPORT.includes('unavailable'));
  assert.ok(SOURCE_TO_BUILD_RELEASE_GATE_STATUSES.includes('skipped'));
  assert.ok(SOURCE_TO_BUILD_MANIFEST_LIMITS.length > 0);
});

test('the injected clock is required and called exactly once per assemble through the factory', () => {
  assert.throws(() => assembleSourceToBuildManifest(baseCandidate()), isCode('source-to-build-manifest/clock-required'));
  assert.throws(
    () => assembleSourceToBuildManifest(baseCandidate(), { now: '2026-12-23' }),
    isCode('source-to-build-manifest/invalid-time'),
  );
  assert.throws(
    () => assembleSourceToBuildManifest(baseCandidate(), { now: 'not a timestamp' }),
    isCode('source-to-build-manifest/invalid-time'),
  );
  assert.throws(
    () => assembleSourceToBuildManifest(baseCandidate(), { clock: () => { throw new Error('clock broke'); } }),
    isCode('source-to-build-manifest/invalid-clock'),
  );
  assert.throws(
    () => assembleSourceToBuildManifest(baseCandidate(), { clock: () => 'yesterday' }),
    isCode('source-to-build-manifest/invalid-time'),
  );
  assert.throws(
    () => createSourceToBuildManifestAssembler({}),
    isCode('source-to-build-manifest/clock-required'),
  );

  let calls = 0;
  const factory = createSourceToBuildManifestAssembler({
    clock: () => {
      calls += 1;
      return NOW;
    },
  });
  const one = factory.assemble(baseCandidate());
  assert.equal(calls, 1);
  assert.equal(one.assembledAt, NOW);
  const two = factory.assemble(baseCandidate());
  assert.equal(calls, 2);
  assert.equal(two.digest, one.digest);
  assert.equal(factory.clockCalls(), 2);
});

test('inputs are not mutated, frozen inputs work, and every output tree is immutable', () => {
  const candidate = baseCandidate();
  const snapshot = JSON.stringify(candidate);
  const manifest = assemble(candidate);
  assert.equal(JSON.stringify(candidate), snapshot);

  const manifestSnapshot = JSON.stringify(manifest);
  const report = validateSourceToBuildManifest(manifest, { attestations: attestationsFor(manifest) });
  assert.equal(JSON.stringify(manifest), manifestSnapshot);
  assert.equal(JSON.stringify(candidate), snapshot);
  assert.equal(report.valid, true);

  const frozen = deepFreeze(clone(candidate));
  const frozenManifest = assemble(frozen);
  assert.deepEqual(frozenManifest, manifest);

  assert.throws(() => { manifest.candidate.id = 'changed'; }, TypeError);
  assert.throws(() => { manifest.source.files[0].sha256 = '0'.repeat(64); }, TypeError);
  assert.throws(() => { report.findings.push({}); }, TypeError);
});

/* ------------------------------------------------------------------------- */
/* Digest tamper and independent attestations                                */
/* ------------------------------------------------------------------------- */

test('a tampered digest is invalid and blocks the gate', () => {
  const manifest = assemble();
  const tampered = clone(manifest);
  tampered.digest = `sha256:${'0'.repeat(64)}`;

  const report = validateSourceToBuildManifest(tampered);
  assert.equal(report.digestValid, false);
  assert.equal(report.valid, false);
  assert.equal(report.gateStatus, 'blocked');
  assert.ok(codes(report).includes('manifest_digest_mismatch'));

  const malformed = clone(manifest);
  delete malformed.digest;
  const malformedReport = validateSourceToBuildManifest(malformed);
  assert.equal(malformedReport.digestValid, false);
  assert.ok(codes(malformedReport).includes('manifest_digest_missing_or_invalid'));
  assert.equal(malformedReport.valid, false);
});

test('tampering with an artifact claim after assembly fails the digest and artifact attestation', () => {
  const manifest = assemble();
  const tampered = clone(manifest);
  tampered.artifacts[0].sha256 = hex('a');
  tampered.artifacts[0].size += 1;

  const report = validateSourceToBuildManifest(tampered);
  assert.equal(report.digestValid, false);
  assert.equal(report.valid, false);
  assert.equal(report.gateStatus, 'blocked');
  assert.ok(codes(report).includes('manifest_digest_mismatch'));

  const wrongAttestation = attestationsFor(manifest);
  wrongAttestation.artifacts[0].sha256 = hex('b');
  wrongAttestation.artifacts[0].size = 1;
  const attested = validateSourceToBuildManifest(manifest, { attestations: wrongAttestation });
  assert.equal(attested.digestValid, true);
  assert.equal(attested.valid, false);
  assert.ok(codes(attested).includes('artifact_sha256_attested_mismatch'));
  assert.ok(codes(attested).includes('artifact_size_attested_mismatch'));
});

test('artifact attestations report missing, unexpected, and confirming evidence', () => {
  const manifest = assemble();
  const good = validateSourceToBuildManifest(manifest, { attestations: attestationsFor(manifest) });
  assert.equal(good.valid, true);
  assert.equal(good.gateStatus, 'ready');
  assert.equal(codes(good).includes('artifact_sha256_attested_mismatch'), false);

  const attestations = attestationsFor(manifest);
  attestations.artifacts.pop();
  attestations.artifacts.push({ name: 'extra.zip', size: 5, sha256: hex('c') });
  const report = validateSourceToBuildManifest(manifest, { attestations });
  assert.equal(report.valid, false);
  assert.equal(report.gateStatus, 'blocked');
  assert.ok(codes(report).includes('artifact_attested_missing'));
  assert.ok(codes(report).includes('artifact_attested_unexpected'));
});

test('tampering with a source hash fails the digest and a source attestation detects missing/changed files', () => {
  const manifest = assemble();
  const tampered = clone(manifest);
  tampered.source.files[0].sha256 = hex('a');
  const tamperReport = validateSourceToBuildManifest(tampered);
  assert.equal(tamperReport.digestValid, false);
  assert.equal(tamperReport.valid, false);
  assert.ok(codes(tamperReport).includes('manifest_digest_mismatch'));

  const ok = validateSourceToBuildManifest(manifest, { attestations: attestationsFor(manifest) });
  assert.equal(ok.valid, true);

  const attestations = attestationsFor(manifest);
  attestations.source[0].sha256 = hex('d');
  attestations.source[0].size += 9;
  attestations.source.splice(1, 1);
  attestations.source.push({ path: 'unexpected/new-file.js', size: 1, sha256: hex('e') });
  const report = validateSourceToBuildManifest(manifest, { attestations });
  assert.equal(report.valid, false);
  assert.equal(report.gateStatus, 'blocked');
  for (const code of ['source_sha256_attested_mismatch', 'source_size_attested_mismatch', 'source_file_attested_missing', 'source_file_attested_unexpected']) {
    assert.ok(codes(report).includes(code), code);
  }
});

test('dependency lock hash and package versions are verified against a dependency attestation', () => {
  const manifest = assemble();
  const ok = validateSourceToBuildManifest(manifest, { attestations: attestationsFor(manifest) });
  assert.equal(ok.valid, true);

  const lockMismatch = attestationsFor(manifest);
  lockMismatch.dependencies.lock.sha256 = hex('f');
  const lockReport = validateSourceToBuildManifest(manifest, { attestations: lockMismatch });
  assert.ok(codes(lockReport).includes('dependency_lock_attested_mismatch'));
  assert.equal(lockReport.valid, false);

  const packages = attestationsFor(manifest);
  packages.dependencies.packages[1].version = '9.9.9';
  packages.dependencies.packages.shift();
  packages.dependencies.packages.push({ name: 'extra-package', version: '1.0.0' });
  const packageReport = validateSourceToBuildManifest(manifest, { attestations: packages });
  for (const code of ['dependency_version_attested_mismatch', 'dependency_attested_missing', 'dependency_attested_unexpected']) {
    assert.ok(codes(packageReport).includes(code), code);
  }
  assert.equal(packageReport.valid, false);
});

test('schema head and migration hashes are verified against a schema attestation', () => {
  const manifest = assemble();
  const ok = validateSourceToBuildManifest(manifest, { attestations: attestationsFor(manifest) });
  assert.equal(ok.valid, true);

  const headMismatch = attestationsFor(manifest);
  headMismatch.schema.head = '0001_init';
  const headReport = validateSourceToBuildManifest(manifest, { attestations: headMismatch });
  assert.ok(codes(headReport).includes('schema_head_attested_mismatch'));
  assert.equal(headReport.valid, false);

  const migrations = attestationsFor(manifest);
  migrations.schema.migrations[0].sha256 = hex('1');
  migrations.schema.migrations.pop();
  migrations.schema.migrations.push({ id: '0003_extra', sha256: hex('2') });
  const migrationReport = validateSourceToBuildManifest(manifest, { attestations: migrations });
  for (const code of ['schema_migration_sha_attested_mismatch', 'schema_migration_attested_missing', 'schema_migration_attested_unexpected']) {
    assert.ok(codes(migrationReport).includes(code), code);
  }
  assert.equal(migrationReport.valid, false);
});

test('effective feature flags are verified against a flags attestation', () => {
  const manifest = assemble();
  const ok = validateSourceToBuildManifest(manifest, { attestations: attestationsFor(manifest) });
  assert.equal(ok.valid, true);

  const attestations = attestationsFor(manifest);
  attestations.flags['v10.remote'] = true;
  delete attestations.flags['v10.help.center'];
  attestations.flags['v10.extra'] = true;
  const report = validateSourceToBuildManifest(manifest, { attestations });
  for (const code of ['flag_attested_value_mismatch', 'flag_attested_missing', 'flag_attested_unexpected']) {
    assert.ok(codes(report).includes(code), code);
  }
  assert.equal(report.valid, false);
  assert.equal(report.gateStatus, 'blocked');
});

test('an optional requiredFlags policy blocks missing or disabled flags', () => {
  const manifest = assemble();
  const ok = validateSourceToBuildManifest(manifest, { requiredFlags: ['v10.help.center'] });
  assert.equal(ok.valid, true);
  assert.equal(ok.gateStatus, 'ready');

  const disabled = validateSourceToBuildManifest(manifest, { requiredFlags: ['v10.help.center', 'v10.remote'] });
  assert.equal(disabled.valid, false);
  assert.ok(codes(disabled).includes('required_flag_not_enabled'));

  const missing = validateSourceToBuildManifest(manifest, { requiredFlags: ['v10.missing.flag'] });
  assert.equal(missing.valid, false);
  assert.ok(codes(missing).includes('required_flag_missing'));
});

/* ------------------------------------------------------------------------- */
/* Missing facts and internal consistency                                    */
/* ------------------------------------------------------------------------- */

test('missing artifact claims block release readiness', () => {
  const candidate = baseCandidate();
  delete candidate.artifacts;
  const manifest = assemble(candidate);
  assert.equal(manifest.releaseGate.status, 'blocked');
  assert.ok(manifest.releaseGate.blocks.some((block) => block.code === 'artifact_missing'));

  const report = validateSourceToBuildManifest(manifest);
  assert.equal(report.valid, false);
  assert.equal(report.gateStatus, 'blocked');
  assert.ok(codes(report).includes('artifact_missing'));
  assert.ok(codes(report).includes('artifact_missing_for_platform'));
});

test('a declared supported platform without an artifact is an error', () => {
  const candidate = baseCandidate();
  candidate.artifacts = candidate.artifacts.filter((artifact) => artifact.os === 'darwin');
  const manifest = assemble(candidate);
  assert.equal(manifest.releaseGate.status, 'blocked');
  const report = validateSourceToBuildManifest(manifest);
  assert.ok(codes(report).includes('artifact_missing_for_platform'));
  assert.equal(codes(report).includes('artifact_missing'), false);
  assert.equal(report.valid, false);
});

test('missing source, dependency, schema and flag evidence block the gate', () => {
  const noSource = baseCandidate();
  delete noSource.source;
  const sourceReport = validateSourceToBuildManifest(assemble(noSource));
  assert.ok(codes(sourceReport).includes('source_manifest_missing'));
  assert.equal(sourceReport.valid, false);

  const noDependencies = baseCandidate();
  delete noDependencies.dependencies;
  const dependencyReport = validateSourceToBuildManifest(assemble(noDependencies));
  assert.ok(codes(dependencyReport).includes('dependency_packages_missing'));
  assert.ok(codes(dependencyReport).includes('dependency_lock_missing'));
  assert.equal(dependencyReport.valid, false);

  const noSchema = baseCandidate();
  delete noSchema.schemaState;
  const schemaReport = validateSourceToBuildManifest(assemble(noSchema));
  assert.ok(codes(schemaReport).includes('schema_migrations_missing'));
  assert.equal(schemaReport.valid, false);

  const noFlags = baseCandidate();
  delete noFlags.effectiveFlags;
  const flagReport = validateSourceToBuildManifest(assemble(noFlags));
  assert.ok(codes(flagReport).includes('effective_flags_missing'));
  assert.equal(flagReport.valid, false);

  const noGates = baseCandidate();
  delete noGates.releaseGates;
  const gateReport = validateSourceToBuildManifest(assemble(noGates));
  assert.ok(codes(gateReport).includes('release_gates_missing'));
  assert.equal(gateReport.valid, false);
});

test('missing identity facts and bad identity formats fail validation instead of being invented', () => {
  const candidate = baseCandidate();
  delete candidate.candidate;
  delete candidate.repo.commit;
  candidate.repo.branch = '   ';
  candidate.repo.channel = 'beta';
  const manifest = assemble(candidate);

  assert.equal(manifest.candidate.id, null);
  assert.equal(manifest.candidate.version, null);
  assert.equal(manifest.candidate.build, null);
  assert.equal(manifest.repo.commit, null);
  assert.equal(manifest.repo.branch, null);
  assert.equal(manifest.repo.channel, 'beta');

  const report = validateSourceToBuildManifest(manifest);
  for (const code of ['candidate_id_missing', 'candidate_version_missing', 'candidate_build_missing', 'repo_commit_missing', 'repo_branch_missing', 'repo_channel_invalid']) {
    assert.ok(codes(report).includes(code), code);
  }
  assert.equal(report.valid, false);
  assert.equal(report.gateStatus, 'blocked');
});

test('a forged digest still fails semantic consistency checks', () => {
  const manifest = assemble();

  const forgedSize = clone(manifest);
  forgedSize.source.files[0].size += 1;
  delete forgedSize.digest;
  forgedSize.digest = digestSourceToBuildManifest(forgedSize);
  const sizeReport = validateSourceToBuildManifest(forgedSize);
  assert.equal(sizeReport.digestValid, true);
  assert.equal(sizeReport.valid, false);
  assert.ok(codes(sizeReport).includes('source_total_bytes_mismatch'));

  const forgedHead = clone(manifest);
  forgedHead.schemaState.head = '0001_init';
  delete forgedHead.digest;
  forgedHead.digest = digestSourceToBuildManifest(forgedHead);
  const headReport = validateSourceToBuildManifest(forgedHead);
  assert.equal(headReport.digestValid, true);
  assert.ok(codes(headReport).includes('schema_head_mismatch'));

  const forgedFlags = clone(manifest);
  forgedFlags.effectiveFlags['v10.remote'] = 'not-a-boolean';
  delete forgedFlags.digest;
  forgedFlags.digest = digestSourceToBuildManifest(forgedFlags);
  const flagReport = validateSourceToBuildManifest(forgedFlags);
  assert.equal(flagReport.digestValid, true);
  assert.ok(codes(flagReport).includes('effective_flag_value_invalid'));

  const forgedArtifact = clone(manifest);
  forgedArtifact.artifacts[0].format = 'exe';
  delete forgedArtifact.digest;
  forgedArtifact.digest = digestSourceToBuildManifest(forgedArtifact);
  const artifactReport = validateSourceToBuildManifest(forgedArtifact);
  assert.equal(artifactReport.digestValid, true);
  assert.ok(codes(artifactReport).includes('artifact_format_invalid'));
});

test('a forged digest cannot hide a secret or a private path: the manifest is scanned again', () => {
  const manifest = assemble();
  const forged = clone(manifest);
  forged.candidate.id = FAKE_GITHUB_TOKEN;
  delete forged.digest;
  forged.digest = digestSourceToBuildManifest(forged);

  const report = validateSourceToBuildManifest(forged);
  assert.equal(report.digestValid, true);
  assert.equal(report.valid, false);
  assert.ok(codes(report).includes('manifest_contains_private_data'));
  assert.equal(JSON.stringify(report).includes(FAKE_GITHUB_TOKEN), false);
});

/* ------------------------------------------------------------------------- */
/* Signing, notarization, ad-hoc honesty                                     */
/* ------------------------------------------------------------------------- */

test('an ad-hoc signed build is recorded as ad-hoc and stays pending, never signed or verified', () => {
  const candidate = baseCandidate();
  candidate.signing = { mode: 'ad-hoc', developerId: false, notarized: false, verified: false };
  const manifest = assemble(candidate);
  assert.equal(manifest.signing.mode, 'ad-hoc');
  assert.equal(manifest.signing.developerId, false);
  assert.equal(manifest.signing.notarized, false);
  assert.equal(manifest.signing.verified, false);
  assert.equal(manifest.releaseGate.status, 'pending');

  const report = validateSourceToBuildManifest(manifest);
  assert.equal(report.valid, true);
  assert.equal(report.gateStatus, 'pending');
  assert.equal(report.releaseReady, false);
  assert.ok(codes(report).includes('signing_not_release_qualified'));
});

test('an ad-hoc or unsigned build cannot claim Developer ID, notarization or verification', () => {
  const adHoc = baseCandidate();
  adHoc.signing = { mode: 'ad-hoc', developerId: false, notarized: false, verified: true };
  const adHocReport = validateSourceToBuildManifest(assemble(adHoc));
  assert.equal(adHocReport.valid, false);
  assert.equal(adHocReport.gateStatus, 'blocked');
  assert.ok(codes(adHocReport).includes('signing_overclaim'));

  const unsigned = baseCandidate();
  unsigned.signing = { mode: 'unsigned', developerId: false, notarized: true, verified: false };
  const unsignedReport = validateSourceToBuildManifest(assemble(unsigned));
  assert.equal(unsignedReport.valid, false);
  assert.ok(codes(unsignedReport).includes('signing_overclaim'));

  const stringForm = baseCandidate();
  stringForm.signing = 'ad-hoc';
  const stringManifest = assemble(stringForm);
  assert.equal(stringManifest.signing.mode, 'ad-hoc');
  assert.equal(stringManifest.signing.verified, null);
  assert.equal(validateSourceToBuildManifest(stringManifest).releaseReady, false);
});

test('a Developer ID claim needs developerId, notarized and verified attestations; missing ones stay pending', () => {
  const noDeveloperId = baseCandidate();
  noDeveloperId.signing = { mode: 'developer-id', developerId: false, notarized: true, verified: true };
  const developerReport = validateSourceToBuildManifest(assemble(noDeveloperId));
  assert.equal(developerReport.valid, false);
  assert.ok(codes(developerReport).includes('signing_developer_id_missing'));

  const notNotarized = baseCandidate();
  notNotarized.signing = { mode: 'developer-id', developerId: true, notarized: false, verified: true };
  const notarizedReport = validateSourceToBuildManifest(assemble(notNotarized));
  assert.equal(notarizedReport.valid, true);
  assert.equal(notarizedReport.gateStatus, 'pending');
  assert.ok(codes(notarizedReport).includes('signing_notarized_missing'));

  const notVerified = baseCandidate();
  notVerified.signing = { mode: 'developer-id', developerId: true, notarized: true, verified: null };
  const verifiedReport = validateSourceToBuildManifest(assemble(notVerified));
  assert.equal(verifiedReport.valid, true);
  assert.equal(verifiedReport.gateStatus, 'pending');
  assert.ok(codes(verifiedReport).includes('signing_verification_missing'));

  const unknown = baseCandidate();
  unknown.signing = { mode: 'unknown' };
  const unknownReport = validateSourceToBuildManifest(assemble(unknown));
  assert.equal(unknownReport.valid, true);
  assert.equal(unknownReport.gateStatus, 'pending');
  assert.ok(codes(unknownReport).includes('signing_state_unknown'));

  const missing = baseCandidate();
  delete missing.signing;
  const missingReport = validateSourceToBuildManifest(assemble(missing));
  assert.equal(missingReport.valid, false);
  assert.ok(codes(missingReport).includes('signing_missing'));
});

/* ------------------------------------------------------------------------- */
/* Platform availability and channel isolation                               */
/* ------------------------------------------------------------------------- */

test('an unavailable platform stays pending and is never inferred tested', () => {
  const candidate = baseCandidate();
  candidate.platforms = [
    { os: 'darwin', arch: 'arm64', support: 'supported' },
    { os: 'win32', arch: 'x64', support: 'unavailable' },
  ];
  candidate.artifacts = candidate.artifacts.filter((artifact) => artifact.os === 'darwin');
  const manifest = assemble(candidate);

  assert.equal(manifest.releaseGate.status, 'pending');
  assert.ok(manifest.releaseGate.blocks.some((block) => block.code === 'platform_unavailable_pending'));
  assert.equal(manifest.platforms.find((platform) => platform.os === 'win32').support, 'unavailable');

  const report = validateSourceToBuildManifest(manifest);
  assert.equal(report.valid, true);
  assert.equal(report.gateStatus, 'pending');
  assert.equal(report.releaseReady, false);
  assert.ok(codes(report).includes('platform_unavailable_pending'));
  const pending = report.findings.find((finding) => finding.code === 'platform_unavailable_pending');
  assert.equal(pending.severity, 'pending');
});

test('an artifact cannot claim an unavailable or undeclared platform', () => {
  const candidate = baseCandidate();
  candidate.platforms = [
    { os: 'darwin', arch: 'arm64', support: 'supported' },
    { os: 'win32', arch: 'x64', support: 'unavailable' },
  ];
  const manifest = assemble(candidate);
  const report = validateSourceToBuildManifest(manifest);
  assert.equal(report.valid, false);
  assert.equal(report.gateStatus, 'blocked');
  assert.ok(codes(report).includes('artifact_platform_unsupported'));

  const undeclared = baseCandidate();
  undeclared.platforms = [{ os: 'darwin', arch: 'arm64', support: 'supported' }];
  const undeclaredReport = validateSourceToBuildManifest(assemble(undeclared));
  assert.equal(undeclaredReport.valid, false);
  assert.ok(codes(undeclaredReport).includes('artifact_platform_unsupported'));
});

test('stable and development channel placement, artifacts and channel values stay isolated', () => {
  const good = validateSourceToBuildManifest(assemble());
  assert.equal(good.valid, true);

  const wrongBundle = baseCandidate();
  wrongBundle.channelPlacement.bundleId = 'com.shall.controlcenter.dev';
  assert.ok(codes(validateSourceToBuildManifest(assemble(wrongBundle))).includes('channel_placement_mismatch'));

  const wrongPort = baseCandidate();
  wrongPort.channelPlacement.port = 3996;
  assert.ok(codes(validateSourceToBuildManifest(assemble(wrongPort))).includes('channel_placement_mismatch'));

  const wrongPlacementChannel = baseCandidate();
  wrongPlacementChannel.channelPlacement.channel = 'development';
  assert.ok(codes(validateSourceToBuildManifest(assemble(wrongPlacementChannel))).includes('channel_placement_mismatch'));

  const wrongArtifactChannel = baseCandidate();
  wrongArtifactChannel.artifacts[0].channel = 'development';
  const artifactReport = validateSourceToBuildManifest(assemble(wrongArtifactChannel));
  assert.equal(artifactReport.valid, false);
  assert.ok(codes(artifactReport).includes('artifact_channel_mismatch'));

  const badChannel = baseCandidate();
  badChannel.repo.channel = 'beta';
  const badReport = validateSourceToBuildManifest(assemble(badChannel));
  assert.equal(badReport.valid, false);
  assert.ok(codes(badReport).includes('repo_channel_invalid'));

  const development = baseCandidate();
  development.repo.channel = 'development';
  development.channelPlacement = {
    channel: 'development',
    bundleId: 'com.shall.controlcenter.dev',
    profileName: 'shall-control-center-dev',
    port: 3996,
  };
  development.artifacts = development.artifacts.map((artifact) => ({ ...artifact, channel: 'development' }));
  const developmentReport = validateSourceToBuildManifest(assemble(development));
  assert.equal(developmentReport.valid, true);
  assert.equal(developmentReport.gateStatus, 'ready');
  assert.equal(assemble(development).repo.channel, 'development');
});

/* ------------------------------------------------------------------------- */
/* Build-environment redaction                                                */
/* ------------------------------------------------------------------------- */

test('build-environment secrets and private paths are redacted before hashing and validation', () => {
  const candidate = baseCandidate();
  const password = 'hunter2pass';
  candidate.buildEnvironment = {
    os: 'darwin',
    cwd: '/Users/alice/projects/shall',
    env: {
      HOME: '/Users/alice',
      PATH: '/opt/node/bin:/Users/alice/.nvm/versions/node/v24.15.0/bin',
      GITHUB_TOKEN: FAKE_GITHUB_TOKEN,
      API_KEY: 'short-value',
      DB_URL: `postgres://dbuser:${password}@db.example.com/app`,
      AUTH_HEADER: `Authorization: ${FAKE_BEARER}`,
      TMPDIR: '/private/var/folders/ab/cd/T/tmp-12345',
      CI: '1',
    },
  };

  const manifest = assemble(candidate);
  const text = JSON.stringify(manifest);
  for (const secret of ['alice', FAKE_GITHUB_TOKEN, password, FAKE_BEARER, 'short-value', '/private/var/folders']) {
    assert.equal(text.includes(secret), false, `manifest must not contain ${secret}`);
  }
  assert.equal(manifest.buildEnvironment.env.HOME, '<HOME>');
  assert.equal(manifest.buildEnvironment.env.GITHUB_TOKEN, '[REDACTED]');
  assert.equal(manifest.buildEnvironment.env.API_KEY, '[REDACTED]');
  assert.ok(manifest.buildEnvironment.env.PATH.includes('<HOME>/.nvm'));
  assert.ok(manifest.buildEnvironment.env.DB_URL.includes('[REDACTED]@'));
  assert.ok(manifest.buildEnvironment.env.AUTH_HEADER.includes('[REDACTED]'));
  assert.equal(manifest.buildEnvironment.env.TMPDIR, '<TMP>');
  assert.equal(manifest.buildEnvironment.env.CI, '1');
  assert.equal(manifest.buildEnvironment.cwd, '<HOME>/projects/shall');

  const kinds = manifest.redactions.flatMap((redaction) => redaction.kinds);
  for (const kind of ['secret_key', 'home_path', 'temp_path', 'credential_url', 'bearer_token']) {
    assert.ok(kinds.includes(kind), kind);
  }
  assert.ok(manifest.redactions.some((redaction) => redaction.path === 'buildEnvironment.env.GITHUB_TOKEN'));

  const report = validateSourceToBuildManifest(manifest, { attestations: attestationsFor(manifest) });
  assert.equal(report.valid, true);
  assert.equal(JSON.stringify(report).includes(FAKE_GITHUB_TOKEN), false);

  // The original candidate stays untouched; the standalone helper agrees.
  assert.equal(candidate.buildEnvironment.env.HOME, '/Users/alice');
  const direct = redactBuildEnvironment(candidate.buildEnvironment);
  assert.deepEqual(direct, manifest.buildEnvironment);
  assert.equal(Object.isFrozen(direct), true);
  const withReport = redactBuildEnvironmentWithReport(candidate.buildEnvironment);
  assert.deepEqual(withReport.environment, direct);
  assert.deepEqual(withReport.redactions, manifest.redactions.filter((redaction) => redaction.path.startsWith('buildEnvironment.')));
});

test('private paths in build instructions are redacted and unsafe source/artifact paths throw', () => {
  const candidate = baseCandidate();
  candidate.buildInstructions = ['cd /Users/alice/work && npm ci', { step: 'test', command: 'node --test' }];
  const manifest = assemble(candidate);
  assert.equal(JSON.stringify(manifest).includes('/Users/alice'), false);
  assert.ok(manifest.redactions.some((redaction) => redaction.path === 'build.instructions[0].command' && redaction.kinds.includes('home_path')));
  assert.equal(manifest.build.instructions[1].command, 'node --test');

  const absoluteSource = baseCandidate();
  absoluteSource.source.files[0].path = '/Users/alice/secret.js';
  assert.throws(() => assemble(absoluteSource), isCode('source-to-build-manifest/unsafe-source-path'));

  const parentSource = baseCandidate();
  parentSource.source.files[0].path = '../escape.js';
  assert.throws(() => assemble(parentSource), isCode('source-to-build-manifest/unsafe-source-path'));

  const unsafeArtifact = baseCandidate();
  unsafeArtifact.artifacts[0].name = '../evil.dmg';
  assert.throws(() => assemble(unsafeArtifact), isCode('source-to-build-manifest/unsafe-artifact-name'));
});

/* ------------------------------------------------------------------------- */
/* Release gates and blockers                                                 */
/* ------------------------------------------------------------------------- */

test('release gate statuses stay distinct and a mandatory skip is not a pass', () => {
  for (const status of ['failed', 'blocked']) {
    const candidate = baseCandidate();
    candidate.releaseGates[0].status = status;
    const report = validateSourceToBuildManifest(assemble(candidate));
    assert.equal(report.valid, false, status);
    assert.equal(report.gateStatus, 'blocked', status);
    assert.ok(codes(report).includes(`release_gate_${status}`), status);
  }

  for (const status of ['skipped', 'pending', 'simulated', 'unverified']) {
    const candidate = baseCandidate();
    candidate.releaseGates[0].status = status;
    const manifest = assemble(candidate);
    const report = validateSourceToBuildManifest(manifest);
    assert.equal(report.valid, true, status);
    assert.equal(report.gateStatus, 'pending', status);
    assert.equal(report.releaseReady, false, status);
    assert.equal(manifest.releaseGate.status, 'pending', status);
    assert.ok(codes(report).includes(`release_gate_${status}`), status);
  }

  const optional = baseCandidate();
  optional.releaseGates[0].required = false;
  optional.releaseGates[0].status = 'failed';
  const optionalReport = validateSourceToBuildManifest(assemble(optional));
  assert.equal(optionalReport.valid, true);
  assert.equal(optionalReport.gateStatus, 'ready');
  assert.ok(codes(optionalReport).includes('release_gate_optional_not_passed'));

  const noEvidence = baseCandidate();
  delete noEvidence.releaseGates[0].evidence;
  const evidenceReport = validateSourceToBuildManifest(assemble(noEvidence));
  assert.equal(evidenceReport.valid, false);
  assert.ok(codes(evidenceReport).includes('release_gate_evidence_missing'));

  const duplicate = baseCandidate();
  duplicate.releaseGates.push({ ...duplicate.releaseGates[0] });
  const duplicateReport = validateSourceToBuildManifest(assemble(duplicate));
  assert.equal(duplicateReport.valid, false);
  assert.ok(codes(duplicateReport).includes('release_gate_duplicate_id'));

  const invalid = baseCandidate();
  invalid.releaseGates[0].status = 'maybe';
  const invalidReport = validateSourceToBuildManifest(assemble(invalid));
  assert.equal(invalidReport.valid, false);
  assert.ok(codes(invalidReport).includes('release_gate_status_invalid'));
});

test('the declared release-gate summary is part of the digest and must match recomputation', () => {
  const manifest = assemble();
  const tampered = clone(manifest);
  tampered.releaseGate.status = 'ready';
  tampered.releaseGate.blocks = [];
  tampered.releaseGate.status = 'blocked';
  tampered.releaseGate.blocks = [{ code: 'fake', severity: 'error', section: 'manifest', ref: null, message: 'forged' }];
  const report = validateSourceToBuildManifest(tampered);
  assert.equal(report.valid, false);
  assert.ok(codes(report).includes('manifest_digest_mismatch'));

  const forged = clone(manifest);
  forged.effectiveFlags['v10.remote'] = 'not-a-boolean';
  delete forged.digest;
  forged.digest = digestSourceToBuildManifest(forged);
  const forgedReport = validateSourceToBuildManifest(forged);
  assert.equal(forgedReport.digestValid, true);
  assert.ok(codes(forgedReport).includes('effective_flag_value_invalid'));
  assert.ok(codes(forgedReport).includes('release_gate_summary_mismatch'));
  assert.equal(forgedReport.valid, false);
});

/* ------------------------------------------------------------------------- */
/* Diff between candidate builds                                              */
/* ------------------------------------------------------------------------- */

test('diff reports changed source, artifact and version with before/after values', () => {
  const before = assemble();

  const sourceChanged = baseCandidate();
  sourceChanged.source.files[0].sha256 = 'a'.repeat(64);
  const afterSource = assemble(sourceChanged);
  const sourceDiff = diffSourceToBuildManifests(before, afterSource);
  assert.equal(sourceDiff.schema, SOURCE_TO_BUILD_DIFF_SCHEMA);
  assert.equal(sourceDiff.identical, false);
  assert.equal(sourceDiff.summary.sourceChanged, true);
  assert.equal(sourceDiff.summary.artifactsChanged, false);
  assert.ok(sourceDiff.changedSections.includes('source'));
  const sourceChange = sourceDiff.changes.find((change) => change.path === 'source/files/0/sha256');
  assert.equal(sourceChange.kind, 'changed');
  assert.equal(sourceChange.before, '6'.repeat(64));
  assert.equal(sourceChange.after, 'a'.repeat(64));
  assert.equal(sourceDiff.leftDigest, before.digest);
  assert.equal(sourceDiff.rightDigest, afterSource.digest);
  assert.equal(Object.isFrozen(sourceDiff), true);
  assert.equal(Object.isFrozen(sourceDiff.changes[0]), true);

  const artifactChanged = baseCandidate();
  artifactChanged.artifacts[0].size += 1;
  const afterArtifact = assemble(artifactChanged);
  const artifactDiff = diffSourceToBuildManifests(before, afterArtifact);
  assert.equal(artifactDiff.summary.artifactsChanged, true);
  assert.equal(artifactDiff.summary.sourceChanged, false);
  assert.ok(artifactDiff.changes.some((change) => change.path === 'artifacts/0/size'));

  const versionChanged = baseCandidate();
  versionChanged.candidate.version = '10.0.1';
  versionChanged.candidate.build = '1001';
  const afterVersion = assemble(versionChanged);
  const versionDiff = diffSourceToBuildManifests(before, afterVersion);
  assert.equal(versionDiff.summary.versionChanged, true);
  assert.ok(versionDiff.changes.some((change) => change.path === 'candidate/version' && change.kind === 'changed'));
  assert.ok(versionDiff.changes.some((change) => change.path === 'candidate/build' && change.kind === 'changed'));

  const channelChanged = baseCandidate();
  channelChanged.repo.channel = 'development';
  channelChanged.channelPlacement = {
    channel: 'development',
    bundleId: 'com.shall.controlcenter.dev',
    profileName: 'shall-control-center-dev',
    port: 3996,
  };
  const channelDiff = diffSourceToBuildManifests(before, assemble(channelChanged));
  assert.equal(channelDiff.summary.channelChanged, true);
  assert.ok(channelDiff.changes.some((change) => change.path === 'repo/channel'));
});

test('diff identifies identical manifests, supports ignore, and refuses tampered inputs', () => {
  const before = assemble();
  const same = assemble();
  const identical = diffSourceToBuildManifests(before, same);
  assert.equal(identical.identical, true);
  assert.equal(identical.changes.length, 0);
  assert.deepEqual(identical.changedSections, []);
  assert.equal(identical.summary.changeCount, 0);

  const later = assemble(baseCandidate(), LATER);
  const timeOnly = diffSourceToBuildManifests(before, later);
  assert.equal(timeOnly.identical, false);
  assert.equal(timeOnly.summary.assembledAtChanged, true);
  assert.ok(timeOnly.changes.some((change) => change.path === 'assembledAt'));
  const ignored = diffSourceToBuildManifests(before, later, { ignore: ['assembledAt'] });
  assert.equal(ignored.identical, true);
  assert.equal(ignored.changes.length, 0);

  const tampered = clone(before);
  tampered.repo.branch = 'another-branch';
  assert.throws(() => diffSourceToBuildManifests(tampered, same), isCode('source-to-build-manifest/invalid-diff-input'));
  assert.throws(() => diffSourceToBuildManifests(before, null), isCode('source-to-build-manifest/invalid-diff-input'));

  const beforeSnapshot = JSON.stringify(before);
  diffSourceToBuildManifests(before, later);
  assert.equal(JSON.stringify(before), beforeSnapshot);
});

/* ------------------------------------------------------------------------- */
/* Evidence shape normalization + malformed input handling                   */
/* ------------------------------------------------------------------------- */

test('candidate evidence is normalized deterministically: sorted manifests, derived counts and preserved instruction order', () => {
  const candidate = baseCandidate();
  candidate.source.files.reverse();
  candidate.dependencies.packages.reverse();
  candidate.schemaState.migrations.reverse();
  candidate.artifacts.reverse();
  candidate.releaseGates.reverse();
  candidate.platforms.reverse();

  const manifest = assemble(candidate);
  assert.deepEqual(manifest.source.files.map((file) => file.path), [
    'apps/local-runtime/src/server.js',
    'packages/shall-product/src/sourceToBuildManifest.js',
  ]);
  assert.deepEqual(manifest.dependencies.packages.map((pkg) => pkg.name), ['@shall/shall-product', 'hono']);
  assert.deepEqual(manifest.schemaState.migrations.map((migration) => migration.id), ['0001_init', '0002_two']);
  assert.deepEqual(manifest.artifacts.map((artifact) => artifact.name), [
    'Shall-Control-Center-10.0.0-arm64.dmg',
    'Shall-Control-Center-10.0.0-win-x64.zip',
  ]);
  assert.equal(manifest.source.fileCount, 2);
  assert.equal(manifest.source.totalBytes, 1234 + 4567);
  assert.deepEqual(manifest.hardware, candidate.hardware);
  assert.deepEqual(manifest.testProfile, candidate.testProfile);
  assert.equal(validateSourceToBuildManifest(manifest).valid, true);
  assert.equal(validateSourceToBuildManifest(manifest).gateStatus, 'ready');
});

test('top-level candidate aliases are accepted and the validator never throws on malformed data', () => {
  const candidate = baseCandidate();
  delete candidate.candidate;
  candidate.candidateId = 'alias-candidate';
  candidate.version = '10.0.0';
  candidate.build = '1000';
  candidate.environment = candidate.buildEnvironment;
  delete candidate.buildEnvironment;
  const manifest = assemble(candidate);
  assert.equal(manifest.candidate.id, 'alias-candidate');
  assert.equal(manifest.buildEnvironment.env.HOME, '<HOME>');
  assert.equal(validateSourceToBuildManifest(manifest).valid, true);

  const notObject = validateSourceToBuildManifest(null);
  assert.equal(notObject.valid, false);
  assert.equal(notObject.gateStatus, 'blocked');
  assert.ok(codes(notObject).includes('manifest_not_object'));
  assert.equal(Object.isFrozen(notObject), true);

  const empty = validateSourceToBuildManifest({});
  assert.equal(empty.valid, false);
  assert.equal(empty.gateStatus, 'blocked');
  assert.ok(codes(empty).includes('manifest_schema_unsupported'));
  assert.ok(codes(empty).includes('manifest_digest_missing_or_invalid'));

  const unknownField = clone(assemble());
  unknownField.extra = 'nope';
  const unknownReport = validateSourceToBuildManifest(unknownField);
  assert.equal(unknownReport.valid, false);
  assert.ok(codes(unknownReport).includes('manifest_unknown_field'));
});

/* ------------------------------------------------------------------------- */
/* Purity                                                                    */
/* ------------------------------------------------------------------------- */

test('the module is pure: only node:crypto is imported and no fs, network, process, randomness or clock API is used', () => {
  const source = readFileSync(fileURLToPath(new URL('../src/sourceToBuildManifest.js', import.meta.url)), 'utf8');
  const specifiers = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(specifiers)], ['node:crypto']);
  assert.equal(/import\s*\(/.test(source), false);
  for (const forbidden of [
    'node:fs',
    'node:net',
    'node:http',
    'node:https',
    'node:child_process',
    'child_process',
    'Date.now',
    'Math.random',
    'process.env',
    'process.exit',
    'setTimeout',
    'setInterval',
    'fetch(',
    'execSync',
    'spawn(',
  ]) {
    assert.equal(source.includes(forbidden), false, `sourceToBuildManifest.js must not reference ${forbidden}`);
  }
  assert.equal(source.includes('require('), false);

  assert.equal(SOURCE_TO_BUILD_CAPABILITIES.readsFilesystem, false);
  assert.equal(SOURCE_TO_BUILD_CAPABILITIES.hashesFilesAtRuntime, false);
  assert.equal(SOURCE_TO_BUILD_CAPABILITIES.network, false);
  assert.equal(SOURCE_TO_BUILD_CAPABILITIES.invokesCodesign, false);
  assert.equal(SOURCE_TO_BUILD_CAPABILITIES.invokesNotarytool, false);
  assert.equal(SOURCE_TO_BUILD_CAPABILITIES.readsWallClock, false);
  assert.equal(SOURCE_TO_BUILD_CAPABILITIES.usesRandomness, false);
  assert.equal(SOURCE_TO_BUILD_CAPABILITIES.packagesBuilds, false);
  assert.equal(SOURCE_TO_BUILD_CAPABILITIES.runtimeWired, false);
  assert.equal(SOURCE_TO_BUILD_CAPABILITIES.callerSuppliedFactsOnly, true);
});

test('canonicalJson is order-insensitive for objects and stable for equal values', () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }] }), canonicalJson({ a: [2, { c: 3, d: 4 }], b: 1 }));
  assert.throws(() => canonicalJson({ bad: Number.NaN }), SourceToBuildManifestError);
  const cycle = {};
  cycle.self = cycle;
  assert.throws(() => canonicalJson(cycle), SourceToBuildManifestError);
});
