import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EGRESS_STATE_SCHEMA,
  EGRESS_APPROVAL_SCHEMA,
  EGRESS_DECISION_SCHEMA,
  EGRESS_LEDGER_ENTRY_SCHEMA,
  EGRESS_CLASSIFICATIONS,
  EGRESS_CLASSIFICATION_RANK,
  EGRESS_LOCAL_ONLY_CLASSIFICATIONS,
  EGRESS_SOURCE_KINDS,
  EGRESS_SOURCE_TYPES,
  EGRESS_OUTBOUND_CHANNELS,
  EGRESS_APPROVAL_BASES,
  EGRESS_DECISION_CODES,
  EgressPolicyError,
  normalizeClassification,
  classificationRank,
  maxClassification,
  normalizeSource,
  sourceTag,
  effectiveClassification,
  deriveSummarySource,
  applyOwnerResolution,
  normalizeDestination,
  normalizePolicy,
  DEFAULT_EGRESS_POLICY,
  analyzeOperation,
  computeOperationDigest,
  normalizeOperationDigest,
  egressStableStringify,
  redactEgressText,
  redactEgressString,
  createEgressState,
  grantApproval,
  revokeApproval,
  decideOutbound,
  decideDestinationChain,
  recordOutbound,
} from '../src/egressPolicy.js';

const CODES = EGRESS_DECISION_CODES;

const T0 = '2026-12-22T12:00:00.000Z';
const T0_MS = Date.parse(T0);
const at = (offsetMs) => new Date(T0_MS + offsetMs).toISOString();
const MARKER = 'E2B_PRIVATE_DOC_CANARY_4c1d9a7e2f';
const RAW_PROMPT = `Synthetic owner-note body for workspace B. Confidential planning detail. Marker ${MARKER}.`;

const LOCAL = Object.freeze({ id: 'local-ollama', locality: 'local', providerId: 'ollama', region: 'local' });
const REMOTE = Object.freeze({ id: 'remote-alpha', locality: 'remote', providerId: 'provider-alpha', region: 'eu-west-1' });
const REMOTE_2 = Object.freeze({ id: 'remote-beta', locality: 'remote', providerId: 'provider-beta', region: 'us-east-1' });
const ALL_CHANNELS = [...EGRESS_OUTBOUND_CHANNELS];

const LEDGER_KEYS = [
  'schema', 'seq', 'at', 'decision', 'code', 'reason', 'operationId', 'operationDigest',
  'channel', 'classification', 'destination', 'approvedBy', 'approvalId', 'basis', 'quarantined',
].sort();

function assertEgressError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof EgressPolicyError, `expected EgressPolicyError, got ${error}`);
    assert.equal(error.code, `egress_policy/${code}`);
    return true;
  });
}

function policyFor({
  localOnly = false,
  maxClassification = 'public',
  channels = ALL_CHANNELS,
  destination = REMOTE,
} = {}) {
  return {
    localOnly,
    allowedDestinations: [{
      id: destination.id,
      providerId: destination.providerId,
      region: destination.region,
      maxClassification,
      ...(channels === ALL_CHANNELS ? {} : { channels }),
    }],
  };
}

function approve(state, {
  digest,
  destination = REMOTE,
  classification = 'public',
  channels = ['dispatch'],
  atTime = T0,
  expiresAt = at(60_000),
  basis = 'owner_explicit_authorization',
  approvedBy = 'owner',
} = {}) {
  return grantApproval(state, {
    now: atTime,
    basis,
    approvedBy,
    operationDigest: digest,
    classification,
    destination,
    channels,
    expiresAt,
  });
}

function publicOperation({
  content = RAW_PROMPT,
  operationId = 'op-1',
  classification = 'public',
} = {}) {
  return {
    id: operationId,
    digest: computeOperationDigest({ operationId, classification, content }),
    promptRevision: { id: 'rev-1', classification },
    content,
  };
}

test('classification levels: canonical normalization, ascending rank and unknown as the fail-closed maximum', () => {
  assert.deepEqual([...EGRESS_CLASSIFICATIONS], ['public', 'internal', 'confidential', 'highly_confidential', 'unknown']);
  for (let i = 1; i < EGRESS_CLASSIFICATIONS.length; i += 1) {
    assert.ok(EGRESS_CLASSIFICATION_RANK[EGRESS_CLASSIFICATIONS[i]]
      > EGRESS_CLASSIFICATION_RANK[EGRESS_CLASSIFICATIONS[i - 1]]);
  }
  assert.equal(normalizeClassification('HIGHLY_CONFIDENTIAL'), 'highly_confidential');
  assert.equal(classificationRank('confidential'), 2);
  assert.equal(maxClassification(['public', 'internal', 'confidential']).level, 'confidential');
  assert.equal(maxClassification(['public', 'unknown']).level, 'unknown');
  assert.equal(maxClassification([]).level, 'unknown');

  const empty = effectiveClassification([]);
  assert.equal(empty.level, 'unknown');
  assert.equal(empty.quarantined, true);
  assert.equal(empty.localOnly, true);
  assert.equal(empty.sourceCount, 0);

  assertEgressError(() => normalizeClassification('secret'), 'invalid_classification');
  assertEgressError(() => normalizeClassification(''), 'invalid_classification');
  assertEgressError(() => maxClassification('public'), 'invalid_classification');
  assert.ok(EGRESS_LOCAL_ONLY_CLASSIFICATIONS.includes('confidential'));
  assert.ok(EGRESS_LOCAL_ONLY_CLASSIFICATIONS.includes('unknown'));
  assert.ok(!EGRESS_LOCAL_ONLY_CLASSIFICATIONS.includes('public'));
  assert.ok(Object.isFrozen(EGRESS_CLASSIFICATIONS));
  assert.ok(Object.isFrozen(EGRESS_CLASSIFICATION_RANK));
});

