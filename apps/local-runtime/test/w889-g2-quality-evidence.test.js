// W889 G2 — persisted trusted local-AI qualification evidence + observation
// pipeline behind the W876 G1 gate. Deterministic, offline, inference-free.
//
// Synthetic temp data dirs/files only; no real model calls, network, Kiorly,
// credentials or spend. The committed w870 r249 raw run JSON is read only in
// the "never auto-qualifies from a single sample" test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import {
  LOCAL_AI_QUALITY_EVIDENCE_MAX_BYTES,
  LOCAL_AI_QUALITY_EVIDENCE_SCHEMA,
  createLocalAIRuntimeInjection,
} from '../src/localAIAppInjection.js';
import {
  LOCAL_AI_QUALIFICATION_ENV_VAR,
  LOCAL_AI_QUALIFICATION_INPUT_SCHEMA,
  LOCAL_AI_QUALIFICATION_LEDGER_FILENAME,
  LOCAL_AI_QUALIFICATION_STATUS_PATH,
  appendLocalAIQualificationObservations,
  buildLocalAIQualificationStatus,
  buildLocalAIQualityEvidenceFromEvaluation,
  convertR249RunToObservations,
  createLocalAIQualificationStatusHandler,
  evaluateLocalAIQualification,
  ingestLocalAIQualificationObservations,
  loadCanonicalLocalAIQualityEvidence,
  mergeLocalAIQualificationData,
  parseLocalAIQualificationInput,
  readLocalAIQualificationLedger,
  validateCanonicalLocalAIQualityEvidence,
} from '../src/localAIQualificationStore.js';

const GIB = 1024 ** 3;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MODEL = 'gpt-oss:20b';
const DIGEST = 'a'.repeat(64);
const OTHER_DIGEST = 'b'.repeat(64);
const T0 = Date.UTC(2026, 11, 26, 15, 0, 0);
const MODEL_META = Object.freeze({
  id: MODEL, digest: DIGEST, weightsBytes: 13793441566, contextTokensPerSlot: 4096,
});
const CADDY = join('local-ai', 'quality-evidence.v1.json');
const LEDGER = join('local-ai', LOCAL_AI_QUALIFICATION_LEDGER_FILENAME);
const CLI = fileURLToPath(new URL('../../../scripts/local/build-local-ai-quality-evidence.mjs', import.meta.url));
const R249_RUN = fileURLToPath(new URL('../../../reports/evidence/local-model-qualification-r249/runs/gpt-oss-20b.json', import.meta.url));

function tempDir(t, prefix = 'w889-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
  return dir;
}

function makeObservations({
  count = 16, passCount = count, taskClass = 'repo_summary', modelId = MODEL, digest = DIGEST,
  recordedAtMs = T0 - 60_000, tier = undefined, harnessVersion = 'w890-strict-oracle-v1', baseline = 'w890-gpt-oss-20b',
  source = 'synthetic:w889-unit-fixture', start = 0, idPrefix = 'w890-sample',
} = {}) {
  return Array.from({ length: count }, (_, index) => ({
    id: `${idPrefix}-${start + index}`,
    modelId,
    modelDigest: digest,
    taskClass,
    ...(tier !== undefined ? { tier } : {}),
    passed: index < passCount ? 1 : 0,
    total: 1,
    strict: true,
    harnessVersion,
    baseline,
    recordedAt: new Date(recordedAtMs - (start + index) * 1000).toISOString(),
    source,
    notes: 'synthetic unit fixture; never product evidence',
  }));
}

