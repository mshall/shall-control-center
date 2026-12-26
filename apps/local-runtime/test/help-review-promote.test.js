// Help review-store promotion CLI (scripts/help-review-promote.mjs).
//
// Promotion copies already-recorded HUMAN review evidence from a packaged app's
// per-user store into the repository review store. It must never invent a
// decision, never touch the Help source, default to a dry run, refuse to lose
// target evidence without an explicit --replace + backup, and work atomically.
//
// Every fixture here is synthetic and lives in a temp directory. The real
// docs/help review store and Help source are only read/hashed and are asserted
// unchanged at the end of the file.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, existsSync, linkSync, mkdtempSync, readdirSync, readFileSync, rmSync,
  realpathSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  articleDigest, createInitialStore, loadHelpSource, recordComment, recordDecision,
} from '../../../scripts/help-review.mjs';
import { validateReviewStore } from '../../../scripts/help-review-promote.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT = join(ROOT, 'scripts', 'help-review-promote.mjs');
const SOURCE_PATH = join(ROOT, 'docs', 'help', 'shall-help.v1.json');
const REAL_STORE = join(ROOT, 'docs', 'help', 'review', 'help-review-state.v1.json');
const REAL_PREP = join(ROOT, 'docs', 'help', 'review', 'help-review-prep.v1.json');
const REAL_DIR = dirname(REAL_STORE);
const sourceInfo = loadHelpSource(SOURCE_PATH);

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const realBefore = {
  source: sha256(readFileSync(SOURCE_PATH)),
  store: sha256(readFileSync(REAL_STORE)),
  prep: sha256(readFileSync(REAL_PREP)),
  dir: readdirSync(REAL_DIR).sort(),
};
const clone = (value) => JSON.parse(JSON.stringify(value));

function tempDir() { return mkdtempSync(join(tmpdir(), 'help-review-promote-test-')); }
function writeStore(path, store) {
  writeFileSync(path, `${JSON.stringify(store, null, 2)}\n`);
  return path;
}
function readStore(path) { return JSON.parse(readFileSync(path, 'utf8')); }
function fresh() { return createInitialStore(sourceInfo, { createdAt: '2026-12-25T00:00:00.000Z' }); }
function decided(store, overrides = {}) {
  return recordDecision(store, {
    source: sourceInfo.source, articleId: 'emergency-stop', decision: 'approve',
    reviewer: 'Synthetic Reviewer', humanAttestation: true, note: 'synthetic fixture only',
    at: '2026-12-26T10:00:00.000Z', ...overrides,
  });
}
function commented(store, overrides = {}) {
  return recordComment(store, {
    source: sourceInfo.source, articleId: 'emergency-stop', reviewer: 'Synthetic Reviewer',
    text: 'Synthetic review comment (temp fixture only).', at: '2026-12-26T10:01:00.000Z', ...overrides,
  });
}
function run(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd: ROOT });
}
function backupFiles(dir) { return readdirSync(dir).filter((name) => name.includes('.bak-')); }
function tempFiles(dir) { return readdirSync(dir).filter((name) => name.endsWith('.tmp')); }

