// W862 — F4/F5 fixes for the Help review store (w857 audit follow-up).
//
// F4: the promotion trust boundary (validateReviewStore) must reject stores
//     whose current decision fields disagree with the highest-seq
//     decision_recorded event (note and sourceVersion included), whose event
//     seq/array order/counters are inconsistent, or whose timestamps are not
//     strict canonical ISO 8601 UTC strings.
// F5: loading any review store (CLI loader used by the owner API and the
//     packaged template check) must reject malformed shapes up front so the API
//     answers a fixed 503 store-invalid without writing and the CLI exits 1 as a
//     data error. Valid existing/older snapshot stores keep loading.
//
// Every fixture is synthetic and lives under a temp dir. The real Help source,
// review store and prep file are read-only here and hashed again at the end.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../src/app.js';
import {
  HELP_REVIEW_BASE_PATH, HELP_REVIEW_DECISIONS_PATH, HELP_REVIEW_COMMENTS_PATH,
} from '../src/helpReviewApi.js';
import {
  HelpReviewError, createInitialStore, isStrictReviewTimestamp, loadHelpSource, loadReviewStore,
  normalizeAt, recordComment, recordDecision, validateReviewStore, validateReviewStoreShape,
} from '../../../scripts/help-review.mjs';
import { validateReviewStore as validatePromote } from '../../../scripts/help-review-promote.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const SOURCE_PATH = path.join(ROOT, 'docs', 'help', 'shall-help.v1.json');
const STORE_PATH = path.join(ROOT, 'docs', 'help', 'review', 'help-review-state.v1.json');
const PREP_PATH = path.join(ROOT, 'docs', 'help', 'review', 'help-review-prep.v1.json');
const CLI = path.join(ROOT, 'scripts', 'help-review.mjs');
const T0 = Date.parse('2026-12-26T05:00:00.000Z');
const sourceInfo = loadHelpSource(SOURCE_PATH);
const template = JSON.parse(readFileSync(STORE_PATH, 'utf8'));
const clone = (value) => JSON.parse(JSON.stringify(value));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const realBefore = {
  source: sha256(readFileSync(SOURCE_PATH)),
  store: sha256(readFileSync(STORE_PATH)),
  prep: sha256(readFileSync(PREP_PATH)),
  dir: readdirSync(path.dirname(STORE_PATH)).sort(),
};

