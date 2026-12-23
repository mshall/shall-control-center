// V7.1 P1-08 — persisted ContextManager state -> contextQuality adapter.
//
// The fixtures are REAL `createContextManager(...).exportState()` snapshots
// wrapped in the exact `shall.v7Context.state.v1` document shape written by
// v7ContextBackup (canonical unkeyed SHA-256 digest of managerState). The
// loader test writes that document into a temp SQLite file and asserts the
// file bytes do not change. No app server, network, provider or owner data is
// touched.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CONTEXT_QUALITY_SCHEMA,
  CONTEXT_QUALITY_CORRECTION_SCHEMA,
  ownerCorrectionDescriptor,
} from '../../../packages/shall-product/src/contextQuality.js';
import {
  ContextManager,
  contextStableStringify,
  createContextManager,
} from '../../../packages/shall-product/src/contextManager.js';
import {
  V7_CONTEXT_STATE_KEY,
  V7_CONTEXT_STATE_SCHEMA,
  V7_CONTEXT_STATE_VERSION,
} from '../src/v7ContextBackup.js';
import { PROMPT_CONTEXT_SCHEMA } from '../src/contextPrompt.js';
import {
  CONTEXT_QUALITY_ADAPTER_SCHEMA,
  CONTEXT_QUALITY_ADAPTER_VERSION,
  CONTEXT_QUALITY_ADAPTER_INPUT_SCHEMA,
  CONTEXT_QUALITY_ADAPTER_PROVENANCE_SCHEMA,
  CONTEXT_QUALITY_ADAPTER_ROUTE_HINT_SCHEMA,
  CONTEXT_QUALITY_API_EDIT_FIELDS,
  CONTEXT_QUALITY_STATE_KEY,
  CONTEXT_QUALITY_STATE_SCHEMA,
  CONTEXT_QUALITY_STATE_VERSION,
  CONTEXT_QUALITY_PROMPT_METADATA_SCHEMA,
  ContextQualityAdapterError,
  contextQualityContentHash,
  estimateContextQualityTokens,
  mapContextQualityInput,
  buildContextQualityBundle,
  contextQualityCorrectionRouteHint,
  contextQualityCorrectionRouteHints,
  loadPersistedContextState,
  assessContextQualityFromSqlite,
} from '../src/contextQualityAdapter.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const sha256Hex = (text) => createHash('sha256').update(text).digest('hex');

function persistedDocument(managerState, savedAt = iso(NOW)) {
  return {
    schema: V7_CONTEXT_STATE_SCHEMA,
    version: V7_CONTEXT_STATE_VERSION,
    savedAt,
    digest: sha256Hex(contextStableStringify(managerState)),
    managerState,
  };
}

function freshManager() {
  const clock = { now: NOW - 5 * DAY };
  const manager = createContextManager({ clock: () => clock.now });
  return { manager, clock };
}

const sentinelFor = (id) => `SENTINEL_${id.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_W328`;

function addEntry(manager, id, over = {}) {
  const secret = sentinelFor(id);
  manager.createEntry({
    id,
    layer: 'project_knowledge',
    category: 'decision',
    owner: 'owner',
    scope: { projectId: 'p1' },
    approved: true,
    pinned: false,
    title: `${secret}_TITLE`,
    content: `${secret} BODY text stored by ContextManager`,
    topic: `topic-${id}`,
    reviewAt: iso(NOW + 30 * DAY),
    reviewIntervalDays: 90,
    ...over,
  });
  return secret;
}

/** A real manager state with approved, outdated, low-trust, expired, revoked, deleted, proposed and excluded entries. */
function baseState() {
  const { manager } = freshManager();
  const secrets = [];
  secrets.push(addEntry(manager, 'ctx-active', { topic: 'deploy-policy', pinned: true }));
  secrets.push(addEntry(manager, 'ctx-outdated', { reviewAt: iso(NOW - DAY), reviewIntervalDays: 30 }));
  secrets.push(addEntry(manager, 'ctx-missing-topic', { topic: undefined }));
  secrets.push(addEntry(manager, 'ctx-untrusted', { trustLevel: 'untrusted' }));
  secrets.push(addEntry(manager, 'ctx-expired-date', { expiresAt: iso(NOW - 3 * DAY) }));
  secrets.push(addEntry(manager, 'ctx-expired-status', {}));
  manager.expire('ctx-expired-status');
  secrets.push(addEntry(manager, 'ctx-revoked', {}));
  manager.revoke('ctx-revoked');
  secrets.push(addEntry(manager, 'ctx-deleted', {}));
  manager.delete('ctx-deleted');
  secrets.push(addEntry(manager, 'ctx-proposed', { approved: false }));
  secrets.push(addEntry(manager, 'ctx-excluded', {}));
  manager.exclude('ctx-excluded');
  const state = manager.exportState();
  return { state, document: persistedDocument(state), secrets, manager };
}

/** One fresh approved memory on deploy-policy plus its persisted document. */
function priorityState() {
  const { manager } = freshManager();
  const secret = addEntry(manager, 'ctx-memory', {
    topic: 'deploy-policy',
    content: 'Use the blue deployment window for production releases.',
  });
  return { document: persistedDocument(manager.exportState()), secret };
}

