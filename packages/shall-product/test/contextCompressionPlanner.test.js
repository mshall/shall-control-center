// Tests for the deterministic context compression planner.
// Run on Device B: /usr/local/bin/node --test packages/shall-product/test/contextCompressionPlanner.test.js
//
// Node's test runner is the only external machinery: the planner module itself
// has zero imports. These tests assert purity (no ambient clock/randomness/
// network), deterministic ordering, scope isolation and fail-closed protection.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  CONTEXT_COMPRESSION_PLAN_SCHEMA,
  CONTEXT_COMPRESSION_POLICY,
  ContextCompressionPlannerError,
  contextSimilarity,
  contextTextHash,
  normalizeContextText,
  planContextCompression,
  resolveContextCompressionPolicy,
  sha256Hex,
} from '../src/contextCompressionPlanner.js';

const NOW = '2026-12-26T00:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const COMMIT = 'commit-1';
const PROJECT = 'proj-a';

function doc(id, text, extra = {}) {
  return {
    id,
    kind: 'doc',
    text,
    sourceRef: `${id}.md:1`,
    version: 'v1',
    commitSha: COMMIT,
    projectId: PROJECT,
    scope: 'project',
    tokenEstimate: 10,
    ...extra,
  };
}

function sum(id, covered, extra = {}) {
  const hashes = {};
  for (const s of covered) hashes[s.id] = contextTextHash(s.text);
  return {
    id,
    version: 'v1',
    commitSha: COMMIT,
    generatedAt: NOW,
    model: 'local/qwen2.5-coder-7b',
    provenance: 'measured',
    tokenCount: 5,
    coveredSegmentIds: covered.map((s) => s.id),
    coveredHashes: hashes,
    ...extra,
  };
}

function plan(overrides = {}) {
  return planContextCompression({ now: NOW, task: {}, ...overrides });
}

function codes(list) {
  return list.map((entry) => entry.code ?? entry.reasonCode ?? entry.summaryId ?? entry.id);
}

function freezeDeep(value) {
  if (value === null || typeof value !== 'object') return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) freezeDeep(value[key]);
  return value;
}

function assertNoDates(value, pathHint = 'plan') {
  if (value === null || typeof value !== 'object') return;
  assert.equal(value instanceof Date, false, `${pathHint} must not contain a Date instance`);
  for (const [key, child] of Object.entries(value)) assertNoDates(child, `${pathHint}.${key}`);
}

/* ------------------------------------------------------------------------- */
/* Hash / text helpers.                                                       */
/* ------------------------------------------------------------------------- */

test('sha256Hex matches known SHA-256 vectors and normalization collapses whitespace only', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(normalizeContextText('  a\r\n\tb  '), 'a b');
  assert.equal(contextTextHash(' A  b\r\n c '), contextTextHash('A b c'));
  assert.notEqual(contextTextHash('A b c'), contextTextHash('a b c'));
  assert.notEqual(sha256Hex(' raw  text '), contextTextHash('raw text'));
  assert.equal(contextSimilarity('abc def', 'abc def'), 1);
  assert.equal(contextSimilarity('', 'abc'), 0);
});

test('empty input yields a pure, deterministic, frozen ok plan', () => {
  const p = plan();
  assert.equal(p.schema, CONTEXT_COMPRESSION_PLAN_SCHEMA);
  assert.equal(p.schemaVersion, 1);
  assert.equal(p.status, 'ok');
  assert.equal(p.sideEffects, false);
  assert.equal(p.generatedAt, NOW);
  assert.equal(p.nowMs, NOW_MS);
  assert.deepEqual(p.selectedSegments, []);
  assert.deepEqual(p.selectedSummaries, []);
  assert.deepEqual(p.planItems, []);
  assert.deepEqual(p.excludedDuplicates, []);
  assert.deepEqual(p.staleSummaries, []);
  assert.deepEqual(p.protectedSegments, []);
  assert.deepEqual(p.deferredSegments, []);
  assert.deepEqual(p.citations, []);
  assert.deepEqual(p.sourceMap, []);
  assert.equal(p.estimatedTokensBefore, 0);
  assert.equal(p.estimatedTokensAfter, 0);
  assert.equal(p.estimatedSavingsTokens, 0);
  assert.equal(p.estimatedSavingsRatio, 0);
  assert.equal(p.compressionRatio, null);
  assert.equal(p.requiresReview, false);
  assert.deepEqual(p.reviewReasons, []);
  assert.equal(p.unresolvedBudget.hasUnresolved, false);
  assert.equal(p.unresolvedBudget.unresolvedTokens, 0);
  assert.equal(p.model.attempted, false);
  assert.equal(p.model.invocation, null);
  assert.equal(p.accounting.provenance, 'estimated');
  assert.equal(p.accounting.actualProviderTokens, null);
  assert.equal(Object.isFrozen(p), true);
  assert.equal(Object.isFrozen(p.unresolvedBudget), true);
  assert.equal(Object.isFrozen(p.policy), true);
  assertNoDates(p);
});

test('warnings always carry the do-not-compress-secrets guidance and make no redaction claim', () => {
  const p = plan();
  const secrets = p.warnings.find((w) => w.code === 'secrets_not_redacted');
  assert.ok(secrets, 'secrets_not_redacted warning expected');
  assert.match(secrets.message, /secrets|credentials/i);
  assert.match(secrets.message, /redact/i);
  assert.match(secrets.message, /contextManager\.redactSensitive/);
  assert.equal('redacted' in p, false);
  assert.equal(p.accounting.redaction, undefined);
});

/* ------------------------------------------------------------------------- */
/* Exact and near duplicates.                                                 */
/* ------------------------------------------------------------------------- */

test('exact duplicate in one project is excluded with both source refs retained', () => {
  const text = 'Alpha beta gamma delta epsilon zeta theta iota kappa lambda mu.';
  const a = doc('a', text, { tokenEstimate: 12, sourceRef: 'docs/a.md:10' });
  const b = doc('b', text, { tokenEstimate: 12, sourceRef: 'docs/b.md:20' });
  const p = plan({ segments: [b, a] });

  assert.deepEqual(p.selectedSegmentIds, ['a']);
  assert.equal(p.excludedDuplicates.length, 1);
  const d = p.excludedDuplicates[0];
  assert.equal(d.duplicateId, 'b');
  assert.equal(d.duplicateOf, 'a');
  assert.equal(d.matchType, 'exact');
  assert.equal(d.similarity, 1);
  assert.equal(d.reasonCode, 'duplicate_exact');
  assert.equal(d.sourceRef, 'docs/b.md:20');
  assert.equal(d.duplicateSourceRef, 'docs/a.md:10');
  assert.equal(d.tokensSavedEstimate, 12);
  assert.equal(d.whitespaceEquivalent, false);
  assert.equal(d.contentHash, contextTextHash(text));
  assert.deepEqual(p.excludedDuplicateIds, ['b']);
  assert.equal(p.estimatedTokensBefore, 24);
  assert.equal(p.estimatedTokensAfter, 12);
  assert.equal(p.estimatedSavingsTokens, 12);
  assert.equal(p.compressionRatio, 0.5);
  assert.equal(p.requiresReview, false);
  assert.equal(p.selectedSegments[0].text, text);
});

test('whitespace-only differences collide on normalized hash, keeping the raw-text hash distinct', () => {
  const a = doc('a', 'Alpha beta gamma.', { tokenEstimate: 7 });
  const b = doc('b', '  Alpha   beta\ngamma.  ', { tokenEstimate: 7 });
  const p = plan({ segments: [a, b] });

  assert.deepEqual(p.selectedSegmentIds, ['a']);
  assert.equal(p.excludedDuplicates.length, 1);
  assert.equal(p.excludedDuplicates[0].matchType, 'exact');
  assert.equal(p.excludedDuplicates[0].whitespaceEquivalent, true);
  assert.equal(p.selectedSegments[0].contentHash, p.excludedDuplicates[0].contentHash);
  assert.notEqual(sha256Hex(a.text), sha256Hex(b.text));
  assert.equal(p.excludedDuplicates[0].tokensSavedEstimate, 7);
});