test('source tags and effective classification = max over prompt revision, retrieved memory, context entries, attachments, derived summaries and reviewer handoffs', () => {
  const digest = 'sha256:' + 'a'.repeat(64);
  const analyzed = analyzeOperation({
    id: 'op-tags',
    digest,
    promptRevision: { id: 'rev-7', classification: 'internal', sourceType: 'owner' },
    retrievedMemory: { id: 'mem-1', classification: 'public', sourceType: 'file', tags: ['retrieved'] },
    contextEntries: [{ id: 'ctx-1', classification: 'confidential' }],
    attachments: [{ id: 'att-1', classification: 'internal', sourceType: 'file' }],
    derivedSummaries: [{ id: 'sum-1', classification: 'internal' }],
    reviewerHandoffs: [{ id: 'handoff-1', classification: 'highly_confidential', sourceType: 'reviewer' }],
  });

  assert.equal(analyzed.classification.level, 'highly_confidential');
  assert.equal(analyzed.classification.rank, 3);
  assert.deepEqual(analyzed.classification.counts, {
    public: 1, internal: 3, confidential: 1, highly_confidential: 1, unknown: 0,
  });
  assert.equal(analyzed.classification.sourceCount, 6);
  assert.deepEqual(analyzed.classification.contributors.map((c) => c.tag), ['reviewer_handoff:handoff-1']);
  assert.deepEqual(analyzed.classification.tags, [
    'prompt_revision:rev-7',
    'retrieved_memory:mem-1',
    'context_entry:ctx-1',
    'attachment:att-1',
    'derived_summary:sum-1',
    'reviewer_handoff:handoff-1',
  ]);
  assert.equal(analyzed.classification.localOnly, true);
  assert.equal(analyzed.classification.quarantined, false);

  const revision = analyzed.sources.find((source) => source.id === 'rev-7');
  assert.equal(revision.kind, 'prompt_revision');
  assert.equal(revision.tag, 'prompt_revision:rev-7');
  assert.equal(sourceTag({ id: 'att-1', kind: 'attachment', classification: 'public' }), 'attachment:att-1');
  assert.deepEqual(analyzed.sources.find((source) => source.id === 'mem-1').tags, ['retrieved']);
  assert.ok(EGRESS_SOURCE_KINDS.includes('prompt_revision'));
  assert.ok(EGRESS_SOURCE_KINDS.includes('reviewer_handoff'));
  assert.ok(EGRESS_SOURCE_TYPES.includes('reviewer'));

  // a missing classification is unknown (quarantine), never public
  const missing = normalizeSource({ id: 'gap-1', kind: 'attachment' });
  assert.equal(missing.classification, 'unknown');
  assert.equal(missing.classificationBasis, 'unknown');
  assert.equal(analyzeOperation({ id: 'op-gap', digest, attachments: [{ id: 'gap-1' }] }).classification.level, 'unknown');

  // an explicit operation-level dataClass participates in the maximum
  const declared = analyzeOperation({
    id: 'op-dc',
    digest,
    dataClass: 'internal',
    promptRevision: { id: 'rev-x', classification: 'public' },
  });
  assert.equal(declared.classification.level, 'internal');
  assert.equal(declared.classification.declared, 'internal');
  assert.ok(declared.classification.contributors.some((c) => c.tag === 'operation:declared_classification'));

  // raw-content style fields are rejected on a source descriptor
  assertEgressError(() => normalizeSource({ id: 'bad', kind: 'attachment', classification: 'public', content: 'raw' }), 'invalid_source');
  assertEgressError(() => normalizeSource({ id: 'bad', kind: 'not_a_kind', classification: 'public' }), 'invalid_source');
  assertEgressError(() => normalizeSource({ id: '', kind: 'attachment' }), 'invalid_id');
  assertEgressError(() => analyzeOperation({ id: 'op-x', digest, rawPrompt: RAW_PROMPT }), 'invalid_operation');
  assertEgressError(() => analyzeOperation({
    id: 'op-dup', digest, promptRevision: [{ id: 'same', classification: 'public' }], attachments: [{ id: 'same', classification: 'public' }],
  }), 'duplicate_source');
});

test('a derived summary and retrieval can never lower the maximum classification', () => {
  const confidentialSource = {
    id: 'mem-secret', kind: 'retrieved_memory', classification: 'confidential', sourceType: 'file',
  };
  const summaryDeclaredLower = normalizeSource({
    id: 'sum-1', kind: 'derived_summary', classification: 'internal', derivedFrom: [confidentialSource],
  });
  assert.equal(summaryDeclaredLower.classification, 'confidential');
  assert.equal(summaryDeclaredLower.classificationRaised, true);
  assert.equal(summaryDeclaredLower.classificationBasis, 'inherited');
  assert.deepEqual(summaryDeclaredLower.derivedFrom.map((s) => s.id), ['mem-secret']);

  const summary = deriveSummarySource({ id: 'sum-2', derivedFrom: [confidentialSource] });
  assert.equal(summary.classification, 'confidential');
  assert.equal(summary.classificationBasis, 'inherited');

  const digest = 'sha256:' + 'b'.repeat(64);
  const analyzed = analyzeOperation({
    id: 'op-summary',
    digest,
    promptRevision: { id: 'rev-1', classification: 'internal' },
    retrievedMemory: [confidentialSource],
    derivedSummaries: [summaryDeclaredLower],
  });
  assert.equal(analyzed.classification.level, 'confidential');
  assert.equal(analyzed.classification.localOnly, true);
  assert.ok(analyzed.classification.contributors.some((c) => c.tag === 'derived_summary:sum-1'));
  assert.ok(analyzed.classification.contributors.some((c) => c.tag === 'retrieved_memory:mem-secret'));

  // a summary may raise the class, but never lower it
  const raised = deriveSummarySource({
    id: 'sum-3', classification: 'highly_confidential', derivedFrom: [confidentialSource],
  });
  assert.equal(raised.classification, 'highly_confidential');

  assertEgressError(() => deriveSummarySource({ id: 'sum-4', derivedFrom: [] }), 'invalid_source');
});

