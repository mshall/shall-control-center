// V7.1 P0-12 / R05 — independent read-only validation of the V10 HIGH/MEDIUM
// findings remediation ledger, refreshed for the SW-510 follow-up 6 snapshot
// (ledger base 87cc1ced; merged at main 52e37dae). SW-535 re-pins the audit
// input hashes after the SW-533 R05 evidence refresh; the ledger is unchanged.
//
// SCOPE: validation only. This file does not edit the ledger, the ledger
// evidence JSON, the ledger consistency test, or any product source. It
// independently re-derives the counts, checks every cited commit is an ancestor
// of BOTH the ledger's pinned base (87cc1ced) and HEAD, checks every evidence
// path and every Markdown anchor resolves, checks the FIXED_VERIFIED artifact
// contract, and checks the gate numbers against the source evidence JSON (not
// against the ledger's own claims).
//
// History: SW-490 audited the 69-row snapshot (base 3dd1b201) at HEAD 15c40a36
// and recorded W490-F1..F4. SW-492 (9c98abd5, merged 88631d50) fixed all four
// at ledger base 5085e4bf. SW-502 (7eb61796, merged 063a40b6) refreshed the
// ledger to 70 rows at base 88631d50: 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN
// (High 16/8/1, Medium 35/4/4, Low 2/0/0), three flips since 5085e4bf:
//   W378-G2 — High OPEN → PARTIAL (w484 update signing gate, owner routes only);
//   W378-G3 — Medium OPEN → PARTIAL (the same update gate only;
//             releaseProvenance model stays OPEN);
//   W480-F1 — Medium OPEN → FIXED_VERIFIED (w488 observedAt fix + w496 pins).
// No row is added or removed; W490-F1..F4 stay fixed.
//
// SW-505/P0-12/R05 pin refresh (validation-only, 2026-12-23): after SW-502 the
// audit JSON `inputs` byte/SHA-256 pins were stale for the ledger MD/JSON and
// the ledger consistency test. They were re-pinned to the files at main
// 063a40b6 (8 of 11 inputs unchanged).
//
// SW-511/P0-12/R05 pin refresh (validation-only, 2026-12-23): SW-510
// (ed8821be, merged 52e37dae) refreshed the ledger to base 87cc1ced with the
// same matrix — 70 rows, 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN (High 16/8/1,
// Medium 35/4/4, Low 2/0/0). No matrix row flips since 88631d50. Low-only
// changes: W477-O1/O2, W469-O1 (w499, independently confirmed w503) and
// W491-O1 (w504; w509 independent validation pending) fixed; SW-500-F1 fixed
// by w507; W491-O2 Info stays open; SW-487-F1/F2 stay OPEN. Three of the
// eleven audit inputs changed (ledger MD, ledger JSON, ledger consistency
// test) and are re-pinned; the audit keeps its historical 69-row /
// 3dd1b201 / 15c40a36 snapshot fields. Counts, the no-flip delta, cited
// commits, paths and gate facts are re-derived from the 87cc1ced ledger; the
// negative controls (NC-1..NC-7, extended) are preserved.
//
// SW-530/P0-12/R05 pin refresh (validation-only, 2026-12-23): the ledger is
// unchanged from 87cc1ced — 70 rows, 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN
// (High 16/8/1, Medium 35/4/4, Low 2/0/0), no matrix row flips, one active
// lane (w509). After the SW-511 refresh, SW-520 (66046b18, merged e43b93f4)
// and SW-529 (52d633ea, merged 62ab8cdc) refreshed the R05 evidence files
// (w417/w434/w436/w480 evidence JSONs, tests, docs) and changed three of the
// eleven audit input pins: the w417, w436 and w480 evidence JSONs. They are
// re-pinned to current actual; the other eight inputs are unchanged. w434 is
// refreshed through the w480 fingerprint chain but has no ledger-audit input
// pin. Counts, cited commits, paths, gate facts and the negative controls
// (NC-1..NC-7, extended) are unchanged.
//
// SW-535/P0-12/R05 pin refresh (validation-only, 2026-12-23): the ledger is
// unchanged from 87cc1ced — 70 rows, 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN
// (High 16/8/1, Medium 35/4/4, Low 2/0/0), no matrix row flips, one active
// lane (w509). After the SW-530 refresh, SW-531 (8556bcb6, merged 8f6fa92b)
// wired the project graph owner GET route and changed app.js to 999858 bytes;
// SW-533 (0742e8df, merged 1d33c7cd) then refreshed the R05 evidence files
// (w417/w434/w436/w480 evidence JSONs, tests, docs). Three of the eleven audit
// input pins changed again — the w417, w436 and w480 evidence JSONs — and are
// re-pinned to current actual; the other eight inputs are unchanged. w434 is
// refreshed through the w480 fingerprint chain but has no ledger-audit input
// pin. Counts, cited commits, paths, gate facts and the negative controls
// (NC-1..NC-7, extended) are unchanged.
//
// Harness: node --test apps/local-runtime/test/v10-high-findings-ledger-validation.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const LEDGER_MD = 'docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md';
const LEDGER_JSON = 'reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json';
const AUDIT_JSON = 'reports/evidence/v7-high-findings-ledger-accuracy-audit-2026-12-23.json';

// The refreshed ledger's pinned evidence base (87cc1ced); the previous
// (SW-502) ledger base (88631d50); the earlier SW-492 ledger base (5085e4bf);
// the base assigned to the original SW-490 audit (15c40a36).
const LEDGER_BASE_COMMIT = '87cc1ced895b792799eea1c44ce62c2898e344d1';
const LEDGER_PREVIOUS_BASE_COMMIT = '88631d50806a1e7729da5533202d021463078bd8';
const LEDGER_EARLIER_BASE_COMMIT = '5085e4bf2a2d3c1d8e7092441c31045f333e27f1';
const AUDIT_BASE_COMMIT = '15c40a3648baa239cc86149607c90b345403703e';
const AUDIT_LEDGER_BASE_COMMIT = '3dd1b201b4e85ed1c5ed2acfe805c7ecbdf0d126';

const SEVERITIES = ['high', 'medium', 'low'];
const STATUSES = ['FIXED_VERIFIED', 'PARTIAL', 'OPEN', 'STALE_EVIDENCE', 'UNQUALIFIED'];
const SEVERITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low' };
const PATH_FIELDS = ['fixDocs', 'verificationDocs', 'verificationTests', 'relatedDocs', 'relatedTests'];

// Exact expected matrix: 70 rows · 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN.
const EXPECTED_COUNTS = {
  high: { FIXED_VERIFIED: 16, PARTIAL: 8, OPEN: 1, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 25 },
  medium: { FIXED_VERIFIED: 35, PARTIAL: 4, OPEN: 4, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 43 },
  low: { FIXED_VERIFIED: 2, PARTIAL: 0, OPEN: 0, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 2 },
};

// Merges after the previous ledger snapshot (5085e4bf) that the SW-502
// refresh now records: all are ancestors of the refreshed ledger base
// 88631d50 and of HEAD. They are the evidence behind the three flips.
const SINCE_PREVIOUS_SNAPSHOT = {
  w484: { tip: '26f86857591a7cb98de911807cdbe8fa5513cc59', merge: 'a823ff347364d4b40ed28ceb95aec8ba80271797' },
  w487: { tip: '520c254b20f0432698392d1ec2eee150bdd8446d', merge: '45713ed29af494745421139b5b5a51ef60045431' },
  w488: { tip: '215ba5961e2997c963008b9c52a0fdba553e8152', merge: 'bec434088ab18a8481fb934be6f5e296596f0cee' },
  w489: { tip: '856c02671a650de1c76681eed40df75fcd23dd04', merge: 'bf4842c427698e317ed0d156db0987676fd1a924' },
  w490: { tip: '2012f132dd3d15e1bcbe59e745cdb80af7742bb6', merge: '3d82d0772f53291c44e2ecac92eb314bf0af01be' },
  w493: { tip: '4da364efd16f1390b2ffd7135b394c263a977da9', merge: '0c0ee759b58f7ad482f7f36643ff7073fd3fa3e3' },
  w494: { tip: 'e6c8ee35310e6e765f5a6cfdb4e4405a00875624', merge: '7afad40eeed40b8a4641d906b3e0d3ef35047a93' },
  w496: { tip: 'c265693fb42bf26645b63daa474a042c92efd667', merge: '1ce9bd7991508fca1b86f6f34e069569c26c417b' },
  w497: { tip: 'e0e056cb78fa3c7956f924fc0e82e1cd8069f3f4', merge: '4dc52504cc8ea905d0e03cb17b0f684720e95661' },
};

