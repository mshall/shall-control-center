import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CONTEXT_QUALITY_SCHEMA,
  CONTEXT_QUALITY_VERSION,
  CONTEXT_QUALITY_CORRECTION_SCHEMA,
  CONTEXT_QUALITY_STATUSES,
  CONTEXT_QUALITY_TRUST_LEVELS,
  CONTEXT_QUALITY_ACTIONS,
  CONTEXT_QUALITY_EDITABLE_FIELDS,
  DEFAULT_CONTEXT_QUALITY_POLICY,
  ContextQualityError,
  createContextQualityMonitor,
  assessContextQuality,
  contextQualityScopeKey,
  ownerCorrectionDescriptor,
} from '../src/contextQuality.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const daysAgo = (days) => iso(NOW - days * DAY);
const daysFromNow = (days) => iso(NOW + days * DAY);
const NOW_ISO = iso(NOW);
const SCOPE_A = { projectId: 'p1' };
const SCOPE_B = { projectId: 'p2' };

function entry(over = {}) {
  return {
    id: 'e1',
    scope: SCOPE_A,
    topic: 'release-window',
    trust: 'trusted',
    source: { type: 'owner', ref: 'doc-1', status: 'available' },
    updatedAt: daysAgo(5),
    reviewedAt: daysAgo(5),
    expiresAt: null,
    pinned: false,
    authority: 'owner',
    tokenEstimate: 100,
    contentHash: 'hash-a',
    supersedes: [],
    contradicts: [],
    status: 'approved',
    ...over,
  };
}

function assess(entries, extra = {}, options = {}) {
  return assessContextQuality({ entries, ...extra }, { now: NOW, ...options });
}

function uniqueEntry(id, over = {}) {
  return entry({
    id,
    topic: `topic-${id}`,
    contentHash: `hash-${id}`,
    ...over,
  });
}

function assertQualityError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof ContextQualityError, `expected ContextQualityError, got ${error?.name}`);
    assert.equal(error.code, code);
    return true;
  });
}

function snapshot(value) {
  return JSON.stringify(value);
}

test('a clean approved scoped memory entry produces a frozen read-only report with no findings', () => {
  const report = assessContextQuality({ entries: [entry()] }, { now: NOW });

  assert.equal(report.schema, CONTEXT_QUALITY_SCHEMA);
  assert.equal(report.version, CONTEXT_QUALITY_VERSION);
  assert.equal(report.assessedAt, NOW_ISO);
  assert.equal(report.readOnly, true);
  assert.equal(report.autoApply, false);
  assert.match(report.digest, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(report.policy, {
    reviewIntervalDays: 90,
    staleAfterDays: 90,
    lowTrustLevels: ['untrusted', 'low'],
  });
  assert.deepEqual(report.summary.excludedEntries, { deleted: 0, revoked: 0, proposed: 0, excluded: 0 });
  assert.equal(report.summary.entries, 1);
  assert.equal(report.summary.assessedEntries, 1);

  for (const list of [
    'outdated', 'expired', 'missingEvidence', 'superseded', 'staleLowTrust', 'unknownDates',
    'contradictions', 'coverageGaps', 'corrections', 'excluded',
  ]) {
    assert.deepEqual(report[list], [], `${list} should be empty`);
  }
  assert.deepEqual(report.duplicates, { exact: [], near: [], crossScope: [] });
  assert.deepEqual(report.tokenImpact.byScope, [{
    scopeKey: contextQualityScopeKey(SCOPE_A),
    scope: SCOPE_A,
    entryCount: 1,
    tokens: 100,
    activeEntryCount: 1,
    activeTokens: 100,
    expiredTokens: 0,
    flaggedTokens: 0,
    cleanTokens: 100,
    recoverableTokens: 0,
    tokensByIssue: {
      expired: 0, superseded: 0, outdated: 0, stale: 0, low_trust: 0, missing_evidence: 0,
      contradictory: 0, duplicate: 0, near_duplicate: 0, unknown_dates: 0, missing_topic: 0,
    },
    issueCounts: {
      expired: 0, superseded: 0, outdated: 0, stale: 0, low_trust: 0, missing_evidence: 0,
      contradictory: 0, duplicate: 0, near_duplicate: 0, unknown_dates: 0, missing_topic: 0,
    },
    recoverableEntryIds: [],
  }]);
  assert.equal(report.tokenImpact.totals.recoverableTokens, 0);
  assert.equal(report.summary.issueCounts.corrections, 0);
  assert.equal(report.audit[0].action, 'assess_context_quality');
  assert.equal(report.audit[0].autoApply, false);
  assert.equal(report.audit[0].entriesRead, 1);
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.tokenImpact.byScope[0]), true);
  assert.equal(Object.isFrozen(report.tokenImpact.totals.tokensByIssue), true);
  assert.equal(CONTEXT_QUALITY_SCHEMA, 'shall.contextQuality.report.v1');
  assert.equal(CONTEXT_QUALITY_STATUSES.includes('revoked'), true);
});

test('outdated uses review interval, explicit reviewAt and updatedAt fallback; pinned memory is still flagged', () => {
  const entries = [
    entry({ id: 'age', topic: 't-age', contentHash: 'h-age', reviewedAt: daysAgo(100), updatedAt: daysAgo(100) }),
    entry({ id: 'review-at', topic: 't-ra', contentHash: 'h-ra', reviewedAt: daysAgo(5), reviewAt: daysAgo(2) }),
    entry({ id: 'fallback', topic: 't-fb', contentHash: 'h-fb', reviewedAt: undefined, updatedAt: daysAgo(120) }),
    entry({ id: 'short-interval', topic: 't-si', contentHash: 'h-si', reviewedAt: daysAgo(40), reviewIntervalDays: 30 }),
    entry({ id: 'fresh', topic: 't-fresh', contentHash: 'h-fresh', reviewedAt: daysAgo(10) }),
    entry({ id: 'pinned-old', topic: 't-pin', contentHash: 'h-pin', reviewedAt: daysAgo(100), pinned: true }),
    entry({ id: 'future-review', topic: 't-fut', contentHash: 'h-fut', reviewedAt: daysAgo(5), reviewAt: daysFromNow(30) }),
  ];
  const report = assess(entries);

  assert.deepEqual(
    report.outdated.map((item) => item.id),
    ['age', 'fallback', 'pinned-old', 'review-at', 'short-interval'],
  );
  const age = report.outdated.find((item) => item.id === 'age');
  assert.equal(age.ageDays, 100);
  assert.equal(age.overdueDays, 10);
  assert.equal(age.dueAt, daysAgo(10));
  assert.equal(age.reviewBasis, 'reviewedAt');
  assert.equal(age.reviewIntervalDays, 90);
  assert.equal(age.source.ref, 'doc-1');

  const reviewAt = report.outdated.find((item) => item.id === 'review-at');
  assert.equal(reviewAt.reviewBasis, 'reviewAt');
  assert.equal(reviewAt.dueAt, daysAgo(2));
  assert.equal(reviewAt.overdueDays, 2);

  const fallback = report.outdated.find((item) => item.id === 'fallback');
  assert.equal(fallback.reviewBasis, 'updatedAt');
  assert.equal(fallback.ageDays, 120);
  assert.equal(fallback.overdueDays, 30);

  const shortInterval = report.outdated.find((item) => item.id === 'short-interval');
  assert.equal(shortInterval.reviewIntervalDays, 30);
  assert.equal(shortInterval.overdueDays, 10);

  const pinnedOld = report.outdated.find((item) => item.id === 'pinned-old');
  assert.equal(pinnedOld.pinned, true);

  assert.equal(report.outdated.some((item) => item.id === 'fresh'), false);
  assert.equal(report.outdated.some((item) => item.id === 'future-review'), false);
  assert.deepEqual(
    report.staleLowTrust.map((item) => item.id),
    ['age', 'fallback', 'pinned-old', 'review-at', 'short-interval'],
  );
  assert.equal(report.staleLowTrust.every((item) => item.reasons.includes('outdated')), true);
  assert.equal(report.unknownDates.length, 0);

  const reviewCorrection = report.corrections.find((item) => item.entryId === 'age' && item.action === 'review');
  assert.ok(reviewCorrection);
  assert.equal(reviewCorrection.reason, 'review_overdue');
  assert.equal(reviewCorrection.payload.reviewedAt, NOW_ISO);
  assert.equal(reviewCorrection.payload.reviewIntervalDays, 90);
  assert.equal(reviewCorrection.requiresOwnerAction, true);
  assert.equal(reviewCorrection.autoApply, false);
  assert.equal(reviewCorrection.applied, false);
  assert.equal(report.corrections.some((item) => item.entryId === 'fresh'), false);
});