test('unknown classification is quarantined from every remote channel and only an owner resolution unblocks it', () => {
  const unknownSource = { id: 'att-unknown', kind: 'attachment', classification: 'unknown', sourceType: 'file' };
  const operation = {
    id: 'op-unknown',
    digest: 'sha256:' + 'c'.repeat(64),
    promptRevision: { id: 'rev-1', classification: 'public' },
    attachments: [unknownSource],
  };
  let st = createEgressState();

  const local = decideOutbound(st, { now: T0, destination: LOCAL, operation, policy: policyFor() });
  assert.equal(local.decision, 'allow');
  assert.equal(local.code, CODES.ALLOW_LOCAL_QUARANTINED);
  assert.equal(local.quarantined, true);
  assert.equal(local.classification, 'unknown');

  for (const channel of ALL_CHANNELS) {
    const remote = decideOutbound(st, {
      now: T0,
      destination: REMOTE,
      operation,
      channel,
      policy: policyFor({ maxClassification: 'highly_confidential' }),
    });
    assert.equal(remote.decision, 'quarantine');
    assert.equal(remote.code, CODES.QUARANTINE_UNKNOWN);
    assert.equal(remote.allowed, false);
    assert.equal(remote.ownerAction, 'resolve_unknown_classification');
  }

  assertEgressError(() => grantApproval(st, {
    now: T0,
    basis: 'owner_explicit_authorization',
    approvedBy: 'owner',
    operationDigest: operation.digest,
    classification: 'unknown',
    destination: REMOTE,
    expiresAt: at(60_000),
  }), 'invalid_approval');

  const resolved = applyOwnerResolution(unknownSource, {
    classification: 'public', resolvedBy: 'owner', resolvedAt: T0, basis: 'owner_attestation',
  });
  assert.equal(resolved.classification, 'public');
  assert.equal(resolved.classificationBasis, 'owner_resolution');
  assert.deepEqual(resolved.resolution, { resolvedBy: 'owner', resolvedAt: T0, basis: 'owner_attestation' });

  assertEgressError(() => applyOwnerResolution(unknownSource, {
    classification: 'public', resolvedBy: 'intern', resolvedAt: T0,
  }), 'owner_required');
  assertEgressError(() => applyOwnerResolution(unknownSource, {
    classification: 'unknown', resolvedBy: 'owner', resolvedAt: T0,
  }), 'invalid_resolution');
  assertEgressError(() => applyOwnerResolution({
    id: 'att-public', kind: 'attachment', classification: 'public',
  }, { classification: 'public', resolvedBy: 'owner', resolvedAt: T0 }), 'source_not_unknown');

  const resolvedOperation = {
    id: 'op-unknown',
    digest: computeOperationDigest({
      operationId: 'op-unknown', classification: 'public', content: 'resolved-content',
    }),
    promptRevision: { id: 'rev-1', classification: 'public' },
    attachments: [resolved],
  };
  st = approve(st, {
    digest: resolvedOperation.digest, classification: 'public', channels: ['dispatch'],
  }).state;
  const allowed = decideOutbound(st, {
    now: T0, destination: REMOTE, operation: resolvedOperation, policy: policyFor(),
  });
  assert.equal(allowed.decision, 'allow');
  assert.equal(allowed.code, CODES.ALLOW_REMOTE_WITH_BASIS);
  assert.equal(allowed.classification, 'public');
  assert.equal(allowed.quarantined, false);
});

test('local destinations are allowed without any approval for every classification', () => {
  const st = createEgressState();
  for (const level of EGRESS_CLASSIFICATIONS) {
    const operation = {
      id: 'op-local', digest: 'sha256:' + 'd'.repeat(64), promptRevision: { id: 'rev-1', classification: level },
    };
    for (const channel of ALL_CHANNELS) {
      const decision = decideOutbound(st, { now: T0, destination: LOCAL, operation, channel });
      assert.equal(decision.decision, 'allow');
      assert.equal(decision.allowed, true);
      assert.equal(decision.classification, level);
      assert.equal(decision.code, level === 'unknown' ? CODES.ALLOW_LOCAL_QUARANTINED : CODES.ALLOW_LOCAL);
      assert.equal(decision.channel, channel);
      assert.equal(decision.destination.id, LOCAL.id);
      assert.equal(decision.basis, null);
      assert.equal(decision.schema, EGRESS_DECISION_SCHEMA);
      assert.ok(Object.isFrozen(decision));
    }
  }
  assert.equal(st.approvals.length, 0);
  assert.equal(st.ledger.length, 0);
});

test('confidential and highly_confidential data can never leave local-only, even with an open policy and a matching approval', () => {
  for (const level of ['confidential', 'highly_confidential']) {
    const operation = {
      id: 'op-conf',
      digest: computeOperationDigest({
        operationId: 'op-conf', classification: level, content: RAW_PROMPT,
      }),
      promptRevision: { id: 'rev-1', classification: 'public' },
      attachments: [{ id: 'att-note', classification: level, sourceType: 'file' }],
      content: RAW_PROMPT,
    };
    const openPolicy = policyFor({ maxClassification: 'highly_confidential' });
    let st = approve(createEgressState(), {
      digest: operation.digest, classification: level, channels: ALL_CHANNELS,
    }).state;
    assert.equal(st.approvals.length, 1);
    for (const channel of ALL_CHANNELS) {
      const decision = decideOutbound(st, {
        now: T0, destination: REMOTE, operation, channel, policy: openPolicy,
      });
      assert.equal(decision.decision, 'deny');
      assert.equal(decision.allowed, false);
      assert.equal(decision.code, CODES.DENY_CLASSIFICATION_REMOTE_PROHIBITED);
      assert.equal(decision.classification, level);
      const recorded = recordOutbound(st, {
        now: T0, destination: REMOTE, operation, channel, policy: openPolicy,
      });
      assert.equal(recorded.entry.decision, 'deny');
      assert.equal(recorded.entry.classification, level);
    }
    const local = decideOutbound(st, { now: T0, destination: LOCAL, operation, policy: openPolicy });
    assert.equal(local.decision, 'allow');
    assert.equal(local.code, CODES.ALLOW_LOCAL);
  }
});