function makeBundle(observations, models = [MODEL_META]) {
  return { schema: LOCAL_AI_QUALIFICATION_INPUT_SCHEMA, models, observations };
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

function modeOf(path) {
  return statSync(path).mode & 0o777;
}

function readCli(args, { env = {} } = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, [LOCAL_AI_QUALIFICATION_ENV_VAR]: '', ...env },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

// ---------------------------------------------------------------------------
// Pure observation/evidence pipeline
// ---------------------------------------------------------------------------

test('W889-G2 thresholds: 15 samples insufficient; 16 at >=90% qualifies only the exact class and tier; 14/16 unqualified', (t) => {
  const dir15 = tempDir(t);
  const r15 = ingestLocalAIQualificationObservations({
    dataDir: dir15, models: [MODEL_META], observations: makeObservations({ count: 15 }), now: T0,
  });
  assert.equal(r15.qualifies, false);
  assert.equal(r15.envelope, null);
  assert.equal(r15.evidence.written, false);
  assert.equal(existsSync(join(dir15, CADDY)), false, '15 samples must not write evidence');
  assert.equal(existsSync(join(dir15, LEDGER)), true, 'observations are stored honestly');
  assert.equal(modeOf(join(dir15, LEDGER)), 0o600);
  const repo15 = r15.evaluation.models[0].classes.find((bucket) => bucket.taskClass === 'repo_summary');
  assert.equal(repo15.status, 'insufficient_data');
  assert.equal(repo15.total, 15);
  assert.ok(repo15.reasonCodes.includes('insufficient_samples'));

  const dir16 = tempDir(t);
  const r16 = ingestLocalAIQualificationObservations({
    dataDir: dir16, models: [MODEL_META], observations: makeObservations({ count: 16, passCount: 15 }), now: T0,
  });
  assert.equal(r16.qualifies, true);
  assert.equal(r16.evidence.written, true);
  const evidencePath = join(dir16, CADDY);
  assert.equal(modeOf(evidencePath), 0o600);
  const envelope = JSON.parse(readFileSync(evidencePath, 'utf8'));
  assert.equal(envelope.schema, LOCAL_AI_QUALITY_EVIDENCE_SCHEMA);
  assert.equal(envelope.trusted, true);
  assert.equal(envelope.issuer, 'owner-local-qualification');
  assert.equal(envelope.models.length, 1);
  assert.equal(envelope.models[0].id, MODEL);
  assert.equal(envelope.models[0].digest, DIGEST);
  assert.equal(envelope.models[0].weightsBytes, MODEL_META.weightsBytes);
  assert.equal(envelope.models[0].contextTokensPerSlot, 4096);
  assert.deepEqual(envelope.models[0].qualifiedTaskClasses, ['repo_summary'], 'only the sampled class qualifies');
  assert.deepEqual(envelope.models[0].qualifiedQualityTiers, ['low']);
  const result = r16.evaluation.models[0];
  assert.equal(result.qualifiedTaskClasses.includes('codegen'), false);
  assert.equal(result.classes.find((bucket) => bucket.taskClass === 'codegen').status, 'insufficient_data');
  assert.equal(result.classes.find((bucket) => bucket.taskClass === 'repo_summary').passRate, 0.9375);

  const loaded = loadCanonicalLocalAIQualityEvidence({ dataDir: dir16, env: {}, now: T0 });
  assert.equal(loaded.configured, true);
  assert.equal(loaded.trusted, true);
  assert.equal(loaded.source, 'canonical');
  assert.equal(loaded.path, 'local-ai/quality-evidence.v1.json');
  assert.equal(loaded.ledgerUsed, true);
  assert.deepEqual([...loaded.modelIds], [MODEL]);
  assert.equal(loaded.models.get(MODEL).expiresAt, T0 - 60_000 + DAY);

  const dirLow = tempDir(t);
  const rLow = ingestLocalAIQualificationObservations({
    dataDir: dirLow, models: [MODEL_META], observations: makeObservations({ count: 16, passCount: 14 }), now: T0,
  });
  assert.equal(rLow.qualifies, false);
  assert.equal(existsSync(join(dirLow, CADDY)), false);
  const repoLow = rLow.evaluation.models[0].classes.find((bucket) => bucket.taskClass === 'repo_summary');
  assert.equal(repoLow.status, 'unqualified');
  assert.ok(repoLow.reasonCodes.includes('pass_rate_below_threshold'));
});

test('W889-G2 cumulative ledger: append is idempotent, conflicting ids/metadata fail closed, later failing samples invalidate stale evidence', (t) => {
  const dir = tempDir(t);
  const first = appendLocalAIQualificationObservations({
    dataDir: dir, models: [MODEL_META], observations: makeObservations({ count: 15 }), now: T0,
  });
  assert.equal(first.addedObservations, 15);
  assert.equal(first.observationCount, 15);
  assert.equal(existsSync(join(dir, CADDY)), false);

  const r16 = ingestLocalAIQualificationObservations({
    dataDir: dir, models: [MODEL_META], observations: makeObservations({ count: 1, start: 15 }), now: T0,
  });
  assert.equal(r16.qualifies, true);
  assert.equal(r16.evidence.written, true);
  assert.equal(r16.ledger.storedObservationCount, 16);
  assert.equal(modeOf(join(dir, CADDY)), 0o600);
  assert.equal(readdirSync(join(dir, 'local-ai')).some((name) => name.endsWith('.tmp')), false, 'no temp files remain');

  const repeat = ingestLocalAIQualificationObservations({
    dataDir: dir, models: [MODEL_META], observations: makeObservations({ count: 16 }), now: T0,
  });
  assert.equal(repeat.ledger.storedObservationCount, 16, 'identical repeats are idempotent');
  assert.equal(repeat.ledger.addedObservations, 0);
  assert.equal(repeat.qualifies, true);

  const conflictObs = makeObservations({ count: 1, start: 0 });
  conflictObs[0].passed = 0;
  assert.throws(() => appendLocalAIQualificationObservations({
    dataDir: dir, models: [MODEL_META], observations: conflictObs, now: T0,
  }), { code: 'local_ai_quality/conflict' });
  assert.throws(() => ingestLocalAIQualificationObservations({
    dataDir: dir, models: [{ ...MODEL_META, weightsBytes: 123 }], observations: [], now: T0,
  }), { code: 'local_ai_quality/conflict' });
  assert.equal(readLocalAIQualificationLedger({ dataDir: dir }).observations.length, 16);

  // Two later failing samples: 16/18 = 88.9% < 90% => repo_summary becomes
  // unqualified. Ingest does not write evidence; the OLD evidence file remains
  // on disk but the canonical loader re-evaluates the ledger and rejects it.
  const failing = makeObservations({ count: 2, passCount: 0, start: 16, idPrefix: 'w890-fail' });
  const drop = ingestLocalAIQualificationObservations({ dataDir: dir, models: [MODEL_META], observations: failing, now: T0 });
  assert.equal(drop.qualifies, false);
  assert.equal(drop.evidence.written, false);
  const repoDrop = drop.evaluation.models[0].classes.find((bucket) => bucket.taskClass === 'repo_summary');
  assert.equal(repoDrop.status, 'unqualified');
  assert.equal(repoDrop.passed, 16);
  assert.equal(repoDrop.total, 18);
  const stale = loadCanonicalLocalAIQualityEvidence({ dataDir: dir, env: {}, now: T0 });
  assert.equal(stale.configured, true);
  assert.equal(stale.trusted, false);
  assert.equal(stale.error.code, 'local_ai_quality/ledger_mismatch');
  assert.equal(stale.models.size, 0, 'old evidence falls closed when the ledger no longer supports it');
  const status = buildLocalAIQualificationStatus({ dataDir: dir, env: {}, now: T0 });
  assert.equal(status.trusted, false);
  assert.equal(status.observed.total, 18);
  assert.equal(status.observed.passed, 16);
  assert.ok(status.observed.passRate < 0.9);
});

test('W889-G2 freshness: >7d observations stale; >24h qualification TTL stale; canonical expiry is enforced on reload and on runtime ticks', async (t) => {
  const dirOld = tempDir(t);
  const rOld = ingestLocalAIQualificationObservations({
    dataDir: dirOld, models: [MODEL_META], observations: makeObservations({ count: 16, recordedAtMs: T0 - 8 * DAY }), now: T0,
  });
  assert.equal(rOld.qualifies, false);
  assert.equal(rOld.evidence.written, false);
  const oldRepo = rOld.evaluation.models[0].classes.find((bucket) => bucket.taskClass === 'repo_summary');
  assert.equal(oldRepo.status, 'stale');
  assert.ok(oldRepo.reasonCodes.includes('all_observations_stale'));

  const dirTtl = tempDir(t);
  const rTtl = ingestLocalAIQualificationObservations({
    dataDir: dirTtl, models: [MODEL_META], observations: makeObservations({ count: 16, recordedAtMs: T0 - 25 * HOUR }), now: T0,
  });
  assert.equal(rTtl.qualifies, false);
  const ttlRepo = rTtl.evaluation.models[0].classes.find((bucket) => bucket.taskClass === 'repo_summary');
  assert.equal(ttlRepo.status, 'stale');
  assert.ok(ttlRepo.reasonCodes.includes('qualification_ttl_exceeded'));

  const dir = tempDir(t);
  const r = ingestLocalAIQualificationObservations({
    dataDir: dir, models: [MODEL_META], observations: makeObservations({ count: 16, recordedAtMs: T0 - 60_000 }), now: T0,
  });
  assert.equal(r.qualifies, true);
  assert.equal(loadCanonicalLocalAIQualityEvidence({ dataDir: dir, env: {}, now: T0 + HOUR }).trusted, true);
  const expired = loadCanonicalLocalAIQualityEvidence({ dataDir: dir, env: {}, now: T0 + DAY + 60_000 });
  assert.equal(expired.configured, true);
  assert.equal(expired.trusted, false);
  assert.equal(expired.error.code, 'local_ai_quality/expired');
  assert.equal(buildLocalAIQualificationStatus({ dataDir: dir, env: {}, now: T0 + DAY + 60_000 }).status, 'expired');

  const loaded = loadCanonicalLocalAIQualityEvidence({ dataDir: dir, env: {}, now: T0 });
  const clock = { now: T0 };
  const injection = createLocalAIRuntimeInjection({
    now: () => clock.now,
    mode: 'governed',
    qualityLoader: () => loaded,
    telemetryOverride: ({ now }) => deviceA(now),
  });
  const before = injection.admission.acquire({ runId: 'w889-expiry-before', taskClass: 'repo_summary', modelId: MODEL });
  assert.equal(before.decision, 'allowed', JSON.stringify(before));
  injection.admission.release({
    runId: 'w889-expiry-before', leaseId: before.lease.leaseId, fencingToken: before.lease.fencingToken, attempt: before.lease.attempt, outcome: 'succeeded',
  });
  clock.now = T0 + DAY + 60_000;
  const after = injection.admission.acquire({ runId: 'w889-expiry-after', taskClass: 'repo_summary', modelId: MODEL });
  assert.equal(after.decision, 'blocked');
  assert.equal(after.reasonCode, 'model_qualification_unknown');
});

test('W889-G2 digest mismatch and different risk tier are blocked (no cross-identity or tier inflation)', (t) => {
  const dir = tempDir(t);
  assert.throws(() => ingestLocalAIQualificationObservations({
    dataDir: dir,
    models: [MODEL_META],
    observations: makeObservations({ count: 16, digest: OTHER_DIGEST }),
    now: T0,
  }), { code: 'local_ai_quality/invalid_observation' });
  assert.equal(existsSync(join(dir, LEDGER)), false, 'digest mismatch writes nothing');

  // Low-risk evidence cannot be inflated to high tier by hand.
  const envelopeForTier = {
    schema: LOCAL_AI_QUALITY_EVIDENCE_SCHEMA,
    trusted: true,
    issuer: 'owner-local-qualification',
    recordedAt: new Date(T0).toISOString(),
    models: [{
      id: MODEL, digest: DIGEST, weightsBytes: MODEL_META.weightsBytes, contextTokensPerSlot: 4096,
      qualifiedTaskClasses: ['repo_summary'], qualifiedQualityTiers: ['high'],
    }],
  };
  assert.throws(() => validateCanonicalLocalAIQualityEvidence(envelopeForTier, { now: T0 }), { code: 'local_ai_quality/tier_mismatch' });

  // A codegen observation carrying only low evidence tier is inadmissible.
  const lowTierCodegen = ingestLocalAIQualificationObservations({
    dataDir: tempDir(t), models: [MODEL_META],
    observations: makeObservations({ count: 16, taskClass: 'codegen', tier: 'low' }), now: T0,
  });
  assert.equal(lowTierCodegen.qualifies, false);
  const codegen = lowTierCodegen.evaluation.models[0].classes.find((bucket) => bucket.taskClass === 'codegen');
  assert.equal(codegen.status, 'insufficient_data');
  assert.ok(codegen.reasonCodes.includes('evidence_tier_below_task_class_risk'));

  // The coordinator blocks a request requiring higher tier than the trusted report covers.
  const injection = createLocalAIRuntimeInjection({
    now: () => T0,
    mode: 'governed',
    qualityEvidence: {
      schema: LOCAL_AI_QUALITY_EVIDENCE_SCHEMA,
      trusted: true,
      issuer: 'w889-unit-fixture',
      models: [{
        id: MODEL, digest: DIGEST, weightsBytes: MODEL_META.weightsBytes, contextTokensPerSlot: 4096,
        qualifiedTaskClasses: ['repo_summary'], qualifiedQualityTiers: ['low'],
      }],
    },
    telemetryOverride: ({ now }) => deviceA(now),
  });
  const high = injection.admission.acquire({ runId: 'w889-high-tier', taskClass: 'repo_summary', modelId: MODEL, requiredTier: 'high' });
  assert.equal(high.decision, 'blocked');
  assert.equal(high.reasonCode, 'model_qualification_unknown');
  assert.equal(high.detail, 'quality_tier_not_qualified');
  const low = injection.admission.acquire({ runId: 'w889-low-tier', taskClass: 'repo_summary', modelId: MODEL });
  assert.equal(low.decision, 'allowed', JSON.stringify(low));
});

test('W889-G2 canonical evidence tampering, trust, permissions, symlink, oversize and env path escapes all fail closed', (t) => {
  const dir = tempDir(t);
  const r = ingestLocalAIQualificationObservations({
    dataDir: dir, models: [MODEL_META], observations: makeObservations({ count: 16, passCount: 15 }), now: T0,
  });
  assert.equal(r.qualifies, true);
  const evidencePath = join(dir, CADDY);
  const validText = readFileSync(evidencePath, 'utf8');
  const valid = JSON.parse(validText);
  const restore = () => { writeFileSync(evidencePath, validText, { mode: 0o600 }); chmodSync(evidencePath, 0o600); };
  restore();
  assert.equal(loadCanonicalLocalAIQualityEvidence({ dataDir: dir, env: {}, now: T0 }).trusted, true);
  const check = (mutate, expectedCode, opts = {}) => {
    restore();
    const value = JSON.parse(validText);
    mutate(value);
    writeJson(evidencePath, value);
    if (opts.mode !== undefined) chmodSync(evidencePath, opts.mode);
    const loaded = loadCanonicalLocalAIQualityEvidence({ dataDir: dir, env: {}, now: opts.now ?? T0 });
    assert.equal(loaded.configured, true);
    assert.equal(loaded.trusted, false);
    assert.equal(loaded.models.size, 0);
    assert.equal(loaded.error.code, expectedCode);
    return loaded;
  };
  check((v) => { v.trusted = false; }, 'local_ai_quality/invalid');
  check((v) => { v.issuer = 'w876-test-fixture'; }, 'local_ai_quality/untrusted_issuer');
  check((v) => { v.recordedAt = new Date(T0 - 2 * DAY).toISOString(); }, 'local_ai_quality/expired');
  check((v) => { v.recordedAt = new Date(T0 + DAY).toISOString(); }, 'local_ai_quality/future_dated');
  check((v) => { v.models[0].qualifiedQualityTiers = ['high']; }, 'local_ai_quality/tier_mismatch');
  check((v) => { v.models[0].digest = OTHER_DIGEST; }, 'local_ai_quality/ledger_mismatch');
  check((v) => { v.models[0].weightsBytes = MODEL_META.weightsBytes + 1; }, 'local_ai_quality/ledger_mismatch');
  check(() => {}, 'local_ai_quality/permissions', { mode: 0o644 });
  check((v) => { v.extra = 1; }, 'local_ai_quality/invalid');

  // Symlink at the canonical evidence path (target outside dataDir is valid).
  restore();
  const outside = tempDir(t, 'w889-outside-');
  const outsideFile = join(outside, 'evidence.json');
  writeJson(outsideFile, valid);
  rmSync(evidencePath);
  symlinkSync(outsideFile, evidencePath);
  let loaded = loadCanonicalLocalAIQualityEvidence({ dataDir: dir, env: {}, now: T0 });
  assert.equal(loaded.trusted, false);
  assert.equal(loaded.error.code, 'local_ai_quality/symlink');
  rmSync(evidencePath);
  restore();

  // Oversize evidence file (0600 regular) is rejected before parsing.
  writeFileSync(evidencePath, Buffer.alloc(LOCAL_AI_QUALITY_EVIDENCE_MAX_BYTES + 16, 0x20), { mode: 0o600 });
  chmodSync(evidencePath, 0o600);
  loaded = loadCanonicalLocalAIQualityEvidence({ dataDir: dir, env: {}, now: T0 });
  assert.equal(loaded.trusted, false);
  assert.equal(loaded.error.code, 'local_ai_quality/too_large');
  restore();

  // Symlinked local-ai directory must not be followed.
  const dirLink = tempDir(t);
  const outsideDir = tempDir(t, 'w889-outside-dir-');
  mkdirSync(join(outsideDir, 'local-ai'), { mode: 0o700 });
  writeJson(join(outsideDir, CADDY), valid);
  symlinkSync(join(outsideDir, 'local-ai'), join(dirLink, 'local-ai'));
  loaded = loadCanonicalLocalAIQualityEvidence({ dataDir: dirLink, env: {}, now: T0 });
  assert.equal(loaded.trusted, false);
  assert.equal(loaded.error.code, 'local_ai_quality/symlink');

  // Server-owned env path: valid absolute 0600 regular file outside dataDir loads;
  // relative, traversal, symlink, wrong mode and missing files fail closed.
  const envOutside = tempDir(t, 'w889-env-');
  const envFile = join(envOutside, 'owner-evidence.json');
  writeJson(envFile, valid);
  loaded = loadCanonicalLocalAIQualityEvidence({ dataDir: tempDir(t), env: { [LOCAL_AI_QUALIFICATION_ENV_VAR]: envFile }, now: T0 });
  assert.equal(loaded.trusted, true);
  assert.equal(loaded.source, 'env');
  assert.equal(loaded.path, 'owner-evidence.json');
  const envWithoutDataDir = loadCanonicalLocalAIQualityEvidence({ env: { [LOCAL_AI_QUALIFICATION_ENV_VAR]: envFile }, now: T0 });
  assert.equal(envWithoutDataDir.trusted, true, 'server-owned env path does not require a dataDir when no ledger is in scope');
  assert.equal(envWithoutDataDir.source, 'env');
  for (const bad of [
    'relative/evidence.json', `${envOutside}/../etc/evidence.json`, `${envOutside}/./owner-evidence.json`,
  ]) {
    const out = loadCanonicalLocalAIQualityEvidence({ dataDir: tempDir(t), env: { [LOCAL_AI_QUALIFICATION_ENV_VAR]: bad }, now: T0 });
    assert.equal(out.trusted, false);
    assert.equal(out.error.code, 'local_ai_quality/invalid_path');
  }
  chmodSync(envFile, 0o644);
  loaded = loadCanonicalLocalAIQualityEvidence({ dataDir: tempDir(t), env: { [LOCAL_AI_QUALIFICATION_ENV_VAR]: envFile }, now: T0 });
  assert.equal(loaded.trusted, false);
  assert.equal(loaded.error.code, 'local_ai_quality/permissions');
  chmodSync(envFile, 0o600);
  const envLink = join(envOutside, 'link-evidence.json');
  symlinkSync(envFile, envLink);
  loaded = loadCanonicalLocalAIQualityEvidence({ dataDir: tempDir(t), env: { [LOCAL_AI_QUALIFICATION_ENV_VAR]: envLink }, now: T0 });
  assert.equal(loaded.trusted, false);
  assert.equal(loaded.error.code, 'local_ai_quality/symlink');
  loaded = loadCanonicalLocalAIQualityEvidence({ dataDir: tempDir(t), env: { [LOCAL_AI_QUALIFICATION_ENV_VAR]: join(envOutside, 'missing.json') }, now: T0 });
  assert.equal(loaded.trusted, false);
  assert.equal(loaded.error.code, 'local_ai_quality/path_unreadable');
});

// ---------------------------------------------------------------------------
// w870 single-sample r249 raw run must never auto-qualify
// ---------------------------------------------------------------------------

test('W889-G2 w870 r249 single-sample gpt-oss:20b run converts to 11 one-sample observations and stays insufficient_data', (t) => {
  const raw = JSON.parse(readFileSync(R249_RUN, 'utf8'));
  const converted = convertR249RunToObservations(raw);
  assert.equal(converted.models.length, 0, 'exact weightsBytes metadata is not invented from r249 run JSON');
  assert.equal(converted.observations.length, 11);
  assert.equal(converted.observations.reduce((sum, observation) => sum + observation.total, 0), 11);
  assert.equal(converted.observations.reduce((sum, observation) => sum + observation.passed, 0), 11);
  for (const observation of converted.observations) {
    assert.equal(observation.total, 1, 'one executed task is one sample, never its sub-check count');
    assert.equal(observation.strict, true);
    assert.equal(observation.modelId, MODEL);
    assert.equal(observation.modelDigest, raw.profile.digest);
  }
  const byClass = {};
  for (const observation of converted.observations) byClass[observation.taskClass] = (byClass[observation.taskClass] ?? 0) + 1;
  assert.deepEqual(byClass, { repo_summary: 1, docs_prep: 2, review_prep: 1, structured_extraction: 2, codegen: 4, tool_driving: 1 });
  for (const count of Object.values(byClass)) assert.ok(count < 16);

  const runEnded = Date.parse(raw.runWindow.endedAt);
  const parsed = parseLocalAIQualificationInput(raw);
  assert.equal(parsed.format, 'r249-run');
  const now = runEnded + 60_000;
  const evaluation = evaluateLocalAIQualification({ now, models: [], observations: converted.observations });
  assert.equal(evaluation.models.length, 1);
  assert.equal(evaluation.models[0].metadataPresent, false);
  assert.deepEqual(evaluation.models[0].qualifiedTaskClasses, []);
  assert.equal(evaluation.models[0].classes.find((bucket) => bucket.taskClass === 'repo_summary').status, 'insufficient_data');
  assert.equal(evaluation.models[0].classes.find((bucket) => bucket.taskClass === 'repo_summary').reasonCodes.includes('insufficient_samples'), true);
  assert.equal(evaluation.models[0].classes.find((bucket) => bucket.taskClass === 'codegen').status, 'insufficient_data');
  assert.equal(buildLocalAIQualityEvidenceFromEvaluation(evaluation, { now }), null);

  const dir = tempDir(t);
  const ingested = ingestLocalAIQualificationObservations({
    dataDir: dir, models: converted.models, observations: converted.observations, now,
  });
  assert.equal(ingested.qualifies, false);
  assert.equal(ingested.evidence.written, false);
  assert.equal(existsSync(join(dir, CADDY)), false, 'single-sample w870 evidence must not create a qualification file');
  assert.equal(readLocalAIQualificationLedger({ dataDir: dir }).observations.length, 11);

  // CLI dry-run of the real raw run also reports insufficient_data honestly.
  const cli = readCli(['--input', R249_RUN, '--now', String(now)]);
  assert.equal(cli.status, 0, cli.stderr);
  const report = JSON.parse(cli.stdout);
  assert.equal(report.mode, 'dry-run');
  assert.equal(report.qualifies, false);
  assert.equal(report.status, 'insufficient_data');
  assert.equal(report.evidence, null);
  assert.equal(report.evidenceWritten, false);
  assert.equal(report.evaluation.models[0].classes.find((bucket) => bucket.taskClass === 'codegen').total, 4);
});

// ---------------------------------------------------------------------------
// Server-side CLI: dry-run default; --write only on a qualified evaluation
// ---------------------------------------------------------------------------

test('W889-G2 CLI dry-run writes nothing; --write accumulates 15 then 16 samples and writes evidence only on the qualified ingest', (t) => {
  const dir = tempDir(t);
  const dataDir = join(dir, 'data');
  const input15 = join(dir, 'bundle-15.json');
  const input1 = join(dir, 'bundle-1.json');
  writeJson(input15, makeBundle(makeObservations({ count: 15 })));
  writeJson(input1, makeBundle(makeObservations({ count: 1, start: 15 })));

  const dry = readCli(['--input', input15, '--data-dir', dataDir, '--now', String(T0)]);
  assert.equal(dry.status, 0, dry.stderr);
  const dryReport = JSON.parse(dry.stdout);
  assert.equal(dryReport.mode, 'dry-run');
  assert.equal(dryReport.qualifies, false);
  assert.equal(dryReport.status, 'insufficient_data');
  assert.equal(dryReport.evidence, null);
  assert.equal(dryReport.evidenceWritten, false);
  assert.equal(dryReport.ledgerWritten, false);
  assert.equal(dryReport.wouldWriteEvidence, false);
  assert.equal(existsSync(dataDir), false, 'dry-run must not even create the data dir');
  const dry15Repo = dryReport.evaluation.models[0].classes.find((bucket) => bucket.taskClass === 'repo_summary');
  assert.equal(dry15Repo.status, 'insufficient_data');
  assert.equal(dry15Repo.total, 15);

  const write15 = readCli(['--input', input15, '--data-dir', dataDir, '--now', String(T0), '--write']);
  assert.equal(write15.status, 0, write15.stderr);
  const report15 = JSON.parse(write15.stdout);
  assert.equal(report15.mode, 'write');
  assert.equal(report15.qualifies, false);
  assert.equal(report15.ledgerWritten, true);
  assert.equal(report15.evidenceWritten, false);
  assert.equal(existsSync(join(dataDir, LEDGER)), true);
  assert.equal(modeOf(join(dataDir, LEDGER)), 0o600);
  assert.equal(existsSync(join(dataDir, CADDY)), false, 'no evidence from 15 samples');

  const write16 = readCli(['--input', input1, '--data-dir', dataDir, '--now', String(T0), '--write']);
  assert.equal(write16.status, 0, write16.stderr);
  const report16 = JSON.parse(write16.stdout);
  assert.equal(report16.mode, 'write');
  assert.equal(report16.qualifies, true);
  assert.equal(report16.status, 'qualified');
  assert.equal(report16.ledgerWritten, true);
  assert.equal(report16.evidenceWritten, true);
  assert.equal(report16.ledger.addedObservations, 1);
  assert.equal(report16.ledger.storedObservationCount, 16);
  assert.equal(report16.evidence.models[0].id, MODEL);
  assert.equal(modeOf(join(dataDir, CADDY)), 0o600);
  const loaded = loadCanonicalLocalAIQualityEvidence({ dataDir, env: {}, now: T0 });
  assert.equal(loaded.trusted, true);
  assert.equal(loaded.models.get(MODEL).report.qualifiedTaskClasses[0], 'repo_summary');

  assert.notEqual(readCli(['--input', input15, '--bogus']).status, 0);
  assert.notEqual(readCli(['--input', join(dir, 'missing.json')]).status, 0);
  assert.notEqual(readCli(['--input', input15, '--now', 'not-a-date']).status, 0);
  assert.notEqual(readCli(['--input', input15, '--write']).status, 0, '--write requires an explicit data dir or server env');
});

// ---------------------------------------------------------------------------
// Authoritative app integration
// ---------------------------------------------------------------------------

function deviceA(now) {
  return {
    id: 'device-a', architecture: 'arm64', totalMemoryBytes: 64 * GIB, availableMemoryBytes: 24 * GIB,
    cpuCount: 18, loadAverage1m: 0.5, thermal: 'nominal', power: { onAc: true, source: 'ac' },
    kiorly: { active: false, priority: 'normal', loadPerCore: 0.1 }, observedAt: now,
  };
}

const sleep = (ms) => new Promise((resolve) => { const timer = setTimeout(resolve, ms); timer.unref?.(); });

function boot(options = {}) {
  const { scheduler = {}, ...rest } = options;
  return createApp({
    dbPath: ':memory:', autoStartScheduler: true,
    scheduler: { pollMs: 5, heartbeatMs: 200, leaseMs: 3000, monitorMs: 15, ...scheduler },
    ...rest,
  });
}

function stopRuntime(t, runtime) {
  t.after(async () => {
    try { await runtime.scheduler.stop({ timeoutMs: 100 }); } catch { /* already stopped */ }
    try { runtime.db.close(); } catch { /* already closed */ }
  });
}

async function requestJson(app, path, { method = 'GET' } = {}) {
  const res = await app.request(path, { method });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = null; }
  return { status: res.status, data, text, headers: res.headers };
}