test('expired entries are flagged by date and by status, excluded from active token counts, and never auto-deleted', () => {
  const entries = [
    entry({ id: 'exp-date', topic: 't-ed', contentHash: 'h-ed', expiresAt: daysAgo(1), reviewedAt: daysAgo(500), updatedAt: daysAgo(500), tokenEstimate: 50 }),
    entry({ id: 'exp-status', topic: 't-es', contentHash: 'h-es', status: 'expired', expiresAt: null, tokenEstimate: 30 }),
    entry({ id: 'future', topic: 't-fu', contentHash: 'h-fu', expiresAt: daysFromNow(10), tokenEstimate: 20 }),
    entry({ id: 'no-expiry', topic: 't-ne', contentHash: 'h-ne', expiresAt: null, tokenEstimate: 10 }),
  ];
  const report = assess(entries);

  assert.deepEqual(report.expired.map((item) => item.id), ['exp-date', 'exp-status']);
  const byDate = report.expired.find((item) => item.id === 'exp-date');
  assert.equal(byDate.expiredBy, 'date');
  assert.equal(byDate.expiredDays, 1);
  assert.equal(byDate.expiresAt, daysAgo(1));
  const byStatus = report.expired.find((item) => item.id === 'exp-status');
  assert.equal(byStatus.expiredBy, 'status');
  assert.equal(byStatus.expiredDays, null);
  assert.equal(report.expired.some((item) => item.id === 'future' || item.id === 'no-expiry'), false);

  // Expired entries are not fed into active review/outdated lists.
  assert.equal(report.outdated.length, 0);
  assert.equal(report.staleLowTrust.length, 0);
  assert.equal(report.summary.issueCounts.expired, 2);
  assert.equal(report.tokenImpact.totals.tokens, 110);
  assert.equal(report.tokenImpact.totals.expiredTokens, 80);
  assert.equal(report.tokenImpact.totals.activeTokens, 30);
  assert.equal(report.tokenImpact.totals.recoverableTokens, 80);
  assert.equal(report.tokenImpact.totals.cleanTokens, 30);

  assert.equal(report.corrections.find((item) => item.entryId === 'exp-date').action, 'expire');
  assert.equal(report.corrections.find((item) => item.entryId === 'exp-date').reason, 'entry_expired');
  assert.equal(report.corrections.find((item) => item.entryId === 'exp-status').action, 'delete');
  assert.equal(report.corrections.find((item) => item.entryId === 'exp-status').reason, 'expired_status_entry_retained');
  assert.equal(report.corrections.every((item) => item.applied === false && item.autoApply === false), true);
  assert.equal(entries.find((item) => item.id === 'exp-date').status, 'approved');
  assert.equal(entries.find((item) => item.id === 'exp-status').status, 'expired');
});

test('missing, deleted, revoked and unavailable evidence sources are surfaced with recommended owner edits', () => {
  const entries = [
    uniqueEntry('missing', { source: null }),
    uniqueEntry('source-deleted', { source: { type: 'file', ref: 'spec.md', status: 'deleted' } }),
    uniqueEntry('source-revoked', { source: { type: 'webpage', ref: 'https://example.invalid/x', revoked: true } }),
    uniqueEntry('source-unavailable', { source: { type: 'plugin', ref: 'plugin-7', status: 'unavailable' } }),
    uniqueEntry('available', { source: { type: 'owner', ref: 'ok-doc' } }),
  ];
  const report = assess(entries);

  assert.deepEqual(report.missingEvidence.map((item) => item.id), [
    'missing', 'source-deleted', 'source-revoked', 'source-unavailable',
  ]);
  const reasonById = Object.fromEntries(report.missingEvidence.map((item) => [item.id, item.reason]));
  assert.equal(reasonById.missing, 'missing_source');
  assert.equal(reasonById['source-deleted'], 'source_deleted');
  assert.equal(reasonById['source-revoked'], 'source_revoked');
  assert.equal(reasonById['source-unavailable'], 'source_unavailable');
  assert.equal(report.missingEvidence.find((item) => item.id === 'missing').source, null);
  assert.equal(report.missingEvidence.find((item) => item.id === 'available'), undefined);
  assert.equal(report.summary.issueCounts.missingEvidence, 4);

  for (const id of ['missing', 'source-deleted', 'source-revoked', 'source-unavailable']) {
    const correction = report.corrections.find((item) => item.entryId === id && item.action === 'edit');
    assert.ok(correction, `expected an edit correction for ${id}`);
    assert.equal(correction.reason, reasonById[id]);
    assert.deepEqual(correction.payload.suggestedFields, ['source']);
    assert.equal(correction.autoApply, false);
  }
  assert.equal(report.corrections.some((item) => item.entryId === 'available'), false);
});

test('a current authorised requirement outranks stale pinned memory; dates, sources and priority are reported', () => {
  const entries = [
    entry({
      id: 'stale-memory',
      topic: 'release-window',
      contentHash: 'old-hash',
      trust: 'trusted',
      pinned: true,
      reviewedAt: daysAgo(200),
      updatedAt: daysAgo(200),
      source: { type: 'file', ref: 'legacy-memory.txt' },
      tokenEstimate: 100,
    }),
    entry({
      id: 'fresh-memory',
      topic: 'release-window',
      contentHash: 'new-hash',
      trust: 'reviewed',
      reviewedAt: daysAgo(5),
      source: { type: 'owner', ref: 'memory-note' },
      tokenEstimate: 80,
    }),
  ];
  const requirements = [
    {
      id: 'req-1',
      topic: 'release-window',
      contentHash: 'new-hash',
      source: { type: 'owner', ref: 'owner-decision-42' },
      authorized: true,
      authorizedBy: 'owner',
      authorizedAt: daysAgo(1),
      updatedAt: daysAgo(1),
      expiresAt: null,
    },
    {
      id: 'req-unauthorized',
      topic: 'release-window',
      contentHash: 'another-hash',
      authorized: false,
      source: { type: 'owner', ref: 'nope' },
    },
    {
      id: 'req-expired',
      topic: 'release-window',
      contentHash: 'another-hash',
      authorized: true,
      authorizedBy: 'owner',
      authorizedAt: daysAgo(20),
      expiresAt: daysAgo(1),
      source: { type: 'owner', ref: 'old' },
    },
  ];
  const report = assess(entries, { requirements });

  assert.equal(report.contradictions.length, 1);
  const conflict = report.contradictions[0];
  assert.equal(conflict.kind, 'current_requirement_overrides_memory');
  assert.equal(conflict.priority, 'current_requirement');
  assert.equal(conflict.resolution, 'current_requirement_wins');
  assert.equal(conflict.winnerType, 'current_requirement');
  assert.equal(conflict.winnerId, 'req-1');
  assert.equal(conflict.requirement.id, 'req-1');
  assert.deepEqual(conflict.entries.map((item) => item.id), ['stale-memory']);
  assert.equal(conflict.entries[0].pinned, true);
  assert.equal(conflict.entries[0].outdated, true);
  assert.equal(conflict.entries[0].source.ref, 'legacy-memory.txt');
  assert.equal(conflict.requirement.source.ref, 'owner-decision-42');
  assert.equal(conflict.requirement.authorizedAt, daysAgo(1));
  assert.equal(conflict.entries[0].updatedAt, daysAgo(200));
  assert.equal(conflict.topics.includes('release-window'), true);

  assert.deepEqual(report.currentRequirements.map((item) => item.id), ['req-1']);
  assert.deepEqual(report.ignoredRequirements, [
    { id: 'req-expired', reason: 'expired' },
    { id: 'req-unauthorized', reason: 'not_authorized' },
  ]);
  assert.equal(report.summary.issueCounts.contradictoryEntries, 1);
  assert.equal(report.summary.issueCounts.contradictionGroups, 1);
  assert.equal(report.tokenImpact.byScope[0].tokensByIssue.contradictory, 100);
  assert.equal(report.outdated.some((item) => item.id === 'stale-memory'), true);
  const overrideCorrection = report.corrections.find((item) => (
    item.entryId === 'stale-memory' && item.reason === 'overridden_by_current_requirement'
  ));
  assert.ok(overrideCorrection);
  assert.equal(overrideCorrection.payload.requirementId, 'req-1');
  assert.equal(overrideCorrection.action, 'review');
  // The matching memory entry is not treated as contradictory.
  assert.equal(report.contradictions[0].entries.some((item) => item.id === 'fresh-memory'), false);
});