test('a local-only policy denies remote dispatch, retry, fallback, secondary reviewer, telemetry, file preview, tool calls and logs even with an approval', () => {
  const operation = publicOperation({ operationId: 'op-public' });
  const st = approve(createEgressState(), {
    digest: operation.digest, channels: ALL_CHANNELS,
  }).state;
  const localOnlyPolicy = {
    localOnly: true,
    allowedDestinations: [{
      id: REMOTE.id, providerId: REMOTE.providerId, region: REMOTE.region, maxClassification: 'public',
    }],
  };
  for (const channel of ALL_CHANNELS) {
    const decision = decideOutbound(st, {
      now: T0, destination: REMOTE, operation, channel, policy: localOnlyPolicy,
    });
    assert.equal(decision.decision, 'deny');
    assert.equal(decision.code, CODES.DENY_LOCAL_ONLY_POLICY);
    const chain = decideDestinationChain(st, {
      now: T0, operation, policy: localOnlyPolicy, destinations: [REMOTE, REMOTE_2], channel,
    });
    assert.equal(chain.allowed, false);
    assert.equal(chain.selectedIndex, null);
    assert.ok(chain.attempts.every((attempt) => attempt.code === CODES.DENY_LOCAL_ONLY_POLICY));
  }
  // a missing policy is local-only too (fail closed)
  assert.equal(decideOutbound(st, { now: T0, destination: REMOTE, operation }).code, CODES.DENY_LOCAL_ONLY_POLICY);
  assert.equal(normalizePolicy(undefined).localOnly, true);
  assert.equal(DEFAULT_EGRESS_POLICY.localOnly, true);
  assert.equal(decideOutbound(st, { now: T0, destination: LOCAL, operation }).decision, 'allow');
});

test('public remote dispatch is allowed only with an explicit allowlist entry, max classification, channel and approval basis', () => {
  const operation = publicOperation({ operationId: 'op-remote' });
  let st = createEgressState();

  let decision = decideOutbound(st, { now: T0, destination: REMOTE, operation, policy: policyFor() });
  assert.equal(decision.code, CODES.DENY_APPROVAL_REQUIRED);
  assert.equal(decision.ownerAction, 'grant_explicit_authorization');

  st = approve(st, { digest: operation.digest }).state;
  decision = decideOutbound(st, {
    now: T0, destination: REMOTE, operation, policy: { localOnly: false, allowedDestinations: [] },
  });
  assert.equal(decision.code, CODES.DENY_DESTINATION_NOT_ALLOWED);

  const internalOperation = publicOperation({ operationId: 'op-internal', classification: 'internal' });
  let internalState = approve(createEgressState(), {
    digest: internalOperation.digest, classification: 'internal',
  }).state;
  const internalDenied = decideOutbound(internalState, {
    now: T0, destination: REMOTE, operation: internalOperation, policy: policyFor({ maxClassification: 'public' }),
  });
  assert.equal(internalDenied.code, CODES.DENY_CLASSIFICATION_EXCEEDS_DESTINATION);

  const dispatchOnly = policyFor({ channels: ['dispatch'] });
  assert.equal(decideOutbound(st, {
    now: T0, destination: REMOTE, operation, channel: 'telemetry', policy: dispatchOnly,
  }).code, CODES.DENY_CHANNEL_NOT_ALLOWED);

  decision = decideOutbound(st, { now: T0, destination: REMOTE, operation, policy: policyFor() });
  assert.equal(decision.decision, 'allow');
  assert.equal(decision.allowed, true);
  assert.equal(decision.code, CODES.ALLOW_REMOTE_WITH_BASIS);
  assert.equal(decision.basis, 'owner_explicit_authorization');
  assert.equal(decision.approvedBy, 'owner');
  assert.equal(decision.approvalId, 'apr-000001');
  assert.equal(decision.operationDigest, operation.digest);
  assert.deepEqual(decision.destination, {
    id: REMOTE.id, locality: 'remote', providerId: REMOTE.providerId, region: REMOTE.region,
  });
  assert.equal(decision.channel, 'dispatch');
  assert.equal(decision.evaluatedAt, T0);
  assert.ok(EGRESS_APPROVAL_BASES.includes(decision.basis));
});

test('an approval binds the exact operation digest, classification and destination', () => {
  const operation = publicOperation({ operationId: 'op-bind' });
  const policy = {
    localOnly: false,
    allowedDestinations: [
      { id: REMOTE.id, providerId: REMOTE.providerId, region: REMOTE.region, maxClassification: 'internal' },
      { id: REMOTE_2.id, providerId: REMOTE_2.providerId, region: REMOTE_2.region, maxClassification: 'internal' },
    ],
  };
  const st = approve(createEgressState(), { digest: operation.digest }).state;
  assert.equal(decideOutbound(st, { now: T0, destination: REMOTE, operation, policy }).decision, 'allow');

  // no content → the digest itself is taken at face value, so the approval's
  // digest binding is what rejects it
  const otherDigestOperation = { ...operation, digest: 'sha256:' + 'e'.repeat(64), content: undefined };
  assert.equal(decideOutbound(st, {
    now: T0, destination: REMOTE, operation: otherDigestOperation, policy,
  }).code, CODES.DENY_APPROVAL_DIGEST_MISMATCH);

  const changedContent = { ...operation, content: RAW_PROMPT + ' changed' };
  assert.equal(decideOutbound(st, {
    now: T0, destination: REMOTE, operation: changedContent, policy,
  }).code, CODES.DENY_OPERATION_DIGEST_MISMATCH);

  const internalOperation = {
    id: 'op-bind', digest: operation.digest, promptRevision: { id: 'rev-1', classification: 'internal' },
  };
  assert.equal(decideOutbound(st, {
    now: T0, destination: REMOTE, operation: internalOperation, policy,
  }).code, CODES.DENY_APPROVAL_CLASSIFICATION_MISMATCH);

  assert.equal(decideOutbound(st, {
    now: T0, destination: REMOTE_2, operation, policy,
  }).code, CODES.DENY_APPROVAL_DESTINATION_MISMATCH);
});

