// Help review-prep CLI + store guards.
//
// These tests prove two separate things:
//   1. the review workflow cannot record a decision without a named reviewer
//      AND the explicit --human-attestation flag (automation cannot pass it);
//   2. recording a decision never edits the Help source or claims the Help gate
//      is green, and a changed article invalidates an old decision (stale).
//
// Everything here is synthetic and local: temp dirs only, no network, no
// credentials, no real human-review claim.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import {
  REVIEW_STATE_SCHEMA,
  REVIEW_DECISIONS,
  HelpReviewError,
  articleDigest,
  articleById,
  computeProgress,
  createInitialStore,
  loadHelpSource,
  loadPrep,
  normalizeAt,
  recordComment,
  recordDecision,
  renderProgressMarkdown,
  validatePrepDocument,
} from '../../../scripts/help-review.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT = join(ROOT, 'scripts', 'help-review.mjs');
const SOURCE_PATH = join(ROOT, 'docs', 'help', 'shall-help.v1.json');
const PREP_PATH = join(ROOT, 'docs', 'help', 'review', 'help-review-prep.v1.json');
const STORE_PATH = join(ROOT, 'docs', 'help', 'review', 'help-review-state.v1.json');

const CRITICAL = [
  'emergency-stop', 'queue-actions', 'goals-pause-resume-delete', 'full-admin-access', 'models-privacy-budget',
  'plugin-permissions-oauth', 'workspace-deletion', 'backup-restore', 'remote-device-loss', 'home-and-chat',
  'knowledge-and-memory', 'backlog-progress-actions', 'missions-lifecycle', 'agents-and-artifacts',
  'automations-and-schedules', 'plugin-update-rollback', 'model-discovery', 'goal-create-verify',
];

function tempDir() { return mkdtempSync(join(tmpdir(), 'help-review-test-')); }

function fresh(sourceInfo = loadHelpSource(SOURCE_PATH)) {
  return createInitialStore(sourceInfo, { createdAt: '2026-12-25T00:00:00Z' });
}

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8', cwd: options.cwd ?? ROOT, env: { ...process.env, ...(options.env ?? {}) },
  });
}

test('review store seed covers 30 articles / 18 criticalSafety pending; no decision is pre-seeded', () => {
  const sourceInfo = loadHelpSource(SOURCE_PATH);
  const store = fresh(sourceInfo);
  assert.equal(store.schema, REVIEW_STATE_SCHEMA);
  assert.equal(Object.keys(store.articles).length, 30);
  const critical = Object.entries(store.articles).filter(([, entry]) => entry.criticalSafety);
  assert.equal(critical.length, 18);
  assert.deepEqual(critical.map(([id]) => id).sort(), CRITICAL.slice().sort());
  for (const entry of Object.values(store.articles)) {
    assert.equal(entry.decision, null);
    assert.deepEqual(entry.comments, []);
  }
  assert.equal(store.helpSource.sha256, sourceInfo.sha256);
  assert.equal(store.helpSource.semanticHash, sourceInfo.semanticHash);
  assert.equal(store.helpSource.version, sourceInfo.source.version);

  const progress = computeProgress(store, { sourceInfo, asOf: '2026-12-25T00:00:00Z' });
  assert.equal(progress.humanReview.critical.total, 18);
  assert.equal(progress.humanReview.critical.pending, 18);
  assert.equal(progress.humanReview.critical.approved, 0);
  assert.equal(progress.helpGate.ready, false);
  assert.equal(progress.helpGate.sourceReviewed, false);
  assert.equal(progress.humanReview.allCriticalApproved, false);
});

test('a decision without --human-attestation is refused and leaves the store unchanged', () => {
  const sourceInfo = loadHelpSource(SOURCE_PATH);
  const store = fresh(sourceInfo);
  const before = JSON.stringify(store);
  assert.throws(
    () => recordDecision(store, {
      source: sourceInfo.source, articleId: 'emergency-stop', decision: 'approve',
      reviewer: 'A Named Human', humanAttestation: false, at: '2026-12-25T10:00:00Z',
    }),
    (error) => error instanceof HelpReviewError && error.code === 'HUMAN_ATTESTATION_REQUIRED',
  );
  assert.equal(JSON.stringify(store), before, 'store must be untouched after a refused decision');
  assert.equal(store.articles['emergency-stop'].decision, null);
});