test('conflicting memories stay unresolved with dates and sources; conflicting current requirements do not pick a winner', () => {
  const memoryReport = assess([
    entry({ id: 'm-a', topic: 'deploy-mode', contentHash: 'hash-a', source: { type: 'file', ref: 'a.md' }, tokenEstimate: 40 }),
    entry({ id: 'm-b', topic: 'deploy-mode', contentHash: 'hash-b', trust: 'reviewed', source: { type: 'email', ref: 'b.eml' }, tokenEstimate: 50, reviewedAt: daysAgo(3) }),
  ]);
  assert.equal(memoryReport.contradictions.length, 1);
  const memoryConflict = memoryReport.contradictions[0];
  assert.equal(memoryConflict.kind, 'memory_conflict');
  assert.equal(memoryConflict.priority, 'owner_review_required');
  assert.equal(memoryConflict.resolution, 'unresolved_owner_review');
  assert.equal(memoryConflict.winnerId, null);
  assert.equal(memoryConflict.winnerType, null);
  assert.equal(memoryConflict.topic, 'deploy-mode');
  assert.deepEqual(memoryConflict.entries.map((item) => item.id), ['m-a', 'm-b']);
  assert.equal(memoryConflict.entries[0].source.ref, 'a.md');
  assert.equal(memoryConflict.entries[1].source.ref, 'b.eml');
  assert.equal(memoryConflict.entries[1].updatedAt, daysAgo(5));
  assert.equal(memoryConflict.entries[1].reviewedAt, daysAgo(3));
  assert.equal(memoryReport.summary.issueCounts.contradictoryEntries, 2);
  assert.equal(memoryReport.tokenImpact.byScope[0].tokensByIssue.contradictory, 90);
  for (const id of ['m-a', 'm-b']) {
    assert.equal(memoryReport.corrections.some((item) => item.entryId === id && item.reason === 'contradictory_topic'), true);
  }

  const requirementReport = assess(
    [entry({ id: 'memory-c', topic: 'launch-date', contentHash: 'hash-m', reviewedAt: daysAgo(3) })],
    {
      requirements: [
        { id: 'req-a', topic: 'launch-date', contentHash: 'hash-a', authorized: true, authorizedBy: 'owner', authorizedAt: daysAgo(2), source: { type: 'owner', ref: 'req-a' } },
        { id: 'req-b', topic: 'launch-date', contentHash: 'hash-b', authorized: true, authorizedBy: 'owner', authorizedAt: daysAgo(1), source: { type: 'owner', ref: 'req-b' } },
      ],
    },
  );
  assert.equal(requirementReport.contradictions.length, 1);
  const requirementConflict = requirementReport.contradictions[0];
  assert.equal(requirementConflict.kind, 'current_requirement_conflict');
  assert.equal(requirementConflict.priority, 'current_requirement');
  assert.equal(requirementConflict.resolution, 'unresolved_owner_review');
  assert.equal(requirementConflict.winnerId, null);
  assert.equal(requirementConflict.winnerType, null);
  assert.deepEqual(requirementConflict.requirements.map((item) => item.id).sort(), ['req-a', 'req-b']);
  assert.deepEqual(requirementConflict.entries.map((item) => item.id), ['memory-c']);
  assert.equal(requirementReport.summary.issueCounts.contradictoryEntries, 1);
  const requirementCorrection = requirementReport.corrections.find((item) => (
    item.entryId === null && item.reason === 'current_requirement_conflict'
  ));
  assert.ok(requirementCorrection);
  assert.deepEqual(requirementCorrection.payload.requirementIds, ['req-a', 'req-b']);
});

test('supersession resolves memory conflict to the newer entry; explicit contradicts links still surface', () => {
  const supersededReport = assess([
    entry({ id: 'old', topic: 'auth-flow', contentHash: 'old-hash', tokenEstimate: 30 }),
    entry({ id: 'new', topic: 'auth-flow', contentHash: 'new-hash', supersedes: ['old'], tokenEstimate: 70 }),
  ]);
  assert.equal(supersededReport.contradictions.length, 0);
  assert.deepEqual(supersededReport.superseded.map((item) => item.id), ['old']);
  assert.deepEqual(supersededReport.superseded[0].supersededBy, ['new']);
  assert.equal(supersededReport.tokenImpact.totals.recoverableTokens, 30);
  assert.equal(supersededReport.tokenImpact.byScope[0].tokensByIssue.superseded, 30);
  const expireCorrection = supersededReport.corrections.find((item) => item.entryId === 'old' && item.action === 'expire');
  assert.ok(expireCorrection);
  assert.equal(expireCorrection.reason, 'superseded_by_active_entry');
  assert.deepEqual(expireCorrection.payload.supersededBy, ['new']);

  const explicitReport = assess([
    entry({ id: 'topic-a', topic: 'deploy', contentHash: 'ha', contradicts: ['topic-b'] }),
    entry({ id: 'topic-b', topic: 'security', contentHash: 'hb' }),
  ]);
  assert.equal(explicitReport.contradictions.length, 1);
  const record = explicitReport.contradictions[0];
  assert.equal(record.kind, 'memory_conflict');
  assert.equal(record.topic, null);
  assert.deepEqual(record.topics, ['deploy', 'security']);
  assert.deepEqual(record.entries.map((item) => item.id), ['topic-a', 'topic-b']);
  for (const id of ['topic-a', 'topic-b']) {
    assert.equal(explicitReport.corrections.some((item) => item.entryId === id && item.reason === 'contradictory_topic'), true);
  }
});