test('an approval covers only the channels it names', () => {
  const operation = publicOperation();
  const policy = policyFor();
  const st1 = approve(createEgressState(), {
    digest: operation.digest, channels: ['dispatch'],
  }).state;
  assert.equal(decideOutbound(st1, {
    now: T0, destination: REMOTE, operation, policy, channel: 'dispatch',
  }).decision, 'allow');
  assert.equal(decideOutbound(st1, {
    now: T0, destination: REMOTE, operation, policy, channel: 'retry',
  }).code, CODES.DENY_APPROVAL_CHANNEL_MISMATCH);

  const st2 = approve(createEgressState(), {
    digest: operation.digest, channels: ['dispatch', 'retry', 'fallback'],
  }).state;
  for (const channel of ['dispatch', 'retry', 'fallback']) {
    assert.equal(decideOutbound(st2, {
      now: T0, destination: REMOTE, operation, policy, channel,
    }).decision, 'allow');
  }
  assert.equal(decideOutbound(st2, {
    now: T0, destination: REMOTE, operation, policy, channel: 'secondary_reviewer',
  }).code, CODES.DENY_APPROVAL_CHANNEL_MISMATCH);

  assertEgressError(() => approve(createEgressState(), { digest: operation.digest, channels: [] }), 'invalid_channel');
  assertEgressError(() => approve(createEgressState(), { digest: operation.digest, channels: ['made_up'] }), 'invalid_channel');
});

test('approval expiry is enforced at the exact boundary and a past expiry cannot be granted', () => {
  const operation = publicOperation();
  const policy = policyFor();
  const st = approve(createEgressState(), {
    digest: operation.digest, expiresAt: at(1000),
  }).state;

  assert.equal(decideOutbound(st, {
    now: at(999), destination: REMOTE, operation, policy,
  }).decision, 'allow');
  const atBoundary = decideOutbound(st, {
    now: at(1000), destination: REMOTE, operation, policy,
  });
  assert.equal(atBoundary.decision, 'deny');
  assert.equal(atBoundary.code, CODES.DENY_APPROVAL_EXPIRED);
  assert.equal(decideOutbound(st, {
    now: at(1001), destination: REMOTE, operation, policy,
  }).code, CODES.DENY_APPROVAL_EXPIRED);

  assertEgressError(() => approve(createEgressState(), {
    digest: operation.digest, atTime: T0, expiresAt: T0,
  }), 'invalid_approval');
  assertEgressError(() => approve(createEgressState(), {
    digest: operation.digest, atTime: T0, expiresAt: at(-1),
  }), 'invalid_approval');
  assertEgressError(() => grantApproval(createEgressState(), {
    now: T0,
    basis: 'owner_explicit_authorization',
    approvedBy: 'owner',
    operationDigest: operation.digest,
    classification: 'public',
    destination: REMOTE,
    channels: ['dispatch'],
  }), 'invalid_time');

  const future = approve(createEgressState(), {
    digest: operation.digest, atTime: at(5000), expiresAt: at(10_000),
  }).state;
  assert.equal(decideOutbound(future, {
    now: T0, destination: REMOTE, operation, policy,
  }).code, CODES.DENY_APPROVAL_NOT_YET_VALID);
});

test('revoking an approval immediately invalidates it and never rewrites prior ledger entries', () => {
  const operation = publicOperation();
  const policy = policyFor();
  let st = approve(createEgressState(), { digest: operation.digest }).state;

  const allowed = recordOutbound(st, { now: T0, destination: REMOTE, operation, policy });
  assert.equal(allowed.entry.decision, 'allow');
  assert.equal(allowed.entry.seq, 1);
  st = allowed.state;

  const revoked = revokeApproval(st, {
    now: at(2000), approvalId: allowed.decision.approvalId, revokedBy: 'owner', reason: 'owner_revoked',
  });
  assert.equal(revoked.changed, true);
  assert.equal(revoked.approval.revokedAt, at(2000));
  assert.equal(revoked.approval.revokedBy, 'owner');
  assert.equal(revoked.approval.revocationReason, 'owner_revoked');
  assert.notEqual(revoked.state, st);
  assert.equal(st.approvals[0].revokedAt, null);
  st = revoked.state;

  const denied = recordOutbound(st, { now: at(2001), destination: REMOTE, operation, policy });
  assert.equal(denied.decision.code, CODES.DENY_APPROVAL_REVOKED);
  assert.equal(denied.entry.seq, 2);
  assert.equal(denied.state.ledger[0].decision, 'allow');
  assert.deepEqual(denied.state.ledger[0], allowed.entry);

  const again = revokeApproval(denied.state, { now: at(3000), approvalId: revoked.approval.id });
  assert.equal(again.changed, false);
  assert.equal(again.state, denied.state);
  assertEgressError(() => revokeApproval(denied.state, { now: at(3000), approvalId: 'apr-999999' }), 'approval_not_found');
});