test('duplicate detection never crosses project boundaries', () => {
  const text = 'The same sentence appears in two separate projects for a boundary test.';
  const a = doc('a', text, { projectId: 'proj-a' });
  const b = doc('b', text, { projectId: 'proj-b' });
  const p = plan({ segments: [a, b] });

  assert.deepEqual(p.selectedSegmentIds, ['a', 'b']);
  assert.equal(p.excludedDuplicates.length, 0);
  assert.equal(p.estimatedTokensBefore, 20);
  assert.equal(p.estimatedTokensAfter, 20);
  assert.equal(p.requiresReview, false);
});

test('duplicate detection never crosses workspace or scope-kind boundaries', () => {
  const text = 'Shared sentence used to probe scope isolation across all boundary kinds.';
  const w1 = doc('w1', text, { scope: 'workspace', workspaceId: 'ws-1', projectId: null });
  const w2 = doc('w2', text, { scope: 'workspace', workspaceId: 'ws-2', projectId: null });
  const p1 = doc('p1', text, { projectId: 'proj-a' });
  const w3 = doc('w3', text, { scope: 'workspace', workspaceId: 'ws-3', projectId: 'proj-a' });
  const p = plan({ segments: [w3, p1, w2, w1] });

  assert.deepEqual(p.selectedSegmentIds, ['p1', 'w1', 'w2', 'w3']);
  assert.equal(p.excludedDuplicates.length, 0);
  assert.equal(p.estimatedTokensBefore, 40);
});

test('trust and kind are part of the duplicate safety bucket', () => {
  const text = 'Identical wording repeated with a different trust level or a different kind.';
  const a = doc('a', text, { trust: 'trusted' });
  const b = doc('b', text, { trust: 'untrusted' });
  const c = doc('c', text, { kind: 'log', trust: 'trusted' });
  const p = plan({ segments: [a, b, c] });

  assert.deepEqual(p.selectedSegmentIds, ['a', 'b', 'c']);
  assert.equal(p.excludedDuplicates.length, 0);
  assert.equal(p.requiresReview, true, 'untrusted context requires review');
  assert.ok(p.reviewReasons.includes('untrusted_context_selected'));
});

test('policy.dedupe=false disables exact dedupe; dedupe.exact=false alone leaves identical copies intact', () => {
  const a = doc('a', 'A repeated paragraph that would otherwise be an exact duplicate.');
  const b = doc('b', 'A repeated paragraph that would otherwise be an exact duplicate.');

  const pDisabled = plan({ segments: [a, b], policy: { dedupe: false } });
  assert.deepEqual(pDisabled.selectedSegmentIds, ['a', 'b']);
  assert.equal(pDisabled.excludedDuplicates.length, 0);
  assert.equal(pDisabled.estimatedTokensAfter, 20);

  const pExactOff = plan({ segments: [a, b], policy: { dedupe: { exact: false } } });
  assert.deepEqual(pExactOff.selectedSegmentIds, ['a', 'b']);
  assert.equal(pExactOff.excludedDuplicates.length, 0);
});

test('near-duplicate non-protected segment is excluded with its similarity score and requires review', () => {
  const a = doc('a', 'Always run the device B unit tests before committing the change to main.', { tokenEstimate: 20 });
  const b = doc('b', 'Always run the device B unit tests before committing changes to main.', { tokenEstimate: 20 });
  assert.ok(contextSimilarity(a.text, b.text) >= CONTEXT_COMPRESSION_POLICY.dedupe.nearThreshold);
  const p = plan({ segments: [b, a] });

  assert.deepEqual(p.selectedSegmentIds, ['a']);
  assert.equal(p.excludedDuplicates.length, 1);
  const d = p.excludedDuplicates[0];
  assert.equal(d.duplicateId, 'b');
  assert.equal(d.duplicateOf, 'a');
  assert.equal(d.matchType, 'near');
  assert.ok(d.similarity >= CONTEXT_COMPRESSION_POLICY.dedupe.nearThreshold);
  assert.equal(d.reasonCode, 'duplicate_near');
  assert.equal(p.requiresReview, true);
  assert.ok(p.reviewReasons.includes('near_duplicate_excluded'));
  assert.ok(p.warnings.some((w) => w.code === 'near_duplicates_require_review'));
  assert.equal(p.estimatedTokensAfter, 20);
});

test('near duplicates below the threshold are both kept', () => {
  const a = doc('a', 'Run the unit tests now, then open the release checklist.', { tokenEstimate: 20 });
  const b = doc('b', 'Write the release notes first, then verify the checklist.', { tokenEstimate: 20 });
  assert.ok(contextSimilarity(a.text, b.text) < CONTEXT_COMPRESSION_POLICY.dedupe.nearThreshold);
  const p = plan({ segments: [a, b] });

  assert.deepEqual(p.selectedSegmentIds, ['a', 'b']);
  assert.equal(p.excludedDuplicates.length, 0);
});

test('near-duplicate detection respects scope isolation', () => {
  const a = doc('a', 'Always run the device B unit tests before committing the change to main.', { projectId: 'proj-a' });
  const b = doc('b', 'Always run the device B unit tests before committing changes to main.', { projectId: 'proj-b' });
  const p = plan({ segments: [a, b] });

  assert.deepEqual(p.selectedSegmentIds, ['a', 'b']);
  assert.equal(p.excludedDuplicates.length, 0);
});

test('a near duplicate of a protected segment may be dropped, but the protected original is kept verbatim', () => {
  const protectedText = 'Always run the device B unit tests before committing the change to main.';
  const nearText = 'Always run the device B unit tests before committing changes to main.';
  const protectedSeg = doc('b', protectedText, { critical: true, tokenEstimate: 20 });
  const ordinary = doc('a', nearText, { tokenEstimate: 20 });
  const p = plan({ segments: [ordinary, protectedSeg] });

  assert.deepEqual(p.selectedSegmentIds, ['b']);
  assert.equal(p.selectedSegments[0].text, protectedText);
  assert.equal(p.selectedSegments[0].protected, true);
  assert.deepEqual(p.protectedSegmentIds, ['b']);
  assert.equal(p.excludedDuplicates.length, 1);
  assert.equal(p.excludedDuplicates[0].duplicateId, 'a');
  assert.equal(p.excludedDuplicates[0].duplicateOf, 'b');
  assert.equal(p.excludedDuplicates[0].matchType, 'near');
});

/* ------------------------------------------------------------------------- */
/* Protection and refusal.                                                    */
/* ------------------------------------------------------------------------- */

test('every protected kind is selected verbatim and listed in protectedSegments', () => {
  const kinds = ['instruction', 'constraint', 'security', 'contract', 'api', 'decision', 'ownership', 'acceptance'];
  const segments = kinds.map((kind, i) => doc(kind, `Protected ${kind} statement number ${i} must survive verbatim.`, { kind }));
  const p = plan({ segments });

  assert.equal(p.selectedSegments.length, kinds.length);
  assert.deepEqual([...p.protectedSegmentIds].sort(), [...kinds].sort());
  for (const kind of kinds) {
    const record = p.selectedSegments.find((s) => s.id === kind);
    assert.ok(record);
    assert.equal(record.protected, true);
    assert.equal(record.verbatim, true);
    assert.equal(record.text, `Protected ${kind} statement number ${kinds.indexOf(kind)} must survive verbatim.`);
    assert.ok(record.protectionReasons.includes(`protected_kind:${kind}`));
    const listed = p.protectedSegments.find((s) => s.id === kind);
    assert.ok(listed);
    assert.equal(listed.verbatim, true);
    assert.equal(listed.selected, true);
    assert.equal(listed.tokenEstimate, 10);
  }
});