test('duplicate hashes and near-duplicate topics are grouped per scope with token savings and no auto-delete', () => {
  const entries = [
    entry({ id: 'x1', scope: SCOPE_A, topic: 'shared-decision', contentHash: 'hash-same', trust: 'trusted', reviewedAt: daysAgo(5), tokenEstimate: 40 }),
    entry({ id: 'x2', scope: SCOPE_A, topic: 'shared-decision', contentHash: 'hash-same', trust: 'reviewed', reviewedAt: daysAgo(4), tokenEstimate: 40 }),
    entry({ id: 'x3', scope: SCOPE_B, topic: 'shared-decision', contentHash: 'hash-same', trust: 'trusted', reviewedAt: daysAgo(5), tokenEstimate: 40 }),
    entry({ id: 'n1', scope: SCOPE_A, topic: 'deploy-steps', contentHash: 'near-a', trust: 'trusted', reviewedAt: daysAgo(5), tokenEstimate: 30 }),
    entry({ id: 'n2', scope: SCOPE_A, topic: 'deploy-steps', contentHash: 'near-b', trust: 'reviewed', reviewedAt: daysAgo(4), tokenEstimate: 20 }),
    entry({ id: 'n3', scope: SCOPE_B, topic: 'deploy-steps', contentHash: 'near-c', trust: 'trusted', reviewedAt: daysAgo(5), tokenEstimate: 10 }),
  ];
  const before = snapshot(entries);
  const report = assess(entries);

  assert.equal(report.duplicates.exact.length, 1);
  const exact = report.duplicates.exact[0];
  assert.equal(exact.kind, 'exact_hash');
  assert.equal(exact.scopeKey, contextQualityScopeKey(SCOPE_A));
  assert.equal(exact.contentHash, 'hash-same');
  assert.deepEqual(exact.entryIds, ['x1', 'x2']);
  assert.equal(exact.keepId, 'x1');
  assert.deepEqual(exact.duplicateIds, ['x2']);
  assert.equal(exact.tokenEstimate, 80);
  assert.equal(exact.recoverableTokens, 40);

  assert.equal(report.duplicates.near.length, 1);
  const near = report.duplicates.near[0];
  assert.equal(near.kind, 'near_duplicate_topic');
  assert.equal(near.scopeKey, contextQualityScopeKey(SCOPE_A));
  assert.equal(near.topic, 'deploy-steps');
  assert.deepEqual(near.entryIds, ['n1', 'n2']);
  assert.equal(near.keepId, 'n1');
  assert.deepEqual(near.candidateIds, ['n2']);
  assert.deepEqual(near.contentHashes, ['near-a', 'near-b']);
  assert.equal(near.possibleSavingsTokens, 20);

  assert.equal(report.duplicates.crossScope.length, 1);
  assert.equal(report.duplicates.crossScope[0].contentHash, 'hash-same');
  assert.deepEqual(report.duplicates.crossScope[0].entryIds, ['x1', 'x2', 'x3']);
  assert.deepEqual(report.duplicates.crossScope[0].scopeKeys, [
    contextQualityScopeKey(SCOPE_A), contextQualityScopeKey(SCOPE_B),
  ]);

  assert.equal(report.corrections.find((item) => item.entryId === 'x2').action, 'delete');
  assert.equal(report.corrections.find((item) => item.entryId === 'x2').reason, 'exact_duplicate');
  assert.equal(report.corrections.find((item) => item.entryId === 'x2').payload.duplicateOf, 'x1');
  const nearCorrection = report.corrections.find((item) => (
    item.entryId === 'n2' && item.reason === 'near_duplicate_topic'
  ));
  assert.equal(nearCorrection.action, 'review');
  assert.equal(nearCorrection.payload.compareWith, 'n1');
  assert.equal(report.corrections.some((item) => (
    item.entryId === 'n2' && item.reason === 'contradictory_topic'
  )), true);
  // The same-topic entries in SCOPE_B (n3) are neither near-duplicates nor
  // contradictions of the SCOPE_A entries: quality findings stay scoped.
  assert.equal(report.contradictions.length, 1);
  assert.deepEqual(report.contradictions[0].entries.map((item) => item.id), ['n1', 'n2']);
  assert.equal(report.summary.issueCounts.exactDuplicateGroups, 1);
  assert.equal(report.summary.issueCounts.nearDuplicateGroups, 1);
  assert.equal(report.tokenImpact.byScope.find((bucket) => bucket.scopeKey === contextQualityScopeKey(SCOPE_A)).recoverableTokens, 40);
  assert.equal(snapshot(entries), before, 'assessment must not mutate entries');
  assert.equal(entries.length, 6);
});

test('scope isolation applies to contradictions and requirements; thresholds are configurable', () => {
  const sameTopicDifferentScopes = [
    entry({ id: 'scope-a', scope: SCOPE_A, topic: 'deploy', contentHash: 'hash-a', trust: 'reviewed', tokenEstimate: 10 }),
    entry({ id: 'scope-b', scope: SCOPE_B, topic: 'deploy', contentHash: 'hash-b', trust: 'reviewed', tokenEstimate: 10 }),
  ];
  const isolated = assess(sameTopicDifferentScopes);
  assert.equal(isolated.contradictions.length, 0);
  assert.equal(isolated.duplicates.near.length, 0);
  assert.equal(isolated.duplicates.crossScope.length, 0);

  const scopedRequirement = assess(sameTopicDifferentScopes, {
    requirements: [{
      id: 'req-scope-a',
      scope: SCOPE_A,
      topic: 'deploy',
      contentHash: 'different',
      authorized: true,
      authorizedBy: 'owner',
      authorizedAt: daysAgo(1),
      source: { type: 'owner', ref: 'req-scope-a' },
    }],
  });
  assert.equal(scopedRequirement.contradictions.length, 1);
  assert.equal(scopedRequirement.contradictions[0].winnerId, 'req-scope-a');
  assert.deepEqual(scopedRequirement.contradictions[0].entries.map((item) => item.id), ['scope-a']);
  assert.equal(scopedRequirement.currentRequirements[0].scopeKey, contextQualityScopeKey(SCOPE_A));

  const configured = assess(
    [uniqueEntry('configured', { trust: 'reviewed', reviewedAt: daysAgo(40), updatedAt: daysAgo(40) })],
    {},
    { reviewIntervalDays: 30, staleAfterDays: 10, lowTrustLevels: ['reviewed'] },
  );
  assert.deepEqual(configured.policy, {
    reviewIntervalDays: 30,
    staleAfterDays: 10,
    lowTrustLevels: ['reviewed'],
  });
  assert.equal(configured.outdated[0].id, 'configured');
  assert.equal(configured.outdated[0].overdueDays, 10);
  assert.equal(configured.outdated[0].reviewIntervalDays, 30);
  assert.deepEqual(configured.staleLowTrust[0].reasons, ['outdated', 'low_trust']);
  assert.equal(configured.summary.issueCounts.stale, 1);
});