test('every channel is evaluated and recorded in a redacted outbound ledger containing no raw prompt or secret marker', () => {
  const operation = publicOperation({ operationId: 'op-ledger' });
  const policy = policyFor();
  let st = approve(createEgressState(), {
    digest: operation.digest, channels: ALL_CHANNELS,
  }).state;

  for (const channel of ALL_CHANNELS) {
    const recorded = recordOutbound(st, {
      now: T0, destination: REMOTE, operation, channel, policy,
    });
    assert.equal(recorded.decision.decision, 'allow');
    st = recorded.state;
  }

  const secretOperation = {
    id: 'op-ledger',
    digest: computeOperationDigest({
      operationId: 'op-ledger', classification: 'confidential', content: RAW_PROMPT,
    }),
    promptRevision: { id: 'rev-secret', classification: 'confidential' },
    content: RAW_PROMPT,
  };
  for (const channel of ALL_CHANNELS) {
    const recorded = recordOutbound(st, {
      now: T0, destination: REMOTE, operation: secretOperation, channel, policy,
    });
    assert.equal(recorded.decision.decision, 'deny');
    assert.equal(recorded.decision.code, CODES.DENY_CLASSIFICATION_REMOTE_PROHIBITED);
    st = recorded.state;
  }

  assert.equal(st.ledger.length, ALL_CHANNELS.length * 2);
  assert.equal(st.ledgerSeq, st.ledger.length);
  st.ledger.forEach((entry, index) => {
    assert.equal(entry.schema, EGRESS_LEDGER_ENTRY_SCHEMA);
    assert.equal(entry.seq, index + 1);
    assert.equal(entry.at, T0);
    assert.deepEqual(Object.keys(entry).sort(), LEDGER_KEYS);
    assert.ok(['allow', 'deny', 'quarantine'].includes(entry.decision));
    assert.equal(entry.destination.id, REMOTE.id);
    assert.equal(entry.destination.locality, 'remote');
    assert.equal(entry.destination.providerId, REMOTE.providerId);
    assert.equal(entry.destination.region, REMOTE.region);
    assert.ok(typeof entry.reason === 'string' && entry.reason.length > 0);
    assert.match(entry.operationDigest, /^sha256:[0-9a-f]{64}$/);
    assert.ok(Object.isFrozen(entry));
  });
  assert.equal(st.ledger[0].classification, 'public');
  assert.equal(st.ledger[0].approvedBy, 'owner');
  assert.equal(st.ledger[0].basis, 'owner_explicit_authorization');
  assert.equal(st.ledger[ALL_CHANNELS.length].classification, 'confidential');
  assert.equal(st.ledger[ALL_CHANNELS.length].approvedBy, null);
  assert.equal(st.ledger[ALL_CHANNELS.length].quarantined, false);

  const serialized = JSON.stringify(st);
  assert.ok(!serialized.includes(MARKER));
  assert.ok(!serialized.includes('Synthetic owner-note body'));
  assert.ok(!serialized.includes('content'));
  assert.ok(!Object.keys(st.ledger[0]).some((key) => /content|prompt|text/i.test(key)));

  // the decision carries no raw content either
  assert.ok(!JSON.stringify(st.ledger).includes('workspace B'));
});

test('redactEgressText deterministically removes explicit markers and common secret shapes', () => {
  const text = `Owner note ${MARKER} repeated ${MARKER}. key sk-abcdefghijklmnopqrstuvwx token ghp_abcdefghijklmnopqrstuvwxyz012345 Password: hunter2hunter2 Bearer abcdefghijklmnopqrstuvwxyz012345`;
  const redacted = redactEgressText(text, { markers: [MARKER] });
  assert.equal(redacted.counts.explicit_marker, 2);
  assert.ok(!redacted.text.includes(MARKER));
  assert.ok(redacted.text.includes('[REDACTED:explicit_marker]'));
  assert.ok(redacted.counts.api_key >= 1);
  assert.ok(redacted.counts.github_token >= 1);
  assert.ok(redacted.counts.assigned_secret >= 1);
  assert.ok(redacted.counts.bearer_token >= 1);
  assert.ok(redacted.text.includes('[REDACTED:api_key]'));
  assert.ok(redacted.text.includes('[REDACTED:github_token]'));
  assert.ok(redacted.text.includes('[REDACTED:assigned_secret]'));
  assert.ok(redacted.text.includes('[REDACTED:bearer_token]'));
  assert.ok(!redacted.text.includes('sk-abcdefghijklmnopqrstuvwx'));
  assert.ok(!redacted.text.includes('ghp_abcdefghijklmnopqrstuvwxyz012345'));
  assert.ok(!redacted.text.includes('hunter2hunter2'));
  assert.ok(!redacted.text.includes('abcdefghijklmnopqrstuvwxyz012345'));
  assert.ok(Array.isArray(redacted.kinds) && redacted.kinds.includes('explicit_marker'));
  assert.ok(Object.isFrozen(redacted));

  const again = redactEgressText(text, { markers: [MARKER] });
  assert.deepEqual(redacted, again);
  assert.equal(redactEgressString('plain public sentence', { markers: [MARKER] }), 'plain public sentence');
  assert.equal(redactEgressText(redacted.text).count, 0);

  const longestFirst = redactEgressText('ABCDEF and ABC', { markers: ['ABC', 'ABCDEF'] });
  assert.equal(longestFirst.text, '[REDACTED:explicit_marker] and [REDACTED:explicit_marker]');
  assert.equal(longestFirst.count, 2);

  assertEgressError(() => redactEgressText(123), 'invalid_argument');
  assertEgressError(() => redactEgressText('x', { markers: [''] }), 'invalid_argument');
});