test('exact, critical and criticalFlags protect arbitrary kinds', () => {
  const a = doc('a', 'Exact wording that must stay byte-for-byte identical.', { exact: true });
  const b = doc('b', 'Critical log text that must not be summarized away.', { critical: true, kind: 'log' });
  const c = doc('c', 'Flagged code snippet that must be preserved verbatim.', { criticalFlags: ['must-keep'], kind: 'code' });
  const d = doc('d', 'Flagged history entry with an object flag.', { criticalFlags: { legal: true, optional: false }, kind: 'history' });
  const p = plan({ segments: [a, b, c, d] });

  assert.deepEqual(p.protectedSegmentIds, ['a', 'b', 'c', 'd']);
  const reasons = Object.fromEntries(p.protectedSegments.map((s) => [s.id, s.protectionReasons]));
  assert.ok(reasons.a.includes('exact'));
  assert.ok(reasons.b.includes('critical'));
  assert.ok(reasons.c.includes('critical_flag:must-keep'));
  assert.ok(reasons.d.includes('critical_flag:legal'));
  assert.equal(reasons.d.includes('critical_flag:optional'), false);
  for (const seg of [a, b, c, d]) {
    assert.equal(p.selectedSegments.find((s) => s.id === seg.id).text, seg.text);
  }
});

test('unresolved blockers are protected; explicitly resolved blockers are not', () => {
  const unresolved = doc('u', 'Unresolved blocker text that must remain untouched.', { kind: 'blocker' });
  const resolved = doc('r', 'Resolved blocker text that can be summarized later in time.', { kind: 'blocker', resolved: true });
  const closed = doc('c', 'Closed blocker text with a resolved-like status.', { kind: 'blocker', status: 'closed' });
  const p = plan({ segments: [unresolved, resolved, closed] });

  assert.deepEqual(p.protectedSegmentIds, ['u']);
  assert.ok(p.protectedSegments[0].protectionReasons.includes('unresolved_blocker'));
  const byId = Object.fromEntries(p.selectedSegments.map((s) => [s.id, s]));
  assert.equal(byId.r.protected, false);
  assert.equal(byId.c.protected, false);
  assert.equal(p.selectedSegments.length, 3);
});

test('unknown kinds are protected by default and configurable', () => {
  const x = doc('x', 'Some brand new kind of context statement that needs a safe default.', { kind: 'custom-kind' });
  const pDefault = plan({ segments: [x] });
  assert.deepEqual(pDefault.protectedSegmentIds, ['x']);
  assert.ok(pDefault.protectedSegments[0].protectionReasons.includes('unknown_kind:custom-kind'));
  assert.ok(pDefault.reviewReasons.includes('unknown_segment_kind'));

  const pOptOut = plan({ segments: [x], policy: { protection: { protectUnknownKinds: false } } });
  assert.deepEqual(pOptOut.protectedSegmentIds, []);
  assert.equal(pOptOut.selectedSegments[0].protected, false);
});

test('a valid summary covering protected material is rejected and the original stays verbatim', () => {
  const pseg = doc('p', 'Never reveal credentials and never bypass the approval gate.', { kind: 'instruction', tokenEstimate: 100 });
  const s = sum('s1', [pseg], { tokenCount: 10 });
  const p = plan({ segments: [pseg], summaries: [s] });

  assert.deepEqual(p.selectedSummaryIds, []);
  assert.deepEqual(p.selectedSegmentIds, ['p']);
  assert.equal(p.selectedSegments[0].text, pseg.text);
  assert.equal(p.selectedSegments[0].verbatim, true);
  assert.equal(p.ineligibleSummaries.length, 1);
  assert.equal(p.ineligibleSummaries[0].summaryId, 's1');
  assert.ok(p.ineligibleSummaries[0].reasons.includes('covers_protected_segment'));
  assert.equal(p.staleSummaries.length, 0);
  assert.equal(p.requiresReview, true);
  assert.ok(p.reviewReasons.includes('summary_covered_protected_segment'));
  assert.equal(p.estimatedTokensAfter, 100);
});

test('protected budget overflow refuses rather than compressing or dropping protected text', () => {
  const pseg = doc('p', 'A protected constraint that costs more tokens than the budget allows.', { kind: 'constraint', tokenEstimate: 60 });
  const ordinary = doc('d', 'An ordinary document that could otherwise be deferred.', { tokenEstimate: 30 });
  const p = plan({ segments: [pseg, ordinary], policy: { budget: 50 } });

  assert.equal(p.status, 'refused');
  assert.deepEqual(p.selectedSegmentIds, ['p']);
  assert.equal(p.selectedSegments[0].text, pseg.text);
  assert.equal(p.deferredSegments.length, 1);
  assert.equal(p.deferredSegments[0].id, 'd');
  assert.equal(p.deferredSegments[0].reasonCode, 'protected_over_budget');
  assert.equal(p.refusals[0].reasonCode, 'protected_over_budget');
  assert.equal(p.refusals[0].overByTokens, 10);
  assert.equal(p.unresolvedBudget.hasUnresolved, true);
  assert.equal(p.unresolvedBudget.overByTokens, 10);
  assert.equal(p.estimatedTokensBefore, 90);
  assert.equal(p.estimatedTokensAfter, 60);
  assert.equal(p.compressionRatio, 0.666667);
  assert.equal(p.requiresReview, true);
  assert.ok(p.reviewReasons.includes('protected_over_budget'));
  assert.equal(p.model.attempted, false);
});

test('a protected segment with an unknown token estimate also refuses', () => {
  const pseg = {
    id: 'p', kind: 'security', sourceRef: 'sec.md:1', projectId: PROJECT,
    version: 'v1', commitSha: COMMIT,
  };
  const p = plan({ segments: [pseg], policy: { budget: 100 } });

  assert.equal(p.status, 'refused');
  assert.equal(p.refusals[0].reasonCode, 'protected_estimate_unknown');
  assert.deepEqual(p.selectedSegmentIds, ['p']);
  assert.equal(p.selectedSegments[0].tokenEstimate, null);
  assert.equal(p.selectedSegments[0].unknownEstimate, true);
  assert.equal(p.unresolvedBudget.hasUnresolved, true);
  assert.deepEqual(p.unresolvedBudget.unknownEstimateSegmentIds, ['p']);
  assert.equal(p.requiresReview, true);
});

/* ------------------------------------------------------------------------- */
/* Version-bound summaries.                                                   */
/* ------------------------------------------------------------------------- */

test('stale summary with a mismatched version is excluded and the current segment is selected', () => {
  const a = doc('a', 'Current specification text that the old summary no longer describes.', { tokenEstimate: 40, version: 'v2', commitSha: 'c2' });
  const s = sum('s1', [a], { tokenCount: 5, version: 'v1', commitSha: 'c1' });
  const p = plan({ segments: [a], summaries: [s] });

  assert.equal(p.generatedAt, NOW);
  assert.equal(p.staleSummaries.length, 1);
  assert.equal(p.staleSummaries[0].summaryId, 's1');
  assert.equal(p.staleSummaries[0].reasonCode, 'version_mismatch');
  assert.ok(p.staleSummaries[0].reasons.includes('version_mismatch'));
  assert.ok(p.staleSummaries[0].mismatches.some((m) => m.field === 'version'));
  assert.deepEqual(p.staleSummaryIds, ['s1']);
  assert.deepEqual(p.selectedSummaryIds, []);
  assert.deepEqual(p.selectedSegmentIds, ['a']);
  assert.equal(p.estimatedTokensAfter, 40);
  assert.equal(p.requiresReview, true);
  assert.ok(p.reviewReasons.includes('stale_summaries_present'));
});

test('hash mismatch is stale and a missing covered hash is stale by default', () => {
  const a = doc('a', 'Hash-bound text whose summary must match the current normalized content.', { tokenEstimate: 40 });

  const sBad = sum('sBad', [a], { tokenCount: 5, coveredHashes: { a: '0'.repeat(64) } });
  const pBad = plan({ segments: [a], summaries: [sBad] });
  assert.equal(pBad.staleSummaries.length, 1);
  assert.equal(pBad.staleSummaries[0].reasonCode, 'hash_mismatch');
  assert.ok(pBad.staleSummaries[0].mismatches.some((m) => m.field === 'hash'));

  const sMissing = sum('sMissing', [a], { tokenCount: 5 });
  delete sMissing.coveredHashes;
  const pMissing = plan({ segments: [a], summaries: [sMissing] });
  assert.equal(pMissing.staleSummaries.length, 1);
  assert.equal(pMissing.staleSummaries[0].reasonCode, 'covered_hash_missing');
  assert.deepEqual(pMissing.selectedSummaryIds, []);
  assert.deepEqual(pMissing.selectedSegmentIds, ['a']);
});