test('token impact per scope and retrieved-scope summary use supplied metadata and exclude deleted/revoked tokens', () => {
  const entries = [
    entry({ id: 'g1', scope: SCOPE_A, topic: 't-g1', contentHash: 'h-g1', tokenEstimate: 100 }),
    entry({ id: 'g2', scope: SCOPE_A, topic: 't-g2', contentHash: 'h-g2', tokenEstimate: 50, reviewedAt: daysAgo(120), updatedAt: daysAgo(120) }),
    entry({ id: 'g3', scope: SCOPE_A, topic: 't-g3', contentHash: 'h-g3', tokenEstimate: 75, expiresAt: daysAgo(2) }),
    entry({ id: 'd1', scope: SCOPE_A, topic: 't-dup', contentHash: 'dup', tokenEstimate: 40, trust: 'trusted' }),
    entry({ id: 'd2', scope: SCOPE_A, topic: 't-dup', contentHash: 'dup', tokenEstimate: 40, trust: 'reviewed', reviewedAt: daysAgo(4) }),
    entry({ id: 'x1', scope: SCOPE_B, topic: 't-x1', contentHash: 'h-x1', tokenEstimate: 60 }),
    entry({ id: 'x2', scope: SCOPE_B, topic: 't-x2', contentHash: 'h-x2', tokenEstimate: 30, source: null }),
    entry({ id: 'del', scope: SCOPE_A, topic: 'secret-del-topic', status: 'deleted', tokenEstimate: 999 }),
    entry({ id: 'rev', scope: SCOPE_A, topic: 'secret-rev-topic', status: 'revoked', tokenEstimate: 888 }),
  ];
  const retrievals = [
    { id: 'r1', at: daysAgo(1), scope: SCOPE_A, entryIds: ['g1', 'g2', 'g3', 'd2', 'del'], tokenCounts: { g1: 100, g2: 50, g3: 75, d2: 40, del: 999 } },
    { id: 'r2', scope: SCOPE_A, entryIds: ['g1', 'rev'], tokenCounts: [100, 888] },
    { id: 'r3', scope: SCOPE_B, entryIds: ['x1', 'x2'], tokenCounts: { x1: 60, x2: 30 } },
    { id: 'r4', scope: SCOPE_A, entryIds: ['g1'], tokenCounts: { g1: 7 }, scopes: { g1: SCOPE_B } },
  ];
  const report = assess(entries, { retrievals });

  const keyA = contextQualityScopeKey(SCOPE_A);
  const keyB = contextQualityScopeKey(SCOPE_B);
  assert.equal(report.tokenImpact.byScope.length, 2);
  const impactA = report.tokenImpact.byScope.find((bucket) => bucket.scopeKey === keyA);
  const impactB = report.tokenImpact.byScope.find((bucket) => bucket.scopeKey === keyB);
  assert.equal(impactA.entryCount, 5);
  assert.equal(impactA.tokens, 305);
  assert.equal(impactA.activeEntryCount, 4);
  assert.equal(impactA.activeTokens, 230);
  assert.equal(impactA.expiredTokens, 75);
  assert.equal(impactA.flaggedTokens, 165);
  assert.equal(impactA.cleanTokens, 140);
  assert.equal(impactA.recoverableTokens, 115);
  assert.equal(impactA.tokensByIssue.outdated, 50);
  assert.equal(impactA.tokensByIssue.expired, 75);
  assert.equal(impactA.tokensByIssue.duplicate, 40);
  assert.deepEqual(impactA.recoverableEntryIds, ['d2', 'g3']);
  assert.equal(impactB.entryCount, 2);
  assert.equal(impactB.tokens, 90);
  assert.equal(impactB.tokensByIssue.missing_evidence, 30);
  assert.equal(impactB.cleanTokens, 60);

  assert.equal(report.tokenImpact.totals.scopeCount, 2);
  assert.equal(report.tokenImpact.totals.tokens, 395);
  assert.equal(report.tokenImpact.totals.activeTokens, 320);
  assert.equal(report.tokenImpact.totals.flaggedTokens, 195);
  assert.equal(report.tokenImpact.totals.cleanTokens, 200);
  assert.equal(report.tokenImpact.totals.recoverableTokens, 115);
  assert.deepEqual(report.tokenImpact.totals.recoverableEntryIds, ['d2', 'g3']);

  const retrieved = report.retrievedScopeSummary;
  assert.equal(retrieved.totals.retrievals, 4);
  assert.equal(retrieved.totals.returnedRefs, 8);
  assert.equal(retrieved.totals.ignoredRefs, 2);
  assert.equal(retrieved.totals.uniqueEntryCount, 6);
  assert.equal(retrieved.totals.tokens, 462);
  assert.equal(retrieved.totals.flaggedTokens, 195);
  assert.equal(retrieved.totals.cleanTokens, 267);
  assert.equal(retrieved.totals.recoverableTokens, 115);
  assert.deepEqual(retrieved.ignored, [
    { id: 'del', reason: 'deleted' },
    { id: 'rev', reason: 'revoked' },
  ]);
  assert.deepEqual(retrieved.ineligibleEntryIds, ['del', 'g3', 'rev']);

  const retrievedA = retrieved.byScope.find((bucket) => bucket.scopeKey === keyA);
  const retrievedB = retrieved.byScope.find((bucket) => bucket.scopeKey === keyB);
  assert.equal(retrievedA.retrievalCount, 2);
  assert.equal(retrievedA.returnedRefs, 5);
  assert.equal(retrievedA.uniqueEntryCount, 4);
  assert.equal(retrievedA.tokens, 365);
  assert.equal(retrievedA.flaggedTokens, 165);
  assert.equal(retrievedA.cleanTokens, 200);
  assert.equal(retrievedA.recoverableTokens, 115);
  assert.equal(retrievedA.tokensByIssue.expired, 75);
  assert.equal(retrievedA.tokensByIssue.outdated, 50);
  assert.equal(retrievedA.tokensByIssue.duplicate, 40);
  assert.equal(retrievedB.retrievalCount, 2);
  assert.equal(retrievedB.returnedRefs, 3);
  assert.equal(retrievedB.uniqueEntryCount, 3);
  assert.equal(retrievedB.tokens, 97);
  assert.equal(retrievedB.flaggedTokens, 30);
  assert.equal(retrievedB.cleanTokens, 67);
  assert.equal(retrievedB.tokensByIssue.missing_evidence, 30);

  assert.equal(report.summary.retrieval.tokens, 462);
  assert.equal(report.summary.retrieval.returnedRefs, 8);
  assert.equal(report.summary.retrieval.recoverableTokens, 115);
  assert.equal(report.summary.retrieval.ignoredRefs, 2);
  assert.equal(report.summary.rebuildIndexRecommended, true);

  const rebuild = report.corrections.find((item) => item.action === 'rebuild_index');
  assert.ok(rebuild);
  assert.equal(rebuild.reason, 'retrieval_contains_ineligible_entries');
  assert.equal(rebuild.entryId, null);
  assert.deepEqual(rebuild.payload.entryIds, ['del', 'g3', 'rev']);
});

test('deleted and revoked entries are excluded from assessment and retrieval counts; only id and reason are exposed', () => {
  const secrets = {
    deleted: {
      topic: 'SECRET_TOPIC_DELETED',
      source: { type: 'file', ref: 'SECRET_SOURCE_DELETED' },
      contentHash: 'SECRET_HASH_DELETED',
      content: 'SECRET_CONTENT_DELETED',
      title: 'SECRET_TITLE_DELETED',
      excerpt: 'SECRET_EXCERPT_DELETED',
      tags: ['SECRET_TAG_DELETED'],
    },
    revoked: {
      topic: 'SECRET_TOPIC_REVOKED',
      source: { type: 'email', ref: 'SECRET_SOURCE_REVOKED' },
      contentHash: 'SECRET_HASH_REVOKED',
      content: 'SECRET_CONTENT_REVOKED',
      title: 'SECRET_TITLE_REVOKED',
      tags: ['SECRET_TAG_REVOKED'],
    },
    proposed: {
      topic: 'SECRET_TOPIC_PROPOSED',
      source: { type: 'model', ref: 'SECRET_SOURCE_PROPOSED' },
      contentHash: 'SECRET_HASH_PROPOSED',
      content: 'SECRET_CONTENT_PROPOSED',
    },
    excluded: {
      topic: 'SECRET_TOPIC_EXCLUDED',
      source: { type: 'webpage', ref: 'SECRET_SOURCE_EXCLUDED' },
      contentHash: 'SECRET_HASH_EXCLUDED',
      content: 'SECRET_CONTENT_EXCLUDED',
    },
  };
  const active = entry({ id: 'a1', tokenEstimate: 10, content: 'ACTIVE_CONTENT_SENTINEL', title: 'ACTIVE_TITLE_SENTINEL' });
  const entries = [
    active,
    entry({ id: 'd1', status: 'deleted', tokenEstimate: 999, ...secrets.deleted }),
    entry({ id: 'r1', status: 'revoked', tokenEstimate: 888, ...secrets.revoked }),
    entry({ id: 'p1', status: 'proposed', tokenEstimate: 1000, ...secrets.proposed }),
    entry({ id: 'x1', status: 'excluded', tokenEstimate: 1000, ...secrets.excluded }),
  ];
  const before = snapshot(entries);
  const report = assess(entries, {
    retrievals: [{
      id: 'r-secret',
      scope: SCOPE_A,
      entryIds: ['a1', 'd1', 'r1', 'p1', 'x1'],
      tokenCounts: { a1: 10, d1: 1000, r1: 1000, p1: 1000, x1: 1000 },
    }],
  });

  assert.deepEqual(report.excluded, [
    { id: 'd1', reason: 'deleted' },
    { id: 'p1', reason: 'proposed' },
    { id: 'r1', reason: 'revoked' },
    { id: 'x1', reason: 'excluded' },
  ]);
  for (const record of report.excluded) {
    assert.deepEqual(Object.keys(record).sort(), ['id', 'reason']);
  }
  assert.deepEqual(report.summary.excludedEntries, { deleted: 1, revoked: 1, proposed: 1, excluded: 1 });
  assert.equal(report.summary.assessedEntries, 1);
  assert.equal(report.summary.entries, 5);
  assert.equal(report.tokenImpact.totals.tokens, 10);
  assert.equal(report.tokenImpact.totals.activeTokens, 10);
  assert.equal(report.tokenImpact.byScope.length, 1);
  assert.equal(report.tokenImpact.byScope[0].entryCount, 1);
  assert.equal(report.tokenImpact.byScope[0].tokens, 10);

  assert.equal(report.retrievedScopeSummary.totals.tokens, 10);
  assert.equal(report.retrievedScopeSummary.totals.returnedRefs, 1);
  assert.equal(report.retrievedScopeSummary.totals.ignoredRefs, 4);
  assert.equal(report.retrievedScopeSummary.totals.uniqueEntryCount, 1);
  assert.deepEqual(report.retrievedScopeSummary.ignored, [
    { id: 'd1', reason: 'deleted' },
    { id: 'p1', reason: 'proposed' },
    { id: 'r1', reason: 'revoked' },
    { id: 'x1', reason: 'excluded' },
  ]);
  assert.equal(report.summary.rebuildIndexRecommended, true);

  const serialized = JSON.stringify(report);
  for (const sentinel of [
    'SECRET_TOPIC', 'SECRET_SOURCE', 'SECRET_HASH', 'SECRET_CONTENT', 'SECRET_TITLE',
    'SECRET_EXCERPT', 'SECRET_TAG', 'ACTIVE_CONTENT_SENTINEL', 'ACTIVE_TITLE_SENTINEL',
  ]) {
    assert.equal(serialized.includes(sentinel), false, `report leaked ${sentinel}`);
  }

  const revokedCorrection = report.corrections.find((item) => item.entryId === 'r1');
  assert.ok(revokedCorrection);
  assert.equal(revokedCorrection.action, 'delete');
  assert.equal(revokedCorrection.reason, 'revoked_entry_retained');
  assert.deepEqual(Object.keys(revokedCorrection.payload), []);
  assert.equal(report.corrections.some((item) => item.entryId === 'd1'), false);

  const excludedAudit = report.audit.filter((item) => item.action === 'exclude_entry');
  assert.deepEqual(excludedAudit.map((item) => item.entryId), ['d1', 'p1', 'r1', 'x1']);
  for (const item of excludedAudit) {
    assert.deepEqual(Object.keys(item).sort(), ['action', 'entryId', 'reason', 'seq']);
  }
  assert.equal(snapshot(entries), before, 'assessment must not mutate entries, including excluded ones');
});