function assertAdapterError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof ContextQualityAdapterError, `expected ContextQualityAdapterError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    return true;
  });
}

test('adapter: persisted document maps to metadata-only quality input; excluded statuses carry id/status only', () => {
  assert.equal(CONTEXT_QUALITY_STATE_KEY, V7_CONTEXT_STATE_KEY);
  assert.equal(CONTEXT_QUALITY_STATE_SCHEMA, V7_CONTEXT_STATE_SCHEMA);
  assert.equal(CONTEXT_QUALITY_STATE_VERSION, V7_CONTEXT_STATE_VERSION);
  assert.equal(CONTEXT_QUALITY_PROMPT_METADATA_SCHEMA, PROMPT_CONTEXT_SCHEMA);
  assert.deepEqual(CONTEXT_QUALITY_API_EDIT_FIELDS, ['topic', 'reviewAt', 'reviewIntervalDays', 'expiresAt']);

  const { state, document } = baseState();
  const before = JSON.stringify(document);
  const mapped = mapContextQualityInput(document);
  assert.equal(JSON.stringify(document), before, 'mapping must not mutate the persisted document');

  assert.equal(mapped.schema, CONTEXT_QUALITY_ADAPTER_INPUT_SCHEMA);
  assert.equal(mapped.version, 1);
  assert.equal(mapped.readOnly, true);
  assert.equal(mapped.autoApply, false);
  assert.equal(mapped.provenance.schema, CONTEXT_QUALITY_ADAPTER_PROVENANCE_SCHEMA);
  assert.equal(mapped.provenance.state.schema, 'shall.contextManager.state.v1');
  assert.equal(mapped.provenance.state.revision, state.revision);
  assert.equal(mapped.provenance.state.indexGeneration, state.indexGeneration);
  assert.equal(mapped.provenance.state.digestVerified, true);
  assert.equal(mapped.provenance.state.digest, document.digest);
  assert.equal(Object.isFrozen(mapped), true);
  assert.equal(Object.isFrozen(mapped.input), true);
  assert.equal(Object.isFrozen(mapped.input.entries[0]), true);

  const entries = mapped.input.entries;
  assert.equal(entries.length, state.entries.length);
  assert.equal(mapped.provenance.entries.total, 10);
  assert.deepEqual(mapped.provenance.entries.excluded, { deleted: 1, revoked: 1, proposed: 1, excluded: 1 });
  assert.equal(mapped.provenance.entries.mapped, 6);

  const excludedIds = ['ctx-revoked', 'ctx-deleted', 'ctx-proposed', 'ctx-excluded'].sort();
  for (const id of excludedIds) {
    const record = entries.find((entry) => entry.id === id);
    assert.deepEqual(Object.keys(record).sort(), ['id', 'status']);
  }
  assert.deepEqual(entries.find((entry) => entry.id === 'ctx-revoked'), { id: 'ctx-revoked', status: 'revoked' });
  assert.deepEqual(entries.find((entry) => entry.id === 'ctx-deleted'), { id: 'ctx-deleted', status: 'deleted' });
  assert.equal(mapped.provenance.entries.byId.some((record) => excludedIds.includes(record.id)), false);

  const active = entries.find((entry) => entry.id === 'ctx-active');
  assert.equal(active.topic, 'deploy-policy');
  assert.equal(active.trust, 'trusted');
  assert.equal(active.pinned, true);
  assert.deepEqual(active.scope, { projectId: 'p1' });
  assert.deepEqual(active.source, { type: 'owner' });
  assert.equal(active.reviewAt, iso(NOW + 30 * DAY));
  assert.equal(active.reviewIntervalDays, 90);
  assert.equal(active.contentHash, contextQualityContentHash(state.entries.find((entry) => entry.id === 'ctx-active').content));
  assert.equal('tokenEstimate' in active, false, 'unknown token estimate must not be fabricated');
  for (const forbidden of ['title', 'content', 'excerpt', 'tags', 'category', 'owner', 'createdAt', 'approvedBy', 'approvedAt', 'redaction']) {
    assert.equal(forbidden in active, false, `${forbidden} must not be copied into quality input`);
  }

  const outdatedInput = entries.find((entry) => entry.id === 'ctx-outdated');
  assert.equal(outdatedInput.reviewAt, iso(NOW - DAY));
  assert.equal(outdatedInput.reviewIntervalDays, 30);
  assert.equal('reviewedAt' in outdatedInput, false, 'missing lastReviewedAt must stay missing');

  assert.equal(mapped.provenance.entries.contentHash.derived, 6);
  assert.equal(mapped.provenance.entries.contentHash.stored, 0);
  assert.equal(mapped.provenance.entries.contentHash.unknown, 0);
  assert.deepEqual(mapped.provenance.entries.tokenEstimate, {
    mode: 'unknown', stored: 0, estimate: 0, unknown: 6,
  });

  // A bare managerState (no v7 document digest) is accepted and flagged as unverified.
  const bare = mapContextQualityInput(state);
  assert.equal(bare.provenance.state.digestVerified, null);
  assert.equal(bare.provenance.state.digest, null);
  assert.deepEqual(bare.input.entries, mapped.input.entries);
});

test('adapter: report is content-free for active and excluded entries; revoked/deleted never appear as metadata', () => {
  const { document, secrets } = baseState();
  const bundle = buildContextQualityBundle(document, {}, { now: NOW });

  assert.equal(bundle.schema, CONTEXT_QUALITY_ADAPTER_SCHEMA);
  assert.equal(bundle.version, CONTEXT_QUALITY_ADAPTER_VERSION);
  assert.equal(bundle.readOnly, true);
  assert.equal(bundle.autoApply, false);
  assert.equal(bundle.report.schema, CONTEXT_QUALITY_SCHEMA);
  assert.equal(bundle.report.readOnly, true);
  assert.equal(bundle.report.autoApply, false);
  assert.equal(bundle.report.assessedAt, iso(NOW));
  assert.match(bundle.report.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(Object.isFrozen(bundle), true);
  assert.equal(Object.isFrozen(bundle.report), true);
  assert.equal(Object.isFrozen(bundle.correctionRoutes), true);

  const serialized = JSON.stringify(bundle);
  for (const secret of secrets) {
    assert.equal(serialized.includes(secret), false, `secret sentinel ${secret} leaked into the bundle`);
  }
  for (const forbiddenKey of ['"content"', '"title"', '"excerpt"', '"tags"']) {
    assert.equal(serialized.includes(forbiddenKey), false, `${forbiddenKey} must not be present in the bundle`);
  }

  assert.deepEqual(
    bundle.report.excluded.map((item) => `${item.id}:${item.reason}`).sort(),
    ['ctx-deleted:deleted', 'ctx-excluded:excluded', 'ctx-proposed:proposed', 'ctx-revoked:revoked'],
  );
  for (const item of bundle.report.excluded) assert.deepEqual(Object.keys(item).sort(), ['id', 'reason']);
  assert.deepEqual(bundle.report.summary.excludedEntries, { deleted: 1, revoked: 1, proposed: 1, excluded: 1 });
  assert.equal(bundle.report.summary.entries, 10);
  assert.equal(bundle.report.summary.assessedEntries, 6);

  assert.equal(bundle.report.audit[0].action, 'assess_context_quality');
  for (const event of bundle.report.audit) {
    const text = JSON.stringify(event);
    assert.equal(text.includes('SENTINEL'), false);
    assert.equal(/"content"|"title"|"excerpt"|"topic"/.test(text), false);
  }

  // The excluded ids are never a source of findings; the only finding about
  // one is the retained-revoked delete recommendation (id only).
  const findingsWithExcluded = [
    ...bundle.report.outdated, ...bundle.report.expired, ...bundle.report.missingEvidence,
    ...bundle.report.superseded, ...bundle.report.staleLowTrust,
    ...bundle.report.contradictions.flatMap((c) => c.entries),
    ...bundle.report.duplicates.exact.flatMap((g) => g.entryIds),
    ...bundle.report.duplicates.near.flatMap((g) => g.entryIds),
  ].map((item) => item.id ?? item);
  for (const id of ['ctx-revoked', 'ctx-deleted', 'ctx-proposed', 'ctx-excluded']) {
    assert.equal(findingsWithExcluded.includes(id), false, `${id} must not be a quality finding`);
  }
  const revokedCorrection = bundle.report.corrections.find((c) => c.entryId === 'ctx-revoked');
  assert.equal(revokedCorrection.action, 'delete');
  assert.equal(revokedCorrection.reason, 'revoked_entry_retained');
  assert.deepEqual(revokedCorrection.payload, {});
});

test('adapter: persisted review/expiry dates are used honestly; missing reviewAt falls back to updatedAt only via the core', () => {
  const { document, manager } = baseState();
  const bundle = buildContextQualityBundle(document, {}, { now: NOW });
  const report = bundle.report;

  const outdated = report.outdated.find((item) => item.id === 'ctx-outdated');
  assert.ok(outdated, 'reviewAt in the past must be outdated');
  assert.equal(outdated.reviewBasis, 'reviewAt');
  assert.equal(outdated.dueAt, iso(NOW - DAY));
  assert.equal(outdated.reviewedAt, null, 'lastReviewedAt was never set; createdAt must not be substituted');
  assert.equal(outdated.reviewIntervalDays, 30);
  assert.equal(outdated.contentHash, contextQualityContentHash(manager.exportState().entries.find((e) => e.id === 'ctx-outdated').content));

  assert.deepEqual(report.outdated.map((item) => item.id), ['ctx-outdated']);
  assert.equal(report.outdated.some((item) => item.id === 'ctx-active'), false);
  assert.equal(report.staleLowTrust.some((item) => item.id === 'ctx-active'), false);

  const expiredDate = report.expired.find((item) => item.id === 'ctx-expired-date');
  assert.ok(expiredDate);
  assert.equal(expiredDate.status, 'approved');
  assert.equal(expiredDate.expiredBy, 'date');
  assert.equal(expiredDate.expiresAt, iso(NOW - 3 * DAY));
  const expiredStatus = report.expired.find((item) => item.id === 'ctx-expired-status');
  assert.ok(expiredStatus);
  assert.equal(expiredStatus.expiredBy, 'status');

  assert.ok(report.staleLowTrust.some((item) => item.id === 'ctx-untrusted'));
  assert.equal(report.summary.issueCounts.missingTrust, 0);

  // A restorable managerState with review history removed: the adapter does
  // not invent reviewedAt; the core's documented updatedAt basis applies.
  const state = JSON.parse(JSON.stringify(document.managerState));
  const target = state.entries.find((entry) => entry.id === 'ctx-active');
  target.reviewAt = null;
  target.lastReviewedAt = null;
  target.reviewIntervalDays = 3; // updatedAt + 3 days is already past NOW
  ContextManager.restore(state, { clock: () => NOW }); // fixture must remain a valid real ContextManager state
  const noReviewDoc = persistedDocument(state);
  const mappedNoReview = mapContextQualityInput(noReviewDoc);
  const mappedEntry = mappedNoReview.input.entries.find((entry) => entry.id === 'ctx-active');
  assert.equal('reviewAt' in mappedEntry, false);
  assert.equal('reviewedAt' in mappedEntry, false);
  const noReviewReport = buildContextQualityBundle(noReviewDoc, {}, { now: NOW }).report;
  const flagged = noReviewReport.outdated.find((item) => item.id === 'ctx-active');
  assert.ok(flagged);
  assert.equal(flagged.reviewBasis, 'updatedAt');
  assert.equal(flagged.dueAt, iso(Date.parse(target.updatedAt) + target.reviewIntervalDays * DAY));
  assert.equal(target.reviewAt, null);
  assert.equal(flagged.reviewedAt, null);
});

test('adapter: a scoped/global authorized current requirement outranks same-topic memory; identical text is not a conflict and unauthorized requirements are ignored', () => {
  const { document } = priorityState();
  const requirement = (over = {}) => ({
    id: 'req-green',
    text: 'Use the green deployment window for production releases.',
    topic: 'deploy-policy',
    authorized: true,
    authorizedBy: 'owner',
    authorizedAt: iso(NOW - DAY),
    sourceRef: 'prompt_requirement:req-green',
    ...over,
  });

  const overriding = buildContextQualityBundle(document, { currentRequirements: [requirement()] }, { now: NOW });
  assert.equal(overriding.report.currentRequirements.length, 1);
  assert.equal(overriding.report.currentRequirements[0].id, 'req-green');
  assert.equal(overriding.report.currentRequirements[0].contentHash, contextQualityContentHash(requirement().text));
  assert.deepEqual(overriding.report.currentRequirements[0].source, { type: null, ref: 'prompt_requirement:req-green', status: 'available' });
  assert.equal(overriding.report.currentRequirements[0].authorized, true);
  assert.equal(overriding.report.currentRequirements[0].authorizedBy, 'owner');
  assert.equal('text' in overriding.report.currentRequirements[0], false, 'requirement text must not be copied into the report');
  assert.equal(JSON.stringify(overriding).includes('green deployment window'), false);

  const contradiction = overriding.report.contradictions.find((item) => item.kind === 'current_requirement_overrides_memory');
  assert.ok(contradiction, 'current requirement must override same-topic memory');
  assert.equal(contradiction.priority, 'current_requirement');
  assert.equal(contradiction.resolution, 'current_requirement_wins');
  assert.equal(contradiction.winnerType, 'current_requirement');
  assert.equal(contradiction.winnerId, 'req-green');
  assert.equal(contradiction.requirement.id, 'req-green');
  assert.deepEqual(contradiction.entries.map((entry) => entry.id), ['ctx-memory']);
  assert.ok(overriding.report.corrections.some((c) => c.entryId === 'ctx-memory' && c.reason === 'overridden_by_current_requirement'));
  assert.equal(overriding.report.summary.issueCounts.contradictoryEntries, 1);
  assert.equal(JSON.stringify(overriding.provenance).includes('green deployment window'), false);

  // Same text as the stored memory content -> same derived hash -> no override.
  const matching = buildContextQualityBundle(document, {
    currentRequirements: [requirement({ id: 'req-same', text: 'Use the blue deployment window for production releases.' })],
  }, { now: NOW });
  assert.equal(matching.report.contradictions.some((item) => item.kind.startsWith('current_requirement')), false);
  assert.equal(matching.report.currentRequirements[0].contentHash,
    contextQualityContentHash('Use the blue deployment window for production releases.'));

  // Unauthorized requirement is recorded as ignored and never wins.
  const unauthorized = buildContextQualityBundle(document, {
    currentRequirements: [requirement({ id: 'req-unauthorized', authorized: false })],
  }, { now: NOW });
  assert.deepEqual(unauthorized.report.currentRequirements, []);
  assert.deepEqual(unauthorized.report.ignoredRequirements, [{ id: 'req-unauthorized', reason: 'not_authorized' }]);
  assert.equal(unauthorized.report.contradictions.length, 0);

  // A requirement scoped to another scope does not override p1 memory; scoped to p1 it does.
  const otherScope = buildContextQualityBundle(document, {
    currentRequirements: [requirement({ id: 'req-other-scope', scope: { projectId: 'p2' } })],
  }, { now: NOW });
  assert.equal(otherScope.report.currentRequirements[0].scopeKey.includes('p2'), true);
  assert.equal(otherScope.report.contradictions.length, 0);
  const ownScope = buildContextQualityBundle(document, {
    currentRequirements: [requirement({ id: 'req-own-scope', scope: { projectId: 'p1' } })],
  }, { now: NOW });
  assert.equal(ownScope.report.contradictions[0].kind, 'current_requirement_overrides_memory');
  assert.equal(ownScope.report.contradictions[0].winnerId, 'req-own-scope');
});

test('adapter: derived contentHash enables exact/near duplicate detection, and stored-only mode does not invent hashes', () => {
  const { manager } = freshManager();
  addEntry(manager, 'ctx-dup-a', { topic: 'release-notes', content: 'The same stored release note text.' });
  addEntry(manager, 'ctx-dup-b', { topic: 'release-notes', content: 'The same stored release note text.' });
  addEntry(manager, 'ctx-near', { topic: 'release-notes', content: 'A different stored release note text.' });
  const document = persistedDocument(manager.exportState());

  const derived = buildContextQualityBundle(document, {}, { now: NOW });
  assert.equal(derived.report.duplicates.exact.length, 1);
  assert.deepEqual(derived.report.duplicates.exact[0].entryIds, ['ctx-dup-a', 'ctx-dup-b']);
  assert.equal(derived.report.duplicates.exact[0].contentHash, contextQualityContentHash('The same stored release note text.'));
  assert.equal(derived.report.duplicates.near.length, 1);
  assert.equal(derived.report.duplicates.near[0].entryIds.length, 3);
  assert.ok(derived.report.corrections.some((c) => c.action === 'delete' && c.reason === 'exact_duplicate'));

  const noHashes = buildContextQualityBundle(document, { contentHashMode: 'stored-only' }, { now: NOW });
  assert.equal(noHashes.report.duplicates.exact.length, 0);
  assert.equal(noHashes.report.duplicates.near.length, 1, 'topic-only near duplicates still work without hashes');
  assert.equal(noHashes.report.duplicates.near[0].entryIds.length, 3);
  assert.equal(noHashes.provenance.entries.contentHash.unknown, 3);
  assert.equal(noHashes.provenance.entries.contentHash.derived, 0);

  // Stored values win when a state view carries them; the source is labelled honestly.
  const withStored = JSON.parse(JSON.stringify(document.managerState));
  withStored.entries[0].contentHash = 'stored-hash-a';
  withStored.entries[0].tokenEstimate = 77;
  const storedMapped = mapContextQualityInput(withStored);
  const storedEntry = storedMapped.input.entries.find((entry) => entry.id === 'ctx-dup-a');
  assert.equal(storedEntry.contentHash, 'stored-hash-a');
  assert.equal(storedEntry.tokenEstimate, 77);
  assert.deepEqual(
    storedMapped.provenance.entries.byId.find((record) => record.id === 'ctx-dup-a'),
    { id: 'ctx-dup-a', contentHashSource: 'stored', tokenEstimateSource: 'stored', tokenEstimate: 77 },
  );
  assert.equal(storedMapped.provenance.entries.contentHash.stored, 1);
  assert.equal(storedMapped.provenance.entries.tokenEstimate.stored, 1);
});

test('adapter: token estimates stay unknown by default and are explicitly labelled estimates only on request', () => {
  const { document, state } = baseState();

  const unknownMap = mapContextQualityInput(document);
  for (const entry of unknownMap.input.entries) {
    const status = entry.status;
    if (['deleted', 'revoked', 'proposed', 'excluded'].includes(status)) continue;
    assert.equal('tokenEstimate' in entry, false);
  }
  const unknownReport = buildContextQualityBundle(document, {}, { now: NOW }).report;
  assert.equal(unknownReport.summary.tokenImpact.tokens, 0);
  assert.equal(unknownReport.summary.tokenImpact.activeTokens, 0);
  assert.deepEqual(unknownMap.provenance.entries.tokenEstimate, {
    mode: 'unknown', stored: 0, estimate: 0, unknown: 6,
  });

  const estimated = buildContextQualityBundle(document, { tokenEstimateMode: 'estimate' }, { now: NOW });
  assert.equal(estimated.provenance.entries.tokenEstimate.mode, 'estimate');
  assert.equal(estimated.provenance.entries.tokenEstimate.estimate, 6);
  assert.equal(estimated.provenance.entries.tokenEstimate.unknown, 0);
  let expectedTokens = 0;
  for (const entry of state.entries) {
    if (['deleted', 'revoked', 'proposed', 'excluded'].includes(entry.status)) continue;
    const expected = estimateContextQualityTokens(entry.content);
    assert.equal(Number.isInteger(expected), true);
    expectedTokens += expected;
    const provenanceRecord = estimated.provenance.entries.byId.find((record) => record.id === entry.id);
    assert.equal(provenanceRecord.tokenEstimateSource, 'estimate');
    assert.equal(provenanceRecord.tokenEstimate, expected);
  }
  assert.equal(estimated.report.summary.tokenImpact.tokens, expectedTokens);
  assert.equal(estimated.report.summary.tokenImpact.tokens, estimated.report.tokenImpact.totals.tokens);

  // The estimator is documented as a byte-based approximation, not provider tokens.
  assert.equal(estimateContextQualityTokens('abcdefgh'), 2);
  assert.equal(estimateContextQualityTokens('é'), 1);
  assert.equal(estimateContextQualityTokens(null), null);
  assert.equal(contextQualityContentHash(null), null);
  assert.match(contextQualityContentHash('abc'), /^sha256:[0-9a-f]{64}$/);
});

test('adapter: retrieval metadata is mapped; revoked/deleted refs are ignored, flagged for rebuild and never counted', () => {
  const { document } = baseState();
  const retrieval = {
    id: 'ret-1',
    at: iso(NOW),
    scope: { projectId: 'p1' },
    entryIds: ['ctx-active', 'ctx-revoked', 'ctx-deleted'],
    tokenCounts: { 'ctx-active': 10, 'ctx-revoked': 999, 'ctx-deleted': 888 },
  };
  const bundle = buildContextQualityBundle(document, {
    tokenEstimateMode: 'estimate',
    retrievalMetadata: [retrieval],
  }, { now: NOW });
  const summary = bundle.report.retrievedScopeSummary;
  assert.equal(summary.totals.retrievals, 1);
  assert.equal(summary.totals.returnedRefs, 1);
  assert.equal(summary.totals.ignoredRefs, 2);
  assert.equal(summary.totals.tokens, 10, 'excluded ref token counts must not be counted');
  assert.equal(summary.totals.uniqueEntryCount, 1);
  assert.deepEqual(summary.ignored, [
    { id: 'ctx-deleted', reason: 'deleted' },
    { id: 'ctx-revoked', reason: 'revoked' },
  ]);
  assert.deepEqual(summary.ineligibleEntryIds, ['ctx-deleted', 'ctx-revoked']);
  assert.equal(bundle.report.summary.retrieval.ignoredRefs, 2);
  assert.equal(bundle.report.summary.rebuildIndexRecommended, true);
  assert.deepEqual(summary.byScope.map((bucket) => bucket.tokens), [10]);
  const rebuild = bundle.report.corrections.find((correction) => correction.action === 'rebuild_index');
  assert.ok(rebuild);
  assert.equal(rebuild.entryId, null);
  assert.deepEqual(rebuild.payload.entryIds, ['ctx-deleted', 'ctx-revoked']);
  const rebuildHint = bundle.correctionRoutes.find((hint) => hint.action === 'rebuild_index');
  assert.equal(rebuildHint.path, '/api/v1/v7/context/rebuild');
  assert.equal(rebuildHint.method, 'POST');
  assert.deepEqual(rebuildHint.body, {});
  assert.equal(rebuildHint.supported, true);
  assert.equal(rebuildHint.complete, true);

  assert.equal(bundle.provenance.retrievals.native, 1);
  assert.equal(bundle.provenance.retrievals.total, 1);
  assert.equal(JSON.stringify(bundle).includes('ctx-revoked'), true, 'ids may appear (ignored[]), only content-free');
  assert.equal(JSON.stringify(bundle).includes('SENTINEL_CTX_REVOKED_W328'), false);
});

test('adapter: prompt-context metadata (shall.promptContextInjection.v1) becomes an observed retrieval without invented tokens or scopes', () => {
  const { document } = baseState();
  const metadata = {
    schema: PROMPT_CONTEXT_SCHEMA,
    promptId: 'prompt-1',
    executionId: 'exec-1',
    projectId: 'p1',
    workspaceId: 'w1',
    providerDestination: 'local',
    retrievedAt: iso(NOW - 1000),
    entryIds: ['ctx-active'],
    requirementIds: ['req-green'],
    digest: `sha256:${'a'.repeat(64)}`,
  };
  const bundle = buildContextQualityBundle(document, { retrievalMetadata: [metadata] }, { now: NOW });
  const summary = bundle.report.retrievedScopeSummary;
  assert.equal(summary.totals.retrievals, 1);
  assert.equal(summary.totals.returnedRefs, 1);
  assert.equal(summary.totals.ignoredRefs, 0);
  assert.equal(summary.totals.tokens, 0, 'prompt metadata carries no token counts and unknown entry estimates are 0');
  assert.deepEqual(summary.retrievalScopes[0].scope, { projectId: 'p1', workspaceId: 'w1', runId: 'prompt-1' });
  assert.equal(summary.byScope[0].scopeKey.includes('"projectId":"p1"'), true);
  assert.equal(bundle.provenance.retrievals.promptContextMetadataAdapted, 1);
  assert.equal(bundle.provenance.retrievals.native, 0);

  // Unknown entry ids are ignored by the core and trigger a rebuild hint.
  const unknown = buildContextQualityBundle(document, {
    retrievals: [{ scope: 'p1', entryIds: ['ghost-entry'] }],
  }, { now: NOW });
  assert.deepEqual(unknown.report.retrievedScopeSummary.ignored, [{ id: 'ghost-entry', reason: 'unknown_entry' }]);
  assert.equal(unknown.report.summary.rebuildIndexRecommended, true);
  assert.deepEqual(unknown.report.retrievedScopeSummary.ineligibleEntryIds, ['ghost-entry']);

  assertAdapterError(
    () => mapContextQualityInput(document, { retrievalMetadata: [{ schema: PROMPT_CONTEXT_SCHEMA, projectId: 'p1' }] }),
    'context_quality/invalid_retrieval',
  );
  assertAdapterError(
    () => mapContextQualityInput(document, { retrievals: [], retrievalMetadata: [] }),
    'context_quality/invalid_inputs',
  );
});

test('adapter: report correction descriptors map to existing context API routes (review/edit/delete/expire/rebuild)', () => {
  const { document } = baseState();
  const bundle = buildContextQualityBundle(document, {
    retrievalMetadata: [{ id: 'ret-1', scope: { projectId: 'p1' }, entryIds: ['ctx-revoked'] }],
  }, { now: NOW });

  assert.equal(bundle.correctionRoutes.length, bundle.report.corrections.length);
  assert.deepEqual(contextQualityCorrectionRouteHints(bundle.report), bundle.correctionRoutes);

  for (const hint of bundle.correctionRoutes) {
    assert.equal(hint.schema, CONTEXT_QUALITY_ADAPTER_ROUTE_HINT_SCHEMA);
    assert.equal(hint.requiresOwnerAction, true);
    assert.equal(hint.autoApply, false);
    assert.equal(hint.supported, true, `every correction in this fixture maps (${hint.action})`);
    assert.equal(hint.method, 'POST');
    assert.equal(hint.path.startsWith('/api/v1/v7/context'), true);
    assert.equal(hint.entryId === null || typeof hint.entryId === 'string', true);
    assert.equal(Object.isFrozen(hint), true);
  }

  const reviewHint = bundle.correctionRoutes.find((hint) => hint.action === 'review' && hint.entryId === 'ctx-outdated');
  assert.ok(reviewHint);
  assert.equal(reviewHint.path, '/api/v1/v7/context/entries/ctx-outdated/review');
  assert.deepEqual(reviewHint.body, { intervalDays: 30 });
  assert.deepEqual(reviewHint.unmappedFields, ['reviewedAt']);
  assert.equal(reviewHint.complete, false);
  assert.ok(reviewHint.notes.some((note) => note.includes('server clock')));

  const editHint = bundle.correctionRoutes.find((hint) => hint.action === 'edit' && hint.entryId === 'ctx-missing-topic');
  assert.ok(editHint);
  assert.equal(editHint.path, '/api/v1/v7/context/entries/ctx-missing-topic/edit');
  assert.equal(editHint.body, null);
  assert.equal(editHint.needsOwnerValues, true);
  assert.deepEqual(editHint.suggestedFields, ['topic']);
  assert.equal(editHint.complete, false);

  const revokeHint = bundle.correctionRoutes.find((hint) => hint.action === 'delete' && hint.entryId === 'ctx-revoked');
  assert.ok(revokeHint);
  assert.equal(revokeHint.path, '/api/v1/v7/context/entries/ctx-revoked/delete');
  assert.deepEqual(revokeHint.body, {});
  assert.equal(revokeHint.complete, true);

  const expireHint = bundle.correctionRoutes.find((hint) => hint.action === 'expire' && hint.entryId === 'ctx-expired-date');
  assert.ok(expireHint);
  assert.equal(expireHint.path, '/api/v1/v7/context/entries/ctx-expired-date/expire');

  const expiredStatusHint = bundle.correctionRoutes.find((hint) => hint.action === 'delete' && hint.entryId === 'ctx-expired-status');
  assert.ok(expiredStatusHint);
  assert.equal(expiredStatusHint.path, '/api/v1/v7/context/entries/ctx-expired-status/delete');
});

test('adapter: ownerCorrectionDescriptor edit/review/set_trust/pin/unpin/revoke/expire/delete/rebuild route hints match the real API surface', () => {
  const edit = ownerCorrectionDescriptor({
    action: 'edit', entryId: 'ctx-1',
    patch: { topic: 'new-topic', reviewIntervalDays: 30, reviewAt: iso(NOW + 30 * DAY), expiresAt: iso(NOW + 90 * DAY) },
  });
  const editHint = contextQualityCorrectionRouteHint(edit);
  assert.equal(editHint.supported, true);
  assert.equal(editHint.complete, true);
  assert.equal(editHint.method, 'POST');
  assert.equal(editHint.path, '/api/v1/v7/context/entries/ctx-1/edit');
  assert.deepEqual(editHint.body, {
    topic: 'new-topic', reviewIntervalDays: 30, reviewAt: iso(NOW + 30 * DAY), expiresAt: iso(NOW + 90 * DAY),
  });
  assert.deepEqual(editHint.unmappedFields, []);
  assert.equal(editHint.correctionId, null);

  const partialEdit = ownerCorrectionDescriptor({
    action: 'edit', entryId: 'ctx-1', patch: { source: 'doc-9', reviewedAt: iso(NOW), contentHash: 'hash-x' },
  });
  const partialHint = contextQualityCorrectionRouteHint(partialEdit);
  assert.equal(partialHint.supported, false);
  assert.equal(partialHint.path, null);
  assert.equal(partialHint.body, null);
  assert.equal(partialHint.complete, false);
  assert.deepEqual(partialHint.unmappedFields, ['contentHash', 'reviewedAt', 'source']);

  const review = ownerCorrectionDescriptor({
    action: 'review', entryId: 'ctx-1', reviewedAt: iso(NOW), reviewIntervalDays: 30,
  });
  const reviewHint = contextQualityCorrectionRouteHint(review);
  assert.equal(reviewHint.path, '/api/v1/v7/context/entries/ctx-1/review');
  assert.deepEqual(reviewHint.body, { intervalDays: 30 });
  assert.deepEqual(reviewHint.unmappedFields, ['reviewedAt']);
  assert.equal(reviewHint.complete, false);

  const reviewNoDate = ownerCorrectionDescriptor({ action: 'review', entryId: 'ctx-1', reviewIntervalDays: 30 });
  assert.equal(contextQualityCorrectionRouteHint(reviewNoDate).complete, true);

  const trust = ownerCorrectionDescriptor({ action: 'set_trust', entryId: 'ctx-1', trust: 'trusted' });
  const trustHint = contextQualityCorrectionRouteHint(trust);
  assert.equal(trustHint.path, '/api/v1/v7/context/entries/ctx-1/approve');
  assert.deepEqual(trustHint.body, { trustLevel: 'trusted' });
  assert.equal(trustHint.precondition, "entry.status === 'proposed'");
  assert.equal(trustHint.complete, false);
  assert.ok(trustHint.notes.some((note) => note.includes('no existing context route changes trust on an already-approved entry')));

  for (const [action, expectedPath, expectedBody] of [
    ['pin', '/api/v1/v7/context/entries/ctx-1/pin', { pinned: true }],
    ['unpin', '/api/v1/v7/context/entries/ctx-1/pin', { pinned: false }],
    ['revoke', '/api/v1/v7/context/entries/ctx-1/revoke', {}],
    ['expire', '/api/v1/v7/context/entries/ctx-1/expire', {}],
    ['delete', '/api/v1/v7/context/entries/ctx-1/delete', {}],
  ]) {
    const descriptor = ownerCorrectionDescriptor({ action, entryId: 'ctx-1' });
    const hint = contextQualityCorrectionRouteHint(descriptor);
    assert.equal(hint.supported, true, action);
    assert.equal(hint.complete, true, action);
    assert.equal(hint.path, expectedPath, action);
    assert.deepEqual(hint.body, expectedBody, action);
  }

  const rebuild = ownerCorrectionDescriptor({ action: 'rebuild_index' });
  const rebuildHint = contextQualityCorrectionRouteHint(rebuild);
  assert.equal(rebuildHint.path, '/api/v1/v7/context/rebuild');
  assert.deepEqual(rebuildHint.body, {});
  assert.equal(rebuildHint.complete, true);
  assert.equal(rebuildHint.entryId, null);

  const scopedRebuild = ownerCorrectionDescriptor({ action: 'rebuild_index', scope: { projectId: 'p1' } });
  const scopedHint = contextQualityCorrectionRouteHint(scopedRebuild);
  assert.equal(scopedHint.path, '/api/v1/v7/context/rebuild');
  assert.deepEqual(scopedHint.unmappedFields, ['scope']);
  assert.equal(scopedHint.complete, false);

  // Pure mapping: the descriptor is not mutated (it is frozen by the core).
  assert.equal(Object.isFrozen(edit), true);
  assert.equal(Object.isFrozen(edit.payload), true);
  assert.equal(edit.schema, CONTEXT_QUALITY_CORRECTION_SCHEMA);

  assertAdapterError(() => contextQualityCorrectionRouteHint(null), 'context_quality/invalid_correction');
  assertAdapterError(() => contextQualityCorrectionRouteHint({ action: 'approve', entryId: 'ctx-1' }), 'context_quality/invalid_correction');
  assertAdapterError(() => contextQualityCorrectionRouteHint({ action: 'revoke' }), 'context_quality/invalid_correction');
  assertAdapterError(
    () => contextQualityCorrectionRouteHint({ action: 'set_trust', entryId: 'ctx-1', payload: { trust: 'made-up' } }),
    'context_quality/invalid_correction',
  );
});

test('adapter: SQLite loader reads real persisted documents read-only, verifies the digest and leaves the file bytes unchanged', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w328-context-quality-'));
  const dbPath = join(dir, 'context-quality.db');
  try {
    const { document, state } = baseState();
    const db = new DatabaseSync(dbPath);
    try {
      db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT)');
      db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
        .run(V7_CONTEXT_STATE_KEY, JSON.stringify(document), iso(NOW));
    } finally {
      db.close();
    }
    const hashFile = () => createHash('sha256').update(readFileSync(dbPath)).digest('hex');
    const before = hashFile();

    const ro = new DatabaseSync(dbPath, { readOnly: true });
    let loaded;
    try {
      loaded = loadPersistedContextState(ro);
    } finally {
      ro.close();
    }
    assert.equal(loaded.digestVerified, true);
    assert.equal(loaded.digest, document.digest);
    assert.equal(loaded.savedAt, iso(NOW));
    assert.deepEqual(loaded.document, document);
    assert.equal(loaded.managerState.entries.length, state.entries.length);
    assert.equal(hashFile(), before, 'loader must not change database bytes');

    const viaSqlite = assessContextQualityFromSqlite(dbPath, {}, { now: NOW });
    const direct = buildContextQualityBundle(document, {}, { now: NOW });
    assert.equal(viaSqlite.report.digest, direct.report.digest);
    assert.equal(JSON.stringify(viaSqlite), JSON.stringify(direct));
    assert.equal(hashFile(), before, 'assessContextQualityFromSqlite must not change database bytes');
    assert.equal(viaSqlite.readOnly, true);
    assert.equal(viaSqlite.report.summary.entries, 10);

    // Current requirements are observations supplied by the caller and are
    // never read from or written to the database by this adapter.
    const withReq = assessContextQualityFromSqlite(dbPath, {
      currentRequirements: [{
        id: 'req-green', text: 'Use the green deployment window.', topic: 'deploy-policy',
        authorized: true, authorizedBy: 'owner', authorizedAt: iso(NOW), sourceRef: 'prompt_requirement:req-green',
      }],
    }, { now: NOW });
    assert.equal(withReq.report.contradictions[0].winnerId, 'req-green');
    assert.equal(hashFile(), before);

    // Tampered managerState under the old digest fails closed.
    const tampered = JSON.parse(JSON.stringify(document));
    tampered.managerState.entries.find((entry) => entry.id === 'ctx-active').topic = 'tampered';
    const writer = new DatabaseSync(dbPath);
    try {
      writer.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(JSON.stringify(tampered), V7_CONTEXT_STATE_KEY);
    } finally {
      writer.close();
    }
    assertAdapterError(() => assessContextQualityFromSqlite(dbPath, {}, { now: NOW }), 'context_quality/state_digest_mismatch');

    // Missing state and invalid JSON fail with typed adapter errors.
    const emptyPath = join(dir, 'empty.db');
    const emptyDb = new DatabaseSync(emptyPath);
    try {
      emptyDb.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT)');
    } finally {
      emptyDb.close();
    }
    assertAdapterError(() => assessContextQualityFromSqlite(emptyPath, {}, { now: NOW }), 'context_quality/state_not_found');
    const noRowDb = new DatabaseSync(emptyPath);
    try {
      assertAdapterError(() => loadPersistedContextState(noRowDb), 'context_quality/state_not_found');
    } finally {
      noRowDb.close();
    }
    const badJsonDb = new DatabaseSync(emptyPath);
    try {
      badJsonDb.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
        .run(V7_CONTEXT_STATE_KEY, '{not-json', iso(NOW));
      assertAdapterError(() => loadPersistedContextState(badJsonDb), 'context_quality/state_invalid_json');
    } finally {
      badJsonDb.close();
    }
    assertAdapterError(() => loadPersistedContextState(null), 'context_quality/invalid_db');
    assertAdapterError(() => assessContextQualityFromSqlite(''), 'context_quality/invalid_db_path');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('adapter: malformed state/inputs/options fail closed; the clock is always injected; source has no wall-clock or mutating SQL', () => {
  const { document } = baseState();
  const before = JSON.stringify(document);
  assertAdapterError(() => mapContextQualityInput(null), 'context_quality/invalid_state');
  assertAdapterError(() => mapContextQualityInput({ schema: 'something.else' }), 'context_quality/unsupported_state_schema');
  assertAdapterError(() => mapContextQualityInput({ schema: 'shall.contextManager.state.v1', entries: 'nope' }), 'context_quality/invalid_state');
  assertAdapterError(
    () => mapContextQualityInput({ ...document, digest: '0'.repeat(64) }),
    'context_quality/state_digest_mismatch',
  );
  assertAdapterError(
    () => mapContextQualityInput({ ...document, managerState: { ...document.managerState, entries: [] }, digest: document.digest }),
    'context_quality/state_digest_mismatch',
  );
  assertAdapterError(() => mapContextQualityInput(document, 'nope'), 'context_quality/invalid_inputs');
  assertAdapterError(() => mapContextQualityInput(document, { unknown: true }), 'context_quality/invalid_inputs');
  assertAdapterError(() => mapContextQualityInput(document, { tokenEstimateMode: 'magic' }), 'context_quality/invalid_inputs');
  assertAdapterError(() => mapContextQualityInput(document, { contentHashMode: 'magic' }), 'context_quality/invalid_inputs');
  assertAdapterError(() => mapContextQualityInput(document, { currentRequirements: 'nope' }), 'context_quality/invalid_inputs');
  assertAdapterError(() => mapContextQualityInput(document, { retrievals: 'nope' }), 'context_quality/invalid_inputs');

  assert.throws(
    () => buildContextQualityBundle(document),
    (error) => error?.code === 'contextQuality/missing-clock',
    'the adapter must not use a wall clock when none is injected',
  );
  assertAdapterError(() => buildContextQualityBundle(document, {}, { now: NOW, extra: true }), 'context_quality/invalid_options');
  assertAdapterError(() => buildContextQualityBundle(document, {}, 'nope'), 'context_quality/invalid_options');

  const viaNow = buildContextQualityBundle(document, {}, { now: NOW });
  const viaClock = buildContextQualityBundle(document, {}, { clock: () => NOW });
  assert.equal(viaNow.report.digest, viaClock.report.digest);
  assert.equal(JSON.stringify(document), before, 'bundle construction must not mutate the persisted document');

  const source = readFileSync(new URL('../src/contextQualityAdapter.js', import.meta.url), 'utf8');
  assert.equal(/Date\.now\s*\(/.test(source), false, 'no implicit wall clock');
  assert.equal(/new Date\s*\(/.test(source), false, 'no implicit wall clock');
  assert.equal(/\b(UPDATE\s+|INSERT\s+INTO|DELETE\s+FROM|ALTER\s+TABLE|DROP\s+TABLE|REPLACE\s+INTO)/.test(source), false, 'no mutating SQL');
  assert.equal(/\bfetch\s*\(|https?\.request|http\.request/.test(source), false, 'no HTTP request code');
  assert.equal(/\.(createEntry|approve|edit|pin|exclude|expire|revoke|delete|review|rebuild|transfer|setProjectPolicy)\s*\(/.test(source), false,
    'no ContextManager mutator call');
});