test('reviewer name is required and placeholder identities are refused', () => {
  const sourceInfo = loadHelpSource(SOURCE_PATH);
  const store = fresh(sourceInfo);
  for (const reviewer of [undefined, '', '   ', 'x']) {
    assert.throws(
      () => recordDecision(store, { source: sourceInfo.source, articleId: 'emergency-stop', decision: 'approve', reviewer, humanAttestation: true }),
      (error) => error instanceof HelpReviewError && (error.code === 'REVIEWER_REQUIRED' || error.code === 'REVIEWER_INVALID'),
    );
  }
  for (const reviewer of ['AI', 'bot', 'system', 'claude', 'automated']) {
    assert.throws(
      () => recordDecision(store, { source: sourceInfo.source, articleId: 'emergency-stop', decision: 'approve', reviewer, humanAttestation: true }),
      (error) => error instanceof HelpReviewError && error.code === 'REVIEWER_NOT_HUMAN',
      `placeholder reviewer ${reviewer} must be refused`,
    );
  }
  assert.equal(store.articles['emergency-stop'].decision, null);
});

test('an invalid decision word is refused before any state change', () => {
  const sourceInfo = loadHelpSource(SOURCE_PATH);
  const store = fresh(sourceInfo);
  assert.throws(
    () => recordDecision(store, { source: sourceInfo.source, articleId: 'emergency-stop', decision: 'approved', reviewer: 'A Named Human', humanAttestation: true }),
    (error) => error instanceof HelpReviewError && error.code === 'INVALID_DECISION',
  );
  assert.deepEqual(REVIEW_DECISIONS, ['approve', 'reject', 'request-changes']);
});

test('named human approval counts in progress but never marks the Help source or gate reviewed', () => {
  const sourceInfo = loadHelpSource(SOURCE_PATH);
  const store = fresh(sourceInfo);
  const next = recordDecision(store, {
    source: sourceInfo.source, articleId: 'emergency-stop', decision: 'approve',
    reviewer: 'A Named Human', humanAttestation: true, note: 'read EN+AR against source', at: '2026-12-25T10:00:00Z',
  });
  assert.notEqual(next, store, 'decision returns a new store');
  assert.equal(store.articles['emergency-stop'].decision, null, 'input store is not mutated');
  const decision = next.articles['emergency-stop'].decision;
  assert.equal(decision.decision, 'approve');
  assert.equal(decision.reviewer, 'A Named Human');
  assert.equal(decision.humanAttestation, true);
  assert.equal(decision.articleDigest, articleDigest(articleById(sourceInfo.source, 'emergency-stop')));
  assert.equal(next.events.at(-1).type, 'decision_recorded');

  const progress = computeProgress(next, { sourceInfo, prep: loadPrep(PREP_PATH), asOf: '2026-12-25T10:00:00Z' });
  assert.equal(progress.humanReview.critical.approved, 1);
  assert.equal(progress.humanReview.critical.remaining, 17);
  assert.equal(progress.humanReview.allCriticalApproved, false);
  assert.equal(progress.helpGate.ready, false, 'the review store never makes the Help gate green');
  assert.equal(progress.helpGate.sourceReviewed, false);
  assert.equal(progress.nextArticleId, 'full-admin-access');

  // The canonical store on disk is seeded pending and untouched by this test.
  if (existsSync(STORE_PATH)) {
    const disk = JSON.parse(readFileSync(STORE_PATH, 'utf8'));
    assert.equal(disk.schema, REVIEW_STATE_SCHEMA);
    for (const id of CRITICAL) assert.equal(disk.articles[id].decision, null, `${id} must still be pending in the checked-in store`);
  }
});