test('unknown, invalid and missing date metadata is reported without crashing or inventing expiry/outdated facts', () => {
  const report = assess([
    uniqueEntry('u1', { updatedAt: daysAgo(120), reviewedAt: 'not-a-date', contentHash: 'h-u1' }),
    uniqueEntry('u2', { updatedAt: undefined, reviewedAt: undefined, reviewAt: undefined, expiresAt: undefined }),
    uniqueEntry('u3', { expiresAt: 'not-a-date' }),
    uniqueEntry('u4', { reviewedAt: undefined, updatedAt: daysAgo(120), reviewAt: undefined }),
  ]);

  const byId = Object.fromEntries(report.unknownDates.map((item) => [item.id, item]));
  assert.deepEqual(report.unknownDates.map((item) => item.id), ['u1', 'u2', 'u3']);
  assert.deepEqual(byId.u1, { entity: 'entry', id: 'u1', fields: ['reviewedAt'], reasons: ['invalid_date'] });
  assert.deepEqual(byId.u2, {
    entity: 'entry',
    id: 'u2',
    fields: ['reviewAt', 'reviewedAt', 'updatedAt'],
    reasons: ['missing_review_basis'],
  });
  assert.deepEqual(byId.u3, { entity: 'entry', id: 'u3', fields: ['expiresAt'], reasons: ['invalid_date'] });
  assert.equal(byId.u4, undefined);

  assert.equal(report.outdated.some((item) => item.id === 'u1'), true);
  assert.equal(report.outdated.some((item) => item.id === 'u4'), true);
  assert.equal(report.outdated.some((item) => item.id === 'u2'), false);
  assert.equal(report.expired.length, 0);
  assert.equal(report.summary.issueCounts.unknownDates, 3);

  const reviewUnknown = report.corrections.find((item) => item.entryId === 'u2' && item.reason === 'review_date_unknown');
  assert.ok(reviewUnknown);
  assert.equal(reviewUnknown.action, 'review');
  assert.equal(reviewUnknown.payload.reviewedAt, NOW_ISO);

  const editU1 = report.corrections.find((item) => item.entryId === 'u1' && item.reason === 'invalid_date_metadata');
  assert.ok(editU1);
  assert.equal(editU1.action, 'edit');
  assert.deepEqual(editU1.payload.suggestedFields, ['reviewedAt']);
  const editU3 = report.corrections.find((item) => item.entryId === 'u3' && item.reason === 'invalid_date_metadata');
  assert.ok(editU3);
  assert.deepEqual(editU3.payload.suggestedFields, ['expiresAt']);
  // A single invalid reviewedAt falls back to updatedAt for review scheduling.
  assert.equal(report.outdated.find((item) => item.id === 'u1').reviewBasis, 'updatedAt');
});

test('corrections are pure, never applied, and expose review/expire/delete/rebuild descriptors; the builder covers every owner action', () => {
  const entries = [
    uniqueEntry('old', { reviewedAt: daysAgo(120), updatedAt: daysAgo(120), tokenEstimate: 20 }),
    uniqueEntry('exp', { expiresAt: daysAgo(1), tokenEstimate: 30 }),
    uniqueEntry('dup-a', { scope: SCOPE_B, topic: 'dup-topic', contentHash: 'dup-hash', trust: 'trusted', tokenEstimate: 25 }),
    uniqueEntry('dup-b', { scope: SCOPE_B, topic: 'dup-topic', contentHash: 'dup-hash', trust: 'reviewed', tokenEstimate: 25 }),
    uniqueEntry('rev', { status: 'revoked', tokenEstimate: 5 }),
  ];
  const before = snapshot(entries);
  const report = assess(entries, {
    retrievals: [{ id: 'ret', scope: SCOPE_B, entryIds: ['dup-a', 'rev'], tokenCounts: { 'dup-a': 25, rev: 5 } }],
  });

  assert.equal(snapshot(entries), before);
  assert.equal(Object.isFrozen(report.corrections), true);
  assert.equal(report.corrections.length > 0, true);
  const actions = new Set(report.corrections.map((item) => item.action));
  for (const action of ['review', 'expire', 'delete', 'rebuild_index']) assert.equal(actions.has(action), true, `missing ${action}`);
  assert.equal(actions.has('approve'), false);
  assert.equal(CONTEXT_QUALITY_ACTIONS.includes('approve'), false);
  for (const item of report.corrections) {
    assert.equal(item.schema, CONTEXT_QUALITY_CORRECTION_SCHEMA);
    assert.equal(item.requiresOwnerAction, true);
    assert.equal(item.autoApply, false);
    assert.equal(item.applied, false);
    assert.equal(CONTEXT_QUALITY_ACTIONS.includes(item.action), true);
    assert.match(item.correctionId, /^corr-\d{6}$/);
    assert.equal(Object.isFrozen(item), true);
  }
  assert.equal(new Set(report.corrections.map((item) => item.correctionId)).size, report.corrections.length);

  const editedSource = { type: 'owner', ref: 'new-doc' };
  const edit = ownerCorrectionDescriptor({
    action: 'edit',
    entryId: 'e1',
    reason: 'fix metadata',
    patch: { topic: '  release-window  ', source: editedSource, reviewIntervalDays: 30, expiresAt: null },
  });
  assert.equal(edit.schema, CONTEXT_QUALITY_CORRECTION_SCHEMA);
  assert.equal(edit.action, 'edit');
  assert.equal(edit.entryId, 'e1');
  assert.equal(edit.reason, 'fix metadata');
  assert.deepEqual(edit.payload.patch, {
    expiresAt: null,
    reviewIntervalDays: 30,
    source: { type: 'owner', ref: 'new-doc' },
    topic: 'release-window',
  });
  assert.notEqual(edit.payload.patch.source, editedSource, 'descriptor must clone owner input');
  assert.equal(Object.isFrozen(editedSource), false);
  assert.equal(Object.isFrozen(edit), true);
  assert.equal(edit.autoApply, false);
  assert.equal(edit.applied, false);
  assert.equal(edit.requiresOwnerAction, true);

  const review = ownerCorrectionDescriptor({
    action: 'review', entryId: 'e1', reviewedAt: daysFromNow(1), reviewIntervalDays: 45,
  });
  assert.equal(review.payload.reviewedAt, daysFromNow(1));
  assert.equal(review.payload.reviewIntervalDays, 45);
  const trust = ownerCorrectionDescriptor({ action: 'set_trust', entryId: 'e1', trust: 'reviewed' });
  assert.equal(trust.payload.trust, 'reviewed');
  const pin = ownerCorrectionDescriptor({ action: 'pin', entryId: 'e1' });
  const unpin = ownerCorrectionDescriptor({ action: 'unpin', entryId: 'e1' });
  assert.equal(pin.payload.pinned, true);
  assert.equal(unpin.payload.pinned, false);
  const revoke = ownerCorrectionDescriptor({ action: 'revoke', entryId: 'e1', reason: 'owner revoke' });
  assert.deepEqual(revoke.payload, {});
  assert.equal(revoke.applied, false);
  const expire = ownerCorrectionDescriptor({ action: 'expire', entryId: 'e1' });
  const del = ownerCorrectionDescriptor({ action: 'delete', entryId: 'e1' });
  assert.equal(expire.action, 'expire');
  assert.equal(del.action, 'delete');
  const rebuild = ownerCorrectionDescriptor({ action: 'rebuild_index', scope: SCOPE_A });
  assert.deepEqual(rebuild.payload.scope, SCOPE_A);
  assert.equal(rebuild.entryId, null);
  const at = ownerCorrectionDescriptor({ action: 'pin', entryId: 'e1', at: daysFromNow(2), actor: 'owner' });
  assert.equal(at.requestedAt, daysFromNow(2));
  assert.equal(at.actor, 'owner');

  assertQualityError(() => ownerCorrectionDescriptor({ action: 'approve', entryId: 'e1' }), 'contextQuality/invalid-correction');
  assertQualityError(() => ownerCorrectionDescriptor({ action: 'edit', entryId: 'e1', patch: { content: 'no' } }), 'contextQuality/invalid-correction');
  assertQualityError(() => ownerCorrectionDescriptor({ action: 'revoke' }), 'contextQuality/invalid-correction');
  assertQualityError(() => ownerCorrectionDescriptor({ action: 'review', entryId: 'e1', reviewIntervalDays: 0 }), 'contextQuality/invalid-correction');
  assertQualityError(() => ownerCorrectionDescriptor({ action: 'set_trust', entryId: 'e1', trust: 'super' }), 'contextQuality/invalid-correction');
  assertQualityError(() => ownerCorrectionDescriptor({ action: 'rebuild_index', entryId: 'e1' }), 'contextQuality/invalid-correction');
  assertQualityError(() => ownerCorrectionDescriptor({ action: 'pin', entryId: 'e1', extra: true }), 'contextQuality/invalid-correction');
  assert.ok(CONTEXT_QUALITY_EDITABLE_FIELDS.includes('reviewedAt'));
  assert.ok(CONTEXT_QUALITY_EDITABLE_FIELDS.includes('source'));
});