async function waitForRun(db, id, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  let row;
  while (Date.now() < deadline) {
    row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id);
    if (row && ['completed', 'failed', 'blocked', 'waiting', 'cancelled'].includes(row.status)) return row;
    await sleep(15);
  }
  throw new Error(`prompt ${id} did not settle (status=${row?.status}; error=${row?.error})`);
}

async function createProject(app, bootstrap, name) {
  const res = await app.request('/api/v1/projects', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspaceId: bootstrap.workspaceId, name, kind: 'greenfield' }),
  });
  const data = await res.json();
  assert.equal(res.status, 201, JSON.stringify(data));
  return data.project;
}

async function createPrompt(app, body) {
  const res = await app.request('/api/v1/prompts', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json();
  assert.equal(res.status, 201, JSON.stringify(data));
  return data;
}

function seedChatModel(db, { id = 'm_chat', identifier = MODEL } = {}) {
  db.prepare("INSERT INTO models (id, source, identifier, lifecycle) VALUES (?, 'ollama', ?, 'active')").run(id, identifier);
}

function ollamaBody(content, input, output) {
  return {
    model: 'stub-local-model', created_at: new Date().toISOString(),
    message: { role: 'assistant', content }, done: true, done_reason: 'stop',
    prompt_eval_count: input, eval_count: output,
    total_duration: 1_000_000_000, load_duration: 100_000_000, prompt_eval_duration: 200_000_000, eval_duration: 500_000_000,
  };
}
const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function withFetch(handler, fn) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls.length);
  };
  try { return await fn(calls); } finally { globalThis.fetch = original; }
}