// Commits after the refreshed ledger base 87cc1ced (the SW-510 ledger follow-up
// 6 and its merge at 52e37dae). They are ancestors of HEAD but NOT of the base —
// used for the ancestry negative control and to prove the ledger base is a
// real boundary.
const POST_BASE = {
  w510Fix: 'ed8821be12e5804d5c252bf30d097fdcfbe5708c',
  w510Merge: '52e37dae823c647cb7bd77d50709d07cf74f7752',
};

function readText(relPath) {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

function readJson(relPath) {
  return JSON.parse(readText(relPath));
}

function git(args) {
  return execFileSync('git', args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

const commitCache = new Map();
function fullCommit(token) {
  if (!commitCache.has(token)) {
    let full = null;
    try {
      full = git(['rev-parse', '--verify', `${token}^{commit}`]);
    } catch {
      full = null;
    }
    commitCache.set(token, full);
  }
  return commitCache.get(token);
}

function revList(ref) {
  return new Set(git(['rev-list', ref]).split('\n').filter(Boolean));
}

function computeMatrix(rows) {
  const counts = {};
  for (const severity of SEVERITIES) {
    counts[severity] = {};
    for (const status of [...STATUSES, 'total']) counts[severity][status] = 0;
  }
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  const bySeverity = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
  const bySource = {};
  for (const row of rows) {
    counts[row.severity][row.status] += 1;
    counts[row.severity].total += 1;
    byStatus[row.status] += 1;
    bySeverity[row.severity] += 1;
    bySource[row.sourceWorkstream] = (bySource[row.sourceWorkstream] ?? 0) + 1;
  }
  return { counts, byStatus, bySeverity, bySource };
}

function assertRepoFile(path, where) {
  assert.equal(typeof path, 'string', `${where}: path must be a string`);
  assert.ok(path.length > 0, `${where}: path must not be empty`);
  assert.ok(!isAbsolute(path), `${where}: path must be repo-relative: ${path}`);
  assert.ok(!path.split('/').includes('..'), `${where}: path must not escape the repo: ${path}`);
  const absolute = resolve(REPO_ROOT, path);
  assert.ok(absolute === REPO_ROOT || absolute.startsWith(REPO_ROOT + sep),
    `${where}: path resolves outside the repo: ${path}`);
  assert.ok(existsSync(absolute), `${where}: missing evidence file ${path}`);
  assert.ok(statSync(absolute).isFile(), `${where}: evidence path is not a file ${path}`);
}

// Collect every 40-hex token in the ledger JSON and every 7..40-hex token in
// the ledger Markdown. Every one is a commit at this snapshot, except hex
// prefixes quoted in digest context (followed by an ellipsis): the refreshed
// ledger cites the w417 report digest prefix `4c07f7c6…`, which is a SHA-256
// prefix, not a commit. Such a token is accepted only when it is a documented
// ellipsis digest prefix; everything else must resolve to a commit. The union
// by full SHA is the set of distinct cited commits.
function citedCommits() {
  const md = readText(LEDGER_MD);
  const jsonTokens = [...new Set([...readText(LEDGER_JSON).matchAll(/\b[0-9a-f]{40}\b/g)].map((m) => m[0]))];
  const mdTokens = [...new Set([...md.matchAll(/\b[0-9a-f]{7,40}\b/g)].map((m) => m[0]))];
  const byFull = new Map();
  const digestTokens = [];
  let mdCommitTokenCount = 0;
  for (const token of mdTokens) {
    const full = fullCommit(token);
    if (full) {
      mdCommitTokenCount += 1;
      byFull.set(full, token);
      continue;
    }
    assert.ok(new RegExp(`\\b${token}(?:…|\\.\\.\\.)`).test(md),
      `cited hex token does not resolve to a commit nor a documented ellipsis digest prefix: ${token}`);
    digestTokens.push(token);
  }
  for (const token of jsonTokens) {
    const full = fullCommit(token);
    assert.ok(full, `cited JSON hex token does not resolve to a commit: ${token}`);
    byFull.set(full, token);
  }
  return { jsonTokenCount: jsonTokens.length, mdTokenCount: mdCommitTokenCount, digestTokens, byFull };
}

// A FIXED_VERIFIED row that lacks the artifact contract is a problem; the
// helper is also used by the negative controls on a tampered copy.
function fixedArtifactProblems(rows) {
  const problems = [];
  for (const row of rows.filter((r) => r.status === 'FIXED_VERIFIED')) {
    if (!row.fixCommits || row.fixCommits.length === 0) problems.push(`${row.id}: no fix commit`);
    if (!row.fixDocs || row.fixDocs.length === 0) problems.push(`${row.id}: no fix doc`);
    if (!row.verificationDocs || row.verificationDocs.length === 0) problems.push(`${row.id}: no verification doc`);
    if (!row.verificationTests || row.verificationTests.length === 0) problems.push(`${row.id}: no verification test`);
    if (typeof row.fixWorkstream !== 'string' || row.fixWorkstream.length === 0) {
      problems.push(`${row.id}: no fixWorkstream`);
    }
  }
  return problems;
}

// The ledger promises that a row whose fix rests on fix-commit regression
// tests without a separate independent post-fix re-audit says so.
const CAVEAT = /no\s+(?:separate\s+)?(?:post-fix\s+)?independent|own defect probe|fix-commit tests only/i;

test('ledger JSON counts recompute exactly: 70 rows, 53 FIXED_VERIFIED / 12 PARTIAL / 5 OPEN; High 16/8/1, Medium 35/4/4, Low 2/0/0', () => {
  const ledger = readJson(LEDGER_JSON);
  assert.equal(ledger.rows.length, 70);
  assert.equal(ledger.matrix.total, 70);

  const computed = computeMatrix(ledger.rows);
  assert.deepEqual(computed.counts, EXPECTED_COUNTS);
  assert.deepEqual(ledger.matrix.counts, computed.counts);
  assert.deepEqual(ledger.matrix.byStatus, computed.byStatus);
  assert.deepEqual(ledger.matrix.bySeverity, computed.bySeverity);
  assert.deepEqual(ledger.matrix.bySource, computed.bySource);

  assert.equal(ledger.matrix.byStatus.FIXED_VERIFIED, 53);
  assert.equal(ledger.matrix.byStatus.PARTIAL, 12);
  assert.equal(ledger.matrix.byStatus.OPEN, 5);
  assert.equal(ledger.matrix.byStatus.STALE_EVIDENCE, 0);
  assert.equal(ledger.matrix.byStatus.UNQUALIFIED, 0);
  assert.equal(ledger.matrix.bySeverity.high, 25);
  assert.equal(ledger.matrix.bySeverity.medium, 43);
  assert.equal(ledger.matrix.bySeverity.low, 2);
  assert.equal(ledger.rows.length, new Set(ledger.rows.map((r) => r.id)).size);

  // The Markdown summary matrix must equal the recomputed matrix.
  const lines = readText(LEDGER_MD).split(/\r?\n/);
  assert.ok(lines.some((l) =>
    /^\| Severity \| FIXED_VERIFIED \| PARTIAL \| OPEN \| STALE_EVIDENCE \| UNQUALIFIED \| Total \|$/.test(l)));
  function matrixRow(label) {
    const line = lines.find((l) => l.startsWith(`| ${label} |`));
    assert.ok(line, `Markdown matrix row not found: ${label}`);
    return line.split('|').slice(1, -1).map((c) => c.trim().replaceAll('*', ''));
  }
  for (const severity of SEVERITIES) {
    assert.deepEqual(matrixRow(SEVERITY_LABEL[severity]), [
      SEVERITY_LABEL[severity],
      ...STATUSES.map((s) => String(EXPECTED_COUNTS[severity][s])),
      String(EXPECTED_COUNTS[severity].total),
    ]);
  }
  assert.deepEqual(matrixRow('**Total**'), [
    'Total',
    ...STATUSES.map((s) => String(ledger.matrix.byStatus[s])),
    '70',
  ]);

  // Headline and by-source prose agree with the recomputed matrix.
  const md = readText(LEDGER_MD);
  assert.match(md, /\*\*70 rows\*\* tracked: \*\*High 25\*\*, \*\*Medium 43\*\*/);
  assert.match(md, /\*\*53 FIXED_VERIFIED\*\*, \*\*12 PARTIAL\*\*, \*\*5 OPEN\*\*/);
  const sourceLine = lines.find((l) => l.startsWith('Rows by source workstream:'));
  assert.ok(sourceLine, 'by-source line not found');
  const bySourceProse = Object.fromEntries([...sourceLine.matchAll(/(w\d+)=(\d+)/g)].map((m) => [m[1], Number(m[2])]));
  assert.deepEqual(bySourceProse, computed.bySource);

  // High OPEN/PARTIAL sets pinned in the narrative.
  const ids = (f) => ledger.rows.filter(f).map((r) => r.id).sort();
  assert.deepEqual(ids((r) => r.severity === 'high' && r.status === 'OPEN'), ['W350-R02-RESIDUAL']);
  assert.deepEqual(ids((r) => r.severity === 'high' && r.status === 'PARTIAL'), [
    'V10-R02-F01', 'V10-R02-F02', 'V10-R02-F03', 'V10-R02-F04', 'V10-R02-F06', 'V10-R02-F08',
    'W378-G1', 'W378-G2',
  ]);
  assert.deepEqual(ids((r) => r.severity === 'medium' && r.status === 'OPEN'), [
    'SW-357-F2', 'W374-F2', 'W374-O1', 'W378-G4',
  ]);
  assert.deepEqual(ids((r) => r.severity === 'medium' && r.status === 'PARTIAL'), [
    'V10-R02-F07', 'V10-R02-F09', 'V10-R02-F10', 'W378-G3',
  ]);
  // W378: G1 PARTIAL (route+UI wired, facts missing); G2/G3 PARTIAL at the
  // w484 update gate only; G4 OPEN. G2/G3 cite fix commit 26f86857 (merged
  // a823ff34) and neither is fully closed.
  const byId = new Map(ledger.rows.map((r) => [r.id, r]));
  assert.equal(byId.get('W378-G1').status, 'PARTIAL');
  for (const id of ['W378-G2', 'W378-G3']) {
    assert.equal(byId.get(id).status, 'PARTIAL');
    assert.equal(byId.get(id).fixWorkstream, id === 'W378-G2' ? 'w484' : 'w484 (update gate only)');
    assert.equal(byId.get(id).fixCommits[0], '26f86857591a7cb98de911807cdbe8fa5513cc59');
    assert.match(byId.get(id).remainingLimitation, /w495 independent validation PASS/);
  }
  assert.match(byId.get('W378-G2').remainingLimitation, /PARTIAL at 87cc1ced/);
  assert.match(byId.get('W378-G2').remainingLimitation, /CLI and direct/);
  assert.match(byId.get('W378-G3').remainingLimitation, /update gate only/);
  assert.equal(byId.get('W378-G4').status, 'OPEN');
  assert.equal(byId.get('W378-G4').fixCommits.length, 0);

  // Low-only changes at 87cc1ced (not matrix rows): W477-O1/O2 and W469-O1
  // are fixed by w499 and independently confirmed by w503; W491-O1 is fixed
  // by w504 with w509 independent validation pending; SW-500-F1 is fixed by
  // w507; W491-O2 Info and SW-487-F1/F2 stay OPEN.
  const ledgerMdAtBase = readText(LEDGER_MD);
  assert.match(ledgerMdAtBase,
    /Low-only changes: \*\*W477-O1, W477-O2 and W469-O1 FIXED_VERIFIED\*\* \(w499 fix; independently confirmed fixed by w503 PASS\), \*\*W491-O1 Low fixed by w504\*\* \(w509 independent validation pending\), \*\*SW-500-F1 Low fixed by w507\*\*/);
  assert.match(ledgerMdAtBase, /\*\*W491-O2 Info and SW-487-F1\/F2 stay OPEN\*\*/);
  assert.match(ledgerMdAtBase, /Info W469-O2 RTL numeric bidi stays open/);
  for (const lowOnlyId of ['W477-O1', 'W477-O2', 'W469-O1', 'W491-O1', 'SW-500-F1']) {
    assert.equal(ledger.rows.some((r) => r.id === lowOnlyId), false,
      `${lowOnlyId}: low-only finding is not a matrix row`);
  }

  // W480-F1 moved Medium OPEN → FIXED_VERIFIED by w488 (215ba596, merged
  // bec43408) with w496 cascading pin refresh; it stays one row from source
  // w480 (by-source unchanged).
  const w480f1 = byId.get('W480-F1');
  assert.equal(w480f1.severity, 'medium');
  assert.equal(w480f1.status, 'FIXED_VERIFIED');
  assert.equal(w480f1.sourceWorkstream, 'w480');
  assert.equal(w480f1.fixWorkstream, 'w488');
  assert.equal(w480f1.fixCommits[0], '215ba5961e2997c963008b9c52a0fdba553e8152');
  assert.match(w480f1.remainingLimitation, /FIXED_VERIFIED at 87cc1ced/);
  assert.equal(ledger.matrix.bySource.w480, 1);

  // Snapshot delta from the previous ledger at 88631d50 (read from git, not
  // trusted from prose): no matrix row status flips and no row is added/removed.
  const previous = JSON.parse(git(['show', `${LEDGER_BASE_COMMIT}:${LEDGER_JSON}`]));
  assert.equal(previous.baseCommit, LEDGER_PREVIOUS_BASE_COMMIT);
  assert.equal(previous.rows.length, ledger.rows.length);
  assert.deepEqual(previous.matrix.byStatus,
    { FIXED_VERIFIED: 53, PARTIAL: 12, OPEN: 5, STALE_EVIDENCE: 0, UNQUALIFIED: 0 });
  assert.deepEqual(previous.matrix.counts, ledger.matrix.counts,
    'the follow-up 6 refresh leaves the severity matrix unchanged');
  const previousStatus = new Map(previous.rows.map((r) => [r.id, r.status]));
  assert.deepEqual([...previousStatus.keys()].sort(), [...byId.keys()].sort(),
    'the refresh adds and removes no row');
  const flips = ledger.rows
    .filter((r) => previousStatus.get(r.id) !== r.status)
    .map((r) => `${r.id}:${previousStatus.get(r.id)}->${r.status}`)
    .sort();
  assert.deepEqual(flips, [], 'no matrix row flips at 87cc1ced');

  // The three flips recorded by the previous SW-502 refresh (from 5085e4bf to
  // 88631d50) are still re-derivable from git: read the 5085e4bf ledger at
  // commit 88631d50 and confirm the same three rows differ from the current one.
  const earlier = JSON.parse(git(['show', `${LEDGER_PREVIOUS_BASE_COMMIT}:${LEDGER_JSON}`]));
  assert.equal(earlier.baseCommit, LEDGER_EARLIER_BASE_COMMIT);
  assert.equal(earlier.rows.length, ledger.rows.length);
  assert.deepEqual(earlier.matrix.byStatus,
    { FIXED_VERIFIED: 52, PARTIAL: 10, OPEN: 8, STALE_EVIDENCE: 0, UNQUALIFIED: 0 });
  const earlierStatus = new Map(earlier.rows.map((r) => [r.id, r.status]));
  const earlierFlips = ledger.rows
    .filter((r) => earlierStatus.get(r.id) !== r.status)
    .map((r) => `${r.id}:${earlierStatus.get(r.id)}->${r.status}`)
    .sort();
  assert.deepEqual(earlierFlips, [
    'W378-G2:OPEN->PARTIAL',
    'W378-G3:OPEN->PARTIAL',
    'W480-F1:OPEN->FIXED_VERIFIED',
  ]);
});

test('every cited commit exists and is an ancestor of the refreshed ledger base 87cc1ced AND of HEAD; the SW-490 audit stays historical', () => {
  const ledger = readJson(LEDGER_JSON);
  assert.equal(ledger.baseCommit, LEDGER_BASE_COMMIT);
  assert.equal(ledger.previousBaseCommit, LEDGER_PREVIOUS_BASE_COMMIT);

  const headAncestors = revList('HEAD');
  const baseAncestors = revList(LEDGER_BASE_COMMIT);
  assert.ok(headAncestors.has(LEDGER_BASE_COMMIT), 'ledger base must be an ancestor of HEAD');
  assert.ok(headAncestors.has(AUDIT_BASE_COMMIT), 'audit base 15c40a36 must remain an ancestor of HEAD');
  assert.ok(baseAncestors.has(AUDIT_BASE_COMMIT), 'audit base 15c40a36 must be an ancestor of the refreshed ledger base');
  assert.ok(baseAncestors.has(LEDGER_PREVIOUS_BASE_COMMIT), 'previous ledger base 88631d50 must be an ancestor of 87cc1ced');
  assert.ok(baseAncestors.has(LEDGER_EARLIER_BASE_COMMIT), 'earlier ledger base 5085e4bf must be an ancestor of 87cc1ced');
  assert.ok(baseAncestors.has(AUDIT_LEDGER_BASE_COMMIT), 'the audit ledger base 3dd1b201 must be an ancestor of 87cc1ced');

  const cited = citedCommits();
  assert.equal(cited.jsonTokenCount, 117, '117 distinct 40-hex tokens in the ledger JSON');
  assert.equal(cited.mdTokenCount, 167, '167 distinct commit hex tokens in the ledger Markdown');
  assert.deepEqual(cited.digestTokens, ['4c07f7c6', '4c8b64e0', '6ca115a9', 'e3c25ebe'],
    'the only non-commit hex tokens are the documented digest prefixes (w417 report, plan, w504 v3-client, w500 inventory doc)');
  assert.equal(cited.byFull.size, 164, '164 distinct cited commits after abbreviation resolution');
  const outsideBase = [];
  for (const [full, token] of cited.byFull) {
    assert.ok(headAncestors.has(full), `cited commit ${token} (${full}) is NOT an ancestor of HEAD`);
    if (!baseAncestors.has(full)) outsideBase.push(token);
  }
  // At the 87cc1ced ledger every cited commit is inside the base; the earlier
  // post-snapshot w490 exception (3d82d077) is an ancestor of the base.
  assert.deepEqual(outsideBase, [], 'every cited commit is an ancestor of the ledger base 87cc1ced');
  assert.equal(readText(LEDGER_JSON).includes('3d82d077'), false,
    'the ledger JSON cites no w490 audit commit (it is not evidence for any row at this base)');
  const ledgerMd = readText(LEDGER_MD);
  assert.match(ledgerMd, /w490 independent ledger accuracy audit merged at `3d82d077`/);
  assert.match(ledgerMd, /\*\*Previous snapshot:\*\* `88631d50806a1e7729da5533202d021463078bd8` \(70 rows; SW-502; 53\/12\/5\)/);
  assert.match(ledgerMd, /w490 audited the earlier 69-row ledger \(52\/10\/7\) and is not a matrix row or evidence for any status or count at `88631d50`/);

  // The SW-490 audit evidence JSON keeps its historical snapshot (69 rows at
  // ledger base 3dd1b201, assigned audit HEAD 15c40a36); its four findings were
  // fixed by SW-492, which is after the audit and after its ledger base.
  const audit = readJson(AUDIT_JSON);
  assert.equal(audit.ledgerBaseCommit, AUDIT_LEDGER_BASE_COMMIT);
  assert.equal(audit.baseCommit, AUDIT_BASE_COMMIT);
  assert.ok(headAncestors.has(audit.baseCommit), 'audit baseCommit must be an ancestor of HEAD');
  assert.equal(audit.counts.rows, 69, 'the SW-490 audit preserves its 69-row snapshot');
  assert.deepEqual(audit.counts.byStatus,
    { FIXED_VERIFIED: 52, PARTIAL: 10, OPEN: 7, STALE_EVIDENCE: 0, UNQUALIFIED: 0 });
  assert.deepEqual(audit.findings.map((f) => f.id).sort(),
    ['W490-F1', 'W490-F2', 'W490-F3', 'W490-F4']);
  for (const finding of audit.findings) {
    assert.ok(['Low', 'Medium', 'High'].includes(finding.severity), `${finding.id}: severity`);
    assert.equal(typeof finding.title, 'string');
  }
});

test('every evidence path exists, every Markdown register row matches JSON, and every verification anchor resolves to a JSON path', () => {
  const ledger = readJson(LEDGER_JSON);
  const md = readText(LEDGER_MD);
  const byId = new Map(ledger.rows.map((r) => [r.id, r]));

  let referenceCount = 0;
  const allPaths = new Set();
  for (const row of ledger.rows) {
    for (const field of PATH_FIELDS) {
      assert.ok(Array.isArray(row[field]), `${row.id}: ${field} must be an array`);
      for (const p of row[field]) {
        assertRepoFile(p, `${row.id}.${field}`);
        referenceCount += 1;
        allPaths.add(p);
      }
    }
    assert.ok(Array.isArray(row.evidence) && row.evidence.length > 0, `${row.id}: evidence must not be empty`);
    for (const ref of row.evidence) {
      if (typeof ref === 'string' && ref.startsWith('commit:')) {
        assert.ok(fullCommit(ref.slice('commit:'.length)), `${row.id}: evidence commit is not a commit: ${ref}`);
      } else {
        assertRepoFile(ref, `${row.id}.evidence`);
        referenceCount += 1;
        allPaths.add(ref);
      }
    }
  }
  assert.equal(referenceCount, 814, '814 path references across 70 rows (incl. evidence files)');
  assert.equal(allPaths.size, 215, '215 distinct evidence paths');

  const start = md.indexOf('## 6. Full register');
  const end = md.indexOf('## 7. Post-snapshot gate status');
  assert.ok(start > 0 && end > start, 'full register section not found');
  const registerLines = md.slice(start, end).split(/\r?\n/).filter((l) => /^\| `[^`]+` \|/.test(l));
  assert.equal(registerLines.length, 70, 'Markdown register must have 70 rows');

  for (const line of registerLines) {
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    assert.equal(cells.length, 7, `register row must have 7 cells: ${line.slice(0, 60)}`);
    const id = cells[0].replaceAll('`', '');
    const row = byId.get(id);
    assert.ok(row, `Markdown register row not in JSON: ${id}`);
    assert.equal(cells[1], SEVERITY_LABEL[row.severity], `${id}: severity mismatch`);
    assert.equal(cells[2], row.sourceWorkstream, `${id}: source mismatch`);
    assert.equal(cells[3].replaceAll('*', ''), row.status, `${id}: status mismatch`);

    // The short fix-commit column is a prefix set of the JSON fixCommits.
    const shortTokens = [...cells[4].matchAll(/\b[0-9a-f]{7,40}\b/g)].map((m) => m[0]);
    assert.equal(shortTokens.length, row.fixCommits.length, `${id}: fix-commit count differs from JSON`);
    for (const token of shortTokens) {
      assert.ok(row.fixCommits.some((h) => h.startsWith(token)),
        `${id}: Markdown fix commit ${token} is not a JSON fixCommits prefix`);
    }

    // Every "Verification anchor" basename exists in one of the row's JSON path fields.
    const anchors = cells[5].split(/<br\s*\/?>/).map((s) => s.trim()).filter(Boolean);
    const rowBasenames = new Set(
      PATH_FIELDS.flatMap((f) => row[f]).map((p) => basename(p)),
    );
    for (const anchor of anchors) {
      assert.ok(rowBasenames.has(anchor), `${id}: anchor ${anchor} not in any JSON path field of the row`);
    }
  }
});

test('FIXED_VERIFIED artifact contract: 53 rows have a merged fix commit, fix doc, verification docs/tests; eight rows carry the honest no-independent caveat', () => {
  const ledger = readJson(LEDGER_JSON);
  const fixed = ledger.rows.filter((r) => r.status === 'FIXED_VERIFIED');
  assert.equal(fixed.length, 53);
  assert.deepEqual(fixedArtifactProblems(fixed), []);

  const headAncestors = revList('HEAD');
  const baseAncestors = revList(LEDGER_BASE_COMMIT);
  const verificationTests = new Set();
  for (const row of fixed) {
    assert.ok(row.fixCommits.length > 0, `${row.id}: FIXED_VERIFIED requires a fix commit`);
    for (const commit of row.fixCommits) {
      assert.ok(baseAncestors.has(commit), `${row.id}: fix commit ${commit} is not merged at base`);
      assert.ok(headAncestors.has(commit), `${row.id}: fix commit ${commit} is not merged at HEAD`);
    }
    for (const testPath of row.verificationTests) {
      verificationTests.add(testPath);
      assertRepoFile(testPath, `${row.id}.verificationTests`);
      assert.match(readText(testPath), /\btest\s*\(/, `${row.id}: verification test has no test() case: ${testPath}`);
    }
  }
  assert.equal(verificationTests.size, 71, '71 distinct verification test files across the 53 FIXED_VERIFIED rows');

  // Rows the ledger itself marks as resting on fix-commit tests / the validator's
  // own flipped defect probe, with no separate independent post-fix re-audit.
  const caveated = fixed
    .filter((r) => CAVEAT.test(`${r.verificationNote ?? ''} ${r.remainingLimitation}`))
    .map((r) => r.id)
    .sort();
  assert.deepEqual(caveated, [
    'SW-382-F1', 'SW-396-F2', 'SW-396-F3', 'W359-F1', 'W359-F2', 'W359-G1', 'W376-F1', 'W414-F1',
  ]);
  // SW-395-F01 now cites the independent w481 post-fix validation, so it no
  // longer needs the no-independent caveat; the W359 trio now does (W490-F4).
  assert.equal(caveated.includes('SW-395-F01'), false, 'SW-395-F01 cites independent w481 validation');

  // OPEN rows must claim no fix commit. PARTIAL rows must reference a partial
  // remediation commit (fixCommits or relatedCommits).
  for (const row of ledger.rows) {
    if (row.status === 'OPEN') assert.equal(row.fixCommits.length, 0, `${row.id}: OPEN must not claim a fix commit`);
    if (row.status === 'PARTIAL') {
      assert.ok(row.fixCommits.length > 0 || row.relatedCommits.length > 0,
        `${row.id}: PARTIAL has no partial/remediation commit`);
    }
  }
});

test('finding W490-F4 fixed: W359-F1/F2/G1 state the no-separate-independent-post-fix-re-audit caveat; w366 itself rewrote the independent test probes', () => {
  const ledger = readJson(LEDGER_JSON);
  const byId = new Map(ledger.rows.map((r) => [r.id, r]));

  for (const id of ['W359-F1', 'W359-F2', 'W359-G1']) {
    const row = byId.get(id);
    assert.equal(row.status, 'FIXED_VERIFIED');
    assert.match(row.verificationNote ?? '', /No separate independent post-fix re-audit/,
      `${id}: verificationNote states the caveat`);
    assert.match(row.verificationNote ?? '', /w366 modified the w359 validator's defect probes/,
      `${id}: verificationNote explains w366's probe edits`);
    assert.match(row.verificationNote ?? '', /post-fix pass is fix-commit regression tests/,
      `${id}: verificationNote does not claim a separate independent post-fix pass`);
    assert.match(row.remainingLimitation, /No separate independent post-fix re-audit/,
      `${id}: remainingLimitation states the caveat`);
    assert.match(row.remainingLimitation, /w366 fix \(03832f5\)/,
      `${id}: remainingLimitation names the w366 fix`);
    assert.match(row.remainingLimitation, CAVEAT, `${id}: row matches the CAVEAT predicate`);
    assert.match(row.remainingLimitation, id === 'W359-G1' ? /OPT-IN ONLY/ : /fixture-tested only/);
    assert.equal(row.fixCommits[0], '03832f520696f0b6e06bcd258e90379951817265');
  }

  // w366 (03832f52) is the fix commit and it modifies the pre-fix independent
  // w359 test file's defect probes (queueDigest null-assertion, 409 conflict,
  // etc.), so the only post-fix "independent" pass evidence is not independent.
  const changed = git(['show', '--name-only', '--format=', '03832f520696f0b6e06bcd258e90379951817265'])
    .split('\n').filter(Boolean);
  assert.ok(changed.includes('apps/local-runtime/test/v7-p005-integration-queue-runtime.test.js'),
    'w366 itself edits the w359 independent validation test');
  assert.ok(changed.includes('docs/implementation/workstreams/v7-p005-integration-fixes.md'));

  // Negative control: W376-F1's own explicit caveat still matches both forms.
  assert.match(byId.get('W376-F1').remainingLimitation,
    /No separate independent post-fix re-audit/);
  assert.match(byId.get('W376-F1').remainingLimitation, CAVEAT);
});

test('gates at 87cc1ced: R05 strict faultLab is fail 3/9 scenarios, 11/31 criteria, 20 missing, 6/9 blocked, 40 blockers; R02 blocked on 2 account blockers; Help RED; no GO', () => {
  const md = readText(LEDGER_MD);
  const w417 = readJson('reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json');
  const w436 = readJson('reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json');
  const w480 = readJson('reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json');

  assert.equal(w417.report.verdict, 'fail');
  assert.equal(w417.strictVerdict.overall, 'fail');
  assert.equal(w417.report.counts.scenariosPassed, 1);
  assert.deepEqual(w417.passedScenarios, ['duplicate_events']);
  assert.equal(w417.report.counts.criteriaPassed, 8);
  assert.equal(w417.report.counts.criteriaMissing, 23);
  assert.equal(w417.report.blockerCount, 46);

  assert.equal(w436.strictVerdict, 'fail');
  assert.equal(w436.report.verdict, 'fail');
  assert.equal(w436.report.counts.scenarios, 9);
  assert.equal(w436.report.counts.scenariosPassed, 3);
  assert.equal(w436.report.counts.scenariosBlocked, 6);
  assert.equal(w436.report.counts.criteria, 31);
  assert.equal(w436.report.counts.criteriaPassed, 11);
  assert.equal(w436.report.counts.criteriaMissing, 20);
  assert.deepEqual([...w436.passedScenarios].sort(),
    ['disk_pressure', 'network_interruption', 'process_loss_during_write']);
  assert.equal(w480.verifiedCounts.w436.blockerCount, 40);
  assert.deepEqual(w480.verifiedCounts.w436.blockersByCode, {
    'faultLab/evidence-missing': 20,
    'faultLab/negative-control-missing': 20,
  });
  assert.equal(w436.r05PassClaimed, false);
  assert.equal(w480.r05PassClaimed, false);
  assert.equal(w480.qualificationClaimed, false);

  assert.match(md, /\*\*3\/9 scenarios pass\*\*, \*\*11\/31 criteria passed\*\*, \*\*20 missing\*\*, \*\*6\/9 scenarios blocked\*\*, \*\*40 blocking blockers\*\*/);

  // R02/C4: blocked with exactly 2 account_manifest_missing blockers.
  const r02 = readJson('reports/evidence/v10-r02-runtime-manifest-validation-2026-12-23.json');
  assert.equal(r02.verdict.restoreDrillVerdict, 'blocked');
  assert.equal(r02.verdict.restoreDrillOk, false);
  assert.equal(r02.verdict.blockerCount, 2);
  assert.deepEqual(r02.verdict.blockerCounts, { account_manifest_missing: 2 });
  assert.match(md, /blocked with exactly \*\*2\*\* `account_manifest_missing` blockers/);

  // Help: coverage gate RED, 18 critical pending independent review, 0/18; 27/27 screens, 80/80 actions; 262 unreviewed benchmark.
  const help = readJson('reports/evidence/v10-help-coverage-2026-12-23.json');
  assert.equal(help.after.ok, false);
  assert.equal(help.after.summary.articles.critical, 18);
  assert.equal(help.after.criticalPendingReview.length, 18);
  assert.equal(help.after.summary.screens.mapped, 27);
  assert.equal(help.after.summary.screens.total, 27);
  assert.equal(help.after.summary.actions.mapped, 80);
  assert.equal(help.after.summary.actions.total, 80);
  assert.equal(help.source.reviewQueue.reviewed, false);
  assert.equal(help.benchmark.reviewed, false);
  assert.equal(help.benchmark.total, 262);
  assert.equal(help.benchmark.top1.hit, 262);
  assert.equal(help.benchmark.top3.hit, 262);
  assert.match(md, /18 critical articles pending independent review/);
  assert.match(md, /Help \(H01\/H07\/H08\) \| \*\*Pending review — RED\*\*/);

  // No GO. The w479 checkpoint text is the docs snapshot the ledger quotes.
  assert.match(md, /\bno GO\b/i);
  const checkpoint = readText('docs/implementation/workstreams/v7-checkpoint-2026-12-23-wave-w461-w479.md');
  assert.match(checkpoint, /No release GO/);
  assert.match(checkpoint, /0\/18 independent review/);
});

test('finding W490-F1 fixed: the R05 progression matches the w417/w436 evidence (w417 1/9 duplicate_events; w436 3/9 process_loss_during_write, network_interruption, disk_pressure)', () => {
  const md = readText(LEDGER_MD);
  const w417 = readJson('reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json');
  const w436 = readJson('reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json');

  const corrected = 'w400 (0/9) → w417 (1/9: duplicate_events) → w436 → w442 (3/9: process_loss_during_write, network_interruption, disk_pressure)';
  assert.ok(md.includes(corrected), 'the corrected §7.1 progression is present');

  // The old W490-F1 contradiction must not survive in any form.
  assert.equal(md.includes('w417 (2/9)'), false, 'the wrong w417 2/9 count is gone');
  assert.equal(md.includes('duplicate_events, model_exhaustion, disk_pressure'), false,
    'the wrong passing-scenario triple is gone');

  // Cross-check the corrected prose against the source evidence.
  assert.equal(w417.report.counts.scenariosPassed, 1);
  assert.deepEqual(w417.passedScenarios, ['duplicate_events']);
  assert.equal(w417.report.counts.scenariosBlocked, 8);
  assert.deepEqual([...w436.passedScenarios].sort(),
    ['disk_pressure', 'network_interruption', 'process_loss_during_write']);
  assert.equal(w436.blockedScenarios.includes('model_exhaustion'), true,
    'model_exhaustion is blocked, not passing at w436/w442');
  assert.equal(w436.blockedScenarios.includes('duplicate_events'), true,
    'duplicate_events is blocked at w436/w442, not passing');

  // The headline gate numbers elsewhere in the same section are correct.
  for (const count of ['3/9 scenarios pass', '11/31 criteria passed', '20 missing', '6/9 scenarios blocked', '40 blocking blockers']) {
    assert.ok(md.includes(count), `missing correct R05 figure: ${count}`);
  }
});

test('finding W490-F2 held at 87cc1ced: the SW-502 flips are recorded, w481 PASS for SW-395-F01, and one active lane (w509)', () => {
  const md = readText(LEDGER_MD);
  const ledger = readJson(LEDGER_JSON);
  const headAncestors = revList('HEAD');
  const baseAncestors = revList(LEDGER_BASE_COMMIT);

  // w484/w487/w488/w489/w490/w493/w494/w496/w497 merged after the 5085e4bf
  // snapshot and are ancestors of both the current ledger base 87cc1ced and HEAD.
  for (const [lane, { tip, merge }] of Object.entries(SINCE_PREVIOUS_SNAPSHOT)) {
    assert.ok(headAncestors.has(tip), `${lane} tip ${tip} must be in HEAD`);
    assert.ok(headAncestors.has(merge), `${lane} merge ${merge} must be in HEAD`);
    assert.ok(baseAncestors.has(tip), `${lane} tip ${tip} must be in the ledger base 87cc1ced`);
    assert.ok(baseAncestors.has(merge), `${lane} merge ${merge} must be in the ledger base 87cc1ced`);
  }

  // The active-lane list at 87cc1ced is the single lane assigned there (w509).
  // The six lanes active at 88631d50 (w491, w495, w498, w499, w500, w501) have
  // since merged and no longer appear as active/unmerged.
  assert.deepEqual(ledger.activeWorkstreams.map((w) => w.agent), ['w509']);
  for (const lane of ledger.activeWorkstreams) {
    assert.match(lane.state, /not merged at 87cc1ced/, `${lane.agent} is not evidence at base`);
  }
  const previousLedger = JSON.parse(git(['show', `${LEDGER_BASE_COMMIT}:${LEDGER_JSON}`]));
  assert.deepEqual(previousLedger.activeWorkstreams.map((w) => w.agent),
    ['w491', 'w495', 'w498', 'w499', 'w500', 'w501'],
    'the six active lanes at 88631d50 are still recorded in the previous snapshot');
  const mergedSincePreviousBase = {
    w491: '2eebef43c3fccfd2118aebcf75c9b1b7fec357b2',
    w495: '3f7461c21446725afc1961a0fe7025b5d690fc40',
    w498: 'd419931a0baa236fd88acdcf6841be561e8570f9',
    w499: 'bccf034e4c850fb361b154cdea602517bb43e37e',
    w500: '725cb77c937d88ee94456b9a5e8288afc454912c',
    w501: '428696fa23513d413d606d2782db6e23ea84315c',
  };
  for (const [lane, merge] of Object.entries(mergedSincePreviousBase)) {
    assert.ok(baseAncestors.has(merge),
      `${lane} merge ${merge} must be an ancestor of 87cc1ced (it merged after 88631d50)`);
  }

  // The three SW-502 flips are recorded at 88631d50 and cite their fix commits
  // (w484 for G2/G3; w488 for W480-F1); W378-G4 stays OPEN.
  const byId = new Map(ledger.rows.map((r) => [r.id, r]));
  assert.equal(byId.get('W378-G2').status, 'PARTIAL');
  assert.equal(byId.get('W378-G3').status, 'PARTIAL');
  assert.equal(byId.get('W480-F1').status, 'FIXED_VERIFIED');
  assert.equal(byId.get('W378-G4').status, 'OPEN');
  assert.equal(byId.get('W378-G2').fixCommits[0], SINCE_PREVIOUS_SNAPSHOT.w484.tip);
  assert.equal(byId.get('W378-G3').fixCommits[0], SINCE_PREVIOUS_SNAPSHOT.w484.tip);
  assert.equal(byId.get('W480-F1').fixCommits[0], SINCE_PREVIOUS_SNAPSHOT.w488.tip);

  // SW-395-F01 cites w481's independent post-fix validation PASS; the stale
  // active-lane caveat is gone.
  const sw395 = ledger.rows.find((r) => r.id === 'SW-395-F01');
  assert.equal(sw395.status, 'FIXED_VERIFIED');
  assert.match(sw395.verificationNote, /w481/);
  assert.match(sw395.verificationNote, /9 new tests PASS/);
  assert.match(sw395.verificationNote, /0 new findings/i);
  assert.match(sw395.remainingLimitation, /independent post-fix validation w481 PASS/i);
  assert.doesNotMatch(sw395.remainingLimitation, /active plugin-action audit lane is not evidence/);
  assert.ok(sw395.evidence.includes('commit:db72d6b4385bd1b6d09709f5642de8c39fe5012f'));
  assert.equal(md.includes('an independent post-fix audit (w481) is active at assignment and not merged at base'), false);
  assert.match(md, /Active lanes at 87cc1ced/);
  assert.match(md, /w481 independent validation \*\*PASS\*\*/);
  assert.match(md, /w490 independent ledger accuracy audit merged at/);

  // w481's own merged validation says PASS 9/9, 0 new findings.
  const w481 = readJson('reports/evidence/v7-p011-plugin-action-boundary-wiring-validation-2026-12-23.json');
  assert.equal(w481.verification.newSuite.tests, 9);
  assert.equal(w481.verification.newSuite.pass, 9);
  assert.equal(w481.verification.newSuite.fail, 0);
  assert.deepEqual(w481.findings.new, []);
  assert.match(readText('docs/implementation/workstreams/v7-p011-plugin-action-boundary-wiring-validation.md'),
    /VALIDATION_ONLY.*PASS/);

  // w480's merged evidence chain validation carries W480-F1 (Medium) and
  // W480-F2 (Low). Both are recorded at 88631d50: W480-F1 is the Medium matrix
  // row now FIXED_VERIFIED by w488 (w496 pins), and W480-F2 is a Low note (not
  // a matrix row).
  const w480 = readJson('reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json');
  assert.deepEqual(w480.findings.map((f) => f.id).sort(), ['W480-F1', 'W480-F2']);
  assert.equal(w480.findings.find((f) => f.id === 'W480-F1').severity, 'Medium');
  assert.equal(w480.findings.find((f) => f.id === 'W480-F2').severity, 'Low');
  const w480row = ledger.rows.find((r) => r.id === 'W480-F1');
  assert.equal(w480row.severity, 'medium');
  assert.equal(w480row.status, 'FIXED_VERIFIED');
  assert.equal(w480row.fixCommits[0], '215ba5961e2997c963008b9c52a0fdba553e8152');
  assert.match(w480row.remainingLimitation, /FIXED_VERIFIED at 87cc1ced/);
  assert.match(w480row.remainingLimitation, /observedAt/);
  assert.equal(ledger.matrix.bySource.w480, 1);
  assert.ok(md.includes('W480-F1'));
  assert.ok(md.includes('W480-F2'));
  assert.equal(ledger.rows.some((r) => r.id === 'W480-F2'), false, 'W480-F2 is a Low note, not a matrix row');

  // w474 revalidates the wired project health probes 16/16 after w455.
  const w474 = readJson('reports/evidence/v71-p108-project-health-wired-fixes-validation-2026-12-23.json');
  assert.equal(w474.verification.newFile.tests, 16);
  assert.equal(w474.verification.newFile.pass, 16);
  assert.equal(w474.findings.length, 0);
  assert.match(md, /w474 wired project-health revalidation \*\*16\/16\*\*/);
  // w485 baseline: 4563 / 4485 / 4 / 74 at c2a23416 (not the ledger's 4527/4450/4/73 CP-331 numbers).
  const w485 = readJson('reports/evidence/v7-full-suite-baseline-audit-2026-12-23.json');
  assert.equal(w485.fullSuite.totals.tests, 4563);
  assert.equal(w485.fullSuite.totals.pass, 4485);
  assert.equal(w485.fullSuite.totals.fail, 4);
  assert.equal(w485.fullSuite.totals.skipped, 74);
  assert.equal(w485.secretScan.findings, 0);
  assert.match(md, /4527 tests, 4450 pass, 4 fail, 73 skipped/);
  assert.match(md, /4563 tests · 4485 pass · 4 fail · 74 skipped/);

  // The CP-331 figures stay pinned as the historical snapshot; w485's baseline
  // is recorded beside them and no green claim is made.
  assert.equal(w485.repo.baseCommit, 'c2a2341601473e36350ca41fbe6d4aceed49df57');
  assert.match(md, /w479 CP-331 checkpoint/);
});

test('finding W490-F3 held at 87cc1ced: V10-R02-F01 Markdown and JSON limitations agree; the stale At 86f37fc5 label is gone', () => {
  const md = readText(LEDGER_MD);
  const ledger = readJson(LEDGER_JSON);
  const start = md.indexOf('## 6. Full register');
  const end = md.indexOf('## 7. Post-snapshot gate status');
  const line = md.slice(start, end).split(/\r?\n/).find((l) => l.startsWith('| `V10-R02-F01` |'));
  assert.ok(line);
  const cells = line.split('|').slice(1, -1).map((c) => c.trim());
  assert.match(cells[6], /At 87cc1ced restoreDrill reports blocked/);
  const row = ledger.rows.find((r) => r.id === 'V10-R02-F01');
  assert.match(row.remainingLimitation, /At 87cc1ced restoreDrill reports blocked/);
  assert.equal(cells[6], row.remainingLimitation,
    'the Markdown limitation equals the JSON row exactly at the refreshed snapshot');
  assert.equal(md.includes('At 86f37fc5 restoreDrill reports blocked'), false,
    'the stale At 86f37fc5 snapshot label is gone');
  assert.equal(md.includes('At 5085e4bf restoreDrill reports blocked'), false,
    'the superseded At 5085e4bf snapshot label is gone');
  assert.equal(md.includes('At 88631d50 restoreDrill reports blocked'), false,
    'the superseded At 88631d50 snapshot label is gone');
});

test('negative controls: count flips, post-base ancestry, missing artifacts, missing paths and gate mutations are all detected', () => {
  const ledger = readJson(LEDGER_JSON);
  const baseAncestors = revList(LEDGER_BASE_COMMIT);
  const headAncestors = revList('HEAD');

  // NC-1: flipping the W378-G2 PARTIAL row to FIXED_VERIFIED fails the
  // recomputed counts.
  const flipped = structuredClone(ledger.rows);
  flipped.find((r) => r.id === 'W378-G2').status = 'FIXED_VERIFIED';
  assert.notDeepEqual(computeMatrix(flipped).counts, EXPECTED_COUNTS);
  // NC-1b: the W480-F1 FIXED_VERIFIED flip is load-bearing: reverting it to
  // the previous OPEN state breaks the 53/12/5 counts.
  const reverted480 = structuredClone(ledger.rows);
  reverted480.find((r) => r.id === 'W480-F1').status = 'OPEN';
  assert.notDeepEqual(computeMatrix(reverted480).counts, EXPECTED_COUNTS);
  // NC-1c: reverting the W378-G3 PARTIAL flip to OPEN also breaks the counts.
  const revertedG3 = structuredClone(ledger.rows);
  revertedG3.find((r) => r.id === 'W378-G3').status = 'OPEN';
  assert.notDeepEqual(computeMatrix(revertedG3).counts, EXPECTED_COUNTS);

  // NC-1d: the SW-510 no-flip claim is load-bearing — the previous-snapshot
  // status map read from git equals the current one, and one status mutation
  // makes the delta non-empty.
  const previousSnapshot = JSON.parse(git(['show', `${LEDGER_BASE_COMMIT}:${LEDGER_JSON}`]));
  const previousStatus = new Map(previousSnapshot.rows.map((r) => [r.id, r.status]));
  const noFlips = ledger.rows.filter((r) => previousStatus.get(r.id) !== r.status);
  assert.deepEqual(noFlips.map((r) => r.id), []);
  const drifted = structuredClone(ledger.rows);
  drifted.find((r) => r.id === 'W378-G1').status = 'FIXED_VERIFIED';
  assert.deepEqual(
    drifted.filter((r) => previousStatus.get(r.id) !== r.status).map((r) => r.id),
    ['W378-G1']);
  // NC-1e: the previous snapshot's six active lanes must not pass for the
  // single w509 lane at 87cc1ced.
  assert.notDeepEqual(previousSnapshot.activeWorkstreams.map((w) => w.agent),
    ledger.activeWorkstreams.map((w) => w.agent));

  // NC-2: an ancestry check on the post-base SW-510 commits distinguishes HEAD
  // from the refreshed ledger base 87cc1ced.
  assert.equal(headAncestors.has(POST_BASE.w510Fix), true);
  assert.equal(baseAncestors.has(POST_BASE.w510Fix), false);
  assert.equal(headAncestors.has(POST_BASE.w510Merge), true);
  assert.equal(baseAncestors.has(POST_BASE.w510Merge), false);

  // NC-3: a fake hash is not a commit.
  assert.equal(fullCommit('f'.repeat(40)), null);

  // NC-4: removing a fix commit from a FIXED_VERIFIED row is flagged.
  const broken = structuredClone(ledger.rows);
  broken.find((r) => r.id === 'W376-F1').fixCommits = [];
  const problems = fixedArtifactProblems(broken);
  assert.ok(problems.some((p) => p.startsWith('W376-F1: no fix commit')));
  // NC-4b: the newly FIXED_VERIFIED W480-F1 row must keep its verification doc;
  // deleting it is flagged too.
  const brokenDocs = structuredClone(ledger.rows);
  brokenDocs.find((r) => r.id === 'W480-F1').verificationDocs = [];
  assert.ok(fixedArtifactProblems(brokenDocs).some((p) => p.startsWith('W480-F1: no verification doc')));

  // NC-5: a nonexistent evidence path is rejected (not silently accepted).
  assert.throws(() => assertRepoFile('docs/implementation/__w490_missing__.md', 'NC-5'), /missing evidence file/);

  // NC-6: a count contradiction like W490-F1 is detectable from the source counts.
  const w417 = readJson('reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json');
  assert.equal(w417.report.counts.scenariosPassed === 2, false);
  assert.equal(w417.report.counts.scenariosPassed, 1);

  // NC-7: the audit test is read-only — the 11 pinned inputs are byte-identical
  // to the byte/SHA-256 fingerprints recorded in this audit's evidence JSON.
  const audit = readJson(AUDIT_JSON);
  assert.equal(audit.inputs.length, 11, '11 recorded input pins');
  for (const input of audit.inputs) {
    const bytes = readFileSync(resolve(REPO_ROOT, input.path));
    assert.equal(bytes.length, input.bytes, `${input.path}: recorded byte length must match`);
    assert.equal(createSha256(bytes), input.sha256, `${input.path}: recorded sha256 must match`);
  }

  // NC-7a: SW-535 records exactly the three R05 evidence inputs that changed
  // after the SW-533 refresh (after SW-531's app.js change); before equals the
  // SW-530 audit pin, after equals the current recorded pin, and all three
  // byte lengths/digests changed. The SW-530 block is kept as history and its
  // after pins equal the SW-535 before pins.
  const refresh = audit.inputPinRefreshW535;
  assert.ok(refresh, 'SW-535 input-pin refresh block present');
  assert.equal(refresh.changedInputs.length, 3);
  assert.equal(refresh.unchangedInputCount, 8);
  assert.deepEqual(refresh.changedInputs.map((c) => c.path).sort(), [
    'reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json',
    'reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json',
    'reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json',
  ]);
  const pins = new Map(audit.inputs.map((i) => [i.path, i]));
  const previousInputs = [
    ['reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json', 62230,
      '079db5542a030831a063546d963941c404b237e227a9a9a29b9e21e472447a1a'],
    ['reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json', 56115,
      '7def04c478c1f7e9ae3505cda5c6b09893f8f19bded126f66f27fe3ab843fd7a'],
    ['reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json', 52388,
      '38eb992a95f025994e4beae19ef2a191c7b13ad52f3c6cb1a64a025d00cf2042'],
  ];
  const priorRefresh = audit.inputPinRefreshW530;
  assert.ok(priorRefresh, 'SW-530 input-pin refresh block preserved');
  for (const [path, bytes, sha256] of previousInputs) {
    const change = refresh.changedInputs.find((c) => c.path === path);
    assert.ok(change, `${path}: recorded in SW-535 changedInputs`);
    assert.deepEqual(change.before, { bytes, sha256 }, `${path}: before equals the SW-530 pin`);
    const prior = priorRefresh.changedInputs.find((c) => c.path === path);
    assert.ok(prior, `${path}: recorded in SW-530 changedInputs`);
    assert.deepEqual(prior.after, { bytes, sha256 },
      `${path}: SW-535 before equals the SW-530 after pin`);
    assert.equal(pins.get(path).bytes, change.after.bytes, `${path}: after.bytes equals the input pin`);
    assert.equal(pins.get(path).sha256, change.after.sha256, `${path}: after.sha256 equals the input pin`);
    assert.notEqual(change.after.sha256, change.before.sha256, `${path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${path}: byte length changed`);
  }
  // NC-7b: the w480 chain validation and the w434 watchdog validation record
  // the same current bytes/SHA-256 for the refreshed w417 evidence JSON (and
  // w480 also for w436), independent of the ledger-audit input pins.
  const w480chain = readJson('reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json');
  const w434watchdog = readJson('reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json');
  for (const [label, evidence, paths] of [
    ['w480 chain', w480chain, [
      'reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json',
      'reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json',
    ]],
    ['w434 watchdog', w434watchdog, ['reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json']],
  ]) {
    for (const path of paths) {
      const fp = evidence.referencedFileFingerprints.find((f) => f.path === path);
      assert.ok(fp, `${label}: fingerprint for ${path}`);
      assert.equal(fp.bytes, pins.get(path).bytes, `${label}: ${path} byte length agrees with the audit pin`);
      assert.equal(fp.sha256, pins.get(path).sha256, `${label}: ${path} sha256 agrees with the audit pin`);
    }
  }
  // NC-7c: one mutated pin digest no longer matches the file (the pin check is
  // load-bearing); a wrong digest is detected exactly like a stale pin.
  const mutatedPin = { ...audit.inputs[0], sha256: '0'.repeat(64) };
  assert.notEqual(createSha256(readFileSync(resolve(REPO_ROOT, mutatedPin.path))), mutatedPin.sha256,
    'NC-7c: a mutated pin digest is detected');
  // NC-7d: newFilesSha256 records the current hashes of the edited validation
  // test, the audit doc and the w511/w530/w535 handoff docs.
  for (const [path, sha256] of Object.entries(audit.newFilesSha256)) {
    assert.equal(createSha256(readFileSync(resolve(REPO_ROOT, path))), sha256,
      `${path}: newFilesSha256 must match the current file`);
  }
});

function createSha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