test('policy may allow version-only summaries, but they are flagged as hash-unverified and need review', () => {
  const a = doc('a', 'Version-only bound text where the policy opts out of covered hash checks.', { tokenEstimate: 40 });
  const s = sum('s1', [a], { tokenCount: 5 });
  delete s.coveredHashes;
  const p = plan({ segments: [a], summaries: [s], policy: { summaries: { requireCoveredHashes: false } } });

  assert.deepEqual(p.selectedSummaryIds, ['s1']);
  assert.equal(p.selectedSummaries[0].hashVerified, false);
  assert.equal(p.staleSummaries.length, 0);
  assert.equal(p.requiresReview, true);
  assert.ok(p.reviewReasons.includes('summary_hash_unverified'));
  assert.ok(p.warnings.some((w) => w.code === 'summary_hash_unverified'));
});

test('a summary without any version binding or with a missing covered segment is stale', () => {
  const a = doc('a', 'Unbound summary text that is impossible to verify against a source version.', { tokenEstimate: 40 });

  const sNoVersion = sum('sNoVersion', [a], { tokenCount: 5 });
  sNoVersion.version = null;
  sNoVersion.commitSha = null;

  const sGhost = sum('sGhost', [a], { tokenCount: 5 });
  sGhost.coveredSegmentIds = ['a', 'ghost'];
  sGhost.coveredHashes = { ...sGhost.coveredHashes, ghost: 'f'.repeat(64) };

  const p = plan({ segments: [a], summaries: [sNoVersion, sGhost] });
  const byId = Object.fromEntries(p.staleSummaries.map((s) => [s.summaryId, s]));
  assert.equal(byId.sNoVersion.reasonCode, 'summary_version_missing');
  assert.equal(byId.sGhost.reasonCode, 'covered_segment_missing');
  assert.deepEqual(p.selectedSummaryIds, []);
});

test('a valid measured summary is selected, saves estimated tokens and keeps an exact recovery map', () => {
  const text = 'Long specification text that the measured summary condenses without touching the original.';
  const a = doc('a', text, { tokenEstimate: 80 });
  const s = sum('s1', [a], {
    tokenCount: 25,
    provenance: 'measured',
    model: 'local/qwen2.5-coder-7b',
    generatedAt: new Date(NOW_MS - 60000).toISOString(),
  });
  const p = plan({ segments: [a], summaries: [s] });

  assert.equal(p.status, 'ok');
  assert.deepEqual(p.selectedSegmentIds, []);
  assert.deepEqual(p.selectedSummaryIds, ['s1']);
  const chosen = p.selectedSummaries[0];
  assert.equal(chosen.coveredSegmentIds[0], 'a');
  assert.equal(chosen.tokenEstimate, 25);
  assert.equal(chosen.tokenProvenance, 'measured');
  assert.equal(chosen.estimateProvenance, 'estimated');
  assert.equal(chosen.hashVerified, true);
  assert.equal(p.estimatedTokensBefore, 80);
  assert.equal(p.estimatedTokensAfter, 25);
  assert.equal(p.estimatedSavingsTokens, 55);
  assert.equal(p.estimatedSavingsRatio, 0.6875);
  assert.equal(p.compressionRatio, 0.3125);
  assert.equal(p.requiresReview, true);
  assert.ok(p.reviewReasons.includes('lossy_summary_selected'));
  assert.equal(p.planItems.length, 1);
  assert.equal(p.planItems[0].type, 'summary');
  assert.equal(p.planItems[0].verbatim, false);
  assert.equal(p.citations.length, 1);
  assert.equal(p.citations[0].itemType, 'summary');
  assert.deepEqual(p.sourceMap[0].sourceSegmentIds, ['a']);
  assert.equal(p.sourceMap[0].verbatim, false);
  assert.equal(p.recoveryMap[0].entries[0].segmentId, 'a');
  assert.equal(p.recoveryMap[0].entries[0].text, text);
  assert.equal(p.recoveryMap[0].entries[0].contentHash, contextTextHash(text));
  assert.equal(p.sourceMap[0].originalTextHashes[0].contentHash, contextTextHash(text));
});

test('summaries older than retention.maxSummaryAgeMs are stale', () => {
  const a = doc('a', 'Text paired with an expired summary that must not be trusted any more.', { tokenEstimate: 40 });
  const s = sum('s1', [a], { tokenCount: 5, generatedAt: new Date(NOW_MS - 100000).toISOString() });
  const p = plan({ segments: [a], summaries: [s], policy: { retention: { maxSummaryAgeMs: 60000 } } });

  assert.equal(p.staleSummaries.length, 1);
  assert.equal(p.staleSummaries[0].reasonCode, 'summary_expired');
  assert.deepEqual(p.selectedSummaryIds, []);
  assert.deepEqual(p.selectedSegmentIds, ['a']);
});

test('summary provenance unknown is ineligible by default and allowed when the requirement is off', () => {
  const a = doc('a', 'Text where the summary does not declare whether its token count was measured.', { tokenEstimate: 40 });
  const s = sum('s1', [a], { tokenCount: 5 });
  delete s.provenance;

  const pDefault = plan({ segments: [a], summaries: [s] });
  assert.equal(pDefault.ineligibleSummaries.length, 1);
  assert.equal(pDefault.ineligibleSummaries[0].reasonCode, 'provenance_unknown');
  assert.deepEqual(pDefault.selectedSummaryIds, []);

  const pAllowed = plan({ segments: [a], summaries: [s], policy: { summaries: { requireProvenance: false } } });
  assert.deepEqual(pAllowed.selectedSummaryIds, ['s1']);
  assert.equal(pAllowed.selectedSummaries[0].tokenProvenance, 'unknown');
});

test('summaries without sufficient estimated savings are ineligible', () => {
  const a = doc('a', 'Text whose summary barely shrinks it and therefore fails the savings ratio threshold.', { tokenEstimate: 40 });
  const sEqual = sum('sEqual', [a], { tokenCount: 40 });
  const sLow = sum('sLow', [a], { tokenCount: 39 });
  const p = plan({ segments: [a], summaries: [sEqual, sLow] });

  assert.equal(p.ineligibleSummaries.length, 2);
  assert.ok(p.ineligibleSummaries.every((s) => s.reasons.includes('insufficient_savings')));
  assert.deepEqual(p.selectedSummaryIds, []);
});

test('a summary covering a dedupe-dropped duplicate is ineligible', () => {
  const text = 'Identical text that is deduplicated before summary eligibility is decided.';
  const a = doc('a', text, { tokenEstimate: 20 });
  const b = doc('b', text, { tokenEstimate: 20 });
  const s = sum('s1', [a, b], { tokenCount: 5 });
  const p = plan({ segments: [a, b], summaries: [s] });

  assert.equal(p.excludedDuplicates.length, 1);
  assert.equal(p.ineligibleSummaries.length, 1);
  assert.ok(p.ineligibleSummaries[0].reasons.includes('covers_dropped_duplicate'));
  assert.deepEqual(p.selectedSummaryIds, []);
  assert.deepEqual(p.selectedSegmentIds, ['a']);
});

test('a summary covering two scopes is stale; a mismatched summary project is stale too', () => {
  const a = doc('a', 'Alpha scope text that belongs to project A only in this fixture.', { tokenEstimate: 20 });
  const b = doc('b', 'Beta scope text that belongs to project B only in this fixture.', { tokenEstimate: 20, projectId: 'proj-b' });
  const sCross = sum('sCross', [a, b], { tokenCount: 5 });
  const pCross = plan({ segments: [a, b], summaries: [sCross] });
  assert.equal(pCross.staleSummaries.length, 1);
  assert.equal(pCross.staleSummaries[0].summaryId, 'sCross');
  assert.ok(pCross.staleSummaries[0].reasons.includes('cross_scope_coverage'));
  assert.deepEqual(pCross.selectedSummaryIds, []);

  const sScoped = sum('sScoped', [a], { tokenCount: 5, projectId: 'proj-b' });
  const pScoped = plan({ segments: [a], summaries: [sScoped] });
  assert.equal(pScoped.staleSummaries.length, 1);
  assert.ok(pScoped.staleSummaries[0].reasons.includes('summary_scope_mismatch'));
});