test('coverage gaps cover expected topics/scopes, minimum entries, requirement topics, missing topics and unhealthy scopes', () => {
  const report = assess(
    [
      uniqueEntry('a', { scope: SCOPE_A, topic: 'deploy', contentHash: 'ha', tokenEstimate: 10 }),
      uniqueEntry('b', { scope: SCOPE_B, topic: 'billing', contentHash: 'hb', reviewedAt: daysAgo(120), updatedAt: daysAgo(120), tokenEstimate: 20 }),
      uniqueEntry('c', { scope: SCOPE_B, topic: null, contentHash: 'hc', trust: 'untrusted', tokenEstimate: 30 }),
    ],
    {
      requirements: [
        { id: 'req-deploy', topic: 'deploy', contentHash: 'ha', authorized: true, authorizedBy: 'owner', authorizedAt: daysAgo(1), source: { type: 'owner', ref: 'req-deploy' } },
        { id: 'req-security', topic: 'security-policy', contentHash: 'hs', authorized: true, authorizedBy: 'owner', authorizedAt: daysAgo(1), source: { type: 'owner', ref: 'req-security' } },
      ],
      coverage: {
        expectedTopics: ['deploy', 'onboarding'],
        expectedScopes: [SCOPE_A, { projectId: 'p3' }],
        minEntriesPerScope: 2,
      },
      retrievals: [{ id: 'empty-retrieval', scope: SCOPE_A, entryIds: [] }],
    },
  );

  const kinds = report.coverageGaps.map((gap) => gap.kind);
  assert.equal(kinds.includes('missing_expected_topic'), true);
  assert.equal(kinds.includes('missing_expected_scope'), true);
  assert.equal(kinds.includes('scope_below_minimum_entries'), true);
  assert.equal(kinds.includes('requirement_without_memory'), true);
  assert.equal(kinds.includes('entry_missing_topic'), true);
  assert.equal(kinds.includes('scope_without_healthy_memory'), true);
  assert.equal(kinds.includes('retrieval_without_eligible_entries'), true);
  assert.equal(report.coverageGaps.some((gap) => gap.kind === 'missing_expected_topic' && gap.topic === 'deploy'), false);
  assert.equal(report.coverageGaps.some((gap) => gap.kind === 'missing_expected_topic' && gap.topic === 'onboarding'), true);
  assert.equal(report.coverageGaps.some((gap) => gap.kind === 'missing_expected_scope' && gap.scopeKey === contextQualityScopeKey({ projectId: 'p3' })), true);
  const below = report.coverageGaps.find((gap) => gap.kind === 'scope_below_minimum_entries');
  assert.equal(below.scopeKey, contextQualityScopeKey(SCOPE_A));
  assert.equal(below.count, 1);
  assert.equal(below.minimum, 2);
  assert.equal(report.coverageGaps.some((gap) => gap.kind === 'requirement_without_memory' && gap.requirementId === 'req-deploy'), false);
  const reqGap = report.coverageGaps.find((gap) => gap.kind === 'requirement_without_memory');
  assert.equal(reqGap.requirementId, 'req-security');
  assert.equal(reqGap.topic, 'security-policy');
  assert.equal(report.coverageGaps.find((gap) => gap.kind === 'entry_missing_topic').entryId, 'c');
  const unhealthy = report.coverageGaps.find((gap) => gap.kind === 'scope_without_healthy_memory');
  assert.equal(unhealthy.scopeKey, contextQualityScopeKey(SCOPE_B));
  const emptyRetrievalGap = report.coverageGaps.find((gap) => gap.kind === 'retrieval_without_eligible_entries');
  assert.equal(emptyRetrievalGap.retrievalId, 'empty-retrieval');
  assert.equal(report.summary.retrieval.retrievals, 1);
  assert.equal(report.summary.rebuildIndexRecommended, false);
  assert.equal(report.corrections.some((item) => item.action === 'rebuild_index'), false);
  assert.equal(report.summary.issueCounts.coverageGaps, report.coverageGaps.length);
});

test('low-trust and missing-trust memory is surfaced for review without auto-promotion', () => {
  const report = assess([
    uniqueEntry('untrusted', { trust: 'untrusted', tokenEstimate: 11 }),
    uniqueEntry('low', { trust: 'low', tokenEstimate: 13 }),
    uniqueEntry('reviewed', { trust: 'reviewed', tokenEstimate: 17 }),
    uniqueEntry('trusted', { trust: 'trusted', tokenEstimate: 19 }),
    uniqueEntry('missing', { trust: undefined, tokenEstimate: 23 }),
  ]);

  assert.deepEqual(report.staleLowTrust.map((item) => item.id), ['low', 'missing', 'untrusted']);
  const reasons = Object.fromEntries(report.staleLowTrust.map((item) => [item.id, item.reasons]));
  assert.deepEqual(reasons.untrusted, ['low_trust']);
  assert.deepEqual(reasons.low, ['low_trust']);
  assert.deepEqual(reasons.missing, ['missing_trust']);
  assert.equal(report.summary.issueCounts.lowTrust, 3);
  assert.equal(report.summary.issueCounts.missingTrust, 1);
  assert.equal(report.tokenImpact.totals.tokensByIssue.low_trust, 47);
  assert.equal(report.corrections.find((item) => item.entryId === 'untrusted').reason, 'low_trust');
  assert.equal(report.corrections.find((item) => item.entryId === 'missing').reason, 'missing_trust');
  assert.equal(report.corrections.filter((item) => item.action === 'set_trust').length, 0);
  assert.equal(report.corrections.every((item) => item.action !== 'approve'), true);
  assert.equal(report.staleLowTrust.some((item) => item.id === 'reviewed' || item.id === 'trusted'), false);
});