function cleanQualityEnv(t) {
  const previous = process.env[LOCAL_AI_QUALIFICATION_ENV_VAR];
  delete process.env[LOCAL_AI_QUALIFICATION_ENV_VAR];
  t.after(() => {
    if (previous === undefined) delete process.env[LOCAL_AI_QUALIFICATION_ENV_VAR];
    else process.env[LOCAL_AI_QUALIFICATION_ENV_VAR] = previous;
  });
}

test('W889-G2 E2E: canonical evidence file at dataDir loads at app init, governs a real local chat run with trusted telemetry, and exposes owner-only read-only status', async (t) => {
  cleanQualityEnv(t);
  const now = Date.now();
  const dataDir = tempDir(t, 'w889-app-good-');
  const observations = makeObservations({
    count: 16, passCount: 15, recordedAtMs: now - 5_000,
  }).map((observation) => ({ ...observation, recordedAt: new Date(now - 5_000).toISOString() }));
  const ingested = ingestLocalAIQualificationObservations({
    dataDir, models: [MODEL_META], observations, now,
  });
  assert.equal(ingested.qualifies, true);
  const runtime = boot({ dataDir, localAITelemetry: ({ now: tickNow }) => deviceA(tickNow) });
  stopRuntime(t, runtime);
  const { app, db, bootstrap } = runtime;
  assert.equal(runtime.v7LocalAIAdmissionMode, 'governed');
  assert.equal(runtime.v7LocalAIQuality.configured, true);
  assert.equal(runtime.v7LocalAIQuality.trusted, true);
  assert.equal(runtime.v7LocalAIQuality.source, 'canonical');
  assert.equal(runtime.v7LocalAIQuality.path, 'local-ai/quality-evidence.v1.json');
  assert.equal(runtime.v7LocalAIQuality.issuer, 'owner-local-qualification');
  assert.equal(runtime.v7LocalAIQuality.ledgerUsed, true);
  assert.deepEqual([...runtime.v7LocalAIQuality.modelIds], [MODEL]);
  seedChatModel(db, { id: 'm_chat', identifier: MODEL });
  const project = await createProject(app, bootstrap, 'W889 Canonical Allowed');
  let run;
  await withFetch(async (url, init, callNo) => {
    assert.equal(callNo, 1, 'exactly one local model HTTP call');
    assert.equal(url, 'http://127.0.0.1:11434/api/chat');
    assert.equal(JSON.parse(init.body).model, MODEL);
    return jsonResponse(ollamaBody('W889 canonical evidence answer.', 111, 22));
  }, async (calls) => {
    const created = await createPrompt(app, { projectId: project.id, promptText: 'Canonical evidence question', mode: 'ask', modelId: 'm_chat' });
    run = await waitForRun(db, created.id);
    assert.equal(calls.length, 1);
  });
  assert.equal(run.status, 'completed', run.error ?? '');
  assert.equal(run.output_text, 'W889 canonical evidence answer.');
  const steps = JSON.parse(run.steps_json);
  assert.ok(steps.some((s) => s.label === 'Local AI admission' && /admitted: slot/.test(s.detail)), JSON.stringify(steps.filter((s) => s.label === 'Local AI admission')));
  const usage = db.prepare('SELECT * FROM resource_usage WHERE prompt_id = ?').all(run.id);
  assert.equal(usage.length, 1);
  assert.equal(usage[0].provider, 'ollama');
  assert.equal(runtime.v7LocalAIAdmission.snapshot().counts.completed, 1);
  const projection = runtime.v7LocalAIQualificationStatus;
  assert.equal(projection.trusted, true);
  assert.equal(projection.models[0].id, MODEL);

  const status = await requestJson(app, LOCAL_AI_QUALIFICATION_STATUS_PATH);
  assert.equal(status.status, 200, status.text);
  assert.equal(status.headers.get('cache-control'), 'no-store');
  assert.equal(status.data.schema, 'shall.localAIQualificationStatus.v1');
  assert.equal(status.data.readOnly, true);
  assert.equal(status.data.sideEffects, false);
  assert.equal(status.data.mode, 'governed');
  assert.equal(status.data.configured, true);
  assert.equal(status.data.trusted, true);
  assert.equal(status.data.valid, true);
  assert.equal(status.data.status, 'qualified');
  assert.equal(status.data.source, 'canonical');
  assert.equal(status.data.path, 'local-ai/quality-evidence.v1.json');
  assert.equal(status.data.issuer, 'owner-local-qualification');
  assert.equal(status.data.models.length, 1);
  assert.equal(status.data.models[0].id, MODEL);
  assert.equal(status.data.models[0].digestPrefix, 'a'.repeat(12));
  assert.deepEqual(status.data.models[0].qualifiedTaskClasses, ['repo_summary']);
  assert.deepEqual(status.data.models[0].qualifiedQualityTiers, ['low']);
  assert.equal(status.data.observed.available, true);
  assert.equal(status.data.observed.total, 16);
  assert.equal(status.data.observed.passed, 15);
  assert.equal(status.data.observed.passRate, 0.9375);
  assert.equal(status.data.observed.observationCount, 16);
  assert.ok(status.data.observed.ageMs >= 0 && status.data.observed.ageMs < DAY);
  assert.equal(status.data.ledgerUsed, true);
  assert.equal(status.data.ledger.storedObservationCount, 16);
  assert.ok(status.data.whyNotQualified.some((entry) => entry.taskClass === 'codegen' && entry.status === 'insufficient_data'));

  // Query strings cannot select a path or data source; non-GET is not registered.
  const withQuery = await requestJson(app, `${LOCAL_AI_QUALIFICATION_STATUS_PATH}?path=/etc/passwd&dataDir=/tmp/evil`);
  assert.equal(withQuery.status, 200);
  assert.equal(withQuery.data.path, 'local-ai/quality-evidence.v1.json');
  const post = await requestJson(app, LOCAL_AI_QUALIFICATION_STATUS_PATH, { method: 'POST' });
  assert.equal(post.status, 404);
  assert.equal(existsSync(join(dataDir, CADDY)), true, 'status GET never changes evidence');
});

