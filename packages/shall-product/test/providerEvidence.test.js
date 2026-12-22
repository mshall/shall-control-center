import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import * as PE from '../src/providerEvidence.js';

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;

const BINDING = Object.freeze({
  sourceDigest: 'source-digest-v1',
  testDigest: 'test-digest-v1',
  candidateId: 'candidate-p006-v1',
});

const TIERS = ['deterministic_module', 'runtime_fixture', 'real_local_tool', 'authenticated_live_provider', 'packaged_desktop', 'physical_device', 'sustained'];
const LIVE_AND_ABOVE = ['authenticated_live_provider', 'packaged_desktop', 'physical_device', 'sustained'];

const sha = (char) => `sha256:${char.repeat(64)}`;

function sha256Json(value) {
  return `sha256:${createHash('sha256').update(PE.canonicalJson(value)).digest('hex')}`;
}

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

function reviewer(overrides = {}) {
  return { id: 'reviewer-1', cleanContext: true, verdict: 'approved', reviewedAt: NOW - 100, ...overrides };
}

function baseReceipt(overrides = {}) {
  return {
    receiptId: 'rcpt-base',
    tier: 'deterministic_module',
    provider: 'pure-core',
    model: 'deterministic-model',
    accountAlias: 'local-test-alias',
    runtime: 'node-24.15.0',
    revision: 'rev-1',
    action: 'redacted action: deterministic module tests',
    artifactHash: sha('a'),
    reviewer: reviewer(),
    observedAt: NOW - 1000,
    expiresAt: NOW + HOUR,
    provenance: { source: 'module_test', method: 'node:test', collectedBy: 'worker-310' },
    scope: 'workspace:demo',
    binding: { ...BINDING },
    ...overrides,
  };
}

function tierReceipt(tier, overrides = {}) {
  const rank = PE.PROVIDER_EVIDENCE_TIER_RANK[tier];
  const base = baseReceipt({
    receiptId: `rcpt-${tier}`,
    tier,
    provider: rank >= 3 ? 'openai' : rank === 2 ? 'git-local' : rank === 1 ? 'fixture-runner' : 'pure-core',
    model: rank >= 3 ? 'gpt-5.2-codex' : 'deterministic-model',
    provenance: {
      source: rank >= 3 ? 'provider_api' : rank === 1 ? 'fixture' : rank === 2 ? 'local_tool' : 'module_test',
      method: 'test-helper',
      collectedBy: 'worker-310',
    },
  });
  if (rank >= 3) {
    base.authenticated = true;
    base.identityProvider = { id: 'provider-oauth', kind: 'external' };
    base.endpoint = { host: 'api.openai.com', scheme: 'https' };
  }
  if (rank >= 4) base.package = { buildId: 'build-desktop-1', digest: sha('b'), installed: true };
  if (rank >= 5) base.device = { id: 'device-1', kind: 'physical', os: 'macos', arch: 'arm64' };
  if (rank >= 6) base.sustained = { windowId: 'window-1', startedAt: NOW - 2 * HOUR, endedAt: NOW - HOUR };
  return { ...base, ...overrides };
}

function sealedReceipt(tier, overrides = {}) {
  return PE.sealProviderReceipt(tierReceipt(tier, overrides), { now: NOW });
}

function ledgerInput(requirements, receipts, extra = {}) {
  return { requirements, receipts, binding: { ...BINDING }, ...extra };
}

function evaluate(requirements, receipts, extra = {}) {
  return PE.evaluateProviderEvidence(ledgerInput(requirements, receipts, extra), { now: NOW });
}

function handoffFixture(overrides = {}) {
  const artifactHash = sha('c');
  const rA = sealedReceipt('authenticated_live_provider', {
    receiptId: 'rcpt-agent-a',
    agentId: 'agent-a',
    executionId: 'exec-a',
    provider: 'openai',
    model: 'gpt-5.2-codex',
    accountAlias: 'alias-a',
    artifactHash,
  });
  const rB = sealedReceipt('authenticated_live_provider', {
    receiptId: 'rcpt-agent-b',
    agentId: 'agent-b',
    executionId: 'exec-b',
    provider: 'anthropic',
    model: 'claude-test',
    accountAlias: 'alias-b',
    artifactHash,
  });
  const handoffInput = {
    handoffId: 'handoff-1',
    tier: 'authenticated_live_provider',
    scope: 'workspace:demo',
    from: {
      agentId: 'agent-a',
      executionId: 'exec-a',
      provider: 'openai',
      model: 'gpt-5.2-codex',
      accountAlias: 'alias-a',
      receiptId: 'rcpt-agent-a',
    },
    to: {
      agentId: 'agent-b',
      executionId: 'exec-b',
      provider: 'anthropic',
      model: 'claude-test',
      accountAlias: 'alias-b',
      receiptId: 'rcpt-agent-b',
    },
    emittedAt: NOW - 500,
    deliveredAt: NOW - 400,
    acceptedAt: NOW - 300,
    artifactHash,
    delivered: true,
    reviewer: {
      id: 'reviewer-handoff',
      cleanContext: true,
      verdict: 'approved',
      reviewedAt: NOW - 200,
      artifactHash,
      handoffId: 'handoff-1',
    },
    binding: { ...BINDING },
    ...overrides,
  };
  const handoff = PE.sealAgentHandoff(handoffInput, { now: NOW });
  return { receipts: [rA, rB], handoff, handoffInput };
}

function verifyFixture(fixture = handoffFixture(), overrides = {}) {
  return PE.verifyAgentHandoff(
    {
      handoff: fixture.handoff,
      receipts: fixture.receipts,
      binding: { ...BINDING },
      ...overrides,
    },
    { now: NOW },
  );
}

function variantHandoff(mutate) {
  const fixture = handoffFixture();
  const input = structuredClone(fixture.handoffInput);
  mutate(input, fixture);
  return { ...fixture, handoff: PE.sealAgentHandoff(input, { now: NOW }), handoffInput: input };
}

/* ------------------------------------------------------------------ */
/* Constants and sealing                                               */
/* ------------------------------------------------------------------ */