test('assessment is deterministic, order-independent for entries, and honours injected clock values', () => {
  const entries = [
    uniqueEntry('a', { reviewedAt: daysAgo(100), updatedAt: daysAgo(100), tokenEstimate: 15 }),
    uniqueEntry('b', { tokenEstimate: 20 }),
    uniqueEntry('c', { topic: 'dup-topic', contentHash: 'dup', tokenEstimate: 25 }),
    uniqueEntry('d', { topic: 'dup-topic', contentHash: 'dup', tokenEstimate: 25, trust: 'reviewed' }),
  ];
  const requirements = [
    { id: 'req-z', topic: 'topic-a', contentHash: 'different', authorized: true, authorizedBy: 'owner', authorizedAt: daysAgo(1), source: { type: 'owner', ref: 'z' } },
  ];
  const first = assess(entries, { requirements });
  const second = assess(entries, { requirements });
  assert.equal(snapshot(first), snapshot(second));
  assert.equal(first.digest, second.digest);

  const reversed = assess([...entries].reverse(), { requirements });
  assert.equal(reversed.digest, first.digest);
  assert.deepEqual(reversed, first);

  let current = NOW;
  const monitor = createContextQualityMonitor({ clock: () => current });
  const before = monitor.assess({ entries: [entry()] });
  current = NOW + 200 * DAY;
  const later = monitor.assess({ entries: [entry()] });
  assert.equal(before.assessedAt, NOW_ISO);
  assert.notEqual(later.assessedAt, before.assessedAt);
  assert.equal(before.outdated.length, 0);
  assert.equal(later.outdated.length, 1);
  assert.equal(later.outdated[0].id, 'e1');
  assert.ok(later.outdated[0].overdueDays > 100);
  assert.notEqual(later.digest, before.digest);

  const fixed = createContextQualityMonitor({ now: NOW });
  assert.equal(fixed.assess({ entries: [] }).assessedAt, NOW_ISO);
  assert.equal(Object.isFrozen(fixed.policy), true);
  assert.equal(DEFAULT_CONTEXT_QUALITY_POLICY.reviewIntervalDays, 90);
  assertQualityError(() => assessContextQuality({ entries: [] }), 'contextQuality/missing-clock');
  assertQualityError(() => createContextQualityMonitor({ clock: 'now' }), 'contextQuality/invalid-options');
  assertQualityError(() => createContextQualityMonitor({ unknownOption: true }), 'contextQuality/invalid-options');
  assertQualityError(() => createContextQualityMonitor({ reviewIntervalDays: 0 }), 'contextQuality/invalid-options');
});

test('invalid input, duplicate ids, bad scopes/trust/tokens/requirement/retrieval metadata fail closed with structured errors', () => {
  assertQualityError(() => assessContextQuality({ entries: 'nope' }, { now: NOW }), 'contextQuality/invalid-input');
  assertQualityError(() => assess([entry(), entry()]), 'contextQuality/duplicate-entry-id');
  assertQualityError(() => assess([entry({ status: 'weird' })]), 'contextQuality/invalid-entry');
  assertQualityError(() => assess([entry({ trust: 'expert' })]), 'contextQuality/invalid-entry');
  assertQualityError(() => assess([entry({ tokenEstimate: -1 })]), 'contextQuality/invalid-entry');
  assertQualityError(() => assess([entry({ tokenEstimate: 1.5 })]), 'contextQuality/invalid-entry');
  assertQualityError(() => assess([entry({ scope: {} })]), 'contextQuality/invalid-scope');
  assertQualityError(() => assess([entry({ scope: '' })]), 'contextQuality/invalid-scope');
  assertQualityError(() => assess([entry({ topic: 7 })]), 'contextQuality/invalid-entry');
  assertQualityError(() => assess([entry({ supersedes: 7 })]), 'contextQuality/invalid-entry');
  assertQualityError(() => assessContextQuality(undefined, { now: NOW }), 'contextQuality/invalid-input');
  assertQualityError(() => assessContextQuality({ entries: [], unexpected: true }, { now: NOW }), 'contextQuality/invalid-input');
  assertQualityError(() => assess([], {
    requirements: [
      { id: 'r1', authorized: false },
      { id: 'r1', authorized: false },
    ],
  }), 'contextQuality/duplicate-requirement-id');
  assertQualityError(() => assess([], {
    requirements: [{ id: 'r1', authorized: false, status: 'weird' }],
  }), 'contextQuality/invalid-requirement');
  assertQualityError(() => assess([], {
    retrievals: [{ id: 'r1', scope: 's', entryIds: ['x'], tokenCounts: { y: 1 } }],
  }), 'contextQuality/invalid-retrieval');
  assertQualityError(() => assess([], {
    retrievals: [{ scope: 's', entryIds: ['x', 'x'] }],
  }), 'contextQuality/invalid-retrieval');
  assertQualityError(() => assess([], {
    retrievals: [{ scope: 's', entryIds: ['x'], tokenCounts: { x: -1 } }],
  }), 'contextQuality/invalid-retrieval');
  assertQualityError(() => assess([], {
    retrievals: [{ scope: 's', entryIds: ['x'], tokenCounts: [1], scopes: ['s', 'extra'] }],
  }), 'contextQuality/invalid-retrieval');
  assertQualityError(() => assess([], { coverage: { minEntriesPerScope: 0 } }), 'contextQuality/invalid-coverage');
  assertQualityError(() => assess([], { coverage: { expectedTopics: ['ok', ''] } }), 'contextQuality/invalid-coverage');
  assertQualityError(() => assess([], { requirements: [], currentRequirements: [] }), 'contextQuality/invalid-input');
});

test('the module reads no wall clock, randomness, filesystem or network; actions never include approve', () => {
  const source = readFileSync(fileURLToPath(new URL('../src/contextQuality.js', import.meta.url)), 'utf8');
  assert.equal(/Date\.now/.test(source), false);
  assert.equal(/Math\.random/.test(source), false);
  assert.equal(/new Date\(\s*\)/.test(source), false);
  assert.equal(/node:fs|node:net|node:http|node:https|node:dgram|node:tls|node:child_process/.test(source), false);
  assert.equal(/\bfetch\s*\(/.test(source), false);
  assert.equal(/require\s*\(/.test(source), false);
  assert.equal(/setTimeout|setInterval/.test(source), false);
  assert.equal(/\bprocess\./.test(source), false);
  assert.equal(/node:crypto/.test(source), true);
  assert.equal(CONTEXT_QUALITY_TRUST_LEVELS.includes('trusted'), true);
  assert.equal(DEFAULT_CONTEXT_QUALITY_POLICY.lowTrustLevels.includes('untrusted'), true);
  assert.equal(CONTEXT_QUALITY_ACTIONS.includes('approve'), false);
  assert.equal(CONTEXT_QUALITY_ACTIONS.includes('review'), true);
  assert.equal(CONTEXT_QUALITY_ACTIONS.includes('set_trust'), true);
  assert.equal(CONTEXT_QUALITY_ACTIONS.includes('pin'), true);
  assert.equal(CONTEXT_QUALITY_ACTIONS.includes('revoke'), true);
  assert.equal(CONTEXT_QUALITY_ACTIONS.includes('edit'), true);
  assert.equal(CONTEXT_QUALITY_ACTIONS.includes('expire'), true);
  assert.equal(CONTEXT_QUALITY_ACTIONS.includes('delete'), true);
  assert.equal(CONTEXT_QUALITY_ACTIONS.includes('rebuild_index'), true);
});