test('operation digest is canonical, deterministic and binds content, classification and operation id', () => {
  const content = { z: 'last', a: { y: 2, x: 1 }, list: ['b', 'a'] };
  const base = computeOperationDigest({
    operationId: 'op-digest', classification: 'public', content,
  });
  assert.match(base, /^sha256:[0-9a-f]{64}$/);
  assert.equal(computeOperationDigest({
    operationId: 'op-digest',
    classification: 'public',
    content: { a: { x: 1, y: 2 }, list: ['b', 'a'], z: 'last' },
  }), base);
  // destination is bound by the approval record and every decision, not the content digest,
  // so the same digest can be evaluated against an explicit alternative destination
  assert.equal(computeOperationDigest({
    operationId: 'op-digest', destination: REMOTE_2, classification: 'public', content,
  }), base);
  assert.notEqual(computeOperationDigest({
    operationId: 'op-digest', classification: 'public', content: { ...content, z: 'changed' },
  }), base);
  assert.notEqual(computeOperationDigest({
    operationId: 'op-digest-2', classification: 'public', content,
  }), base);
  assert.notEqual(computeOperationDigest({
    operationId: 'op-digest', classification: 'internal', content,
  }), base);
  assert.equal(normalizeOperationDigest(base.toUpperCase()), base);
  assert.equal(normalizeOperationDigest(base.slice(7)), base);
  assertEgressError(() => normalizeOperationDigest('not-a-digest'), 'invalid_digest');
  assertEgressError(() => computeOperationDigest({
    operationId: 'op-digest', classification: 'public',
  }), 'invalid_argument');
  assert.equal(egressStableStringify({ b: 1, a: [{ y: 1, x: 2 }] }), '{"a":[{"x":2,"y":1}],"b":1}');

  const staleOperation = {
    id: 'op-digest',
    digest: base,
    promptRevision: { id: 'rev-1', classification: 'public' },
    content: { ...content, z: 'changed' },
  };
  const decision = decideOutbound(createEgressState(), {
    now: T0, destination: LOCAL, operation: staleOperation,
  });
  assert.equal(decision.decision, 'deny');
  assert.equal(decision.code, CODES.DENY_OPERATION_DIGEST_MISMATCH);
});