test('exports the seven-rung evidence ladder, rank map and frozen constants', () => {
  assert.deepEqual([...PE.PROVIDER_EVIDENCE_TIERS], TIERS);
  assert.equal(Object.isFrozen(PE.PROVIDER_EVIDENCE_TIERS), true);
  TIERS.forEach((tier, index) => assert.equal(PE.PROVIDER_EVIDENCE_TIER_RANK[tier], index));
  assert.equal(Object.isFrozen(PE.PROVIDER_EVIDENCE_TIER_RANK), true);
  assert.deepEqual([...PE.PROVIDER_EVIDENCE_BINDING_FIELDS], ['sourceDigest', 'testDigest', 'candidateId']);
  assert.equal(PE.PROVIDER_EVIDENCE_RECEIPT_SCHEMA, 'shall.providerEvidence.receipt.v1');
  assert.equal(PE.PROVIDER_EVIDENCE_LEDGER_SCHEMA, 'shall.providerEvidence.ledger.v1');
  assert.equal(PE.PROVIDER_EVIDENCE_HANDOFF_SCHEMA, 'shall.providerEvidence.handoff.v1');
  assert.ok(PE.PROVIDER_EVIDENCE_STATUSES.includes('verified'));
  assert.ok(PE.PROVIDER_EVIDENCE_STATUSES.includes('pending'));
  const error = new PE.ProviderEvidenceError('x', 'boom');
  assert.equal(error.code, 'providerEvidence/x');
  assert.equal(error.name, 'ProviderEvidenceError');
});