test('approve → reject → request-changes transitions are recorded; comments never change status', () => {
  const sourceInfo = loadHelpSource(SOURCE_PATH);
  let store = fresh(sourceInfo);
  store = recordDecision(store, { source: sourceInfo.source, articleId: 'queue-actions', decision: 'approve', reviewer: 'A Named Human', humanAttestation: true, at: '2026-12-25T10:01:00Z' });
  store = recordComment(store, { source: sourceInfo.source, articleId: 'queue-actions', reviewer: 'A Named Human', text: 'Undo sentence now matches the code.', at: '2026-12-25T10:02:00Z' });
  let progress = computeProgress(store, { sourceInfo, asOf: '2026-12-25T10:02:00Z' });
  assert.equal(progress.articles.find((row) => row.id === 'queue-actions').status, 'approved');
  assert.equal(progress.articles.find((row) => row.id === 'queue-actions').comments, 1);

  store = recordDecision(store, { source: sourceInfo.source, articleId: 'queue-actions', decision: 'reject', reviewer: 'A Named Human', humanAttestation: true, note: 'needs re-review', at: '2026-12-25T10:03:00Z' });
  progress = computeProgress(store, { sourceInfo, asOf: '2026-12-25T10:03:00Z' });
  assert.equal(progress.articles.find((row) => row.id === 'queue-actions').status, 'rejected');
  assert.equal(progress.humanReview.critical.approved, 0);

  store = recordDecision(store, { source: sourceInfo.source, articleId: 'queue-actions', decision: 'request-changes', reviewer: 'A Named Human', humanAttestation: true, at: '2026-12-25T10:04:00Z' });
  progress = computeProgress(store, { sourceInfo, asOf: '2026-12-25T10:04:00Z' });
  assert.equal(progress.articles.find((row) => row.id === 'queue-actions').status, 'changes_requested');
  assert.equal(progress.humanReview.critical.changesRequested, 1);
  assert.equal(store.events.filter((event) => event.type === 'decision_recorded').length, 3);

  assert.throws(
    () => recordComment(store, { source: sourceInfo.source, articleId: 'queue-actions', reviewer: 'A Named Human', text: '   ' }),
    (error) => error instanceof HelpReviewError && error.code === 'COMMENT_REQUIRED',
  );
  assert.throws(
    () => recordComment(store, { source: sourceInfo.source, articleId: 'queue-actions', text: 'no name' }),
    (error) => error instanceof HelpReviewError && error.code === 'REVIEWER_REQUIRED',
  );
});