test('task.commitSha is an additional current-commit binding for summaries', () => {
  const a = doc('a', 'Text bound to the current commit and to the current version.', { tokenEstimate: 40 });
  const s = sum('s1', [a], { tokenCount: 5 });

  const pMismatch = plan({ segments: [a], summaries: [s], task: { commitSha: 'deadbeef' } });
  assert.equal(pMismatch.staleSummaries.length, 1);
  assert.equal(pMismatch.staleSummaries[0].reasonCode, 'current_commit_mismatch');

  const pMatch = plan({ segments: [a], summaries: [s], task: { commitSha: 'v1' } });
  assert.deepEqual(pMatch.selectedSummaryIds, ['s1']);
  assert.equal(pMatch.task.commitSha, 'v1');
});

test('summary coverage can be derived from coveredHashes alone; sha256: prefixes are accepted', () => {
  const a = doc('a', 'Hash-map-only coverage for a summary that still has to prove its source.', { tokenEstimate: 40 });
  const s = {
    id: 's1',
    version: 'v1',
    commitSha: COMMIT,
    generatedAt: NOW,
    provenance: 'estimated',
    tokenCount: 5,
    coveredHashes: { a: `sha256:${contextTextHash(a.text)}` },
  };
  const p = plan({ segments: [a], summaries: [s] });

  assert.deepEqual(p.selectedSummaryIds, ['s1']);
  assert.deepEqual(p.selectedSummaries[0].coveredSegmentIds, ['a']);
  assert.equal(p.selectedSummaries[0].hashVerified, true);
  assert.equal(p.staleSummaries.length, 0);
});

/* ------------------------------------------------------------------------- */
/* Scope filtering, dedupe/compression budget and estimates.                  */
/* ------------------------------------------------------------------------- */

test('task scope filter excludes other projects and unmatched workspaces and records why', () => {
  const a = doc('a', 'Alpha project content relevant only to project A.', { tokenEstimate: 11 });
  const b = doc('b', 'Beta project content that belongs to another project.', { tokenEstimate: 13, projectId: 'proj-b' });
  const w = doc('w', 'Workspace-level content shared inside workspace ws-a.', { tokenEstimate: 7, scope: 'workspace', workspaceId: 'ws-a', projectId: null });
  const w2 = doc('w2', 'Workspace-level content shared inside workspace ws-b.', { tokenEstimate: 9, scope: 'workspace', workspaceId: 'ws-b', projectId: null });
  const p = plan({ segments: [a, b, w, w2], task: { projectId: 'proj-a', workspaceId: 'ws-a' } });

  assert.deepEqual(p.selectedSegmentIds, ['a', 'w']);
  assert.deepEqual(p.outOfScopeSegments.map((s) => [s.id, s.reasonCode]), [
    ['b', 'project_scope_mismatch'],
    ['w2', 'workspace_scope_mismatch'],
  ]);
  assert.equal(p.estimatedTokensBefore, 18);
  assert.equal(p.estimatedTokensAfter, 18);
  assert.equal(p.counts.inputSegments, 4);
  assert.equal(p.counts.inScopeSegments, 2);
  assert.equal(p.counts.outOfScopeSegments, 2);
});

test('a workspace task does not admit project segments whose workspace cannot be verified', () => {
  const linked = doc('linked', 'A project segment explicitly linked to workspace ws-a.', { workspaceId: 'ws-a' });
  const unlinked = doc('unlinked', 'A project segment with no workspace link at all.', {});
  unlinked.workspaceId = null;
  const ws = doc('ws', 'A workspace-level segment in workspace ws-a.', { scope: 'workspace', workspaceId: 'ws-a', projectId: null });
  const p = plan({ segments: [linked, unlinked, ws], task: { workspaceId: 'ws-a' } });

  assert.deepEqual(p.selectedSegmentIds, ['linked', 'ws']);
  assert.deepEqual(p.outOfScopeSegments.map((s) => [s.id, s.reasonCode]), [['unlinked', 'workspace_scope_unverified']]);
});

test('budget overflow defers the lowest-priority excess and reports unresolvedBudget', () => {
  const a = doc('a', 'Alpha: the lunar module checklist requires three pressure valves and one sealed hatch.', { tokenEstimate: 10 });
  const b = doc('b', 'Beta: planting tomatoes in raised beds needs compost, daily sun, and morning watering.', { tokenEstimate: 10 });
  const c = doc('c', 'Gamma: quarterly payroll reconciliation closes on the fifth business day of July.', { tokenEstimate: 10 });
  const p = plan({ segments: [c, a, b], policy: { budget: 25 } });

  assert.equal(p.status, 'ok');
  assert.deepEqual(p.selectedSegmentIds, ['a', 'b']);
  assert.deepEqual(p.deferredSegments.map((s) => [s.id, s.reasonCode]), [['c', 'budget_exceeded']]);
  assert.equal(p.estimatedTokensBefore, 30);
  assert.equal(p.estimatedTokensAfter, 20);
  assert.equal(p.unresolvedBudget.hasUnresolved, true);
  assert.equal(p.unresolvedBudget.deferredTokens, 10);
  assert.equal(p.unresolvedBudget.deferredSegmentTokens, 10);
  assert.equal(p.unresolvedBudget.unresolvedTokens, 10);
  assert.equal(p.unresolvedBudget.overByTokens, 0);
  assert.equal(p.unresolvedBudget.remainingTokens, 5);
  assert.deepEqual(p.unresolvedBudget.deferredSegmentIds, ['c']);
  assert.deepEqual(p.unresolvedBudget.reasonCodes, ['budget_exceeded']);
  assert.equal(p.requiresReview, true);
  assert.ok(p.reviewReasons.includes('deferred_segments'));
});

test('an exact budget fit is clean; reserveTokens reduces the effective limit', () => {
  const a = doc('a', 'Alpha: configure the telescope mount azimuth before dusk.', { tokenEstimate: 10 });
  const b = doc('b', 'Beta: proofread the translation of chapter nine twice.', { tokenEstimate: 10 });
  const c = doc('c', 'Gamma: the orchestra tunes to the oboe at seven.', { tokenEstimate: 10 });

  const pFit = plan({ segments: [a, b], policy: { budget: 20 } });
  assert.equal(pFit.status, 'ok');
  assert.deepEqual(pFit.selectedSegmentIds, ['a', 'b']);
  assert.equal(pFit.deferredSegments.length, 0);
  assert.equal(pFit.unresolvedBudget.hasUnresolved, false);
  assert.equal(pFit.unresolvedBudget.remainingTokens, 0);
  assert.equal(pFit.requiresReview, false);

  const pReserved = plan({ segments: [a, b, c], policy: { budget: { maxTokens: 30, reserveTokens: 10 } } });
  assert.equal(pReserved.policy.budget.maxTokens, 30);
  assert.equal(pReserved.policy.budget.reserveTokens, 10);
  assert.equal(pReserved.budget.limitTokens, 20);
  assert.equal(pReserved.unresolvedBudget.limitTokens, 20);
  assert.deepEqual(pReserved.selectedSegmentIds, ['a', 'b']);
  assert.deepEqual(pReserved.deferredSegments.map((s) => s.id), ['c']);
});

test('unknown token estimates are flagged, not silently counted as zero, and deferred when unprotected', () => {
  const unknown = {
    id: 'u', kind: 'doc', sourceRef: 'u.md:1', version: 'v1', commitSha: COMMIT, projectId: PROJECT,
  };
  const known = doc('d', 'Known text with a caller supplied token estimate.', { tokenEstimate: 10 });
  const p = plan({ segments: [unknown, known] });

  assert.deepEqual(p.selectedSegmentIds, ['d']);
  assert.deepEqual(p.deferredSegments.map((s) => [s.id, s.reasonCode, s.tokenEstimate, s.unknownEstimate]), [
    ['u', 'unknown_token_estimate', null, true],
  ]);
  assert.equal(p.accounting.unknownEstimateCount, 1);
  assert.deepEqual(p.accounting.unknownEstimateSegmentIds, ['u']);
  assert.deepEqual(p.unresolvedBudget.unknownEstimateSegmentIds, ['u']);
  assert.equal(p.estimatedTokensBefore, 10);
  assert.equal(p.estimatedTokensAfter, 10);
  assert.equal(p.unresolvedBudget.hasUnresolved, true);
  assert.ok(p.warnings.some((w) => w.code === 'unknown_token_estimates'));
  assert.equal(p.requiresReview, true);
  assert.ok(p.reviewReasons.includes('unknown_token_estimates'));
});