function fresh() {
  return createInitialStore(sourceInfo, { createdAt: '2026-12-25T00:00:00.000Z' });
}
function decided(store = fresh()) {
  return recordDecision(store, {
    source: sourceInfo.source, articleId: 'emergency-stop', decision: 'approve',
    reviewer: 'W862 Synthetic Reviewer', humanAttestation: true,
    note: 'original note (synthetic temp fixture)', at: '2026-12-26T10:00:00.000Z',
  });
}
function secondDecision(store) {
  return recordDecision(store, {
    source: sourceInfo.source, articleId: 'emergency-stop', decision: 'reject',
    reviewer: 'W862 Synthetic Reviewer', humanAttestation: true,
    note: 'second note (synthetic temp fixture)', at: '2026-12-26T10:01:00.000Z',
  });
}
function commented(store) {
  return recordComment(store, {
    source: sourceInfo.source, articleId: 'queue-actions', reviewer: 'W862 Synthetic Reviewer',
    text: 'Synthetic comment for W862 temp fixtures only.', at: '2026-12-26T10:02:00.000Z',
  });
}
function withTemp(run) {
  const dir = mkdtempSync(path.join(tmpdir(), 'w862-help-review-'));
  try { return run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}
function writeStore(file, store) {
  writeFileSync(file, `${JSON.stringify(store, null, 2)}\n`);
  return file;
}
function expectCode(fn, code) {
  assert.throws(fn, (error) => {
    assert.equal(error?.code, code, `expected ${code}, got ${error?.code}: ${error?.message}`);
    return true;
  });
}

// ---------------------------------------------------------------------------
// F4 — source-bound promotion validator (event-log-consistent evidence)
// ---------------------------------------------------------------------------

test('W862-F4 validator compares every decision field with the highest-seq decision_recorded event (note, sourceVersion included)', () => {
  const base = commented(secondDecision(decided()));
  assert.equal(validatePromote(base, sourceInfo).decisions, 1);
  assert.equal(validatePromote(base, sourceInfo).comments, 1);
  assert.equal(validatePromote(base, sourceInfo).events, 3);
  assert.equal(validateReviewStore(base, sourceInfo).events, 3);

  const cases = [
    ['decision.note tampered', (s) => { s.articles['emergency-stop'].decision.note = 'TAMPERED NOTE (event still has the original)'; }, 'STORE_EVIDENCE_INCONSISTENT'],
    ['decision.sourceVersion tampered', (s) => { s.articles['emergency-stop'].decision.sourceVersion = '0.0.0-tampered'; }, 'STORE_EVIDENCE_INCONSISTENT'],
    ['latest event note tampered', (s) => { s.events[1].note = 'TAMPERED EVENT NOTE'; }, 'STORE_EVIDENCE_INCONSISTENT'],
    ['latest event sourceVersion tampered', (s) => { s.events[1].sourceVersion = '0.0.0-tampered'; }, 'STORE_EVIDENCE_INCONSISTENT'],
    ['decision.decidedAt disagrees with event.at', (s) => { s.articles['emergency-stop'].decision.decidedAt = '2026-12-26T10:05:00.000Z'; }, 'STORE_EVIDENCE_INCONSISTENT'],
    ['event.at disagrees with decision.decidedAt', (s) => { s.events[1].at = '2026-12-26T10:05:00.000Z'; }, 'STORE_EVIDENCE_INCONSISTENT'],
    ['decision.decision disagrees with event', (s) => { s.articles['emergency-stop'].decision.decision = 'approve'; }, 'STORE_EVIDENCE_INCONSISTENT'],
    ['decision.reviewer disagrees with event', (s) => { s.articles['emergency-stop'].decision.reviewer = 'Another Named Human'; }, 'STORE_EVIDENCE_INCONSISTENT'],
    ['comment reviewer disagrees with event', (s) => { s.articles['queue-actions'].comments[0].reviewer = 'Another Named Human'; }, 'STORE_EVIDENCE_INCONSISTENT'],
    ['decision without any decision_recorded event', (s) => { s.events = []; }, 'STORE_EVIDENCE_INCONSISTENT'],
    ['orphan decision_recorded event without a current decision', (s) => { s.articles['emergency-stop'].decision = null; }, 'STORE_EVIDENCE_INCONSISTENT'],
    ['comment without a comment_added event', (s) => { s.events = s.events.filter((event) => event.type !== 'comment_added'); }, 'STORE_EVIDENCE_INCONSISTENT'],
    ['orphan comment_added event without a comment', (s) => { s.articles['queue-actions'].comments = []; }, 'STORE_EVIDENCE_INCONSISTENT'],
    ['unknown decision field still rejected', (s) => { s.articles['emergency-stop'].decision.extra = true; }, 'STORE_UNKNOWN_FIELD'],
  ];
  for (const [name, mutate, code] of cases) {
    const bad = clone(base);
    mutate(bad);
    expectCode(() => validatePromote(bad, sourceInfo), code);
  }

  // Absent vs null note/sourceVersion are treated the same; a real null pair is valid.
  const nullNote = clone(base);
  nullNote.articles['emergency-stop'].decision.note = null;
  nullNote.events[1].note = null;
  delete nullNote.articles['emergency-stop'].decision.sourceVersion;
  delete nullNote.events[1].sourceVersion;
  assert.equal(validatePromote(nullNote, sourceInfo).decisions, 1);

  // Real template with 0 decisions remains valid under the current source.
  assert.equal(validatePromote(template, sourceInfo).decisions, 0);
  assert.equal(validateReviewStoreShape(template).events, 0);
});

test('W862-F4 validator: strict ISO UTC timestamps only (Date.parse loose forms and human strings are refused)', () => {
  const base = decided();
  assert.equal(isStrictReviewTimestamp('2026-12-26T10:00:00.000Z'), true);
  for (const value of [
    '2026-1-1', '2026-1-1T10:00:00.000Z', 'Dec 26, 2026 10:00:00 GMT',
    '2026-12-26T10:00:00Z', '2026-12-26T10:00:00.000+00:00',
    '2026-12-26', '2026-12-26T10:00:00.000Z ', '2026-02-30T10:00:00.000Z',
  ]) {
    assert.equal(isStrictReviewTimestamp(value), false, `${JSON.stringify(value)} must not be a valid stored timestamp`);
  }
  for (const value of ['2026-1-1', 'Dec 26, 2026 10:00:00 GMT', 'not-a-date']) {
    assert.throws(() => normalizeAt(value), (error) => error instanceof HelpReviewError && error.code === 'INVALID_TIMESTAMP');
  }
  assert.equal(normalizeAt('2026-12-25T10:00:00+04:00'), '2026-12-25T06:00:00.000Z');
  assert.equal(normalizeAt('2026-12-25T10:00:00Z'), '2026-12-25T10:00:00.000Z');

  for (const [field, value] of [
    ['store createdAt', 'Dec 26, 2026 10:00:00 GMT'],
    ['store updatedAt', '2026-1-1'],
  ]) {
    const bad = clone(base);
    bad[field.split(' ')[1]] = value;
    expectCode(() => validatePromote(bad, sourceInfo), 'STORE_INVALID');
  }
  const badDecisionTime = clone(base);
  badDecisionTime.articles['emergency-stop'].decision.decidedAt = 'Dec 26, 2026 10:00:00 GMT';
  expectCode(() => validatePromote(badDecisionTime, sourceInfo), 'STORE_DECISION_INVALID');

  const badEventTime = clone(base);
  badEventTime.events[0].at = '2026-1-1T10:00:00.000Z';
  expectCode(() => validatePromote(badEventTime, sourceInfo), 'STORE_EVENT_INVALID');

  const withComment = commented(decided());
  const badCommentTime = clone(withComment);
  badCommentTime.articles['queue-actions'].comments[0].at = 'Dec 26, 2026 10:02:00 GMT';
  expectCode(() => validatePromote(badCommentTime, sourceInfo), 'STORE_COMMENT_INVALID');
});

test('W862-F4 validator: latest decision is the highest seq; events must be contiguous ascending in array order; counters and comment ids are exact', () => {
  const base = commented(secondDecision(decided()));
  assert.equal(validatePromote(base, sourceInfo).events, 3);

  // Repro's swapped seq values: the decision matches the OLD array-last event,
  // but the highest seq is now the other (approve) event -> rejected.
  const swappedSeq = clone(base);
  swappedSeq.events[0].seq = 2;
  swappedSeq.events[1].seq = 1;
  expectCode(() => validatePromote(swappedSeq, sourceInfo), 'STORE_EVIDENCE_INCONSISTENT');

  // Array order reversed while seq values stay truthful: latest-by-seq still
  // matches the decision, but the log order itself is invalid.
  const reversed = clone(secondDecision(decided()));
  reversed.events.reverse();
  expectCode(() => validatePromote(reversed, sourceInfo), 'STORE_EVENT_INVALID');

  // A gap in seq.
  const gap = clone(secondDecision(decided()));
  gap.events[1].seq = 3;
  gap.counters.nextEventSeq = 4;
  expectCode(() => validatePromote(gap, sourceInfo), 'STORE_EVENT_INVALID');

  // Duplicate seq.
  const duplicate = clone(secondDecision(decided()));
  duplicate.events[1].seq = 1;
  expectCode(() => validatePromote(duplicate, sourceInfo), 'STORE_EVENT_INVALID');

  // counters.nextEventSeq must be exactly events.length + 1 (too big and too small).
  const tooBig = clone(secondDecision(decided()));
  tooBig.counters.nextEventSeq = 99;
  expectCode(() => validatePromote(tooBig, sourceInfo), 'STORE_COUNTERS_INCONSISTENT');
  const tooSmall = clone(secondDecision(decided()));
  tooSmall.counters.nextEventSeq = 2;
  expectCode(() => validatePromote(tooSmall, sourceInfo), 'STORE_COUNTERS_INCONSISTENT');

  // Comment id / counter integrity.
  const commentTooBig = clone(base);
  commentTooBig.counters.nextCommentId = 9;
  expectCode(() => validatePromote(commentTooBig, sourceInfo), 'STORE_COUNTERS_INCONSISTENT');
  const commentTooSmall = clone(base);
  commentTooSmall.counters.nextCommentId = 1;
  expectCode(() => validatePromote(commentTooSmall, sourceInfo), 'STORE_COUNTERS_INCONSISTENT');

  const commentGap = clone(base);
  commentGap.articles['queue-actions'].comments[0].id = 'c2';
  commentGap.events[2].commentId = 'c2';
  commentGap.counters.nextCommentId = 3;
  expectCode(() => validatePromote(commentGap, sourceInfo), 'STORE_COMMENT_INVALID');

  // comment_added events must follow ascending comment ids too: add c2 on a
  // second article, then swap the seq values of the two comment events.
  const twoComments = recordComment(base, {
    source: sourceInfo.source, articleId: 'emergency-stop', reviewer: 'W862 Synthetic Reviewer',
    text: 'Second synthetic comment.', at: '2026-12-26T10:03:00.000Z',
  });
  assert.equal(validatePromote(twoComments, sourceInfo).comments, 2);
  const commentOrder = clone(twoComments);
  commentOrder.events[2].commentId = 'c2'; // seq 3 event now names c2 (article queue-actions)
  commentOrder.events[3].commentId = 'c1'; // seq 4 event now names c1 (article emergency-stop)
  expectCode(() => validatePromote(commentOrder, sourceInfo), 'STORE_EVENT_INVALID');
});

test('W862-F4 CLI fails with exit 1 and writes nothing when promotion validation rejects tampered evidence', () => {
  withTemp((dir) => {
    const source = writeStore(path.join(dir, 'source.json'), commented(secondDecision(decided())));
    const target = writeStore(path.join(dir, 'target.json'), fresh());
    const bad = clone(commented(secondDecision(decided())));
    bad.articles['emergency-stop'].decision.note = 'TAMPERED NOTE';
    writeStore(source, bad);
    const targetBefore = readFileSync(target);
    const sourceBefore = readFileSync(source);
    const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'help-review-promote.mjs'),
      '--from', source, '--to', target, '--confirm'], { encoding: 'utf8', cwd: ROOT });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /STORE_EVIDENCE_INCONSISTENT/);
    assert.deepEqual(readFileSync(target), targetBefore);
    assert.deepEqual(readFileSync(source), sourceBefore);
    assert.deepEqual(readdirSync(dir).sort(), ['source.json', 'target.json']);
  });
});