test('dry run is the default and changes nothing; --confirm copies source bytes verbatim into an empty target', () => {
  const dir = tempDir();
  try {
    const target = join(dir, 'target.json');
    copyFileSync(REAL_STORE, target);
    chmodSync(target, 0o640);
    const sourcePath = writeStore(join(dir, 'source.json'), commented(decided(fresh())));
    const sourceBytes = readFileSync(sourcePath);
    const targetBefore = readFileSync(target);

    let result = run(['--from', sourcePath, '--to', target]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /DRY RUN — nothing written/);
    assert.match(result.stdout, /evidence source: decisions=1 comments=1 events=2/);
    assert.match(result.stdout, /evidence target: decisions=0 comments=0 events=0/);
    assert.match(result.stdout, /plan: copy — target has no human review evidence/);
    assert.match(result.stdout, /\+ decisions 1: emergency-stop \[approve\]/);
    assert.match(result.stdout, /\+ comments 1: emergency-stop\/c1/);
    assert.match(result.stdout, /\+ events 2/);
    assert.match(result.stdout, /backup: none/);
    assert.match(result.stdout, /write: nothing written \(dry run/);
    assert.deepEqual(readFileSync(target), targetBefore, 'dry run must not write the target');
    assert.deepEqual(readdirSync(dir).sort(), ['source.json', 'target.json'], 'dry run must not create backups or temp files');

    result = run(['--from', sourcePath, '--to', target, '--dry-run']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /DRY RUN/);
    assert.deepEqual(readFileSync(target), targetBefore, 'explicit --dry-run must not write the target');

    result = run(['--from', sourcePath, '--to', target, '--confirm']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /APPLIED — target written/);
    assert.match(result.stdout, /verify: reloaded target equals the intended store/);
    assert.deepEqual(readFileSync(target), sourceBytes, 'first promotion writes the source store bytes verbatim');
    assert.equal(statSync(target).mode & 0o777, 0o640, 'the existing target mode is preserved');
    assert.deepEqual(readFileSync(sourcePath), sourceBytes, '--from is never modified');
    const written = readStore(target);
    assert.equal(written.events.length, 2);
    assert.equal(written.articles['emergency-stop'].decision.reviewer, 'Synthetic Reviewer');
    assert.equal(written.articles['emergency-stop'].comments.length, 1);
    assert.equal(validateReviewStore(written, sourceInfo).decisions, 1);
    assert.deepEqual(tempFiles(dir), [], 'no temp file is left behind');
    assert.deepEqual(backupFiles(dir), [], 'no backup is needed when the target has no evidence');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('only the source JSON store is promoted; a sibling README/metadata is untouched and not copied into the target schema', () => {
  const dir = tempDir();
  try {
    const sourcePath = writeStore(join(dir, 'source.json'), decided(fresh()));
    const readme = join(dir, 'README.md');
    const metadata = join(dir, 'metadata.json');
    writeFileSync(readme, '# synthetic sibling README\n');
    writeFileSync(metadata, '{ "mode": "packaged-user-data", "note": "not review evidence" }\n');
    const target = writeStore(join(dir, 'target.json'), fresh());

    const result = run(['--from', sourcePath, '--to', target, '--confirm']);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readFileSync(readme), Buffer.from('# synthetic sibling README\n'));
    assert.deepEqual(readFileSync(metadata), Buffer.from('{ "mode": "packaged-user-data", "note": "not review evidence" }\n'));
    const written = readStore(target);
    assert.deepEqual(Object.keys(written).sort(), [
      'articles', 'counters', 'createdAt', 'events', 'helpSource', 'policy', 'reviewerOrder', 'schema',
      'updatedAt', 'version',
    ]);
    assert.equal(JSON.stringify(written).includes('packaged-user-data'), false, 'store metadata never leaks into the target store');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('usage: missing --from, unknown options, positional args and --dry-run with --confirm are exit 2 and write nothing', () => {
  const dir = tempDir();
  try {
    const sourcePath = writeStore(join(dir, 'source.json'), decided(fresh()));
    const target = writeStore(join(dir, 'target.json'), fresh());
    const targetBefore = readFileSync(target);

    let result = run([]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /CLI_USAGE/);
    assert.match(result.stderr, /--from/);

    result = run(['--to', target]);
    assert.equal(result.status, 2);

    result = run(['--from', sourcePath, '--to', target, '--reviewer-note', 'x']);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /unknown option --reviewer-note/);

    result = run(['--from', sourcePath, '--to', target, '--dry-run', '--confirm']);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /mutually exclusive/);

    result = run(['--from']);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /requires a path/);

    result = run(['--from', sourcePath, '--to', target, 'extra']);
    assert.equal(result.status, 2);

    result = run(['--from', sourcePath, '--to', target, '--confirm=false']);
    assert.equal(result.status, 2);

    assert.deepEqual(readFileSync(target), targetBefore);
    assert.deepEqual(readdirSync(dir).sort(), ['source.json', 'target.json']);

    result = run(['--help']);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Usage:/);
    assert.match(result.stdout, /--from <path>\s+REQUIRED/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--from == --to is refused for the same path, a symlink and a hard link; the file is untouched', () => {
  const dir = tempDir();
  try {
    const target = writeStore(join(dir, 'same.json'), decided(fresh()));
    const before = readFileSync(target);
    const link = join(dir, 'link.json');
    symlinkSync(target, link);
    const hard = join(dir, 'hard.json');
    linkSync(target, hard);

    for (const from of [target, link, hard]) {
      const result = run(['--from', from, '--to', target, '--confirm']);
      assert.equal(result.status, 2, `expected refusal for ${from}`);
      assert.match(result.stderr, /FROM_EQUALS_TO/);
      assert.deepEqual(readFileSync(target), before, 'target must stay untouched');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('invalid JSON, unknown future schema and unknown fields are refused with exit 1 and write nothing', () => {
  const dir = tempDir();
  try {
    const target = writeStore(join(dir, 'target.json'), fresh());
    const targetBefore = readFileSync(target);
    const sourceStore = decided(fresh());

    const badJson = join(dir, 'bad.json');
    writeFileSync(badJson, '{ not json');
    let result = run(['--from', badJson, '--to', target, '--confirm']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /STORE_INVALID_JSON/);

    const badTarget = join(dir, 'bad-target.json');
    writeFileSync(badTarget, 'not json either');
    result = run(['--from', writeStore(join(dir, 'good-source.json'), sourceStore), '--to', badTarget, '--confirm']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /STORE_INVALID_JSON/);
    assert.equal(readFileSync(badTarget, 'utf8'), 'not json either');

    const future = clone(sourceStore);
    future.schema = 'shall.help.review-state.v2';
    result = run(['--from', writeStore(join(dir, 'future.json'), future), '--to', target, '--confirm']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /STORE_SCHEMA_UNSUPPORTED/);

    const extraTop = clone(sourceStore);
    extraTop.storeMode = 'packaged-user-data';
    result = run(['--from', writeStore(join(dir, 'extra-top.json'), extraTop), '--to', target, '--confirm']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /STORE_UNKNOWN_FIELD/);

    const extraDecision = clone(sourceStore);
    extraDecision.articles['emergency-stop'].decision.perUserMode = 'packaged';
    result = run(['--from', writeStore(join(dir, 'extra-decision.json'), extraDecision), '--to', target, '--confirm']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /STORE_UNKNOWN_FIELD/);

    assert.deepEqual(readFileSync(target), targetBefore, 'target stayed untouched after every refusal');
    assert.deepEqual(backupFiles(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('helpSource sha256/semanticHash/path/counts mismatch is refused for source and target stores', () => {
  const dir = tempDir();
  try {
    const target = writeStore(join(dir, 'target.json'), fresh());
    const targetBefore = readFileSync(target);
    const base = decided(fresh());
    const variants = [
      ['sha256', (store) => { store.helpSource.sha256 = '0'.repeat(64); }],
      ['semanticHash', (store) => { store.helpSource.semanticHash = '1'.repeat(64); }],
      ['path', (store) => { store.helpSource.path = 'docs/help/another-help.v1.json'; }],
      ['articleCount', (store) => { store.helpSource.articleCount += 1; }],
      ['criticalCount', (store) => { store.helpSource.criticalCount -= 1; }],
      ['version', (store) => { store.helpSource.version = '0.0.0'; }],
    ];
    for (const [name, mutate] of variants) {
      const bad = clone(base);
      mutate(bad);
      const result = run(['--from', writeStore(join(dir, `bad-${name}.json`), bad), '--to', target, '--confirm']);
      assert.equal(result.status, 1, `${name} must be refused`);
      assert.match(result.stderr, /STORE_SOURCE_MISMATCH/, `${name} must report a Help source mismatch`);
      assert.deepEqual(readFileSync(target), targetBefore);
    }

    // A stale TARGET (not source) must also be refused: target validation runs too.
    const staleTarget = clone(fresh());
    staleTarget.helpSource.semanticHash = '2'.repeat(64);
    const staleTargetPath = writeStore(join(dir, 'stale-target.json'), staleTarget);
    const staleTargetBefore = readFileSync(staleTargetPath);
    const result = run(['--from', writeStore(join(dir, 'good.json'), base), '--to', staleTargetPath, '--confirm']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /STORE_SOURCE_MISMATCH/);
    assert.deepEqual(readFileSync(staleTargetPath), staleTargetBefore);
    assert.deepEqual(backupFiles(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('malformed or inconsistent evidence is refused (attestation, reviewer, digest, counters, event log)', () => {
  const dir = tempDir();
  try {
    const target = writeStore(join(dir, 'target.json'), fresh());
    const targetBefore = readFileSync(target);
    const base = commented(decided(fresh()));
    const cases = [
      ['humanAttestation false', (store) => { store.articles['emergency-stop'].decision.humanAttestation = false; }, /STORE_ATTESTATION_REQUIRED/],
      ['placeholder reviewer', (store) => { store.articles['emergency-stop'].decision.reviewer = 'AI'; }, /STORE_REVIEWER_INVALID/],
      ['invalid decision word', (store) => { store.articles['emergency-stop'].decision.decision = 'approved'; }, /STORE_DECISION_INVALID/],
      ['bad decision digest', (store) => { store.articles['emergency-stop'].decision.articleDigest = 'not-a-digest'; }, /STORE_DECISION_INVALID/],
      ['empty comment text', (store) => { store.articles['emergency-stop'].comments[0].text = '   '; }, /STORE_COMMENT_INVALID/],
      ['decision event removed', (store) => { store.events = store.events.filter((event) => event.type !== 'decision_recorded'); }, /STORE_EVIDENCE_INCONSISTENT/],
      ['decision reviewer tampered', (store) => { store.articles['emergency-stop'].decision.reviewer = 'Another Human'; }, /STORE_EVIDENCE_INCONSISTENT/],
      ['event counter too small', (store) => { store.counters.nextEventSeq = 2; }, /STORE_COUNTERS_INCONSISTENT/],
      ['comment counter too small', (store) => { store.counters.nextCommentId = 1; }, /STORE_COUNTERS_INCONSISTENT/],
      ['duplicate event seq', (store) => { store.events[1].seq = store.events[0].seq; }, /STORE_EVENT_INVALID/],
      ['missing article', (store) => { delete store.articles['emergency-stop']; }, /STORE_ARTICLES_MISMATCH/],
      ['wrong criticalSafety flag', (store) => { store.articles['emergency-stop'].criticalSafety = false; }, /STORE_ARTICLE_MISMATCH/],
    ];
    for (const [name, mutate, expected] of cases) {
      const bad = clone(base);
      mutate(bad);
      const result = run(['--from', writeStore(join(dir, `bad-${name.replace(/[^a-z0-9]+/gi, '-')}.json`), bad), '--to', target, '--confirm']);
      assert.equal(result.status, 1, `${name} must be a data error`);
      assert.match(result.stderr, expected, `${name} must report the expected code`);
      assert.deepEqual(readFileSync(target), targetBefore, `${name} must not write`);
    }
    assert.equal(validateReviewStore(base, sourceInfo).decisions, 1, 'the unmutated fixture is valid');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a conflicting target decision requires --replace: dry run exits 2, prints counts/conflicts and writes nothing', () => {
  const dir = tempDir();
  try {
    const base = fresh();
    const targetStore = recordDecision(base, {
      source: sourceInfo.source, articleId: 'emergency-stop', decision: 'approve', reviewer: 'Synthetic Reviewer',
      humanAttestation: true, note: 'target note', at: '2026-12-26T10:00:00.000Z',
    });
    const sourceStore = recordDecision(base, {
      source: sourceInfo.source, articleId: 'emergency-stop', decision: 'approve', reviewer: 'Synthetic Reviewer',
      humanAttestation: true, note: 'source note', at: '2026-12-26T10:00:00.000Z',
    });
    const target = writeStore(join(dir, 'target.json'), targetStore);
    const source = writeStore(join(dir, 'source.json'), sourceStore);
    const targetBefore = readFileSync(target);
    const sourceBefore = readFileSync(source);

    let result = run(['--from', source, '--to', target]);
    assert.equal(result.status, 2, 'same article/reviewer/time/decision with a different note is still a conflict');
    assert.match(result.stdout, /REFUSED — nothing written/);
    assert.match(result.stdout, /evidence source: decisions=1 comments=0 events=1/);
    assert.match(result.stdout, /evidence target: decisions=1 comments=0 events=1/);
    assert.match(result.stdout, /plan: REFUSED — TARGET_EVIDENCE_REQUIRES_REPLACE/);
    assert.match(result.stdout, /decision conflict on emergency-stop: target approve by "Synthetic Reviewer"/);
    assert.match(result.stdout, /target-only evidence: decisions=1 comments=0 events=1/);
    assert.match(result.stderr, /TARGET_EVIDENCE_REQUIRES_REPLACE/);
    assert.deepEqual(readFileSync(target), targetBefore);
    assert.deepEqual(backupFiles(dir), []);

    result = run(['--from', source, '--to', target, '--confirm']);
    assert.equal(result.status, 2);
    assert.deepEqual(readFileSync(target), targetBefore, '--confirm without --replace must not overwrite');
    assert.deepEqual(readFileSync(source), sourceBefore);

    // A target-only comment (source has a valid but different decision) is also refused.
    const targetComment = writeStore(join(dir, 'target-comment.json'), commented(fresh()));
    const sourceDecision = writeStore(join(dir, 'source-decision.json'), decided(fresh()));
    result = run(['--from', sourceDecision, '--to', targetComment, '--confirm']);
    assert.equal(result.status, 2);
    assert.match(result.stdout, /target-only evidence: decisions=0 comments=1 events=1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--replace previews a backup in a dry run; --confirm creates the 0600 backup of prior target bytes and writes source bytes', () => {
  const dir = tempDir();
  try {
    const base = fresh();
    const targetStore = recordDecision(base, {
      source: sourceInfo.source, articleId: 'emergency-stop', decision: 'approve', reviewer: 'Target Human',
      humanAttestation: true, note: 'target fixture', at: '2026-12-26T10:00:00.000Z',
    });
    const sourceStore = recordDecision(base, {
      source: sourceInfo.source, articleId: 'emergency-stop', decision: 'reject', reviewer: 'Source Human',
      humanAttestation: true, note: 'source fixture', at: '2026-12-26T11:00:00.000Z',
    });
    const target = writeStore(join(dir, 'target.json'), targetStore);
    chmodSync(target, 0o640);
    const source = writeStore(join(dir, 'source.json'), sourceStore);
    const targetBefore = readFileSync(target);
    const sourceBefore = readFileSync(source);

    let result = run(['--from', source, '--to', target, '--replace']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /DRY RUN/);
    assert.match(result.stdout, /plan: replace — --replace:/);
    assert.match(result.stdout, /backup: would create .*target\.json\.bak-\d{8}T\d{9}Z \(mode 600; not created in dry run\)/);
    assert.match(result.stdout, /warning: --replace overwrites target review evidence/);
    assert.match(result.stdout, /- target-only decisions 1: emergency-stop \[approve\]/);
    assert.deepEqual(readFileSync(target), targetBefore);
    assert.deepEqual(backupFiles(dir), [], 'dry run must not create the previewed backup');

    result = run(['--from', source, '--to', target, '--replace', '--confirm']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /APPLIED — target written/);
    const match = result.stdout.match(/backup: created (\S+) \(mode 600; (\d+) bytes; sha256=([0-9a-f]{64})\)/);
    assert.ok(match, 'the backup path, size and hash are printed');
    const backupPath = match[1];
    assert.equal(dirname(backupPath), realpathSync(dir), 'backup is adjacent to the target');
    assert.match(backupPath, /target\.json\.bak-\d{8}T\d{9}Z(?:-\d+)?$/);
    assert.equal(existsSync(backupPath), true);
    assert.deepEqual(readFileSync(backupPath), targetBefore, 'backup contains the exact prior target bytes');
    assert.equal(statSync(backupPath).mode & 0o777, 0o600, 'backup mode is 0600');
    assert.equal(Number(match[2]), targetBefore.length);
    assert.equal(match[3], sha256(targetBefore));
    assert.match(result.stdout, /warning: --replace overwrites target review evidence/);

    assert.deepEqual(readFileSync(target), sourceBefore, '--replace writes the source store bytes');
    assert.equal(statSync(target).mode & 0o777, 0o640, 'target mode is preserved across replace');
    const written = readStore(target);
    assert.equal(written.articles['emergency-stop'].decision.decision, 'reject');
    assert.equal(written.articles['emergency-stop'].decision.reviewer, 'Source Human');
    assert.equal(written.events.length, 1, 'events from the source are preserved');
    assert.deepEqual(readFileSync(source), sourceBefore, '--from is never modified');
    assert.deepEqual(tempFiles(dir), [], 'no temp file is left behind');

    // Re-running with --replace on an equivalent store is now a no-op (no extra backup).
    const backupsAfterFirst = backupFiles(dir);
    result = run(['--from', source, '--to', target, '--replace', '--confirm']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /NO-OP/);
    assert.deepEqual(backupFiles(dir), backupsAfterFirst);
    assert.deepEqual(readFileSync(target), sourceBefore);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('lossless superset merge adds only new source evidence, keeps target reviewerOrder and never duplicates events', () => {
  const dir = tempDir();
  try {
    let targetStore = decided(fresh(), { at: '2026-12-26T10:00:00.000Z', note: null });
    targetStore = commented(targetStore, { at: '2026-12-26T10:01:00.000Z' });
    const reversedOrder = targetStore.reviewerOrder.slice().reverse();
    targetStore.reviewerOrder = reversedOrder;

    let sourceStore = recordComment(targetStore, {
      source: sourceInfo.source, articleId: 'queue-actions', reviewer: 'Synthetic Reviewer',
      text: 'new source-only comment', at: '2026-12-26T12:00:00.000Z',
    });
    sourceStore = recordDecision(sourceStore, {
      source: sourceInfo.source, articleId: 'queue-actions', decision: 'approve', reviewer: 'Synthetic Reviewer',
      humanAttestation: true, note: 'new source-only decision', at: '2026-12-26T12:01:00.000Z',
    });
    sourceStore.reviewerOrder = fresh().reviewerOrder; // differs from target on purpose
    const target = writeStore(join(dir, 'target.json'), targetStore);
    const source = writeStore(join(dir, 'source.json'), sourceStore);
    const targetBefore = readFileSync(target);
    const sourceBefore = readFileSync(source);

    let result = run(['--from', source, '--to', target]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /plan: superset-merge/);
    assert.match(result.stdout, /evidence target: decisions=1 comments=1 events=2/);
    assert.match(result.stdout, /evidence source: decisions=2 comments=2 events=4/);
    assert.match(result.stdout, /\+ decisions 1: queue-actions \[approve\]/);
    assert.match(result.stdout, /\+ comments 1: queue-actions\/c2/);
    assert.match(result.stdout, /\+ events 2/);
    assert.match(result.stdout, /backup: none/);
    assert.deepEqual(readFileSync(target), targetBefore);

    result = run(['--from', source, '--to', target, '--confirm']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /APPLIED — target written/);
    const wrote = readStore(target);
    assert.equal(Object.values(wrote.articles).filter((entry) => entry.decision).length, 2);
    assert.equal(Object.values(wrote.articles).reduce((sum, entry) => sum + entry.comments.length, 0), 2);
    assert.equal(wrote.events.length, sourceStore.events.length, 'events are not duplicated');
    assert.deepEqual(wrote.events, sourceStore.events, 'source events are added without rewriting history');
    assert.deepEqual(wrote.articles['emergency-stop'].comments, sourceStore.articles['emergency-stop'].comments);
    assert.deepEqual(wrote.articles['queue-actions'].comments, sourceStore.articles['queue-actions'].comments);
    assert.deepEqual(wrote.articles['emergency-stop'].decision, sourceStore.articles['emergency-stop'].decision);
    assert.deepEqual(wrote.articles['queue-actions'].decision, sourceStore.articles['queue-actions'].decision);
    assert.deepEqual(wrote.reviewerOrder, reversedOrder, 'target reviewerOrder is preserved');
    assert.equal(wrote.updatedAt, sourceStore.updatedAt, 'the newest event timestamp is preserved');
    assert.deepEqual(wrote.counters, sourceStore.counters);
    assert.equal(new Set(wrote.events.map((event) => event.seq)).size, wrote.events.length);
    assert.deepEqual(readFileSync(source), sourceBefore, '--from is never modified');
    assert.deepEqual(backupFiles(dir), [], 'lossless merge needs no backup');
    assert.equal(validateReviewStore(wrote, sourceInfo).decisions, 2);
    assert.deepEqual(tempFiles(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a store that already contains all source evidence is a no-op for dry run and --confirm', () => {
  const dir = tempDir();
  try {
    const store = commented(decided(fresh()));
    const source = writeStore(join(dir, 'source.json'), store);
    const target = writeStore(join(dir, 'target.json'), store);
    const before = readFileSync(target);

    let result = run(['--from', source, '--to', target]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /NO-OP — nothing written/);
    assert.match(result.stdout, /plan: no-op/);
    assert.match(result.stdout, /changes: none/);

    result = run(['--from', source, '--to', target, '--confirm']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /NO-OP/);
    assert.deepEqual(readFileSync(target), before, 'a no-op leaves the target byte-identical');
    assert.deepEqual(backupFiles(dir), []);
    assert.deepEqual(tempFiles(dir), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('target-only evidence is refused without --replace; missing stores are data errors (exit 1)', () => {
  const dir = tempDir();
  try {
    const targetComment = writeStore(join(dir, 'target-comment.json'), commented(fresh()));
    const sourceDecision = writeStore(join(dir, 'source-decision.json'), decided(fresh()));
    const targetBefore = readFileSync(targetComment);
    let result = run(['--from', sourceDecision, '--to', targetComment, '--confirm']);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /TARGET_EVIDENCE_REQUIRES_REPLACE/);
    assert.match(result.stdout, /target-only evidence: decisions=0 comments=1 events=1/);
    assert.deepEqual(readFileSync(targetComment), targetBefore);

    result = run(['--from', join(dir, 'missing-source.json'), '--to', targetComment]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /SOURCE_UNREADABLE/);

    const missingTarget = join(dir, 'missing-target.json');
    result = run(['--from', sourceDecision, '--to', missingTarget, '--confirm']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /TARGET_UNREADABLE/);
    assert.equal(existsSync(missingTarget), false, 'a missing target is never created implicitly');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('default --to is the repo review store and a dry run of it never writes the real store', () => {
  const dir = tempDir();
  try {
    const source = writeStore(join(dir, 'source.json'), decided(fresh()));
    const result = run(['--from', source]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /DRY RUN/);
    assert.ok(result.stdout.includes(`to:   ${REAL_STORE}`), result.stdout);
    assert.match(result.stdout, /write: nothing written/);
    assert.equal(sha256(readFileSync(REAL_STORE)), realBefore.store);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the real Help source, review store and prep file stay byte-identical; no evidence was invented there', () => {
  assert.equal(sha256(readFileSync(SOURCE_PATH)), realBefore.source);
  assert.equal(sha256(readFileSync(REAL_STORE)), realBefore.store);
  assert.equal(sha256(readFileSync(REAL_PREP)), realBefore.prep);
  assert.deepEqual(readdirSync(REAL_DIR).sort(), realBefore.dir, 'no backup or temp file appeared beside the real store');
  const realStore = readStore(REAL_STORE);
  assert.equal(realStore.events.length, 0);
  assert.equal(Object.values(realStore.articles).filter((entry) => entry.decision).length, 0);
  assert.equal(Object.values(realStore.articles).reduce((sum, entry) => sum + entry.comments.length, 0), 0);
  const realSource = JSON.parse(readFileSync(SOURCE_PATH, 'utf8'));
  assert.equal(realSource.reviewed, false);
  assert.equal(realSource.reviewQueue.reviewed, false);
  for (const article of realSource.articles.filter((entry) => entry.criticalSafety === true)) {
    assert.equal(article.verifiedAt, null);
    assert.equal(article.verifiedBaseline, null);
  }
  // The init digests in the real template still match the current articles.
  for (const article of realSource.articles) {
    assert.equal(realStore.articles[article.id].articleDigestAtInit, articleDigest(article));
  }
});