test('W889-G2 E2E fail-closed: absent, untrusted, symlinked, oversized, wrong-mode and expired evidence at dataDir all block local runs with no model call', async (t) => {
  cleanQualityEnv(t);
  const now = Date.now();
  const validEnvelope = {
    schema: LOCAL_AI_QUALITY_EVIDENCE_SCHEMA,
    trusted: true,
    issuer: 'owner-local-qualification',
    recordedAt: new Date(now - 60_000).toISOString(),
    models: [{
      id: MODEL, digest: DIGEST, weightsBytes: MODEL_META.weightsBytes, contextTokensPerSlot: 4096,
      qualifiedTaskClasses: ['repo_summary'], qualifiedQualityTiers: ['low'],
    }],
  };
  const cases = [
    { name: 'absent', setup: () => {}, errorCode: null, configured: false, status: 'not_configured' },
    {
      name: 'untrusted-issuer', errorCode: 'local_ai_quality/untrusted_issuer', configured: true,
      setup: (dir) => { mkdirSync(join(dir, 'local-ai')); writeJson(join(dir, CADDY), { ...validEnvelope, issuer: 'not-owner' }); },
    },
    {
      name: 'untrusted-marker', errorCode: 'local_ai_quality/invalid', configured: true,
      setup: (dir) => { mkdirSync(join(dir, 'local-ai')); writeJson(join(dir, CADDY), { ...validEnvelope, trusted: false }); },
    },
    {
      name: 'symlink', errorCode: 'local_ai_quality/symlink', configured: true,
      setup: (dir) => {
        mkdirSync(join(dir, 'local-ai'));
        const outside = join(dir, 'outside.json');
        writeJson(outside, validEnvelope);
        symlinkSync(outside, join(dir, CADDY));
      },
    },
    {
      name: 'oversize', errorCode: 'local_ai_quality/too_large', configured: true,
      setup: (dir) => {
        mkdirSync(join(dir, 'local-ai'));
        writeFileSync(join(dir, CADDY), Buffer.alloc(LOCAL_AI_QUALITY_EVIDENCE_MAX_BYTES + 1, 0x20), { mode: 0o600 });
        chmodSync(join(dir, CADDY), 0o600);
      },
    },
    {
      name: 'wrong-mode', errorCode: 'local_ai_quality/permissions', configured: true,
      setup: (dir) => { mkdirSync(join(dir, 'local-ai')); writeJson(join(dir, CADDY), validEnvelope); chmodSync(join(dir, CADDY), 0o644); },
    },
    {
      name: 'expired', errorCode: 'local_ai_quality/expired', configured: true, status: 'expired',
      setup: (dir) => { mkdirSync(join(dir, 'local-ai')); writeJson(join(dir, CADDY), { ...validEnvelope, recordedAt: new Date(now - 8 * DAY).toISOString() }); },
    },
  ];
  for (const testCase of cases) {
    const dataDir = tempDir(t, `w889-app-${testCase.name}-`);
    testCase.setup(dataDir);
    const runtime = boot({ dataDir, localAITelemetry: ({ now: tickNow }) => deviceA(tickNow) });
    stopRuntime(t, runtime);
    const { app, db, bootstrap } = runtime;
    assert.equal(runtime.v7LocalAIQuality.configured, testCase.configured, testCase.name);
    assert.equal(runtime.v7LocalAIQuality.trusted, false, testCase.name);
    if (testCase.errorCode) assert.equal(runtime.v7LocalAIQuality.error?.code, testCase.errorCode, testCase.name);
    const projection = runtime.v7LocalAIQualificationStatus;
    assert.equal(projection.trusted, false, testCase.name);
    assert.equal(projection.status, testCase.status ?? 'invalid', testCase.name);
    if (testCase.errorCode) assert.equal(projection.reason, testCase.errorCode, testCase.name);
    seedChatModel(db, { id: 'm_chat', identifier: MODEL });
    const project = await createProject(app, bootstrap, `W889 blocked ${testCase.name}`);
    let fetchCalls = 0;
    await withFetch(async () => { fetchCalls += 1; return jsonResponse(ollamaBody('must never happen', 1, 1)); }, async () => {
      const created = await createPrompt(app, { projectId: project.id, promptText: `Blocked ${testCase.name}`, mode: 'ask', modelId: 'm_chat' });
      const run = await waitForRun(db, created.id);
      assert.equal(run.status, 'blocked', testCase.name);
      assert.match(run.error, /model_qualification_unknown/, testCase.name);
    });
    assert.equal(fetchCalls, 0, `${testCase.name}: no Ollama call`);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM resource_usage').get().c, 0, `${testCase.name}: no token usage`);
    const status = await requestJson(app, LOCAL_AI_QUALIFICATION_STATUS_PATH);
    assert.equal(status.status, 200, testCase.name);
    assert.equal(status.data.readOnly, true, testCase.name);
    assert.equal(status.data.trusted, false, testCase.name);
    if (testCase.errorCode) assert.equal(status.data.reason, testCase.errorCode, testCase.name);
  }
});