// ---------------------------------------------------------------------------
// F5 — loader shape validation: API 503 store-invalid with no write, CLI exit 1
// ---------------------------------------------------------------------------

const ENV_KEYS = Object.freeze([
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE',
  'SHALL_API_TOKEN', 'SHALL_ALLOWED_HOSTS', 'SHALL_TRUSTED_ORIGINS',
  'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_TEST_ONLY_IDP',
  'SHALL_HELP_REVIEW_STORE',
]);
async function withCleanEnv(run) {
  const saved = {};
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  try {
    for (const key of ENV_KEYS) delete process.env[key];
    return await run();
  } finally {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function malformedVariants() {
  const base = fresh();
  const validDecided = decided();
  const validCommented = commented(validDecided);
  return [
    ['articles is an array', () => { const s = clone(base); s.articles = []; return s; }],
    ['articles is null', () => { const s = clone(base); s.articles = null; return s; }],
    ['articles is an empty object', () => { const s = clone(base); s.articles = {}; return s; }],
    ['articles is a string', () => { const s = clone(base); s.articles = 'not-an-object'; return s; }],
    ['articles is missing', () => { const s = clone(base); delete s.articles; return s; }],
    ['article entry is missing comments', () => { const s = clone(base); delete s.articles['emergency-stop'].comments; return s; }],
    ['article entry criticalSafety is not boolean', () => { const s = clone(base); s.articles['emergency-stop'].criticalSafety = 'yes'; return s; }],
    ['article entry digest is not hex', () => { const s = clone(base); s.articles['emergency-stop'].articleDigestAtInit = 'not-a-digest'; return s; }],
    ['article entry decision is a string', () => { const s = clone(base); s.articles['emergency-stop'].decision = 'approve'; return s; }],
    ['events is missing', () => { const s = clone(base); delete s.events; return s; }],
    ['events is an object', () => { const s = clone(base); s.events = {}; return s; }],
    ['events is null', () => { const s = clone(base); s.events = null; return s; }],
    ['counters is missing', () => { const s = clone(base); delete s.counters; return s; }],
    ['counters.nextEventSeq is not a positive integer', () => { const s = clone(base); s.counters.nextEventSeq = 0; return s; }],
    ['counters.nextCommentId is a string', () => { const s = clone(base); s.counters.nextCommentId = '1'; return s; }],
    ['policy is null', () => { const s = clone(base); s.policy = null; return s; }],
    ['policy flag is false', () => { const s = clone(base); s.policy.humanAttestationRequired = false; return s; }],
    ['helpSource is null', () => { const s = clone(base); s.helpSource = null; return s; }],
    ['helpSource sha256 is not hex', () => { const s = clone(base); s.helpSource.sha256 = 'x'; return s; }],
    ['helpSource articleCount disagrees with articles', () => { const s = clone(base); s.helpSource.articleCount += 1; return s; }],
    ['reviewerOrder is not an array', () => { const s = clone(base); s.reviewerOrder = {}; return s; }],
    ['reviewerOrder names an unknown article', () => { const s = clone(base); s.reviewerOrder.push('no-such-article'); return s; }],
    ['top-level unknown field', () => { const s = clone(base); s.futureField = true; return s; }],
    ['a required top-level field is missing', () => { const s = clone(base); delete s.createdAt; return s; }],
    ['decision has a tampered note', () => { const s = clone(validDecided); s.articles['emergency-stop'].decision.note = 'TAMPERED'; return s; }],
    ['decision humanAttestation is false', () => { const s = clone(validDecided); s.articles['emergency-stop'].decision.humanAttestation = false; return s; }],
    ['comment reviewer does not match its event', () => { const s = clone(validCommented); s.articles['queue-actions'].comments[0].reviewer = 'Another Named Human'; return s; }],
    ['comment array contains a non-object', () => { const s = clone(validCommented); s.articles['queue-actions'].comments[0] = 'not-a-comment'; return s; }],
  ];
}

test('W862-F5 loadReviewStore rejects malformed store shapes up front (STORE_INVALID, no mutation)', () => {
  withTemp((dir) => {
    for (const [name, make] of malformedVariants()) {
      const store = make();
      const file = writeStore(path.join(dir, 'bad.json'), store);
      const before = readFileSync(file);
      assert.throws(() => loadReviewStore(file), (error) => {
        assert.equal(error?.code, 'STORE_INVALID', `${name}: expected STORE_INVALID, got ${error?.code}`);
        return true;
      }, name);
      assert.deepEqual(readFileSync(file), before, `${name}: loadReviewStore must not rewrite the malformed store`);
    }
    const valid = writeStore(path.join(dir, 'valid.json'), commented(secondDecision(decided())));
    assert.equal(loadReviewStore(valid).store.events.length, 3);
  });
});

test('W862-F5 API: malformed store shapes answer fixed 503 store-invalid (GET+POST) and write nothing', async () => {
  await withCleanEnv(async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'w862-help-review-api-'));
    try {
      const source = path.join(dir, 'shall-help.v1.json');
      const store = path.join(dir, 'help-review-state.v1.json');
      copyFileSync(SOURCE_PATH, source);
      copyFileSync(STORE_PATH, store);
      const runtime = createApp({
        dbPath: ':memory:', autoStartScheduler: false,
        pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
        helpSourcePath: source, helpReviewStorePath: store, v7Now: () => T0,
      });
      try {
        for (const [name, make] of malformedVariants()) {
          const bytes = Buffer.from(`${JSON.stringify(make(), null, 2)}\n`);
          writeFileSync(store, bytes);
          for (const [method, route] of [
            ['GET', HELP_REVIEW_BASE_PATH],
            ['POST', HELP_REVIEW_DECISIONS_PATH],
            ['POST', HELP_REVIEW_COMMENTS_PATH],
          ]) {
            const body = route === HELP_REVIEW_DECISIONS_PATH
              ? { articleId: 'emergency-stop', decision: 'approve', reviewer: 'W862 Synthetic Reviewer', humanAttestation: true, note: 'temp only' }
              : route === HELP_REVIEW_COMMENTS_PATH
                ? { articleId: 'emergency-stop', reviewer: 'W862 Synthetic Reviewer', text: 'temp only' }
                : undefined;
            const response = await runtime.app.request(`http://localhost${route}`, {
              method,
              ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
            });
            const text = await response.text();
            assert.equal(response.status, 503, `${name} ${method} ${route}: ${text.slice(0, 200)}`);
            const payload = JSON.parse(text);
            assert.equal(payload.ok, false, name);
            assert.equal(payload.code, 'help-review/storage-unavailable', name);
            assert.equal(payload.reason, 'store-invalid', name);
            assert.equal(payload.mutation, undefined, name);
            assert.equal(response.headers.get('cache-control'), 'no-store', name);
            assert.deepEqual(readFileSync(store), bytes, `${name} ${method} ${route}: store must stay byte-identical`);
            assert.deepEqual(readdirSync(dir).sort(), ['help-review-state.v1.json', 'shall-help.v1.json'], `${name}: no temp file`);
          }
        }

        // A valid older snapshot (different helpSource hashes/digests) still
        // loads in the shape-only loader and is readable through the API; the
        // promotion validator remains current-source bound.
        const older = clone(fresh());
        older.helpSource.version = '0.9.0-older';
        older.helpSource.sha256 = 'a'.repeat(64);
        older.helpSource.semanticHash = 'b'.repeat(64);
        older.articles['emergency-stop'].articleDigestAtInit = 'c'.repeat(64);
        writeStore(store, older);
        assert.equal(loadReviewStore(store).store.helpSource.version, '0.9.0-older');
        expectCode(() => validatePromote(older, sourceInfo), 'STORE_SOURCE_MISMATCH');
        const getOlder = await runtime.app.request(`http://localhost${HELP_REVIEW_BASE_PATH}`);
        assert.equal(getOlder.status, 200, await getOlder.clone().text());
        const olderView = await getOlder.json();
        assert.equal(olderView.ok, true);

        // A valid recorded store still writes, reloads, and keeps its decision.
        writeStore(store, fresh());
        const post = await runtime.app.request(`http://localhost${HELP_REVIEW_DECISIONS_PATH}`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            articleId: 'emergency-stop', decision: 'approve', reviewer: 'W862 Synthetic Reviewer',
            humanAttestation: true, note: 'W862 roundtrip temp store',
          }),
        });
        assert.equal(post.status, 200, await post.clone().text());
        const saved = JSON.parse(readFileSync(store, 'utf8'));
        assert.equal(saved.articles['emergency-stop'].decision.reviewer, 'W862 Synthetic Reviewer');
        assert.equal(loadReviewStore(store).store.events.length, 1);
        const reload = await runtime.app.request(`http://localhost${HELP_REVIEW_BASE_PATH}`);
        const reloadView = await reload.json();
        const row = [...reloadView.articles, ...reloadView.otherArticles].find((entry) => entry.id === 'emergency-stop');
        assert.equal(row.status, 'approved');
      } finally {
        runtime.db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test('W862-F5 CLI: malformed stores are data errors (exit 1, STORE_INVALID) for queue/decide and are never written', () => {
  withTemp((dir) => {
    const badVariants = [
      ['articles array', () => { const s = clone(template); s.articles = []; return s; }],
      ['missing events', () => { const s = clone(template); delete s.events; return s; }],
      ['tampered decision note', () => { const s = clonedDecided(); s.articles['emergency-stop'].decision.note = 'TAMPERED'; return s; }],
      ['invalid comment reviewer', () => { const s = commented(clonedDecided()); s.articles['queue-actions'].comments[0].reviewer = 'AI'; return s; }],
    ];
    function clonedDecided() {
      return recordDecision(clone(template), {
        source: sourceInfo.source, articleId: 'emergency-stop', decision: 'approve',
        reviewer: 'W862 Synthetic Reviewer', humanAttestation: true,
        note: 'CLI malformed fixture note', at: '2026-12-26T10:00:00.000Z',
      });
    }
    for (const [name, make] of badVariants) {
      const file = writeStore(path.join(dir, 'bad.json'), make());
      const before = readFileSync(file);
      let result = spawnSync(process.execPath, [CLI, 'queue', '--store', file], { encoding: 'utf8', cwd: ROOT });
      assert.equal(result.status, 1, `${name} queue: ${result.stderr}`);
      assert.match(result.stderr, /\[STORE_INVALID\]/, `${name} queue`);
      assert.deepEqual(readFileSync(file), before, `${name} queue must not write`);
      result = spawnSync(process.execPath, [CLI, 'decide', 'emergency-stop', '--decision', 'approve',
        '--reviewer', 'W862 Synthetic Reviewer', '--human-attestation', '--note', 'should not be written',
        '--at', '2026-12-26T11:00:00Z', '--store', file], { encoding: 'utf8', cwd: ROOT });
      assert.equal(result.status, 1, `${name} decide: ${result.stderr}`);
      assert.match(result.stderr, /\[STORE_INVALID\]/, `${name} decide`);
      assert.deepEqual(readFileSync(file), before, `${name} decide must not write`);
      assert.deepEqual(readdirSync(dir).sort(), ['bad.json'], `${name}: no temp/backup file`);
    }
  });
});

// ---------------------------------------------------------------------------
// Real files: unchanged hashes / no backups or temp files beside the real store
// ---------------------------------------------------------------------------

test('W862 real Help source, review store and prep stay byte-identical; no backup/temp file appeared', () => {
  assert.equal(sha256(readFileSync(SOURCE_PATH)), realBefore.source);
  assert.equal(sha256(readFileSync(STORE_PATH)), realBefore.store);
  assert.equal(sha256(readFileSync(PREP_PATH)), realBefore.prep);
  assert.deepEqual(readdirSync(path.dirname(STORE_PATH)).sort(), realBefore.dir);
  const real = JSON.parse(readFileSync(STORE_PATH, 'utf8'));
  assert.equal(real.events.length, 0);
  assert.equal(Object.values(real.articles).filter((entry) => entry.decision).length, 0);
});