test('a changed article invalidates the old decision as stale until a human decides again', () => {
  const dir = tempDir();
  try {
    const sourceInfo = loadHelpSource(SOURCE_PATH);
    let store = recordDecision(fresh(sourceInfo), {
      source: sourceInfo.source, articleId: 'workspace-deletion', decision: 'approve',
      reviewer: 'A Named Human', humanAttestation: true, at: '2026-12-25T10:00:00Z',
    });
    let progress = computeProgress(store, { sourceInfo, asOf: '2026-12-25T10:00:00Z' });
    assert.equal(progress.articles.find((row) => row.id === 'workspace-deletion').status, 'approved');

    const changed = JSON.parse(readFileSync(SOURCE_PATH, 'utf8'));
    const article = changed.articles.find((entry) => entry.id === 'workspace-deletion');
    article.locales.en.body[1].text += ' (changed after the decision)';
    const changedPath = join(dir, 'shall-help.v1.json');
    writeFileSync(changedPath, JSON.stringify(changed));
    const changedSource = loadHelpSource(changedPath);

    progress = computeProgress(store, { sourceInfo: changedSource, asOf: '2026-12-25T10:01:00Z' });
    const row = progress.articles.find((entry) => entry.id === 'workspace-deletion');
    assert.equal(row.status, 'stale');
    assert.equal(row.decisionStale, true);
    assert.equal(progress.humanReview.critical.approved, 0);
    assert.equal(progress.humanReview.critical.stale, 1);
    assert.equal(progress.humanReview.allCriticalApproved, false);

    store = recordDecision(store, {
      source: changedSource.source, articleId: 'workspace-deletion', decision: 'approve',
      reviewer: 'A Named Human', humanAttestation: true, at: '2026-12-25T10:02:00Z',
    });
    progress = computeProgress(store, { sourceInfo: changedSource, asOf: '2026-12-25T10:02:00Z' });
    assert.equal(progress.articles.find((entry) => entry.id === 'workspace-deletion').status, 'approved');
    assert.equal(progress.humanReview.critical.stale, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI decide requires the explicit human flag; successful decision leaves the Help source byte-identical', () => {
  const dir = tempDir();
  try {
    const store = join(dir, 'store.json');
    const beforeSource = readFileSync(SOURCE_PATH);
    let result = runCli(['init', '--store', store, '--at', '2026-12-25T00:00:00Z']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(store), true);

    // Refused: missing --human-attestation.
    result = runCli(['decide', 'emergency-stop', '--decision', 'approve', '--reviewer', 'A Named Human', '--store', store, '--at', '2026-12-25T10:00:00Z']);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /HUMAN_ATTESTATION_REQUIRED/);
    assert.equal(JSON.parse(readFileSync(store, 'utf8')).articles['emergency-stop'].decision, null);

    // Refused: missing reviewer name.
    result = runCli(['decide', 'emergency-stop', '--decision', 'approve', '--human-attestation', '--store', store]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /REVIEWER_REQUIRED/);

    // Accepted only with both.
    result = runCli(['decide', 'emergency-stop', '--decision', 'approve', '--reviewer', 'A Named Human', '--human-attestation', '--note', 'checked EN+AR', '--store', store, '--at', '2026-12-25T10:00:00Z']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Help source was NOT modified/);
    assert.deepEqual(readFileSync(SOURCE_PATH), beforeSource, 'CLI must never write the Help source');

    result = runCli(['progress', '--json', '--store', store, '--at', '2026-12-25T10:01:00Z']);
    assert.equal(result.status, 0, result.stderr);
    const progress = JSON.parse(result.stdout);
    assert.equal(progress.schema, 'shall.help.review-progress.v1');
    assert.equal(progress.humanReview.critical.approved, 1);
    assert.equal(progress.helpGate.ready, false);
    assert.equal(progress.helpGate.sourceReviewed, false);

    // init refuses to overwrite an existing store.
    result = runCli(['init', '--store', store]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /STORE_EXISTS/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI queue, show, comment and progress/export render EN+AR and the honest progress', () => {
  const dir = tempDir();
  try {
    const store = join(dir, 'store.json');
    assert.equal(runCli(['init', '--store', store, '--at', '2026-12-25T00:00:00Z']).status, 0);

    let result = runCli(['queue', '--store', store]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /18 criticalSafety articles/);
    for (const id of CRITICAL) assert.ok(result.stdout.includes(id), `queue must list ${id}`);

    result = runCli(['show', 'queue-actions', '--store', store]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /== EN ==/);
    assert.match(result.stdout, /== AR ==/);
    assert.match(result.stdout, /Technical review prep/);
    assert.match(result.stdout, /queue\/undo-invalid/);
    assert.match(result.stdout, /Remaining human-only checks/);

    result = runCli(['comment', 'queue-actions', '--reviewer', 'A Named Human', '--text', 'Check the Undo sentence against the live button.', '--store', store, '--at', '2026-12-25T10:00:00Z']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /recorded comment for queue-actions/);

    result = runCli(['progress', '--store', store, '--at', '2026-12-25T10:01:00Z']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /# Help human review progress/);
    assert.match(result.stdout, /0\/18 approved/);
    assert.match(result.stdout, /does \*\*not\*\* mark the source reviewed/);

    const jsonOut = join(dir, 'progress.json');
    result = runCli(['export', '--store', store, '--out', jsonOut, '--at', '2026-12-25T10:01:00Z']);
    assert.equal(result.status, 0, result.stderr);
    const exported = JSON.parse(readFileSync(jsonOut, 'utf8'));
    assert.equal(exported.helpGate.ready, false);
    assert.equal(exported.humanReview.critical.comments, undefined);
    assert.equal(exported.articles.find((row) => row.id === 'queue-actions').comments, 1);
    assert.equal(exported.articles.find((row) => row.id === 'queue-actions').status, 'pending');
    assert.equal(renderProgressMarkdown(exported).includes('0/18 approved'), true);

    // A bad command/option is a usage error, not a silent no-op.
    result = runCli(['queue', '--not-a-flag']);
    assert.equal(result.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('review prep covers exactly the 18 criticalSafety articles with human checks and current hashes', () => {
  const prep = validatePrepDocument(JSON.parse(readFileSync(PREP_PATH, 'utf8')));
  const sourceInfo = loadHelpSource(SOURCE_PATH);
  assert.equal(prep.schema, 'shall.help.review-prep.v1');
  assert.equal(prep.helpSource.sha256, sourceInfo.sha256);
  assert.equal(prep.helpSource.semanticHash, sourceInfo.semanticHash);
  assert.equal(prep.helpSource.version, sourceInfo.source.version);
  assert.equal(prep.articles.length, 18);
  assert.deepEqual(prep.articles.map((a) => a.id).sort(), CRITICAL.slice().sort());
  assert.equal(prep.reviewerOrder.length, 18);
  assert.equal(new Set(prep.reviewerOrder).size, 18);
  assert.deepEqual(prep.reviewerOrder.slice().sort(), CRITICAL.slice().sort());
  for (const article of prep.articles) {
    const sourceArticle = articleById(sourceInfo.source, article.id);
    assert.equal(article.criticalSafety, true);
    assert.equal(article.titleEn, sourceArticle.locales.en.title);
    assert.equal(article.titleAr, sourceArticle.locales.ar.title);
    assert.ok(Array.isArray(article.claims) && article.claims.length >= 1, `${article.id} needs checked claims`);
    assert.ok(Array.isArray(article.humanChecks) && article.humanChecks.length >= 1, `${article.id} needs human-only checks`);
    assert.ok(['NO_CHANGE_NEEDED', 'WORDING_FIXED'].includes(article.verdict));
  }
  const fixed = prep.articles.filter((a) => a.verdict === 'WORDING_FIXED').map((a) => a.id).sort();
  assert.deepEqual(fixed, ['full-admin-access', 'home-and-chat', 'models-privacy-budget', 'queue-actions', 'workspace-deletion']);
});

test('the checked-in review store is pending, unedited and never claims the source is reviewed', () => {
  const sourceInfo = loadHelpSource(SOURCE_PATH);
  const store = JSON.parse(readFileSync(STORE_PATH, 'utf8'));
  assert.equal(store.schema, REVIEW_STATE_SCHEMA);
  assert.equal(store.helpSource.sha256, sourceInfo.sha256);
  assert.equal(store.helpSource.semanticHash, sourceInfo.semanticHash);
  assert.equal(store.events.length, 0);
  for (const id of CRITICAL) {
    assert.equal(store.articles[id].criticalSafety, true);
    assert.equal(store.articles[id].decision, null);
    assert.deepEqual(store.articles[id].comments, []);
  }
  assert.equal(sourceInfo.source.reviewed, false);
  assert.equal(sourceInfo.source.reviewQueue.reviewed, false);
  assert.equal(sourceInfo.source.reviewQueue.pendingCounts.criticalArticles, 18);
  for (const article of sourceInfo.source.articles.filter((a) => a.criticalSafety === true)) {
    assert.equal(article.verifiedAt, null);
    assert.equal(article.verifiedBaseline, null);
  }
  assert.equal(sourceInfo.source.benchmark.reviewed, false);
  const progress = computeProgress(store, { sourceInfo, prep: loadPrep(PREP_PATH), asOf: '2026-12-25T00:00:00Z' });
  assert.equal(progress.humanReview.critical.pending, 18);
  assert.equal(progress.helpGate.ready, false);
});

test('timestamp helper normalises and rejects bad input', () => {
  assert.equal(normalizeAt('2026-12-25T10:00:00+04:00'), '2026-12-25T06:00:00.000Z');
  assert.throws(() => normalizeAt('not-a-date'), (error) => error instanceof HelpReviewError && error.code === 'INVALID_TIMESTAMP');
  assert.match(normalizeAt(undefined), /^\d{4}-\d{2}-\d{2}T/);
});