test('W889-G2 owner-only read-only status handler: 401/403/200, GET only, no-store, errors never leak internals', async () => {
  const owner = { principal: { accountId: 'owner-account' } };
  const other = { principal: { accountId: 'other-account' } };
  const isOwner = (ctx) => ctx?.principal?.accountId === 'owner-account';
  const handler = createLocalAIQualificationStatusHandler({
    getStatus: async () => ({ schema: 'shall.localAIQualificationStatus.v1', trusted: true }),
    isOwner,
    authGateEnabled: () => true,
    now: () => T0,
  });
  let out = await handler({ method: 'GET', authContext: null });
  assert.equal(out.status, 401);
  assert.equal(out.headers['cache-control'], 'no-store');
  assert.equal(out.body.code, 'auth/not-signed-in');
  out = await handler({ method: 'GET', authContext: other });
  assert.equal(out.status, 403);
  assert.equal(out.body.code, 'authz/forbidden');
  out = await handler({ method: 'POST', authContext: other });
  assert.equal(out.status, 403, 'auth precedes method checks');
  out = await handler({ method: 'POST', authContext: owner });
  assert.equal(out.status, 405);
  assert.equal(out.body.code, 'local_ai_quality/method_not_allowed');
  out = await handler({ method: 'GET', authContext: owner });
  assert.equal(out.status, 200);
  assert.equal(out.headers['cache-control'], 'no-store');
  assert.equal(out.body.trusted, true);

  const legacy = createLocalAIQualificationStatusHandler({
    getStatus: async () => ({ trusted: false }), isOwner, authGateEnabled: () => false,
  });
  out = await legacy({ method: 'GET', authContext: null });
  assert.equal(out.status, 200, 'legacy local implicit owner');
  out = await legacy({ method: 'GET', authContext: other });
  assert.equal(out.status, 403, 'a supplied non-owner context is still denied in legacy mode');

  const failing = createLocalAIQualificationStatusHandler({
    getStatus: async () => { throw new Error('SECRET_INTERNAL_PATH=/Users/owner/private'); },
    isOwner, authGateEnabled: () => true,
  });
  out = await failing({ method: 'GET', authContext: owner });
  assert.equal(out.status, 500);
  assert.equal(out.body.code, 'local_ai_quality/status_unavailable');
  assert.equal(JSON.stringify(out.body).includes('SECRET_INTERNAL_PATH'), false, 'raw error details are never echoed');
});