test('text-derived token estimates are deterministic and flagged; caller tokenEstimate is used as-is', () => {
  const derived = doc('t', 'abcdefgh', { tokenEstimate: undefined });
  const pDerived = plan({ segments: [derived] });
  const record = pDerived.selectedSegments[0];
  assert.equal(record.tokenEstimate, 2);
  assert.equal(record.estimateSource, 'text_heuristic');
  assert.equal(record.tokenEstimateIsHeuristic, true);
  assert.equal(record.estimateProvenance, 'estimated');
  assert.equal(pDerived.accounting.textHeuristicCount, 1);
  assert.equal(pDerived.accounting.provenance, 'estimated');
  assert.equal(pDerived.accounting.providerTokenizationUsed, false);
  assert.equal(pDerived.accounting.actualProviderTokens, null);
  assert.ok(pDerived.warnings.some((w) => w.code === 'text_heuristic_token_estimates'));
  assert.equal(pDerived.requiresReview, true);

  const supplied = doc('s', 'abcdefgh', { tokenEstimate: 99 });
  const pSupplied = plan({ segments: [supplied] });
  assert.equal(pSupplied.selectedSegments[0].tokenEstimate, 99);
  assert.equal(pSupplied.selectedSegments[0].estimateSource, 'caller_tokenEstimate');
  assert.equal(pSupplied.selectedSegments[0].tokenEstimateIsHeuristic, false);
  assert.equal(pSupplied.accounting.textHeuristicCount, 0);
  assert.equal(pSupplied.requiresReview, false);

  const emoji = doc('e', '😀😀😀😀', { tokenEstimate: undefined });
  const pEmoji = plan({ segments: [emoji] });
  assert.equal(pEmoji.selectedSegments[0].tokenEstimate, 1, 'heuristic uses unicode code points, not UTF-16 units');
});

/* ------------------------------------------------------------------------- */
/* Model gating: proposals only, never a call.                                 */
/* ------------------------------------------------------------------------- */

test('summaryCandidates require both allowed and qualified local model policy and are never executed', () => {
  const a = doc('a', 'A compressible paragraph with plenty of estimated tokens for a local model pass.', { tokenEstimate: 100 });

  const pDefault = plan({ segments: [a] });
  assert.deepEqual(pDefault.summaryCandidates, []);
  assert.equal(pDefault.model.attempted, false);
  assert.equal(pDefault.model.blockedReasonCode, 'local_model_not_allowed');
  assert.equal(pDefault.model.cloudAllowed, false);

  const pNotQualified = plan({ segments: [a], policy: { model: { allowed: true, qualified: false, modelId: 'local/qwen2.5-coder-7b' } } });
  assert.deepEqual(pNotQualified.summaryCandidates, []);
  assert.equal(pNotQualified.model.localModelEligible, false);
  assert.equal(pNotQualified.model.blockedReasonCode, 'local_model_not_qualified');

  const pAllowed = plan({ segments: [a], policy: { model: { allowed: true, qualified: true, modelId: 'local/qwen2.5-coder-7b' } } });
  assert.equal(pAllowed.summaryCandidates.length, 1);
  const candidate = pAllowed.summaryCandidates[0];
  assert.equal(candidate.candidateId, 'summary-candidate:a');
  assert.equal(candidate.segmentId, 'a');
  assert.equal(candidate.requiresLocalModel, true);
  assert.equal(candidate.requiresReview, true);
  assert.equal(candidate.status, 'proposed_not_executed');
  assert.equal(candidate.estimatedSourceTokens, 100);
  assert.equal(candidate.targetSummaryTokens, 35);
  assert.equal(candidate.estimatedSavingsTokens, 65);
  assert.equal(candidate.localModelId, 'local/qwen2.5-coder-7b');
  assert.equal(pAllowed.model.attempted, false);
  assert.equal(pAllowed.model.invoked, false);
  assert.equal(pAllowed.model.executed, false);
  assert.equal(pAllowed.model.invocation, null);
  assert.equal(pAllowed.model.cloudAllowed, false);
  assert.equal(pAllowed.model.localModelEligible, true);
  assert.equal(pAllowed.model.candidateCount, 1);
  assert.equal(pAllowed.model.blockedReasonCode, null);
  assert.deepEqual(pAllowed.selectedSegmentIds, ['a']);
  assert.ok(pAllowed.reviewReasons.includes('local_model_candidates_present'));
});

test('local model proposals are suppressed by lossy-summary policy and for protected segments', () => {
  const a = doc('a', 'A compressible paragraph that would qualify for a local model summary proposal.', { tokenEstimate: 100 });
  const pDisabled = plan({ segments: [a], policy: { compression: { allowLossySummaries: false }, model: { allowed: true, qualified: true, modelId: 'local/qwen2.5-coder-7b' } } });
  assert.deepEqual(pDisabled.summaryCandidates, []);
  assert.equal(pDisabled.model.blockedReasonCode, 'lossy_compression_disabled');

  const protectedSeg = doc('p', 'Protected paragraph that must never be handed to a compressor.', { kind: 'security', tokenEstimate: 100 });
  const pProtected = plan({ segments: [protectedSeg], policy: { model: { allowed: true, qualified: true, modelId: 'local/qwen2.5-coder-7b' } } });
  assert.deepEqual(pProtected.summaryCandidates, []);
  assert.deepEqual(pProtected.selectedSegmentIds, ['p']);
});

test('task relevance and tags drive selection order under a tight budget; protected always come first', () => {
  const a = doc('a', 'URGENT: rotate the credentials.', { tokenEstimate: 10 });
  const b = doc('b', 'routine garden notes for later.', { tokenEstimate: 10 });
  const c = doc('c', 'please fix the login redirect bug.', { tokenEstimate: 10 });
  const p = plan({ segments: [c, b, a], task: { tags: ['urgent'], query: 'rotate fix login' }, policy: { budget: 20 } });

  const byId = Object.fromEntries(p.selectedSegments.map((s) => [s.id, s]));
  assert.ok(byId.a.relevanceScore > byId.c.relevanceScore);
  assert.ok(byId.c.relevanceScore > p.deferredSegments.find((d) => d.id === 'b').relevanceScore);
  assert.deepEqual(p.selectedSegmentIds, ['a', 'c']);
  assert.deepEqual(p.deferredSegments.map((s) => s.id), ['b']);

  const z = doc('z', 'A protected security requirement with low query overlap.', { kind: 'security', tokenEstimate: 10 });
  const withProtected = plan({ segments: [a, z], task: { tags: ['urgent'], query: 'rotate' }, policy: { budget: 20 } });
  assert.deepEqual(withProtected.selectedSegmentIds, ['z', 'a']);
  assert.equal(withProtected.selectedSegments[0].planOrder, 1);
  assert.equal(withProtected.selectedSegments[1].planOrder, 2);
  assert.deepEqual(withProtected.planItems.map((i) => [i.order, i.id]), [[1, 'z'], [2, 'a']]);

  const tight = plan({ segments: [a, z], task: { tags: ['urgent'], query: 'rotate' }, policy: { budget: 15 } });
  assert.deepEqual(tight.selectedSegmentIds, ['z']);
  assert.deepEqual(tight.deferredSegments.map((s) => [s.id, s.reasonCode]), [['a', 'budget_exceeded']]);
});