test('sealProviderReceipt records every required field, is deterministic and frozen', () => {
  const input = tierReceipt('deterministic_module');
  const snapshot = JSON.stringify(input);
  const receipt = PE.sealProviderReceipt(input, { now: NOW });

  for (const field of [
    'provider',
    'model',
    'accountAlias',
    'runtime',
    'revision',
    'action',
    'artifactHash',
    'evidenceHash',
    'reviewer',
    'expiresAt',
    'provenance',
    'scope',
    'binding',
  ]) {
    assert.ok(receipt[field] !== undefined, `receipt records ${field}`);
  }
  assert.match(receipt.evidenceHash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(receipt.evidenceHash, PE.digestProviderReceipt(receipt));
  assert.equal(receipt.schema, PE.PROVIDER_EVIDENCE_RECEIPT_SCHEMA);
  assert.equal(receipt.version, 1);
  assert.equal(receipt.observedAt, NOW - 1000);

  // deterministic: sealing again yields the identical object/hash
  assert.deepEqual(PE.sealProviderReceipt(input, { now: NOW }), receipt);
  // input untouched, output deeply frozen
  assert.equal(JSON.stringify(input), snapshot);
  assert.equal(Object.isFrozen(receipt), true);
  assert.equal(Object.isFrozen(receipt.reviewer), true);
  assert.equal(Object.isFrozen(receipt.binding), true);

  // key order does not change the canonical hash
  const reordered = Object.fromEntries(Object.entries(input).reverse());
  reordered.reviewer = Object.fromEntries(Object.entries(input.reviewer).reverse());
  assert.equal(PE.sealProviderReceipt(reordered, { now: NOW }).evidenceHash, receipt.evidenceHash);

  // observedAt defaults to the injected clock when omitted
  const { observedAt, ...withoutObservedAt } = input;
  const defaulted = PE.sealProviderReceipt(withoutObservedAt, { now: NOW });
  assert.equal(defaulted.observedAt, NOW);
});

test('every tier validates and satisfies a requirement at its own tier', async (t) => {
  for (const tier of TIERS) {
    await t.test(tier, () => {
      const receipt = sealedReceipt(tier);
      const validated = PE.validateProviderReceipt(receipt, { now: NOW, binding: BINDING });
      assert.equal(validated.ok, true, `${tier}: ${JSON.stringify(validated.reasonCodes)}`);
      assert.equal(validated.status, 'valid');
      assert.deepEqual([...validated.reasonCodes], []);

      const report = evaluate([{ id: `need-${tier}`, tier }], [receipt]);
      assert.equal(report.complete, true);
      assert.equal(report.verdict, 'complete');
      assert.equal(report.requirements[0].verified, true);
      assert.equal(report.requirements[0].receiptId, receipt.receiptId);
      assert.equal(report.tiers[TIERS.indexOf(tier)].status, 'verified');
    });
  }
});

test('receipts missing account alias, runtime, provider, model, expiry, provenance, scope or binding are rejected', () => {
  const full = tierReceipt('deterministic_module');
  for (const field of [
    'accountAlias',
    'runtime',
    'provider',
    'model',
    'revision',
    'action',
    'artifactHash',
    'reviewer',
    'expiresAt',
    'provenance',
    'scope',
    'binding',
    'receiptId',
  ]) {
    const { [field]: removed, ...rest } = full;
    assert.throws(
      () => PE.sealProviderReceipt(rest, { now: NOW }),
      (error) => error instanceof PE.ProviderEvidenceError && error.code === 'providerEvidence/invalid-input',
      `missing ${field} must fail`,
    );
  }

  const noAccount = { ...full };
  delete noAccount.accountAlias;
  const report = evaluate([{ id: 'need', tier: 'deterministic_module' }], [noAccount]);
  assert.equal(report.complete, false);
  assert.equal(report.receipts[0].ok, false);
  assert.equal(report.receipts[0].status, 'invalid');
  assert.deepEqual([...report.receipts[0].reasonCodes], ['invalid_input']);
  assert.equal(report.requirements[0].verified, false);
  assert.equal(report.requirements[0].status, 'invalid');
  assert.deepEqual([...report.requirements[0].reasonCodes], ['invalid_input']);

  assert.throws(
    () => PE.sealProviderReceipt({ ...full, expiresAt: full.observedAt }, { now: NOW }),
    /expiresAt must be strictly after/,
  );
});

test('a tampered or forged evidence hash is rejected and never satisfies a requirement', () => {
  const original = sealedReceipt('authenticated_live_provider');
  const tampered = { ...original, action: 'redacted action: something else' };
  const validated = PE.validateProviderReceipt(tampered, { now: NOW, binding: BINDING });
  assert.equal(validated.ok, false);
  assert.equal(validated.status, 'rejected');
  assert.ok(validated.reasonCodes.includes('evidence_hash_mismatch'));
  assert.equal(validated.valid, false);

  const report = evaluate(
    [{ id: 'need-live', tier: 'authenticated_live_provider' }],
    [tampered],
  );
  assert.equal(report.complete, false);
  assert.equal(report.verdict, 'incomplete');
  assert.equal(report.requirements[0].verified, false);
  assert.equal(report.requirements[0].status, 'rejected');
  assert.ok(report.requirements[0].reasonCodes.includes('evidence_hash_mismatch'));
  assert.equal(report.counts.validReceipts, 0);
  assert.equal(report.counts.invalidReceipts, 1);
  assert.equal(report.missingPaths.length, 1);

  // a malformed artifact hash also fails even when the evidence hash is intact
  const badArtifact = PE.sealProviderReceipt(tierReceipt('deterministic_module', { artifactHash: 'not-a-sha' }), { now: NOW });
  const badResult = PE.validateProviderReceipt(badArtifact, { now: NOW, binding: BINDING });
  assert.equal(badResult.ok, false);
  assert.ok(badResult.reasonCodes.includes('artifact_hash_invalid'));
});

test('receipt binding must equal the exact source, test and candidate', () => {
  for (const field of ['sourceDigest', 'testDigest', 'candidateId']) {
    const rebound = sealedReceipt('authenticated_live_provider', {
      binding: { ...BINDING, [field]: `${BINDING[field]}-other` },
    });
    const validated = PE.validateProviderReceipt(rebound, { now: NOW, binding: BINDING });
    assert.equal(validated.ok, false, field);
    assert.equal(validated.status, 'stale');
    assert.ok(validated.reasonCodes.includes('binding_mismatch'));
    assert.ok(validated.issues.some((item) => item.reason.includes(field)), `names the mismatched field ${field}`);

    const report = evaluate([{ id: 'need-live', tier: 'authenticated_live_provider' }], [rebound]);
    assert.equal(report.complete, false);
    assert.equal(report.requirements[0].status, 'stale');
    assert.ok(report.requirements[0].reasonCodes.includes('binding_mismatch'));
  }

  // the exact binding passes
  const good = sealedReceipt('authenticated_live_provider');
  assert.equal(PE.validateProviderReceipt(good, { now: NOW, binding: BINDING }).ok, true);
  // binding is part of the sealed hash
  const wrong = PE.validateProviderReceipt(good, {
    now: NOW,
    binding: { ...BINDING, candidateId: 'other-candidate' },
  });
  assert.equal(wrong.ok, false);
});

test('expired receipts, future observations and maxAge staleness fail closed', () => {
  const receipt = sealedReceipt('deterministic_module');
  // exactly at expiry: expired (now >= expiresAt)
  const atExpiry = PE.validateProviderReceipt(receipt, { now: receipt.expiresAt, binding: BINDING });
  assert.equal(atExpiry.ok, false);
  assert.equal(atExpiry.status, 'expired');
  assert.ok(atExpiry.reasonCodes.includes('expired'));

  const expiredReport = PE.evaluateProviderEvidence(
    ledgerInput([{ id: 'need', tier: 'deterministic_module' }], [receipt]),
    { now: receipt.expiresAt },
  );
  assert.equal(expiredReport.requirements[0].status, 'expired');
  assert.equal(expiredReport.complete, false);

  // just before expiry it is still valid
  assert.equal(
    PE.validateProviderReceipt(receipt, { now: receipt.expiresAt - 1, binding: BINDING }).ok,
    true,
  );

  // validation strictly before the observation time is a future-dated receipt
  const future = PE.validateProviderReceipt(receipt, { now: receipt.observedAt - 1, binding: BINDING });
  assert.equal(future.ok, false);
  assert.ok(future.reasonCodes.includes('observed_in_future'));

  // reviewer timestamp in the future
  const futureReview = sealedReceipt('deterministic_module', { reviewer: reviewer({ reviewedAt: NOW + 5 }) });
  const futureReviewResult = PE.validateProviderReceipt(futureReview, { now: NOW, binding: BINDING });
  assert.equal(futureReviewResult.ok, false);
  assert.ok(futureReviewResult.reasonCodes.includes('reviewed_in_future'));

  // maxAgeMs marks an otherwise valid receipt stale
  const old = sealedReceipt('deterministic_module', {
    observedAt: NOW - 10 * HOUR,
    reviewer: reviewer({ reviewedAt: NOW - 9 * HOUR }),
  });
  const aged = evaluate([{ id: 'need', tier: 'deterministic_module', maxAgeMs: HOUR }], [old]);
  assert.equal(aged.complete, false);
  assert.equal(aged.requirements[0].status, 'stale');
  assert.ok(aged.requirements[0].reasonCodes.includes('stale_by_age'));
  // without maxAgeMs the same receipt is verified
  assert.equal(evaluate([{ id: 'need', tier: 'deterministic_module' }], [old]).complete, true);
});

test('self-review is rejected and the reviewer must be approved with clean context', () => {
  const selfByAgent = sealedReceipt('deterministic_module', {
    agentId: 'agent-a',
    reviewer: reviewer({ id: 'agent-a' }),
  });
  const selfAgentResult = PE.validateProviderReceipt(selfByAgent, { now: NOW, binding: BINDING });
  assert.equal(selfAgentResult.ok, false);
  assert.equal(selfAgentResult.status, 'rejected');
  assert.ok(selfAgentResult.reasonCodes.includes('self_review_rejected'));

  const selfByExecution = sealedReceipt('deterministic_module', {
    executionId: 'exec-a',
    reviewer: reviewer({ id: 'EXEC-A' }),
  });
  assert.ok(
    PE.validateProviderReceipt(selfByExecution, { now: NOW, binding: BINDING }).reasonCodes.includes(
      'self_review_rejected',
    ),
  );

  const dirty = sealedReceipt('deterministic_module', { reviewer: reviewer({ cleanContext: false }) });
  const dirtyResult = PE.validateProviderReceipt(dirty, { now: NOW, binding: BINDING });
  assert.equal(dirtyResult.ok, false);
  assert.ok(dirtyResult.reasonCodes.includes('reviewer_not_clean_context'));

  const rejected = sealedReceipt('deterministic_module', { reviewer: reviewer({ verdict: 'rejected' }) });
  const rejectedResult = PE.validateProviderReceipt(rejected, { now: NOW, binding: BINDING });
  assert.equal(rejectedResult.ok, false);
  assert.equal(rejectedResult.status, 'rejected');
  assert.ok(rejectedResult.reasonCodes.includes('reviewer_rejected'));

  const early = sealedReceipt('deterministic_module', {
    reviewer: reviewer({ reviewedAt: NOW - 5000 }),
  });
  assert.ok(PE.validateProviderReceipt(early, { now: NOW, binding: BINDING }).reasonCodes.includes('reviewed_before_observed'));

  const report = evaluate([{ id: 'need', tier: 'deterministic_module' }], [selfByAgent]);
  assert.equal(report.requirements[0].status, 'rejected');
  assert.equal(report.requirements[0].verified, false);
  assert.ok(report.requirements[0].reasonCodes.includes('self_review_rejected'));
});

test('a fixture receipt can never satisfy a live, packaged, physical or sustained criterion', () => {
  const fixture = sealedReceipt('runtime_fixture');
  assert.equal(PE.validateProviderReceipt(fixture, { now: NOW, binding: BINDING }).ok, true);

  for (const tier of LIVE_AND_ABOVE) {
    const report = evaluate([{ id: `need-${tier}`, tier }], [fixture]);
    assert.equal(report.complete, false, tier);
    assert.equal(report.requirements[0].verified, false, tier);
    assert.equal(report.requirements[0].status, 'pending', tier);
    assert.ok(report.requirements[0].reasonCodes.includes('tier_below_required'), tier);
    assert.ok(report.requirements[0].reasonCodes.includes('fixture_cannot_satisfy_tier'), tier);
    assert.equal(report.tiers[TIERS.indexOf(tier)].status, 'pending', tier);
    assert.ok(report.missingPaths.some((entry) => entry.requirementId === `need-${tier}`), tier);
  }

  // higher tier receipts still satisfy lower tier criteria (rank ladder)
  const live = sealedReceipt('authenticated_live_provider');
  const forLocal = evaluate([{ id: 'need-local', tier: 'real_local_tool' }], [live]);
  assert.equal(forLocal.complete, true);
});

test('a loopback identity provider, local endpoint, stub provider or fixture provenance is not live external', () => {
  const cases = [
    [{ identityProvider: { id: 'loopback-idp', kind: 'loopback' } }, 'loopback_identity_not_external'],
    [{ identityProvider: { id: 'stub-idp', kind: 'stub' } }, 'identity_provider_not_external'],
    [{ endpoint: { host: '127.0.0.1', scheme: 'https' } }, 'non_external_endpoint'],
    [{ endpoint: { host: 'localhost', scheme: 'https' } }, 'non_external_endpoint'],
    [{ endpoint: { host: 'api.openai.com', scheme: 'http' } }, 'insecure_endpoint'],
    [{ provider: 'local-mock-provider' }, 'stub_provider_not_external'],
    [{ provider: 'stub' }, 'stub_provider_not_external'],
    [{ provenance: { source: 'fixture', method: 'x', collectedBy: 'y' } }, 'fixture_provenance_not_live'],
    [{ authenticated: false }, 'not_authenticated'],
    [{ identityProvider: undefined }, 'identity_provider_missing'],
    [{ endpoint: undefined }, 'endpoint_missing'],
  ];
  for (const [overrides, expected] of cases) {
    const receipt = sealedReceipt('authenticated_live_provider', overrides);
    const result = PE.validateProviderReceipt(receipt, { now: NOW, binding: BINDING });
    assert.equal(result.ok, false, expected);
    assert.ok(result.reasonCodes.includes(expected), `${expected} in ${JSON.stringify(result.reasonCodes)}`);
    const report = evaluate([{ id: 'need-live', tier: 'authenticated_live_provider' }], [receipt]);
    assert.equal(report.complete, false, expected);
    assert.equal(report.requirements[0].verified, false, expected);
  }
});

test('packaged desktop and physical device evidence require the matching qualification', () => {
  const packagedNoPkg = sealedReceipt('packaged_desktop', { package: undefined });
  let result = PE.validateProviderReceipt(packagedNoPkg, { now: NOW, binding: BINDING });
  assert.equal(result.ok, false);
  assert.ok(result.reasonCodes.includes('package_evidence_missing'));

  const notInstalled = sealedReceipt('packaged_desktop', {
    package: { buildId: 'build-1', digest: sha('b'), installed: false },
  });
  result = PE.validateProviderReceipt(notInstalled, { now: NOW, binding: BINDING });
  assert.ok(result.reasonCodes.includes('package_not_installed'));

  const badDigest = sealedReceipt('packaged_desktop', {
    package: { buildId: 'build-1', digest: 'sha256:nope', installed: true },
  });
  result = PE.validateProviderReceipt(badDigest, { now: NOW, binding: BINDING });
  assert.ok(result.reasonCodes.includes('package_digest_invalid'));

  const physicalNoDevice = sealedReceipt('physical_device', { device: undefined });
  result = PE.validateProviderReceipt(physicalNoDevice, { now: NOW, binding: BINDING });
  assert.equal(result.ok, false);
  assert.ok(result.reasonCodes.includes('device_evidence_missing'));

  const virtualDevice = sealedReceipt('physical_device', {
    device: { id: 'sim-1', kind: 'virtual' },
  });
  result = PE.validateProviderReceipt(virtualDevice, { now: NOW, binding: BINDING });
  assert.ok(result.reasonCodes.includes('device_not_physical'));

  // a packaged receipt without a physical device cannot reach the physical tier
  const packagedOnly = sealedReceipt('packaged_desktop');
  const report = evaluate([{ id: 'need-physical', tier: 'physical_device' }], [packagedOnly]);
  assert.equal(report.requirements[0].verified, false);
  assert.ok(report.requirements[0].reasonCodes.includes('tier_below_required'));
});

test('sustained evidence requires a long enough real elapsed window', () => {
  const receipt = sealedReceipt('sustained');
  assert.equal(PE.validateProviderReceipt(receipt, { now: NOW, binding: BINDING }).ok, true);

  // default fixture window is one hour long
  const oneHour = evaluate([{ id: 'need-sustained', tier: 'sustained', minSustainedMs: HOUR }], [receipt]);
  assert.equal(oneHour.complete, true);

  const twoHours = evaluate([{ id: 'need-sustained', tier: 'sustained', minSustainedMs: 2 * HOUR }], [receipt]);
  assert.equal(twoHours.complete, false);
  assert.equal(twoHours.requirements[0].verified, false);
  assert.ok(twoHours.requirements[0].reasonCodes.includes('sustained_window_too_short'));

  const direct = PE.validateProviderReceipt(receipt, { now: NOW, binding: BINDING, minSustainedMs: 2 * HOUR });
  assert.equal(direct.ok, false);
  assert.ok(direct.reasonCodes.includes('sustained_window_too_short'));

  const noWindow = sealedReceipt('sustained', { sustained: undefined });
  const noWindowResult = PE.validateProviderReceipt(noWindow, { now: NOW, binding: BINDING });
  assert.equal(noWindowResult.ok, false);
  assert.ok(noWindowResult.reasonCodes.includes('sustained_window_missing'));

  const reversed = sealedReceipt('sustained', {
    sustained: { windowId: 'w', startedAt: NOW - HOUR, endedAt: NOW - 2 * HOUR },
  });
  assert.ok(
    PE.validateProviderReceipt(reversed, { now: NOW, binding: BINDING }).reasonCodes.includes('sustained_window_invalid'),
  );

  const overlapping = sealedReceipt('sustained', {
    sustained: { windowId: 'w', startedAt: NOW - 2 * HOUR, endedAt: NOW + HOUR },
  });
  assert.ok(
    PE.validateProviderReceipt(overlapping, { now: NOW, binding: BINDING }).reasonCodes.includes(
      'sustained_window_after_observation',
    ),
  );
});

/* ------------------------------------------------------------------ */
/* Handoff / two agents / independent review                           */
/* ------------------------------------------------------------------ */

test('two distinct real agents with an actual handoff and independent clean-context reviewer are accepted', () => {
  const fixture = handoffFixture();
  const result = verifyFixture(fixture);
  assert.equal(result.verified, true, JSON.stringify(result.reasonCodes));
  assert.equal(result.status, 'verified');
  assert.deepEqual([...result.reasonCodes], []);
  assert.equal(result.checks.every((check) => check.ok), true);
  assert.ok(result.checks.some((check) => check.id === 'distinct_execution_identity' && check.ok));
  assert.ok(result.checks.some((check) => check.id === 'reviewer_distinct' && check.ok));
  assert.ok(result.checks.some((check) => check.id === 'reviewer_clean_context' && check.ok));
  assert.ok(result.checks.some((check) => check.id === 'handoff_delivered' && check.ok));

  const report = evaluate(
    [{ id: 'two-real-agents', kind: 'agent_handoff', tier: 'authenticated_live_provider', handoffId: 'handoff-1' }],
    fixture.receipts,
    { handoffs: [fixture.handoff] },
  );
  assert.equal(report.complete, true);
  assert.equal(report.requirements[0].verified, true);
  assert.equal(report.handoffs.length, 1);
  assert.equal(report.handoffs[0].verified, true);
  assert.equal(report.counts.verifiedHandoffs, 1);
});

test('two agents sharing an execution identity or an agent identity are not distinct', () => {
  const sameExec = variantHandoff((input, fixture) => {
    input.to.executionId = 'exec-a';
    fixture.receipts[1] = sealedReceipt('authenticated_live_provider', {
      receiptId: 'rcpt-agent-b',
      agentId: 'agent-b',
      executionId: 'exec-a',
      provider: 'anthropic',
      model: 'claude-test',
      accountAlias: 'alias-b',
      artifactHash: sha('c'),
    });
  });
  let result = verifyFixture(sameExec);
  assert.equal(result.verified, false);
  assert.ok(result.reasonCodes.includes('execution_identities_not_distinct'));

  const sameAgent = variantHandoff((input, fixture) => {
    input.to.agentId = 'agent-a';
    fixture.receipts[1] = sealedReceipt('authenticated_live_provider', {
      receiptId: 'rcpt-agent-b',
      agentId: 'agent-a',
      executionId: 'exec-b',
      provider: 'anthropic',
      model: 'claude-test',
      accountAlias: 'alias-b',
      artifactHash: sha('c'),
    });
  });
  result = verifyFixture(sameAgent);
  assert.equal(result.verified, false);
  assert.ok(result.reasonCodes.includes('agents_not_distinct'));
});

test('a handoff must actually be delivered in order and bind the same artifact', () => {
  const notDelivered = variantHandoff((input) => {
    input.delivered = false;
  });
  let result = verifyFixture(notDelivered);
  assert.equal(result.verified, false);
  assert.ok(result.reasonCodes.includes('handoff_not_delivered'));

  const outOfOrder = variantHandoff((input) => {
    input.deliveredAt = input.emittedAt - 1;
  });
  result = verifyFixture(outOfOrder);
  assert.equal(result.verified, false);
  assert.ok(result.reasonCodes.includes('handoff_time_order'));

  const wrongArtifact = variantHandoff((input) => {
    input.artifactHash = sha('d');
  });
  result = verifyFixture(wrongArtifact);
  assert.equal(result.verified, false);
  assert.ok(result.reasonCodes.includes('receipt_party_mismatch'));
});

test('the handoff reviewer must be independent, clean-context, approving and bound to the subject', () => {
  const selfReview = variantHandoff((input) => {
    input.reviewer.id = 'agent-a';
  });
  let result = verifyFixture(selfReview);
  assert.equal(result.verified, false);
  assert.equal(result.status, 'rejected');
  assert.ok(result.reasonCodes.includes('self_review_rejected'));

  const selfByExecution = variantHandoff((input) => {
    input.reviewer.id = 'exec-b';
  });
  result = verifyFixture(selfByExecution);
  assert.equal(result.verified, false);
  assert.ok(result.reasonCodes.includes('self_review_rejected'));

  const dirty = variantHandoff((input) => {
    input.reviewer.cleanContext = false;
  });
  result = verifyFixture(dirty);
  assert.equal(result.verified, false);
  assert.ok(result.reasonCodes.includes('reviewer_not_clean_context'));

  const rejecting = variantHandoff((input) => {
    input.reviewer.verdict = 'rejected';
  });
  result = verifyFixture(rejecting);
  assert.equal(result.verified, false);
  assert.equal(result.status, 'rejected');
  assert.ok(result.reasonCodes.includes('reviewer_rejected'));

  const early = variantHandoff((input) => {
    input.reviewer.reviewedAt = input.acceptedAt - 1;
  });
  result = verifyFixture(early);
  assert.equal(result.verified, false);
  assert.ok(result.reasonCodes.includes('reviewer_time_order'));

  const wrongSubject = variantHandoff((input) => {
    input.reviewer.handoffId = 'other-handoff';
  });
  result = verifyFixture(wrongSubject);
  assert.equal(result.verified, false);
  assert.ok(result.reasonCodes.includes('reviewer_subject_mismatch'));
});

test('a forged or stale-binding handoff is rejected, and executor receipts must be present and qualifying', () => {
  const fixture = handoffFixture();
  const tampered = { ...fixture.handoff, deliveredAt: fixture.handoff.deliveredAt - 10 };
  let result = PE.verifyAgentHandoff(
    { handoff: tampered, receipts: fixture.receipts, binding: BINDING },
    { now: NOW },
  );
  assert.equal(result.verified, false);
  assert.equal(result.status, 'rejected');
  assert.ok(result.reasonCodes.includes('evidence_hash_mismatch'));

  const rebound = variantHandoff((input) => {
    input.binding = { ...BINDING, sourceDigest: 'other-source' };
  });
  result = verifyFixture(rebound);
  assert.equal(result.verified, false);
  assert.equal(result.status, 'stale');
  assert.ok(result.reasonCodes.includes('binding_mismatch'));

  const missingReceipts = PE.verifyAgentHandoff(
    { handoff: fixture.handoff, receipts: [], binding: BINDING },
    { now: NOW },
  );
  assert.equal(missingReceipts.verified, false);
  assert.equal(missingReceipts.status, 'pending');
  assert.ok(missingReceipts.reasonCodes.includes('receipt_missing'));

  const fixtureTier = sealedReceipt('runtime_fixture', {
    receiptId: 'rcpt-agent-b',
    agentId: 'agent-b',
    executionId: 'exec-b',
    provider: 'anthropic',
    model: 'claude-test',
    accountAlias: 'alias-b',
    artifactHash: sha('c'),
  });
  const withFixture = { ...fixture, receipts: [fixture.receipts[0], fixtureTier] };
  result = verifyFixture(withFixture);
  assert.equal(result.verified, false);
  assert.ok(result.reasonCodes.includes('receipt_tier_below_required'));

  const partyMismatch = handoffFixture();
  partyMismatch.receipts[0] = sealedReceipt('authenticated_live_provider', {
    receiptId: 'rcpt-agent-a',
    agentId: 'agent-z',
    executionId: 'exec-a',
    provider: 'openai',
    model: 'gpt-5.2-codex',
    accountAlias: 'alias-a',
    artifactHash: sha('c'),
  });
  result = verifyFixture(partyMismatch);
  assert.equal(result.verified, false);
  assert.ok(result.reasonCodes.includes('receipt_party_mismatch'));
});

test('a handoff requirement without a matching handoff stays pending with a missing path', () => {
  const report = evaluate(
    [{ id: 'two-real-agents', kind: 'agent_handoff', tier: 'authenticated_live_provider', handoffId: 'handoff-404' }],
    [],
    { handoffs: [] },
  );
  assert.equal(report.complete, false);
  assert.equal(report.requirements[0].verified, false);
  assert.equal(report.requirements[0].status, 'pending');
  assert.ok(report.requirements[0].reasonCodes.includes('missing_handoff'));
  assert.ok(report.missingPaths.some((entry) => entry.requirementId === 'two-real-agents'));
  assert.equal(report.unverifiedPaths.length, 1);
});

/* ------------------------------------------------------------------ */
/* Ledger, missing paths, tiers and queries                            */
/* ------------------------------------------------------------------ */

test('missing and unverified paths are listed with their tier, scope and remedy', () => {
  const fixture = handoffFixture();
  const report = evaluate(
    [
      { id: 'need-deterministic', tier: 'deterministic_module' },
      { id: 'need-live', tier: 'authenticated_live_provider', provider: 'openai', scope: 'workspace:demo' },
      { id: 'two-real-agents', kind: 'agent_handoff', handoffId: 'handoff-1' },
      { id: 'optional-note', tier: 'real_local_tool', mandatory: false },
      { id: 'need-packaged', tier: 'packaged_desktop' },
    ],
    [sealedReceipt('deterministic_module'), ...fixture.receipts],
    { handoffs: [fixture.handoff] },
  );

  assert.equal(report.complete, false);
  assert.equal(report.verdict, 'incomplete');
  assert.equal(report.requirements.length, 5);
  assert.deepEqual(
    report.requirements.map((item) => item.id).sort(),
    ['need-deterministic', 'need-live', 'need-packaged', 'optional-note', 'two-real-agents'],
  );

  const byId = Object.fromEntries(report.requirements.map((item) => [item.id, item]));
  assert.equal(byId['need-deterministic'].verified, true);
  assert.equal(byId['need-live'].verified, true);
  assert.equal(byId['two-real-agents'].verified, true);
  // optional real_local_tool has only live receipts... live receipts DO satisfy it by rank
  assert.equal(byId['optional-note'].verified, true);
  assert.equal(byId['need-packaged'].verified, false);
  assert.equal(byId['need-packaged'].status, 'pending');

  // make the optional one genuinely missing by asking for a higher tier than supplied
  const missingOnly = evaluate(
    [
      { id: 'need-live', tier: 'authenticated_live_provider', provider: 'openai', scope: 'workspace:demo' },
      { id: 'need-packaged', tier: 'packaged_desktop' },
      { id: 'need-physical', tier: 'physical_device' },
    ],
    [sealedReceipt('deterministic_module')],
  );
  assert.equal(missingOnly.complete, false);
  assert.deepEqual(
    missingOnly.missingPaths.map((entry) => entry.requirementId).sort(),
    ['need-live', 'need-packaged', 'need-physical'],
  );
  const missingById = Object.fromEntries(missingOnly.missingPaths.map((entry) => [entry.requirementId, entry]));
  for (const entry of missingOnly.missingPaths) {
    assert.match(entry.path, /^providerEvidence\/tier\//);
    assert.equal(typeof entry.remedy, 'string');
    assert.ok(entry.remedy.length > 0);
  }
  // the provider/scope filter matches nothing at all -> no evidence for this exact key
  assert.ok(missingById['need-live'].reasonCodes.includes('missing_evidence'));
  // a deterministic receipt exists but is below the required packaged/physical tier
  assert.ok(missingById['need-packaged'].reasonCodes.includes('tier_below_required'));
  assert.ok(missingById['need-physical'].reasonCodes.includes('tier_below_required'));
  assert.deepEqual(
    missingOnly.unverifiedPaths,
    missingOnly.missingPaths.map((entry) => entry.path),
  );
  assert.equal(missingOnly.counts.mandatoryUnverified, 3);
  assert.equal(missingOnly.counts.verifiedRequirements, 0);
  assert.equal(missingOnly.counts.requirements, 3);
});

test('packaged desktop and physical device requirements with no evidence stay pending', () => {
  const report = evaluate(
    [
      { id: 'packaged', tier: 'packaged_desktop' },
      { id: 'physical', tier: 'physical_device' },
    ],
    [],
  );
  assert.equal(report.complete, false);
  for (const requirement of report.requirements) {
    assert.equal(requirement.status, 'pending');
    assert.equal(requirement.verified, false);
    assert.deepEqual([...requirement.reasonCodes], ['missing_evidence']);
  }
  const packaged = report.tiers.find((tier) => tier.tier === 'packaged_desktop');
  const physical = report.tiers.find((tier) => tier.tier === 'physical_device');
  assert.equal(packaged.status, 'pending');
  assert.equal(packaged.validReceiptCount, 0);
  assert.equal(physical.status, 'pending');
  assert.equal(physical.validReceiptCount, 0);
  assert.equal(report.tiers.find((tier) => tier.tier === 'deterministic_module').status, 'not_required');
});

test('queryProviderEvidence filters by tier, provider, scope, status and kind', () => {
  const liveOpenAi = sealedReceipt('authenticated_live_provider', {
    receiptId: 'rcpt-live-openai',
    provider: 'openai',
    scope: 'workspace:alpha',
  });
  const liveAnthropic = sealedReceipt('authenticated_live_provider', {
    receiptId: 'rcpt-live-anthropic',
    provider: 'anthropic',
    model: 'claude-test',
    scope: 'workspace:beta',
  });
  const det = sealedReceipt('deterministic_module', { receiptId: 'rcpt-det', scope: 'workspace:alpha' });
  const report = evaluate(
    [
      { id: 'req-openai', tier: 'authenticated_live_provider', provider: 'openai', scope: 'workspace:alpha' },
      { id: 'req-beta', tier: 'authenticated_live_provider', provider: 'anthropic', scope: 'workspace:beta' },
      { id: 'req-det', tier: 'deterministic_module' },
      { id: 'req-opt', tier: 'real_local_tool', mandatory: false },
    ],
    [liveOpenAi, liveAnthropic, det],
  );

  const byTier = PE.queryProviderEvidence(report, { tier: 'authenticated_live_provider' });
  assert.deepEqual(byTier.requirements.map((item) => item.id).sort(), ['req-beta', 'req-openai']);
  assert.equal(byTier.receipts.every((item) => item.tier === 'authenticated_live_provider'), true);
  assert.equal(byTier.receiptCount, 2);

  const byProvider = PE.queryProviderEvidence(report, { provider: 'openai' });
  assert.deepEqual(byProvider.requirements.map((item) => item.id), ['req-openai']);
  assert.deepEqual(byProvider.receipts.map((item) => item.receiptId), ['rcpt-live-openai']);

  const byScope = PE.queryProviderEvidence(report, { scope: 'workspace:beta' });
  assert.deepEqual(byScope.requirements.map((item) => item.id), ['req-beta']);

  const verified = PE.queryProviderEvidence(report, { status: 'verified' });
  assert.ok(verified.requirements.length > 0);
  assert.equal(verified.requirements.every((item) => item.verified), true);

  const optional = PE.queryProviderEvidence(report, { mandatory: false });
  assert.deepEqual(optional.requirements.map((item) => item.id), ['req-opt']);

  const byMinTier = PE.queryProviderEvidence(report, { minTier: 'authenticated_live_provider' });
  assert.equal(byMinTier.requirements.every((item) => PE.PROVIDER_EVIDENCE_TIER_RANK[item.tier] >= 3), true);

  const byKind = PE.queryProviderEvidence(report, { kind: 'agent_handoff' });
  assert.equal(byKind.requirementCount, 0);

  assert.throws(() => PE.queryProviderEvidence(report, { nonsense: true }), /unknown field/);
  assert.throws(() => PE.queryProviderEvidence({ schema: 'not-the-ledger' }, {}), /not a provider evidence ledger/);
});

test('queryProviderEvidence answers expiry questions at a supplied time', () => {
  const short = sealedReceipt('deterministic_module', {
    receiptId: 'rcpt-short',
    expiresAt: NOW + HOUR,
  });
  const long = sealedReceipt('deterministic_module', {
    receiptId: 'rcpt-long',
    expiresAt: NOW + 10 * HOUR,
  });
  const report = evaluate([{ id: 'need-det', tier: 'deterministic_module' }], [short, long]);

  const atTwoHours = NOW + 2 * HOUR;
  const expired = PE.queryProviderEvidence(report, { expired: true, at: atTwoHours });
  assert.deepEqual(expired.receipts.map((item) => item.receiptId), ['rcpt-short']);
  assert.equal(expired.at, atTwoHours);

  const live = PE.queryProviderEvidence(report, { expired: false, at: atTwoHours });
  assert.deepEqual(live.receipts.map((item) => item.receiptId), ['rcpt-long']);

  const before = PE.queryProviderEvidence(report, { expiresBefore: NOW + 2 * HOUR });
  assert.deepEqual(before.receipts.map((item) => item.receiptId), ['rcpt-short']);

  const after = PE.queryProviderEvidence(report, { expiresAfter: NOW + 2 * HOUR });
  assert.deepEqual(after.receipts.map((item) => item.receiptId), ['rcpt-long']);

  // the report was evaluated at NOW, so nothing is expired yet at the default time
  assert.equal(PE.queryProviderEvidence(report, { expired: true }).receiptCount, 0);
});

test('ledger evaluation is deterministic, order independent, frozen and leaves inputs untouched', () => {
  const fixture = handoffFixture();
  const requirements = [
    { id: 'det', tier: 'deterministic_module' },
    { id: 'live', tier: 'authenticated_live_provider', provider: 'openai' },
    { id: 'handoff', kind: 'agent_handoff', handoffId: 'handoff-1' },
  ];
  const receipts = [sealedReceipt('deterministic_module'), ...fixture.receipts];
  const inputA = ledgerInput(requirements, receipts, { handoffs: [fixture.handoff] });
  const snapshot = JSON.stringify(inputA);

  const reportA = PE.evaluateProviderEvidence(inputA, { now: NOW });
  assert.equal(JSON.stringify(inputA), snapshot, 'input is not mutated');
  assert.equal(Object.isFrozen(reportA), true);
  assert.equal(Object.isFrozen(reportA.requirements), true);
  assert.equal(Object.isFrozen(reportA.requirements[0]), true);

  const inputB = ledgerInput([...requirements].reverse(), [...receipts].reverse(), { handoffs: [fixture.handoff] });
  const reportB = PE.evaluateProviderEvidence(inputB, { now: NOW });
  assert.deepEqual(reportA, reportB);
  assert.equal(reportA.reportDigest, reportB.reportDigest);

  const { reportDigest, ...body } = reportA;
  assert.equal(reportDigest, sha256Json(body));
  assert.match(reportDigest, /^sha256:[0-9a-f]{64}$/);

  // a different injected clock changes evaluatedAt and the digest
  const later = PE.evaluateProviderEvidence(inputA, { now: NOW + 1 });
  assert.notEqual(later.reportDigest, reportA.reportDigest);
  assert.equal(later.evaluatedAt, NOW + 1);
});

test('pure core never reads a wall clock or uses randomness and imports only node:crypto', () => {
  const fixture = handoffFixture();
  const frozen = (() => {
    const deep = (value) => {
      if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const key of Object.keys(value)) deep(value[key]);
      }
      return value;
    };
    return deep(
      ledgerInput([{ id: 'det', tier: 'deterministic_module' }], [sealedReceipt('deterministic_module')], {
        handoffs: [fixture.handoff],
      }),
    );
  })();

  const originalNow = Date.now;
  const originalRandom = Math.random;
  let wallCalls = 0;
  let randomCalls = 0;
  Date.now = () => {
    wallCalls += 1;
    return originalNow();
  };
  Math.random = () => {
    randomCalls += 1;
    return originalRandom();
  };
  try {
    const report = PE.evaluateProviderEvidence(frozen, { now: NOW });
    assert.equal(report.complete, true);
    const receipt = PE.sealProviderReceipt(
      tierReceipt('deterministic_module', { receiptId: 'rcpt-frozen' }),
      { now: NOW },
    );
    assert.match(receipt.evidenceHash, /^sha256:/);
  } finally {
    Date.now = originalNow;
    Math.random = originalRandom;
  }
  assert.equal(wallCalls, 0);
  assert.equal(randomCalls, 0);

  // exactly one clock read when a clock function is injected
  let clockCalls = 0;
  const report = PE.evaluateProviderEvidence(frozen, {
    clock: () => {
      clockCalls += 1;
      return NOW;
    },
  });
  assert.equal(report.complete, true);
  assert.equal(clockCalls, 1);

  const source = readFileSync(fileURLToPath(new URL('../src/providerEvidence.js', import.meta.url)), 'utf8');
  assert.equal(source.includes('Date.now('), false, 'module must not read Date.now()');
  assert.equal(source.includes('Math.random('), false, 'module must not use Math.random()');
  assert.equal(source.includes('new Date('), false, 'module must not construct dates from the wall clock');
  assert.equal(source.includes('fetch('), false);
  assert.equal(source.includes("from 'node:fs'"), false);
  assert.equal(source.includes("from 'node:http'"), false);
  assert.equal(source.includes("from 'node:net'"), false);
  assert.equal(source.includes("from 'node:child_process'"), false);
  assert.equal(source.includes('require('), false);
  const imports = [...source.matchAll(/from '([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(imports, ['node:crypto']);
});

test('a missing clock is rejected; the configured ledger wrapper injects one and is stateless', () => {
  const receiptInput = tierReceipt('deterministic_module');
  assert.throws(
    () => PE.sealProviderReceipt(receiptInput),
    (error) => error.code === 'providerEvidence/missing-clock',
  );
  assert.throws(
    () => PE.evaluateProviderEvidence({ requirements: [], receipts: [], binding: BINDING }),
    (error) => error.code === 'providerEvidence/missing-clock',
  );
  assert.throws(
    () => PE.createProviderEvidenceLedger({}),
    (error) => error.code === 'providerEvidence/missing-clock',
  );

  let tick = NOW;
  const ledger = PE.createProviderEvidenceLedger({ clock: () => tick });
  assert.equal(Object.isFrozen(ledger), true);
  const receipt = ledger.sealReceipt(tierReceipt('deterministic_module', { receiptId: 'rcpt-wrapper' }));
  assert.equal(receipt.observedAt, NOW - 1000);
  const first = ledger.evaluate({
    requirements: [{ id: 'det', tier: 'deterministic_module' }],
    receipts: [receipt],
    binding: BINDING,
  });
  assert.equal(first.complete, true);
  assert.equal(first.evaluatedAt, NOW);

  // the wrapper holds no state: advancing the injected clock changes expiry
  tick = receipt.expiresAt;
  const second = ledger.evaluate({
    requirements: [{ id: 'det', tier: 'deterministic_module' }],
    receipts: [receipt],
    binding: BINDING,
  });
  assert.equal(second.evaluatedAt, tick);
  assert.equal(second.requirements[0].status, 'expired');
  assert.equal(second.complete, false);
  // the same call with the original clock value still verifies (no persisted state)
  tick = NOW;
  assert.equal(
    ledger.evaluate({
      requirements: [{ id: 'det', tier: 'deterministic_module' }],
      receipts: [receipt],
      binding: BINDING,
    }).complete,
    true,
  );

  const validated = ledger.validateReceipt(receipt, { binding: BINDING });
  assert.equal(validated.ok, true);
  const queried = ledger.query(first, { tier: 'deterministic_module' });
  assert.equal(queried.requirementCount, 1);
});

test('credential-like fields and secret-looking values are refused in receipts', () => {
  const leakyKey = tierReceipt('deterministic_module');
  leakyKey.provenance = { ...leakyKey.provenance, accessToken: 'redacted-but-present' };
  assert.throws(
    () => PE.sealProviderReceipt(leakyKey, { now: NOW }),
    (error) => error.code === 'providerEvidence/secret-field-forbidden',
  );

  const secretValue = ['sk', '-', 'a'.repeat(40)].join('');
  const leakyValue = tierReceipt('deterministic_module', { notes: `token ${secretValue}` });
  assert.throws(
    () => PE.sealProviderReceipt(leakyValue, { now: NOW }),
    (error) => error.code === 'providerEvidence/secret-like-value',
  );

  // a normal alias and redacted action are accepted
  const ok = PE.sealProviderReceipt(tierReceipt('deterministic_module'), { now: NOW });
  assert.equal(ok.accountAlias, 'local-test-alias');
  assert.equal(PE.validateProviderReceipt(ok, { now: NOW, binding: BINDING }).ok, true);
});

test('unknown fields, duplicate ids and malformed requirements fail closed', () => {
  const receipt = sealedReceipt('deterministic_module');
  assert.throws(
    () => PE.sealProviderReceipt({ ...tierReceipt('deterministic_module'), extra: true }, { now: NOW }),
    /unknown field/,
  );
  assert.throws(
    () => PE.sealProviderReceipt({ ...receipt }, { now: NOW }),
    (error) => error.code === 'providerEvidence/seal-input-has-evidence-hash',
  );
  assert.throws(
    () =>
      PE.evaluateProviderEvidence(
        {
          requirements: [
            { id: 'dup', tier: 'deterministic_module' },
            { id: 'dup', tier: 'runtime_fixture' },
          ],
          receipts: [],
          binding: BINDING,
        },
        { now: NOW },
      ),
    (error) => error.code === 'providerEvidence/duplicate-requirement-id',
  );
  assert.throws(
    () =>
      PE.evaluateProviderEvidence(
        {
          requirements: [],
          receipts: [receipt, receipt],
          binding: BINDING,
        },
        { now: NOW },
      ),
    (error) => error.code === 'providerEvidence/duplicate-receipt-id',
  );
  assert.throws(
    () =>
      PE.evaluateProviderEvidence(
        { requirements: [{ id: 'no-tier' }], receipts: [], binding: BINDING },
        { now: NOW },
      ),
    /tier is required/,
  );
  assert.throws(
    () =>
      PE.evaluateProviderEvidence(
        { requirements: [{ id: 'no-handoff', kind: 'agent_handoff' }], receipts: [], binding: BINDING },
        { now: NOW },
      ),
    /handoffId is required/,
  );
  assert.throws(
    () => PE.evaluateProviderEvidence({ requirements: [], receipts: [], binding: BINDING, bogus: 1 }, { now: NOW }),
    /unknown field/,
  );

  // structural problems in a supplied receipt are returned, not thrown
  const invalid = PE.validateProviderReceipt({ ...receipt, extra: true }, { now: NOW, binding: BINDING });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.status, 'invalid');
  assert.deepEqual([...invalid.reasonCodes], ['invalid_input']);
});

test('report verdict is complete only when every mandatory requirement is verified', () => {
  const report = evaluate(
    [
      { id: 'a', tier: 'deterministic_module' },
      { id: 'b', tier: 'deterministic_module', mandatory: false },
    ],
    [sealedReceipt('deterministic_module')],
  );
  assert.equal(report.complete, true);
  assert.equal(report.verdict, 'complete');
  assert.equal(report.counts.mandatoryUnverified, 0);
  assert.equal(report.counts.optionalRequirements, 1);

  const unverifiedOptional = evaluate(
    [
      { id: 'a', tier: 'deterministic_module' },
      { id: 'b', tier: 'authenticated_live_provider', mandatory: false },
    ],
    [sealedReceipt('deterministic_module')],
  );
  assert.equal(unverifiedOptional.complete, true, 'an optional unverified requirement does not block');
  assert.equal(unverifiedOptional.counts.unverifiedRequirements, 1);
  assert.equal(unverifiedOptional.unverifiedPaths.length, 1);

  const empty = evaluate([], []);
  assert.equal(empty.complete, false);
  assert.equal(empty.verdict, 'incomplete');
  assert.equal(empty.counts.requirements, 0);
});