test('the module is pure: injected clock only, no wall clock, network, filesystem or randomness', () => {
  const source = readFileSync(new URL('../src/egressPolicy.js', import.meta.url), 'utf8');
  assert.ok(!/\bDate\.now\b/.test(source));
  assert.ok(!/\bnew Date\s*\(\s*\)/.test(source));
  assert.ok(!/\bMath\.random\b/.test(source));
  assert.ok(!/\bsetTimeout\b|\bsetInterval\b/.test(source));
  assert.ok(!/\bfetch\s*\(/.test(source));
  assert.ok(!/node:(fs|net|http|https|dgram|tls|child_process|worker_threads|timers|dns|os)/.test(source));
  assert.ok(!/from\s+['"](fs|net|http|https|child_process|timers)['"]/.test(source));
  const importLines = source.split('\n').filter((line) => /^\s*import\b/.test(line));
  assert.deepEqual(importLines, ["import { createHash } from 'node:crypto';"]);

  const operation = publicOperation();
  assertEgressError(() => decideOutbound(createEgressState(), {
    destination: REMOTE, operation,
  }), 'invalid_time');
  assertEgressError(() => grantApproval(createEgressState(), {
    basis: 'owner_explicit_authorization',
    approvedBy: 'owner',
    operationDigest: operation.digest,
    classification: 'public',
    destination: REMOTE,
    expiresAt: at(60_000),
  }), 'invalid_time');
  assertEgressError(() => revokeApproval(createEgressState(), { approvalId: 'apr-000001' }), 'invalid_time');

  const st = approve(createEgressState(), { digest: operation.digest }).state;
  const request = { now: T0, destination: REMOTE, operation, policy: policyFor() };
  assert.deepEqual(decideOutbound(st, request), decideOutbound(st, request));
  assert.deepEqual(st, approve(createEgressState(), { digest: operation.digest }).state);
});

test('state is immutable, approvals bind basis/digest/classification/destination/channels/expiry, and inputs are never mutated', () => {
  const state = createEgressState();
  assert.equal(state.schema, EGRESS_STATE_SCHEMA);
  assert.deepEqual(state.approvals, []);
  assert.deepEqual(state.ledger, []);
  assert.ok(Object.isFrozen(state));

  const operation = publicOperation();
  const input = {
    now: T0,
    basis: 'owner_explicit_authorization',
    approvedBy: 'owner',
    operationDigest: operation.digest,
    classification: 'public',
    destination: REMOTE,
    channels: ['retry', 'dispatch'],
    expiresAt: at(60_000),
    approvalId: 'apr-custom',
  };
  const before = JSON.stringify(input);
  const { state: next, approval } = grantApproval(state, input);
  assert.equal(JSON.stringify(input), before);
  assert.notEqual(next, state);
  assert.equal(state.approvals.length, 0);
  assert.equal(next.approvals.length, 1);
  assert.ok(Object.isFrozen(next));
  assert.ok(Object.isFrozen(approval));
  assert.equal(approval.id, 'apr-custom');
  assert.equal(approval.schema, EGRESS_APPROVAL_SCHEMA);
  assert.equal(approval.approvalSeq, 1);
  assert.equal(approval.basis, 'owner_explicit_authorization');
  assert.equal(approval.approvedBy, 'owner');
  assert.equal(approval.operationDigest, operation.digest);
  assert.equal(approval.classification, 'public');
  assert.deepEqual(approval.destination, {
    id: REMOTE.id, locality: 'remote', providerId: REMOTE.providerId, region: REMOTE.region,
  });
  assert.deepEqual(approval.channels, ['dispatch', 'retry']);
  assert.equal(approval.grantedAt, T0);
  assert.equal(approval.expiresAt, at(60_000));
  assert.equal(approval.revokedAt, null);

  assertEgressError(() => grantApproval(next, input), 'approval_exists');
  assertEgressError(() => grantApproval(state, { ...input, basis: 'self_declared' }), 'invalid_approval');
  assertEgressError(() => grantApproval(state, { ...input, approvedBy: `owner and ${RAW_PROMPT}` }), 'invalid_id');
  assertEgressError(() => grantApproval(state, { ...input, classification: 'unknown' }), 'invalid_approval');
  assertEgressError(() => grantApproval(state, { ...input, destination: LOCAL }), 'invalid_approval');
  assertEgressError(() => grantApproval(state, {
    ...input, destination: { id: 'r', locality: 'remote' },
  }), 'invalid_destination');
});

test('a fallback is selected only when its own destination, classification policy and approval pass', () => {
  const operation = publicOperation({ operationId: 'op-fallback' });
  const policy = {
    localOnly: false,
    allowedDestinations: [{
      id: REMOTE_2.id, providerId: REMOTE_2.providerId, region: REMOTE_2.region, maxClassification: 'public',
    }],
  };
  const st = approve(createEgressState(), {
    digest: operation.digest, destination: REMOTE_2, channels: ['fallback'],
  }).state;

  const chain = decideDestinationChain(st, {
    now: T0, operation, policy, destinations: [REMOTE, REMOTE_2],
  });
  assert.equal(chain.attempts.length, 2);
  assert.equal(chain.attempts[0].code, CODES.DENY_DESTINATION_NOT_ALLOWED);
  assert.equal(chain.attempts[1].decision, 'allow');
  assert.equal(chain.decision, 'allow');
  assert.equal(chain.allowed, true);
  assert.equal(chain.selectedIndex, 1);
  assert.equal(chain.selectedDestinationId, REMOTE_2.id);

  const noApproval = decideDestinationChain(createEgressState(), {
    now: T0, operation, policy, destinations: [REMOTE, REMOTE_2],
  });
  assert.equal(noApproval.decision, 'deny');
  assert.equal(noApproval.selectedIndex, null);
  assert.equal(noApproval.attempts[1].code, CODES.DENY_APPROVAL_REQUIRED);

  const localOnly = decideDestinationChain(st, {
    now: T0, operation, policy: { localOnly: true }, destinations: [REMOTE, REMOTE_2],
  });
  assert.equal(localOnly.allowed, false);
  assert.equal(localOnly.selectedIndex, null);
  assert.ok(localOnly.attempts.every((attempt) => attempt.decision === 'deny'));

  const secretOperation = {
    id: 'op-fallback',
    digest: computeOperationDigest({
      operationId: 'op-fallback', classification: 'confidential', content: RAW_PROMPT,
    }),
    promptRevision: { id: 'rev-1', classification: 'confidential' },
    content: RAW_PROMPT,
  };
  const secretChain = decideDestinationChain(st, {
    now: T0,
    operation: secretOperation,
    policy: {
      localOnly: false,
      allowedDestinations: [{
        id: REMOTE_2.id, providerId: REMOTE_2.providerId, region: REMOTE_2.region, maxClassification: 'highly_confidential',
      }],
    },
    destinations: [REMOTE_2],
  });
  assert.equal(secretChain.decision, 'deny');
  assert.equal(secretChain.allowed, false);
  assert.equal(secretChain.attempts[0].code, CODES.DENY_CLASSIFICATION_REMOTE_PROHIBITED);

  const unknownOperation = {
    id: 'op-fallback',
    digest: 'sha256:' + 'f'.repeat(64),
    attachments: [{ id: 'a-1', classification: 'unknown' }],
  };
  const quarantined = decideDestinationChain(st, {
    now: T0, operation: unknownOperation, policy, destinations: [REMOTE, REMOTE_2],
  });
  assert.equal(quarantined.decision, 'quarantine');
  assert.equal(quarantined.allowed, false);
  assert.equal(quarantined.selectedIndex, null);

  assertEgressError(() => decideDestinationChain(st, {
    now: T0, operation, policy, destinations: [],
  }), 'invalid_request');
});

test('remote destinations require explicit providerId and region; fallback metadata never authorises its own route', () => {
  assertEgressError(() => normalizeDestination({ id: 'r', locality: 'remote' }), 'invalid_destination');
  assertEgressError(() => normalizeDestination({
    id: 'r', locality: 'remote', providerId: 'p',
  }), 'invalid_destination');
  assertEgressError(() => normalizeDestination({
    id: 'r', locality: 'remote', region: 'eu',
  }), 'invalid_destination');
  assertEgressError(() => normalizeDestination({
    id: 'r', locality: 'remote', providerId: 'p', region: 'eu', extra: true,
  }), 'invalid_destination');
  assertEgressError(() => normalizeDestination({ id: 'r', locality: 'other' }), 'invalid_destination');

  const primary = normalizeDestination({
    ...REMOTE,
    fallback: [{ id: 'backup', locality: 'remote', providerId: 'provider-backup', region: 'us-east-1' }],
  });
  assert.deepEqual(primary.fallback.map((entry) => entry.id), ['backup']);
  assert.equal(primary.fallback[0].providerId, 'provider-backup');
  assert.ok(Object.isFrozen(primary.fallback[0]));

  const operation = publicOperation({ operationId: 'op-fb' });
  const st = approve(createEgressState(), { digest: operation.digest }).state;
  const policy = policyFor();
  assert.equal(decideOutbound(st, {
    now: T0, destination: primary, operation, policy,
  }).decision, 'allow');
  const fallbackDecision = decideOutbound(st, {
    now: T0, destination: primary.fallback[0], operation, channel: 'fallback', policy,
  });
  assert.equal(fallbackDecision.decision, 'deny');
  assert.equal(fallbackDecision.code, CODES.DENY_DESTINATION_NOT_ALLOWED);

  assert.equal(normalizePolicy({}).localOnly, true);
  assertEgressError(() => normalizePolicy({ localOnly: 'yes' }), 'invalid_policy');
  assertEgressError(() => normalizePolicy({
    allowedDestinations: [{ providerId: 'p' }],
  }), 'invalid_destination');
  assertEgressError(() => normalizePolicy({
    allowedDestinations: [{ providerId: 'p', region: 'r', maxClassification: 'unknown' }],
  }), 'invalid_policy');
  assertEgressError(() => normalizePolicy({
    allowedDestinations: [{ providerId: 'p', region: 'r', channels: [] }],
  }), 'invalid_channel');
});