test('retention.maxSelectedItems caps selection and can refuse a protected overflow', () => {
  const a = doc('a', 'Alpha: the lighthouse keeper logs wind speed every hour.', { tokenEstimate: 10 });
  const b = doc('b', 'Beta: sourdough starter doubles after a warm overnight feed.', { tokenEstimate: 10 });
  const c = doc('c', 'Gamma: index the quarterly tax receipts by vendor name.', { tokenEstimate: 10 });
  const p = plan({ segments: [a, b, c], policy: { budget: 100, retention: { maxSelectedItems: 2 } } });

  assert.deepEqual(p.selectedSegmentIds, ['a', 'b']);
  assert.deepEqual(p.deferredSegments.map((s) => [s.id, s.reasonCode]), [['c', 'retention_item_limit']]);
  assert.equal(p.unresolvedBudget.hasUnresolved, true);
  assert.equal(p.unresolvedBudget.deferredSegmentTokens, 10);
  assert.ok(p.reviewReasons.includes('deferred_segments'));

  const s1 = doc('s1', 'First protected retention statement.', { kind: 'security', tokenEstimate: 10 });
  const s2 = doc('s2', 'Second protected retention statement.', { kind: 'security', tokenEstimate: 10 });
  const pRefused = plan({ segments: [s1, s2], policy: { budget: 100, retention: { maxSelectedItems: 1 } } });
  assert.equal(pRefused.status, 'refused');
  assert.equal(pRefused.refusals[0].reasonCode, 'protected_exceeds_item_limit');
  assert.deepEqual(pRefused.selectedSegmentIds, ['s1', 's2']);
  assert.equal(pRefused.unresolvedBudget.hasUnresolved, true);
});

/* ------------------------------------------------------------------------- */
/* Determinism, immutability, exact recovery and purity properties.           */
/* ------------------------------------------------------------------------- */

function complexFixture() {
  const p1 = doc('p1', 'A protected security requirement that must always be kept exactly as written.', { kind: 'security', tokenEstimate: 30 });
  const a = doc('a', 'Long alpha document describing the current context compression contract in detail.', { tokenEstimate: 40 });
  const b = doc('b', 'Long alpha document describing the current context compression contract in detail.', { tokenEstimate: 40 });
  const near1 = doc('near1', 'Always run the device B unit tests before committing the change to main.', { tokenEstimate: 20 });
  const near2 = doc('near2', 'Always run the device B unit tests before committing changes to main.', { tokenEstimate: 20 });
  const staleTarget = doc('staleTarget', 'Text whose previous summary was produced for an older version of this context.', { tokenEstimate: 25 });
  const sValid = sum('sValid', [a], { tokenCount: 10 });
  const sStale = sum('sStale', [staleTarget], { tokenCount: 5, version: 'v0', commitSha: 'c0' });
  return {
    segments: [p1, a, b, near1, near2, staleTarget],
    summaries: [sValid, sStale],
    task: { query: 'device tests', tags: ['context', 'compression'] },
  };
}

test('input array order and repeated calls are deterministic (byte-identical JSON)', () => {
  const fixture = complexFixture();
  const p1 = plan(fixture);
  const p2 = plan(fixture);
  assert.equal(JSON.stringify(p2), JSON.stringify(p1));

  const reversed = plan({
    ...fixture,
    segments: [...fixture.segments].reverse(),
    summaries: [...fixture.summaries].reverse(),
    task: { ...fixture.task, tags: [...fixture.task.tags].reverse() },
  });
  assert.equal(JSON.stringify(reversed), JSON.stringify(p1));

  const rotated = plan({
    ...fixture,
    segments: [...fixture.segments.slice(3), ...fixture.segments.slice(0, 3)],
    summaries: [fixture.summaries[1], fixture.summaries[0]],
  });
  assert.equal(JSON.stringify(rotated), JSON.stringify(p1));

  assert.equal(p1.sideEffects, false);
  assert.equal(p1.generatedAt, NOW);
});

test('inputs are not mutated, deeply frozen inputs are accepted, and the plan is deeply frozen', () => {
  const fixture = freezeDeep(complexFixture());
  const before = JSON.stringify(fixture);
  const p = plan(fixture);
  assert.equal(JSON.stringify(fixture), before);

  assert.equal(Object.isFrozen(p), true);
  assert.equal(Object.isFrozen(p.selectedSegments), true);
  assert.equal(Object.isFrozen(p.selectedSegments[0]), true);
  assert.equal(Object.isFrozen(p.policy), true);
  assert.equal(Object.isFrozen(p.policy.protection.protectedKinds), true);
  assert.equal(Object.isFrozen(p.citations), true);
  assert.equal(Object.isFrozen(p.unresolvedBudget), true);
  assert.equal(Object.isFrozen(p.selectedSegments[0].protectionReasons), true);
  assert.throws(() => { p.selectedSegments[0].text = 'tampered'; }, TypeError);
  assert.throws(() => { p.policy.budget.maxTokens = 1; }, TypeError);
  assert.throws(() => { p.citations.push({}); }, TypeError);
  assertNoDates(p);
});

test('exact original recovery map covers verbatim segments and summary-covered originals', () => {
  const pseg = doc('p', 'Protected original sentence that must be recoverable exactly.', { kind: 'security', tokenEstimate: 10 });
  const d = doc('d', 'Ordinary selected document that is included verbatim in the plan.', { tokenEstimate: 20 });
  const sdoc = doc('sdoc', 'Summarized document whose exact original must remain in the recovery map.', { tokenEstimate: 30 });
  const s = sum('s1', [sdoc], { tokenCount: 8 });
  const p = plan({ segments: [d, sdoc, pseg], summaries: [s] });

  assert.deepEqual(p.selectedSegmentIds, ['p', 'd']);
  assert.deepEqual(p.selectedSummaryIds, ['s1']);
  assert.deepEqual(p.planItems.map((i) => i.type), ['segment', 'summary', 'segment']);
  assert.deepEqual(p.planItems.map((i) => i.id), ['p', 's1', 'd']);
  assert.equal(p.citations.length, 3);
  assert.equal(p.sourceMap.length, 3);
  assert.equal(p.recoveryMap.length, 3);

  const originals = new Map([pseg, d, sdoc].map((item) => [item.id, item]));
  for (const item of p.planItems) {
    const citation = p.citations.find((c) => c.citationId === item.citationId);
    assert.ok(citation);
    const map = p.sourceMap.find((m) => m.mapId === item.mapId);
    assert.ok(map);
    assert.equal(map.itemId, item.id);
    assert.equal(map.itemType, item.type);
    assert.equal(map.order, item.order);
    const recovery = p.recoveryMap.find((m) => m.itemId === item.id && m.itemType === item.type);
    assert.ok(recovery);
    assert.equal(recovery.order, item.order);
    for (const entry of recovery.entries) {
      const original = originals.get(entry.segmentId);
      assert.ok(original);
      assert.equal(entry.text, original.text);
      assert.equal(entry.contentHash, contextTextHash(original.text));
      assert.equal(entry.rawTextHash, sha256Hex(original.text));
      assert.equal(entry.sourceRef, original.sourceRef);
    }
    for (const hashEntry of map.originalTextHashes) {
      assert.equal(hashEntry.contentHash, contextTextHash(originals.get(hashEntry.segmentId).text));
    }
  }
  for (const selected of p.selectedSegments) {
    const original = originals.get(selected.id);
    assert.equal(selected.text, original.text);
    assert.equal(selected.verbatim, true);
    assert.equal(selected.order, selected.id === 'p' ? 1 : 2);
    assert.ok(selected.planOrder === 1 || selected.planOrder === 3);
  }
  assert.ok(p.sourceMap.find((m) => m.itemType === 'summary').sourceSegmentIds.includes('sdoc'));
});

test('textless segments dedupe by a provided content hash and summaries can bind through it', () => {
  const hash = 'a'.repeat(64);
  const u1 = { id: 'u1', kind: 'doc', sourceRef: 'u1.md:1', projectId: PROJECT, version: 'v1', commitSha: COMMIT, tokenEstimate: 10, contentHash: hash };
  const u2 = { id: 'u2', kind: 'doc', sourceRef: 'u2.md:1', projectId: PROJECT, version: 'v1', commitSha: COMMIT, tokenEstimate: 10, contentHash: hash };
  const pDup = plan({ segments: [u1, u2] });
  assert.deepEqual(pDup.selectedSegmentIds, ['u1']);
  assert.equal(pDup.excludedDuplicates.length, 1);
  assert.equal(pDup.excludedDuplicates[0].matchType, 'exact');
  assert.equal(pDup.excludedDuplicates[0].contentHash, hash);
  assert.equal(pDup.estimatedTokensBefore, 20);
  assert.equal(pDup.estimatedTokensAfter, 10);

  const s = { id: 's1', version: 'v1', commitSha: COMMIT, generatedAt: NOW, provenance: 'measured', tokenCount: 4, coveredSegmentIds: ['u1'], coveredHashes: { u1: hash } };
  const pSum = plan({ segments: [u1], summaries: [s] });
  assert.deepEqual(pSum.selectedSummaryIds, ['s1']);
  assert.equal(pSum.selectedSummaries[0].hashVerified, true);
  assert.equal(pSum.estimatedTokensAfter, 4);
});

test('invalid inputs and invalid policies fail closed with coded errors', () => {
  const throwsCode = (fn, code) => assert.throws(fn, (err) => err instanceof ContextCompressionPlannerError && err.code === code);

  throwsCode(() => planContextCompression({ segments: [] }), 'invalid_now');
  throwsCode(() => plan({ now: 'not-a-date' }), 'invalid_now');
  throwsCode(() => plan({ segments: 'nope' }), 'invalid_input');
  throwsCode(() => plan({ segments: [doc('x', 'one'), doc('x', 'two')] }), 'duplicate_segment_id');
  throwsCode(() => plan({ segments: [doc('x', 'one', { sourceRef: undefined })] }), 'invalid_segment');
  throwsCode(() => plan({ segments: [doc('x', 'one', { tokenEstimate: -1 })] }), 'invalid_segment');
  throwsCode(() => plan({ summaries: [sum('s1', [doc('a', 'x')]), sum('s1', [doc('b', 'y')])] }), 'duplicate_summary_id');
  throwsCode(() => plan({ policy: { budget: { maxTokens: -1 } } }), 'invalid_policy');
  throwsCode(() => plan({ policy: { somethingUnknown: true } }), 'invalid_policy');
  throwsCode(() => plan({ policy: { budget: { maxTokens: 10, reserveTokens: 20 } } }), 'invalid_policy');
  throwsCode(() => plan({ policy: { dedupe: { nearThreshold: 0 } } }), 'invalid_policy');
});

test('policy resolver merges partial overrides, freezes results, and leaves the default untouched', () => {
  const resolved = resolveContextCompressionPolicy({ budget: { maxTokens: 100 }, dedupe: { near: false }, model: { allowed: true } });
  assert.equal(resolved.budget.maxTokens, 100);
  assert.equal(resolved.budget.reserveTokens, 0);
  assert.equal(resolved.dedupe.near, false);
  assert.equal(resolved.dedupe.exact, true);
  assert.equal(resolved.model.allowed, true);
  assert.equal(resolved.model.qualified, false);
  assert.deepEqual([...resolved.protection.protectedKinds], [...CONTEXT_COMPRESSION_POLICY.protection.protectedKinds]);
  assert.equal(Object.isFrozen(resolved), true);
  assert.equal(Object.isFrozen(resolved.budget), true);
  assert.equal(Object.isFrozen(resolved.protection.protectedKinds), true);
  assert.equal(CONTEXT_COMPRESSION_POLICY.budget.maxTokens, 8000);
  assert.strictEqual(resolveContextCompressionPolicy(undefined), CONTEXT_COMPRESSION_POLICY);

  assert.throws(() => resolveContextCompressionPolicy({ nope: true }), (e) => e.code === 'invalid_policy');
  assert.throws(() => resolveContextCompressionPolicy({ maxTokens: 10, budget: { maxTokens: 20 } }), (e) => e.code === 'invalid_policy');
  assert.throws(() => resolveContextCompressionPolicy({ dedupe: { nearThreshold: 1.1 } }), (e) => e.code === 'invalid_policy');
});

test('boolean, numeric and top-level budget convenience aliases resolve to the canonical policy', () => {
  const a = doc('a', 'Alpha alias fixture text for the numeric budget convenience.', { tokenEstimate: 10 });
  const b = doc('b', 'Beta alias fixture text for the numeric budget convenience.', { tokenEstimate: 10 });
  const p = plan({ segments: [a, b], policy: { maxTokens: 10, dedupe: false } });
  assert.equal(p.policy.budget.maxTokens, 10);
  assert.equal(p.policy.dedupe.exact, false);
  assert.equal(p.policy.dedupe.near, false);
  assert.deepEqual(p.selectedSegmentIds, ['a']);
  assert.deepEqual(p.deferredSegments.map((s) => s.id), ['b']);

  const pBoolModel = plan({ segments: [a], policy: { model: true } });
  assert.equal(pBoolModel.policy.model.allowed, true);
  assert.equal(pBoolModel.policy.model.qualified, false);
  assert.equal(pBoolModel.model.blockedReasonCode, 'local_model_not_qualified');
});

test('no Date instances are emitted and every required report field is present', () => {
  const fixture = complexFixture();
  const p = plan(fixture);
  assertNoDates(p);
  for (const required of [
    'selectedSegments', 'excludedDuplicates', 'staleSummaries', 'protectedSegments',
    'unresolvedBudget', 'estimatedTokensBefore', 'estimatedTokensAfter', 'compressionRatio',
    'citations', 'sourceMap', 'requiresReview', 'sideEffects', 'status', 'warnings',
  ]) {
    assert.ok(Object.prototype.hasOwnProperty.call(p, required), `missing ${required}`);
  }
  assert.equal(typeof p.generatedAt, 'string');
  assert.equal(Number.isFinite(p.nowMs), true);
  assert.equal(p.sideEffects, false);
  assert.equal(p.status, 'ok');
  assert.equal(p.staleSummaries.length, 1);
  assert.equal(p.excludedDuplicates.length, 2);
  assert.equal(p.selectedSummaries.length, 1);
  assert.equal(p.counts.planItems, p.planItems.length);
  assert.equal(p.counts.citations, p.citations.length);
  assert.equal(p.counts.sourceMap, p.sourceMap.length);
  assert.equal(p.counts.recoveryMap, p.recoveryMap.length);
});

test('purity: the planner source has no imports, network, timers, randomness, ambient clock or process access', () => {
  const sourcePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/contextCompressionPlanner.js');
  const source = readFileSync(sourcePath, 'utf8');
  const codeOnly = source.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
  const forbidden = [
    /^[ \t]*import\b/m,
    /\bimport\s*\(/,
    /\brequire\s*\(/,
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bWebSocket\b/,
    /\bsetTimeout\b/,
    /\bsetInterval\b/,
    /\bsetImmediate\b/,
    /\bqueueMicrotask\b/,
    /\bMath\.random\b/,
    /\bDate\.now\b/,
    /\bnew Date\s*\(\s*\)/,
    /\bperformance\.now\b/,
    /\bprocess\./,
    /\bchild_process\b/,
    /\bnode:fs\b/,
    /\bnode:net\b/,
    /\bnode:http\b/,
    /\bnode:https\b/,
    /\bnode:crypto\b/,
  ];
  for (const pattern of forbidden) {
    assert.equal(pattern.test(codeOnly), false, `forbidden pattern in planner source: ${pattern}`);
  }
  assert.match(codeOnly, /sideEffects:\s*false/);
  assert.match(codeOnly, /export function planContextCompression/);
  assert.equal((codeOnly.match(/\bexport\s+default\b/g) ?? []).length, 1);

  const p = plan(complexFixture());
  assert.equal(p.model.attempted, false);
  assert.equal(p.model.invoked, false);
  assert.equal(p.model.executed, false);
  assert.equal(p.model.invocation, null);
  assert.equal(p.model.cloudAllowed, false);
  assert.equal(p.model.localOnly, true);
});

test('planning never adds retries, ablations or extra selection effects: a second call is independent', () => {
  const fixture = complexFixture();
  const p1 = plan(fixture);
  const p2 = plan(fixture);
  assert.equal(p1.selectedSegmentIds.length, 3);
  assert.equal(p1.selectedSummaryIds.length, 1);
  assert.equal(p1.excludedDuplicates.length, 2);
  assert.equal(p1.staleSummaries.length, 1);
  assert.ok(p1.protectedSegmentIds.includes('p1'));
  assert.equal(p1.model.attempted, false);
  assert.equal(p1.sideEffects, false);
  assert.equal(p2.sideEffects, false);
  assert.equal(JSON.stringify(p1), JSON.stringify(p2));
});
