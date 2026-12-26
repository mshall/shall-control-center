// V7.1 P0-12 / R05 — independent read-only validation of the V10 HIGH/MEDIUM
// findings remediation ledger, refreshed for the SW-632 follow-up 12 snapshot
// (ledger base 580ab2c7; previous ledger base 6292561c).
//
// SCOPE: validation only. This file does not edit the ledger, the ledger
// evidence JSON, the ledger consistency test, or any product source. It
// independently re-derives the counts, checks every cited commit is an ancestor
// of the ledger's pinned base and of HEAD, checks every evidence path and every
// Markdown anchor resolves, checks the FIXED_VERIFIED artifact contract, and
// checks the gate numbers against the source evidence JSON (not against the
// ledger's own claims).
//
// History: SW-490 audited the 69-row snapshot (base 3dd1b201) at HEAD 15c40a36
// and recorded W490-F1..F4; later follow-ups (SW-502/510/536/546/557/…)
// refreshed the ledger and this pin file. SW-632 re-pins the audit inputs to
// the 580ab2c7 snapshot (the 11 audit inputs: 6 changed + 5 unchanged; the
// ledger MD/JSON/test and 3 R05 evidence JSONs were re-pinned), with the
// negative controls extended for the 0-flip delta and the round-129 PWR wave.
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

const LEDGER_BASE_COMMIT = '580ab2c73875fad225223ec0612b50dfc1663677';
const LEDGER_PREVIOUS_BASE_COMMIT = '6292561cdb15aa002b9d3acffc6075aa42cc8941';
const LEDGER_PREVIOUS_SNAPSHOT_BASE = '939638b0fd8acd73cee3c23c3766d7a2cbe3a6e8';
const LEDGER_OLDER_BASE_COMMIT = '9bc5ccd15f08bf4914b02f66f7f16538d70e4322';
const AUDIT_BASE_COMMIT = '15c40a3648baa239cc86149607c90b345403703e';
const AUDIT_LEDGER_BASE_COMMIT = '3dd1b201b4e85ed1c5ed2acfe805c7ecbdf0d126';
// Merge commit that carries the SW-600 follow-up-10 ledger snapshot based at 3aa3f402
// (the 3aa3f402 commit itself still has the earlier follow-up-9 ledger).
const LEDGER_PREVIOUS_LEDGER_COMMIT = '2229dd414400c38492b6d0a0ca263866a5dcc413';
// Ledger snapshot carried by the 3aa3f402 source merge (ba57c91b) and the older
// 9bc5ccd1-era ledger, used only for historical active-lane assertions.
const LEDGER_3AA3F402_SNAPSHOT_COMMIT = 'ba57c91bf15647b80f7cd03d5c41b1a13c52b44f';
const LEDGER_9BC5CCD1_SNAPSHOT_COMMIT = '9bc5ccd1';

const SEVERITIES = ['high', 'medium', 'low'];
const STATUSES = ['FIXED_VERIFIED', 'PARTIAL', 'OPEN', 'STALE_EVIDENCE', 'UNQUALIFIED'];
const SEVERITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low' };
const PATH_FIELDS = ['fixDocs', 'verificationDocs', 'verificationTests', 'relatedDocs', 'relatedTests'];

// Exact expected matrix: 70 rows · 66 FIXED_VERIFIED / 4 PARTIAL / 0 OPEN.
const EXPECTED_COUNTS = {
  high: { FIXED_VERIFIED: 23, PARTIAL: 2, OPEN: 0, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 25 },
  medium: { FIXED_VERIFIED: 41, PARTIAL: 2, OPEN: 0, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 43 },
  low: { FIXED_VERIFIED: 2, PARTIAL: 0, OPEN: 0, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 2 },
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

// The non-commit hex tokens the ledger Markdown quotes: SHA-256 digest prefixes.
// Every one must appear with an ellipsis somewhere and is pinned here.
const DOCUMENTED_DIGEST_PREFIXES = {
  '12a655a3': 'Help source v1.4.4 semantic digest',
  '1d14cca5': 'v3-client digest after w548 (historical)',
  '42308fa9': 'v3-client sha256 after w617 (33562 lines / 2,755,499 B; historical)',
  '488b5374': 'w570 strict unified plan digest',
  '4aa56885': 'app.js sha256 after w617 (14979 lines / 1,003,465 B; historical)',
  '4c07f7c6': 'w417 report digest',
  '4c8b64e0': 'w417 plan digest',
  '5c014b49': 'Help source v1.4.3 semantic digest (historical)',
  '607cd49e': 'Help source v1.4.1 semantic digest',
  '6430b63c': 'v3-client digest after w534 (historical)',
  '6ca115a9': 'w504 v3-client digest (historical)',
  '7a2abdbd': 'R01 real-source manifest digest at e630bbb3 (1,885 files / 61,736,191 B)',
  '8f43258d': 'R01 real-source manifest digest on the CP-341 tree (historical)',
  '915129a9': 'v3-client sha256 after w627 (33223 lines / 2,823,579 B)',
  '9b41938a': 'Help source v1.4.2 semantic digest (historical)',
  'aab487ec': 'Help source v1.4.3 sha256 (544947 B; historical)',
  'b47bf338': 'Help source v1.4.2 sha256 (510770 B; historical)',
  'bcfa2169': 'app.js sha256 after w627 (14979 lines / 1,003,917 B)',
  'c4a50834': 'Help source v1.4.4 sha256 (601828 B)',
  'e3c25ebe': 'w500 inventory doc digest',
  'f765243e': 'w570 strict unified report digest',
  'fbe11368': 'Help source v1.4.1 sha256 (455747 B; historical)',
};

// Collect every 40-hex token in the ledger JSON and every 7..40-hex token in
// the ledger Markdown. Every one is a commit at this snapshot, except the
// documented SHA-256 digest prefixes above. A token is accepted as a digest
// only when it is in that allow-list AND is quoted with an ellipsis somewhere.
// The union by full SHA is the set of distinct cited commits.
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
    assert.ok(Object.hasOwn(DOCUMENTED_DIGEST_PREFIXES, token),
      `cited hex token does not resolve to a commit nor a documented digest prefix: ${token}`);
    assert.ok(new RegExp(`\\b${token}(?:…|\\.\\.\\.)`).test(md),
      `cited digest prefix is not quoted with an ellipsis: ${token}`);
    digestTokens.push(token);
  }
  for (const token of jsonTokens) {
    const full = fullCommit(token);
    assert.ok(full, `cited JSON hex token does not resolve to a commit: ${token}`);
    byFull.set(full, token);
  }
  digestTokens.sort();
  assert.deepEqual(digestTokens, Object.keys(DOCUMENTED_DIGEST_PREFIXES).sort(),
    'every documented digest prefix must occur in the ledger Markdown and no other digest may');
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

test('ledger JSON counts recompute exactly: 70 rows, 66 FIXED_VERIFIED / 4 PARTIAL / 0 OPEN; High 23/2/0, Medium 41/2/0, Low 2/0/0', () => {
  const ledger = readJson(LEDGER_JSON);
  assert.equal(ledger.rows.length, 70);
  assert.equal(ledger.matrix.total, 70);
  assert.equal(ledger.baseCommit, LEDGER_BASE_COMMIT);
  assert.equal(ledger.previousBaseCommit, LEDGER_PREVIOUS_BASE_COMMIT);
  assert.equal(ledger.branch, 'ci/stable-validation-finalization');
  assert.equal(ledger.refreshTaskId, 'SW-632 / CI-STABLE-VALIDATION / P0-12');

  const computed = computeMatrix(ledger.rows);
  assert.deepEqual(computed.counts, EXPECTED_COUNTS);
  assert.deepEqual(ledger.matrix.counts, computed.counts);
  assert.deepEqual(ledger.matrix.byStatus, computed.byStatus);
  assert.deepEqual(ledger.matrix.bySeverity, computed.bySeverity);
  assert.deepEqual(ledger.matrix.bySource, computed.bySource);

  assert.equal(ledger.matrix.byStatus.FIXED_VERIFIED, 66);
  assert.equal(ledger.matrix.byStatus.PARTIAL, 4);
  assert.equal(ledger.matrix.byStatus.OPEN, 0);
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
  assert.match(md, /\*\*66 FIXED_VERIFIED\*\*, \*\*4 PARTIAL\*\*, \*\*0 OPEN\*\*/);
  assert.match(md, /\*\*No matrix flip since the previous snapshot \(6292561c\)\*\*/);
  assert.match(md, /High \*\*23\/2\/0\*\*, Medium \*\*41\/2\/0\*\*, legacy Low \*\*2\/0\/0\*\*/);
  const sourceLine = lines.find((l) => l.startsWith('Rows by source workstream:'));
  assert.ok(sourceLine, 'by-source line not found');
  const bySourceProse = Object.fromEntries([...sourceLine.matchAll(/(w\d+)=(\d+)/g)].map((m) => [m[1], Number(m[2])]));
  assert.deepEqual(bySourceProse, computed.bySource);

  // Open/PARTIAL sets pinned in the narrative: no OPEN row at all; the only
  // partial High rows are W378-G1 and W378-G2; the only partial Medium rows
  // are SW-357-F2 and W378-G4.
  const ids = (f) => ledger.rows.filter(f).map((r) => r.id).sort();
  assert.deepEqual(ids((r) => r.status === 'OPEN'), []);
  assert.deepEqual(ids((r) => r.severity === 'high' && r.status === 'PARTIAL'), ['W378-G1', 'W378-G2']);
  assert.deepEqual(ids((r) => r.severity === 'medium' && r.status === 'PARTIAL'), ['SW-357-F2', 'W378-G4']);
  assert.deepEqual(ids((r) => r.severity === 'low' && r.status !== 'FIXED_VERIFIED'), []);

  const byId = new Map(ledger.rows.map((r) => [r.id, r]));
  // R02: ten rows flipped to FIXED_VERIFIED. Each cites the wave fix commits and
  // keeps the remaining limits explicit (no R02/C4 acceptance claimed).
  const r02 = ['W350-R02-RESIDUAL', 'V10-R02-F01', 'V10-R02-F02', 'V10-R02-F03', 'V10-R02-F04',
    'V10-R02-F06', 'V10-R02-F07', 'V10-R02-F08', 'V10-R02-F09', 'V10-R02-F10'];
  for (const id of r02) {
    const row = byId.get(id);
    assert.equal(row.status, 'FIXED_VERIFIED', `${id} fixed-verified at 3aa3f402`);
    for (const c of ['946850c8ba9f6cc940ec013288118ef9458f07b6', '630cce85bd33ebdbeab32f97328d99c3b7d2a39e',
      '5af0ab85f9ee90a7589477cae01be8150e362b73', 'eec147a1cd32ff90be0910072dc9028d191afbac',
      '6bf7b37b60ac70004634ab23672c2acb6faf2f67', '9e4d9cc0cba3c1b65cc53fe3b55e88d8e00d2fd5',
      '017ad73ac2470d8b2ddb84a5161f101cbe0e0b31']) {
      assert.ok(row.fixCommits.includes(c), `${id}: fix commit ${c.slice(0, 8)} present`);
    }
    assert.match(row.remainingLimitation, /W581-F2/);
    assert.match(row.remainingLimitation, /W581-F3/);
    assert.match(row.remainingLimitation, /W581-F4/);
    assert.match(row.remainingLimitation, /W598-F1/);
    assert.match(row.remainingLimitation, /W598-F2/);
    assert.match(row.remainingLimitation, /R02\/C4/i);
    assert.match(row.remainingLimitation, /no production release/i);
    assert.ok(row.verificationDocs.includes('docs/implementation/workstreams/v10-r02-isolated-restore-hardening-wiring-validation.md'));
    assert.ok(row.verificationTests.includes('apps/local-runtime/test/v10-r02-isolated-restore-hardening-wiring-validation.test.js'));
    assert.ok(row.verificationTests.includes('apps/local-runtime/test/v10-r02-account-security-runtime-ui-validation.test.js'));
  }
  assert.match(byId.get('W350-R02-RESIDUAL').remainingLimitation, /NOT R02\/C4 QUALIFIED/);
  assert.match(byId.get('W350-R02-RESIDUAL').remainingLimitation, /NOT accepted/);
  assert.match(byId.get('W350-R02-RESIDUAL').remainingLimitation, /restoreDrill pass with 0 blockers/);
  assert.equal(byId.get('V10-R02-F05').status, 'FIXED_VERIFIED');

  // SW-357-F2 OPEN -> PARTIAL (w564 wired evidenceGate only; four cores unwired).
  const sw357 = byId.get('SW-357-F2');
  assert.equal(sw357.status, 'PARTIAL');
  assert.equal(sw357.fixWorkstream, 'w564+w625');
  assert.deepEqual(sw357.fixCommits, ['419ba17be902f8d074747bb0427e1635f235a896', '13884d7fba37ad4d063b8348d6edb6daef60a866']);
  assert.match(sw357.remainingLimitation, /three pure cores remain NOT wired/i);
  assert.match(sw357.remainingLimitation, /ownerReadinessReport/);
  assert.match(sw357.remainingLimitation, /verificationDossier/);
  assert.match(sw357.remainingLimitation, /ownerReadinessReport/);
  assert.match(sw357.remainingLimitation, /permissionRehearsal/);
  assert.match(sw357.remainingLimitation, /faultLab/);

  // W378-G2 PARTIAL with CLI parity (w565 + independent w571), still no
  // production key/codesign. W378-G1/G4 remain PARTIAL; G3 FIXED_VERIFIED.
  const g2 = byId.get('W378-G2');
  assert.equal(g2.status, 'PARTIAL');
  assert.equal(g2.fixWorkstream, 'w484+w565');
  assert.ok(g2.fixCommits.includes('26f86857591a7cb98de911807cdbe8fa5513cc59'));
  assert.ok(g2.fixCommits.includes('e88cc8ea214fe97c9bb68e45dd74a390f1abe346'));
  assert.match(g2.remainingLimitation, /CLI parity gap is closed/);
  assert.match(g2.remainingLimitation, /w571/);
  assert.match(g2.remainingLimitation, /no production trusted key/i);
  assert.match(g2.remainingLimitation, /codesign/);
  const g1 = byId.get('W378-G1');
  assert.equal(g1.status, 'PARTIAL');
  assert.match(g1.remainingLimitation, /no producer/i);
  assert.match(g1.remainingLimitation, /installed\/tested\/testReceipt\/signing facts are still not observed/);
  const g4 = byId.get('W378-G4');
  assert.equal(g4.status, 'PARTIAL');
  assert.match(g4.remainingLimitation, /Stays PARTIAL at 580ab2c7/);
  assert.match(g4.remainingLimitation, /no producer emits build-info/i);
  assert.equal(byId.get('W378-G3').status, 'FIXED_VERIFIED');
  assert.equal(byId.get('W480-F1').status, 'FIXED_VERIFIED');
  assert.equal(ledger.matrix.bySource.w480, 1);

  // Snapshot delta from the previous ledger snapshot (SW-600 follow-up 10,
  // merged at ba57c91b, base 3aa3f402): 70 rows, same 66/4/0 — no matrix flip.
  const previous = JSON.parse(git(['show', `${LEDGER_PREVIOUS_LEDGER_COMMIT}:${LEDGER_JSON}`]));
  assert.equal(previous.baseCommit, LEDGER_PREVIOUS_BASE_COMMIT);
  assert.equal(previous.rows.length, ledger.rows.length);
  assert.deepEqual(previous.matrix.byStatus,
    { FIXED_VERIFIED: 66, PARTIAL: 4, OPEN: 0, STALE_EVIDENCE: 0, UNQUALIFIED: 0 });
  assert.deepEqual(previous.matrix.counts, EXPECTED_COUNTS);
  const previousStatus = new Map(previous.rows.map((r) => [r.id, r.status]));
  assert.deepEqual([...previousStatus.keys()].sort(), [...byId.keys()].sort(),
    'the refresh adds and removes no row');
  const flips = ledger.rows
    .filter((r) => previousStatus.get(r.id) !== r.status)
    .map((r) => `${r.id}:${previousStatus.get(r.id)}->${r.status}`)
    .sort();
  assert.deepEqual(flips, [], 'no matrix flip at 580ab2c7 since 6292561c');

  // The 939638b0 snapshot (base 56d2a476) was 56/12/2 and differs from the
  // current snapshot in exactly the eleven 3aa3f402 flips.
  const older = JSON.parse(git(['show', `${LEDGER_PREVIOUS_SNAPSHOT_BASE}:${LEDGER_JSON}`]));
  assert.equal(older.baseCommit, '56d2a476eab514cb857f07230353d52e61617782');
  assert.equal(older.rows.length, ledger.rows.length);
  assert.deepEqual(older.matrix.byStatus,
    { FIXED_VERIFIED: 56, PARTIAL: 12, OPEN: 2, STALE_EVIDENCE: 0, UNQUALIFIED: 0 });
  const olderStatus = new Map(older.rows.map((r) => [r.id, r.status]));
  const cumulative = ledger.rows
    .filter((r) => olderStatus.get(r.id) !== r.status)
    .map((r) => `${r.id}:${olderStatus.get(r.id)}->${r.status}`)
    .sort();
  assert.equal(cumulative.length, 11);
  assert.ok(cumulative.includes('W350-R02-RESIDUAL:OPEN->FIXED_VERIFIED'));
  assert.ok(cumulative.includes('SW-357-F2:OPEN->PARTIAL'));

  // The 9bc5ccd1 snapshot (read from 56d2a476) had 70 rows at 56/11/3; the
  // cumulative diff from it is still re-derivable from git (12 rows differ).
  const oldest = JSON.parse(git(['show', `56d2a476eab514cb857f07230353d52e61617782:${LEDGER_JSON}`]));
  assert.equal(oldest.baseCommit, LEDGER_OLDER_BASE_COMMIT);
  assert.equal(oldest.rows.length, ledger.rows.length);
  assert.deepEqual(oldest.matrix.byStatus,
    { FIXED_VERIFIED: 56, PARTIAL: 11, OPEN: 3, STALE_EVIDENCE: 0, UNQUALIFIED: 0 });
  const oldestStatus = new Map(oldest.rows.map((r) => [r.id, r.status]));
  const cumulativeOldest = ledger.rows
    .filter((r) => oldestStatus.get(r.id) !== r.status)
    .map((r) => `${r.id}:${oldestStatus.get(r.id)}->${r.status}`)
    .sort();
  assert.equal(cumulativeOldest.length, 12);
  assert.ok(cumulativeOldest.includes('W378-G4:OPEN->PARTIAL'));
  assert.ok(cumulativeOldest.includes('W350-R02-RESIDUAL:OPEN->FIXED_VERIFIED'));
  assert.ok(cumulativeOldest.includes('SW-357-F2:OPEN->PARTIAL'));
});

test('every cited commit exists and is an ancestor of the refreshed ledger base 580ab2c7 AND of HEAD; the SW-490 audit stays historical', () => {
  const ledger = readJson(LEDGER_JSON);
  assert.equal(ledger.baseCommit, LEDGER_BASE_COMMIT);
  assert.equal(ledger.previousBaseCommit, LEDGER_PREVIOUS_BASE_COMMIT);

  const headAncestors = revList('HEAD');
  const baseAncestors = revList(LEDGER_BASE_COMMIT);
  assert.ok(headAncestors.has(LEDGER_BASE_COMMIT), 'ledger base must be an ancestor of HEAD');
  assert.ok(headAncestors.has(AUDIT_BASE_COMMIT), 'audit base 15c40a36 must remain an ancestor of HEAD');
  assert.ok(baseAncestors.has(AUDIT_BASE_COMMIT), 'audit base 15c40a36 must be an ancestor of the refreshed ledger base');
  assert.ok(baseAncestors.has(LEDGER_PREVIOUS_BASE_COMMIT), 'previous ledger base 6292561c must be an ancestor of 580ab2c7');
  assert.ok(baseAncestors.has(LEDGER_PREVIOUS_SNAPSHOT_BASE), '56d2a476 must be an ancestor of 580ab2c7');
  assert.ok(baseAncestors.has(LEDGER_OLDER_BASE_COMMIT), 'the 9bc5ccd1 ledger base must be an ancestor of 580ab2c7');
  assert.ok(baseAncestors.has(AUDIT_LEDGER_BASE_COMMIT), 'the audit ledger base 3dd1b201 must be an ancestor of 580ab2c7');

  const cited = citedCommits();
  assert.equal(cited.jsonTokenCount, 180, '180 distinct 40-hex tokens in the ledger JSON');
  assert.equal(cited.mdTokenCount, 383, '383 distinct commit hex tokens in the ledger Markdown');
  assert.deepEqual(cited.digestTokens, [
    '12a655a3', '1d14cca5', '42308fa9', '488b5374', '4aa56885', '4c07f7c6', '4c8b64e0',
    '5c014b49', '607cd49e', '6430b63c', '6ca115a9', '7a2abdbd', '8f43258d', '915129a9',
    '9b41938a', 'aab487ec', 'b47bf338', 'bcfa2169', 'c4a50834', 'e3c25ebe', 'f765243e',
    'fbe11368',
  ], 'the only non-commit hex tokens are the twenty-two documented digest prefixes');
  assert.equal(cited.byFull.size, 364, '364 distinct cited commits after abbreviation resolution');
  const outsideBase = [];
  for (const [full, token] of cited.byFull) {
    assert.ok(headAncestors.has(full), `cited commit ${token} (${full}) is NOT an ancestor of HEAD`);
    if (!baseAncestors.has(full)) outsideBase.push(token);
  }
  assert.deepEqual(outsideBase, [], 'every cited commit is an ancestor of the ledger base 580ab2c7');

  // The SW-490 audit evidence JSON keeps its historical snapshot (69 rows at
  // ledger base 3dd1b201, assigned audit HEAD 15c40a36); its four findings were
  // fixed by SW-492 and remain fixed in this refreshed ledger.
  const audit = readJson(AUDIT_JSON);
  assert.equal(audit.ledgerBaseCommit, AUDIT_LEDGER_BASE_COMMIT);
  assert.equal(audit.baseCommit, AUDIT_BASE_COMMIT);
  assert.ok(headAncestors.has(audit.baseCommit), 'audit baseCommit must be an ancestor of HEAD');
  assert.equal(audit.counts.rows, 69, 'the SW-490 audit preserves its 69-row snapshot');
  assert.deepEqual(audit.counts.byStatus,
    { FIXED_VERIFIED: 52, PARTIAL: 10, OPEN: 7, STALE_EVIDENCE: 0, UNQUALIFIED: 0 });
  assert.deepEqual(audit.findings.map((f) => f.id).sort(),
    ['W490-F1', 'W490-F2', 'W490-F3', 'W490-F4']);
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
  assert.equal(referenceCount, 1264, '1264 path references across 70 rows (incl. evidence files)');
  assert.equal(allPaths.size, 292, '292 distinct evidence paths');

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
    assert.equal(cells[6], row.remainingLimitation,
      `${id}: Markdown remaining limitation equals the JSON row exactly`);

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

test('FIXED_VERIFIED artifact contract: 66 rows have a merged fix commit, fix doc, verification docs/tests; the CAVEAT predicate matches nine rows', () => {
  const ledger = readJson(LEDGER_JSON);
  const fixed = ledger.rows.filter((r) => r.status === 'FIXED_VERIFIED');
  assert.equal(fixed.length, 66);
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
  assert.equal(verificationTests.size, 100, '100 distinct verification test files across the 66 FIXED_VERIFIED rows');

  // Rows the ledger itself marks as resting on fix-commit tests / the validator's
  // own flipped defect probe, with no separate independent post-fix re-audit.
  const caveated = fixed
    .filter((r) => CAVEAT.test(`${r.verificationNote ?? ''} ${r.remainingLimitation}`))
    .map((r) => r.id)
    .sort();
  assert.deepEqual(caveated, [
    'SW-382-F1', 'SW-396-F2', 'SW-396-F3', 'W359-F1', 'W359-F2', 'W359-G1', 'W376-F1',
    'W378-G3', 'W414-F1',
  ]);
  // The R02 rows cite independent validations w581 / w598 and do NOT match the
  // caveat predicate (their "not independently accepted" wording is a gate
  // limit, not an audit caveat).
  for (const id of ['V10-R02-F01', 'W350-R02-RESIDUAL']) {
    assert.equal(CAVEAT.test(`${fixed.find((r) => r.id === id).verificationNote ?? ''} ${fixed.find((r) => r.id === id).remainingLimitation}`), false,
      `${id}: R02 row cites independent validation and does not match the caveat predicate`);
  }
  // W378-G3 still records the pre-w540 "no independent post-fix audit of w526".
  assert.match(fixed.find((r) => r.id === 'W378-G3').verificationNote, /No independent post-fix audit of w526/);
  assert.match(fixed.find((r) => r.id === 'W378-G3').verificationNote, /w540 independent validation/);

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
    assert.match(row.remainingLimitation, /No separate independent post-fix re-audit/,
      `${id}: remainingLimitation states the caveat`);
    assert.match(row.remainingLimitation, CAVEAT, `${id}: row matches the CAVEAT predicate`);
    assert.match(row.remainingLimitation, id === 'W359-G1' ? /OPT-IN ONLY/ : /fixture-tested only/);
    assert.equal(row.fixCommits[0], '03832f520696f0b6e06bcd258e90379951817265');
  }

  const changed = git(['show', '--name-only', '--format=', '03832f520696f0b6e06bcd258e90379951817265'])
    .split('\n').filter(Boolean);
  assert.ok(changed.includes('apps/local-runtime/test/v7-p005-integration-queue-runtime.test.js'),
    'w366 itself edits the w359 independent validation test');
  assert.ok(changed.includes('docs/implementation/workstreams/v7-p005-integration-fixes.md'));
});

test('gates at 580ab2c7: R05 strict report is evidence-level PASS 9/9 31/31 (not qualification); R02 genuine model pass 0 blockers / legacy blocked 2 (NOT qualified); Help RED v1.4.4 (H08 1039/997/42); no GO', () => {
  const md = readText(LEDGER_MD);

  // R05 strict unified report (w570) and independent validation (w573).
  const strict = readJson('reports/evidence/v10-r05-strict-nine-scenario-validation-2026-12-23.json');
  assert.equal(strict.strictFaultLabVerdict, 'pass');
  assert.equal(strict.report.verdict, 'pass');
  assert.equal(strict.report.counts.scenarios, 9);
  assert.equal(strict.report.counts.scenariosPassed, 9);
  assert.equal(strict.report.counts.criteria, 31);
  assert.equal(strict.report.counts.criteriaPassed, 31);
  assert.equal(strict.report.counts.criteriaMissing, 0);
  assert.equal(strict.report.counts.negativeControlsRequired, 31);
  assert.equal(strict.report.counts.negativeControlsDetected, 31);
  assert.deepEqual(strict.report.blockers, []);
  assert.equal(strict.qualificationClaimed, false);
  assert.equal(strict.releaseGoClaimed, false);

  const w573 = readJson('reports/evidence/v10-r05-strict-unified-report-independent-validation-2026-12-23.json');
  assert.equal(w573.verdict, 'pass_with_findings');
  assert.equal(w573.subjectStrictFaultLabVerdict, 'pass');
  assert.equal(w573.subjectArtifactValid, true);
  assert.equal(w573.qualificationClaimed, false);
  assert.equal(w573.releaseGoClaimed, false);
  assert.deepEqual(w573.findings.map((f) => f.id).sort(), ['W573-F1', 'W573-F2']);
  assert.equal(w573.findings.find((f) => f.id === 'W573-F1').severity, 'Medium');
  assert.equal(w573.findings.find((f) => f.id === 'W573-F2').severity, 'Low');
  assert.equal(w573.findings.find((f) => f.id === 'W573-F1').status, 'fixed');
  assert.equal(w573.findings.find((f) => f.id === 'W573-F2').status, 'superseded');
  assert.ok(w573.amendmentW601 && w573.amendmentW617, 'w601/w617 amendment blocks present');
  // The historical reports are still fail and remain distinct from w570.
  const w417 = readJson('reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json');
  const w436 = readJson('reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json');
  assert.equal(w417.report.verdict, 'fail');
  assert.equal(w417.report.counts.scenariosPassed, 1);
  assert.equal(w436.report.verdict, 'fail');
  assert.equal(w436.report.counts.scenariosPassed, 3);

  // R02 genuine account-security model (w562): clean restore pass 0 blockers,
  // legacy/account-free fixture still blocked exactly 2 account blockers.
  const r02 = readJson('reports/evidence/v10-r02-account-security-model-2026-12-23.json');
  assert.equal(r02.verdict.cleanDisposableRestore, 'pass');
  assert.deepEqual(r02.verdict.blockers, []);
  assert.deepEqual(r02.verdict.blockerCodes, {});
  assert.equal(r02.verdict.restoredTargetAccounts, 0);
  assert.equal(r02.verdict.restoredTargetAccountSecurityState, 1);
  assert.equal(r02.verdict.manifestSchema, 'shall.isolated-full-restore.account-manifest.v2');
  assert.match(r02.verdict.legacyFixtureWithoutSecurityStateRows, /blocked, account_manifest_missing x2/);
  assert.equal(r02.verdict.w350Closed, false);

  // Independent R02 validations: w581 (restore) and w598 (account API/UI).
  const w581 = readJson('reports/evidence/v10-r02-isolated-restore-hardening-wiring-validation-2026-12-23.json');
  assert.equal(w581.verdict.status, 'PASS_INDEPENDENT_VALIDATION');
  assert.equal(w581.verdict.blockingFindings, 0);
  assert.equal(w581.verdict.r02QualificationClaimed, false);
  assert.equal(w581.testCounts.newValidationTest.tests, 6);
  assert.equal(w581.testCounts.newValidationTest.pass, 6);
  assert.equal(w581.testCounts.targetedKeychainFreeMatrix.tests, 95);
  assert.equal(w581.testCounts.targetedKeychainFreeMatrix.pass, 95);
  assert.deepEqual(w581.findings.map((f) => f.id).sort(), ['W581-F1', 'W581-F2', 'W581-F3', 'W581-F4']);
  for (const id of ['W581-F2', 'W581-F3', 'W581-F4']) {
    assert.equal(w581.findings.find((f) => f.id === id).status, 'open');
  }
  const w591 = readJson('reports/evidence/v10-r02-account-security-runtime-ui-validation-2026-12-23.json');
  assert.equal(w591.ok, true);
  assert.deepEqual(w591.findings.map((f) => f.id).sort(), ['W598-F1', 'W598-F2']);
  assert.equal(w591.findings.find((f) => f.id === 'W598-F1').severity, 'Medium');
  assert.equal(w591.findings.find((f) => f.id === 'W598-F2').severity, 'Low');
  assert.ok(w591.tests.some((t) => t.tests === 10 && t.pass === 10 && t.fail === 0));

  // w604 fixed W598-F1/F2; independent w613 validates 8/8 (incl. 4 Chromium)
  // and raises W613-F1/F2/F3 Low, fixed by w614.
  const w613 = readJson('reports/evidence/v10-r02-account-terminal-rtl-validation-2026-12-23.json');
  assert.equal(w613.ok, true);
  assert.match(w613.verdict, /independent validation PASS/i);
  assert.deepEqual(w613.findings.map((f) => f.id).sort(), ['W613-F1', 'W613-F2', 'W613-F3']);
  for (const f of w613.findings) assert.equal(f.severity, 'Low');

  // Help: v1.4.4 source counts, review RED, H08 1039/997/42 95.96% and 164 triggers.
  const help = readJson('reports/evidence/v7-help-pwr-v144-2026-12-23.json');
  assert.equal(help.source.version, '1.4.4');
  assert.equal(help.source.bytes, 601828);
  assert.ok(help.source.sha256.startsWith('c4a50834d08819a8161b25aced3d0c2f43744c5eb8ff892a93e7dad8e9705181'));
  assert.ok(help.source.semanticHash.startsWith('12a655a39e68ce2a9b000ce8be3f135588d95cfb31133a399a93fae5e07f1c27'));
  assert.equal(help.source.articles, 30);
  assert.equal(help.source.criticalSafetyArticles, 18);
  assert.equal(help.source.sectionsEn, 160);
  assert.equal(help.source.sectionsAr, 160);
  assert.equal(help.source.examples, 60);
  assert.equal(help.source.interactiveEntries, 101);
  assert.equal(help.source.errorCodes, 72);
  assert.equal(help.review.reviewed, false);
  assert.equal(help.review.pendingCriticalArticles, 18);
  assert.equal(help.review.independentReview, '0/18');
  assert.equal(help.review.coverageGate, 'RED');
  assert.equal(help.gate.coverageOk, false);

  const h08 = readJson('reports/evidence/v10-h08-help-ui-inventory-2026-12-23.json');
  assert.equal(h08.counts.totalControls, 1039);
  assert.equal(h08.counts.withHelpHook, 997);
  assert.equal(h08.counts.missingHelpHooks, 42);
  assert.equal(h08.counts.helpHookCoveragePercent, 95.96);
  assert.equal(h08.counts.ok, false);
  assert.equal(h08.counts.status, 'RED');
  assert.equal(h08.helpUi.questionMarkTriggerCount, 164);
  const h08v = readJson('reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json');
  assert.equal(h08v.recomputedCounts.totalControls, 1039);
  assert.equal(h08v.staticHookTable.expandedHookSpecs, 384);
  assert.equal(h08v.staticHookTable.expandedDistinctHelpIds, 176);
  assert.equal(h08v.staticHookTable.expandedTriggerSpecs, 132);
  assert.equal(h08v.h08GateGreenClaimed, false);
  assert.match(md, /1,039 controls \/ 997 hooked \/ 42 missing \/ 95\.96% RED/);
  assert.match(md, /164 `\?` triggers/);
  assert.match(md, /384 expanded specs/);
  assert.match(md, /30 articles \/ 18 critical \/ 160 EN \+ 160 AR sections \/ 60 examples/);

  // Statement pins in the ledger.
  assert.match(md, /R05 strict faultLab — evidence-level PASS, not qualification/);
  assert.match(md, /R02\/C4 — genuine model pass, NOT qualified/);
  assert.match(md, /Help — RED/);
  assert.match(md, /\bNo GO\b/);
  assert.match(md, /0 real qualification days/);
  assert.match(md, /blocked exactly 2 `account_manifest_missing`/);
  assert.match(md, /Active lanes at 580ab2c7 \| \*\*none at assignment — all round-129 w620–w630 merged\*\*/);
});

test('finding W490-F1 corrected: R05 progression is not over-credited; w570 supersedes the historical 3/9 floor with an evidence-level 9/9 and w573 independently re-derives it', () => {
  const md = readText(LEDGER_MD);
  const strict = readJson('reports/evidence/v10-r05-strict-nine-scenario-validation-2026-12-23.json');
  const w417 = readJson('reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json');
  const w436 = readJson('reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json');

  assert.equal(w417.report.counts.scenariosPassed, 1);
  assert.deepEqual(w417.passedScenarios, ['duplicate_events']);
  assert.equal(w417.report.counts.scenariosBlocked, 8);
  assert.deepEqual([...w436.passedScenarios].sort(),
    ['disk_pressure', 'network_interruption', 'process_loss_during_write']);
  assert.equal(w436.blockedScenarios.includes('model_exhaustion'), true);
  assert.equal(w436.blockedScenarios.includes('duplicate_events'), true);
  assert.equal(w436.report.counts.scenariosPassed, 3);
  assert.equal(w436.report.counts.criteriaPassed, 11);
  assert.equal(w436.report.counts.criteriaMissing, 20);
  assert.equal(w417.report.counts.criteriaPassed, 8);
  assert.equal(w417.report.counts.criteriaMissing, 23);

  // w570 evidence-level pass does not retroactively change the historical files.
  assert.equal(w417.report.verdict, 'fail');
  assert.equal(w436.report.verdict, 'fail');
  assert.equal(strict.report.counts.scenariosPassed, 9);
  assert.equal(strict.report.counts.criteriaPassed, 31);
  assert.equal(strict.report.counts.criteriaMissing, 0);
  assert.equal(strict.report.counts.negativeControlsDetected, 31);
  assert.equal(strict.report.verdict, 'pass');
  assert.notDeepEqual(strict.report.planDigest, w436.report.planDigest ?? null);

  assert.match(md, /w417 1\/9 · 8\/31 · 23 missing · 46 blockers/);
  assert.match(md, /w436 3\/9 · 11\/31 · 20 missing · 40 blockers/);
  assert.match(md, /9\/9 scenarios/);
  assert.match(md, /31\/31 criteria/);
  assert.match(md, /31\/31 negative controls detected/);
  assert.equal(md.includes('w417 (2/9)'), false);
});

test('snapshot/active-lane pins: at 580ab2c7 no lane is active; the 3aa3f402 snapshot recorded w599/w601 active; prior pins stay historical', () => {
  const ledger = readJson(LEDGER_JSON);
  assert.deepEqual(ledger.activeWorkstreams, [], 'no active lane at 580ab2c7');
  const previousLedger = JSON.parse(git(['show', `${LEDGER_PREVIOUS_LEDGER_COMMIT}:${LEDGER_JSON}`]));
  assert.equal(previousLedger.baseCommit, LEDGER_PREVIOUS_BASE_COMMIT);
  assert.deepEqual(previousLedger.activeWorkstreams, [], 'the 6292561c snapshot recorded no active lane');
  const priorLedger = JSON.parse(git(['show', `${LEDGER_3AA3F402_SNAPSHOT_COMMIT}:${LEDGER_JSON}`]));
  assert.equal(priorLedger.baseCommit, '3aa3f4028d135e5749968e0a8c08d04ffd51a4ae');
  assert.deepEqual(priorLedger.activeWorkstreams.map((w) => w.agent).sort(), ['w599', 'w601']);
  for (const lane of priorLedger.activeWorkstreams) {
    assert.match(lane.state, /not merged at 3aa3f402/);
  }
  const previousSnapshotLedger = JSON.parse(git(['show', `${LEDGER_PREVIOUS_SNAPSHOT_BASE}:${LEDGER_JSON}`]));
  assert.equal(previousSnapshotLedger.baseCommit, '56d2a476eab514cb857f07230353d52e61617782');
  assert.deepEqual(previousSnapshotLedger.activeWorkstreams, [], 'the 939638b0 snapshot recorded no active lane');
  const oneLane = JSON.parse(git(['show', `${LEDGER_OLDER_BASE_COMMIT}:${LEDGER_JSON}`]));
  assert.equal(oneLane.baseCommit, '87cc1ced895b792799eea1c44ce62c2898e344d1');
  assert.deepEqual(oneLane.activeWorkstreams.map((w) => w.agent), ['w509']);

  // w481 PASS for SW-395-F01 and other retained confirmations stay cited.
  const byId = new Map(ledger.rows.map((r) => [r.id, r]));
  const sw395 = byId.get('SW-395-F01');
  assert.equal(sw395.status, 'FIXED_VERIFIED');
  assert.match(sw395.verificationNote, /w481/);
  assert.match(sw395.verificationNote, /9 new tests PASS/);
  assert.match(sw395.remainingLimitation, /independent post-fix validation w481 PASS/i);
  assert.equal(byId.get('W378-G3').status, 'FIXED_VERIFIED');
  assert.equal(byId.get('W374-F2').status, 'FIXED_VERIFIED');
  assert.equal(byId.get('W374-O1').status, 'FIXED_VERIFIED');
  assert.equal(byId.get('W480-F1').status, 'FIXED_VERIFIED');

  const md = readText(LEDGER_MD);
  assert.match(md, /w490 independent ledger accuracy audit merged at `3d82d077`/);
  assert.match(md, /Independent post-fix validation w481 PASS/);
  assert.match(md, /Active lanes at 580ab2c7/);
  assert.equal(md.includes('an independent post-fix audit (w481) is active at assignment and not merged at base'), false);
  assert.match(md, /w566|w569/);
});

test('finding W490-F3 held at 580ab2c7: V10-R02-F01 Markdown and JSON limitations agree; superseded snapshot labels stay gone', () => {
  const md = readText(LEDGER_MD);
  const ledger = readJson(LEDGER_JSON);
  const start = md.indexOf('## 6. Full register');
  const end = md.indexOf('## 7. Post-snapshot gate status');
  const line = md.slice(start, end).split(/\r?\n/).find((l) => l.startsWith('| `V10-R02-F01` |'));
  assert.ok(line);
  const cells = line.split('|').slice(1, -1).map((c) => c.trim());
  const row = ledger.rows.find((r) => r.id === 'V10-R02-F01');
  assert.equal(cells[6], row.remainingLimitation,
    'the Markdown limitation equals the JSON row exactly at the refreshed snapshot');
  assert.match(row.remainingLimitation, /FIXED_VERIFIED at 580ab2c7/);
  assert.equal(row.status, 'FIXED_VERIFIED');
  // Superseded blocked-2 / unwired labels must not remain as current claims.
  assert.equal(md.includes('At 9bc5ccd1 restoreDrill reports blocked'), false);
  assert.equal(md.includes('At 56d2a476 restoreDrill reports blocked'), false);
  assert.equal(md.includes('At 86f37fc5 restoreDrill reports blocked'), false);
  assert.equal(md.includes('At 5085e4bf restoreDrill reports blocked'), false);
  assert.equal(md.includes('At 88631d50 restoreDrill reports blocked'), false);
  assert.equal(md.includes('At 87cc1ced restoreDrill reports blocked'), false);
});

test('negative controls: count flips, post-base ancestry, missing artifacts, missing paths and gate mutations are all detected', () => {
  const ledger = readJson(LEDGER_JSON);
  const baseAncestors = revList(LEDGER_BASE_COMMIT);
  const headAncestors = revList('HEAD');

  // NC-1: flipping a PARTIAL row to FIXED_VERIFIED breaks the 66/4/0 counts.
  const flipped = structuredClone(ledger.rows);
  flipped.find((r) => r.id === 'W378-G2').status = 'FIXED_VERIFIED';
  assert.notDeepEqual(computeMatrix(flipped).counts, EXPECTED_COUNTS);
  const reverted = structuredClone(ledger.rows);
  reverted.find((r) => r.id === 'W350-R02-RESIDUAL').status = 'OPEN';
  assert.notDeepEqual(computeMatrix(reverted).counts, EXPECTED_COUNTS,
    'reverting W350-R02-RESIDUAL to OPEN must break the 66/4/0 matrix');
  const revertedG2 = structuredClone(ledger.rows);
  revertedG2.find((r) => r.id === 'W378-G2').status = 'FIXED_VERIFIED';
  assert.notDeepEqual(computeMatrix(revertedG2).counts, EXPECTED_COUNTS);
  const revertedSw = structuredClone(ledger.rows);
  revertedSw.find((r) => r.id === 'SW-357-F2').status = 'OPEN';
  assert.notDeepEqual(computeMatrix(revertedSw).counts, EXPECTED_COUNTS);

  // NC-1d: no current flip against the 6292561c follow-up-11 snapshot; the
  // historical 939638b0 delta is still exactly eleven flips, read from git;
  // one mutation makes that historical delta ten — the delta is load-bearing.
  const previousLedgerSnap = JSON.parse(git(['show', `${LEDGER_PREVIOUS_LEDGER_COMMIT}:${LEDGER_JSON}`]));
  const previousLedgerStatus = new Map(previousLedgerSnap.rows.map((r) => [r.id, r.status]));
  assert.deepEqual(ledger.rows.filter((r) => previousLedgerStatus.get(r.id) !== r.status), [],
    'no matrix flip at 580ab2c7 against the 6292561c snapshot');
  const previousSnapshot = JSON.parse(git(['show', `${LEDGER_PREVIOUS_SNAPSHOT_BASE}:${LEDGER_JSON}`]));
  const previousStatus = new Map(previousSnapshot.rows.map((r) => [r.id, r.status]));
  const delta = ledger.rows.filter((r) => previousStatus.get(r.id) !== r.status).map((r) => r.id).sort();
  assert.deepEqual(delta, ['SW-357-F2', 'V10-R02-F01', 'V10-R02-F02', 'V10-R02-F03', 'V10-R02-F04',
    'V10-R02-F06', 'V10-R02-F07', 'V10-R02-F08', 'V10-R02-F09', 'V10-R02-F10', 'W350-R02-RESIDUAL']);
  const driftedCurrent = structuredClone(ledger.rows);
  driftedCurrent.find((r) => r.id === 'SW-357-F2').status = 'OPEN';
  assert.equal(driftedCurrent.filter((r) => previousStatus.get(r.id) !== r.status).length, 10);

  // NC-2: the 9bc5ccd1 snapshot does not contain the current base (a later
  // commit is not an ancestor of an earlier snapshot). The ancestry predicate
  // distinguishes the current base from its ancestors.
  assert.ok(baseAncestors.has(LEDGER_BASE_COMMIT));
  assert.equal(revList(LEDGER_OLDER_BASE_COMMIT).has(LEDGER_BASE_COMMIT), false,
    'the current base is not an ancestor of the earlier 9bc5ccd1 snapshot');
  assert.equal(baseAncestors.has(LEDGER_PREVIOUS_BASE_COMMIT), true);
  assert.equal(headAncestors.has(LEDGER_BASE_COMMIT), true);

  // NC-3: a fake hash is not a commit.
  assert.equal(fullCommit('f'.repeat(40)), null);

  // NC-4: removing a fix commit from a FIXED_VERIFIED row is flagged.
  const broken = structuredClone(ledger.rows);
  broken.find((r) => r.id === 'V10-R02-F01').fixCommits = [];
  const problems = fixedArtifactProblems(broken);
  assert.ok(problems.some((p) => p.startsWith('V10-R02-F01: no fix commit')));
  const brokenDocs = structuredClone(ledger.rows);
  brokenDocs.find((r) => r.id === 'V10-R02-F01').verificationDocs = [];
  assert.ok(fixedArtifactProblems(brokenDocs).some((p) => p.startsWith('V10-R02-F01: no verification doc')));
  const brokenTests = structuredClone(ledger.rows);
  brokenTests.find((r) => r.id === 'W350-R02-RESIDUAL').verificationTests = [];
  assert.ok(fixedArtifactProblems(brokenTests).some((p) => p.startsWith('W350-R02-RESIDUAL: no verification test')));

  // NC-5: a nonexistent evidence path is rejected (not silently accepted).
  assert.throws(() => assertRepoFile('docs/implementation/__w632_missing__.md', 'NC-5'), /missing evidence file/);

  // NC-6: a gate count contradiction is detectable from the source counts.
  const strict = readJson('reports/evidence/v10-r05-strict-nine-scenario-validation-2026-12-23.json');
  assert.equal(strict.report.counts.scenariosPassed === 8, false);
  assert.equal(strict.report.counts.scenariosPassed, 9);
  const w417 = readJson('reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json');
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

  // NC-7a: SW-632 records exactly the six audit inputs changed after the
  // SW-618 refresh (ledger MD/JSON/test + the three R05 evidence JSONs);
  // before equals the previous input pin, after equals current.
  const refresh = audit.inputPinRefreshW632;
  assert.ok(refresh, 'SW-632 input-pin refresh block present');
  assert.equal(refresh.changedInputs.length, 6);
  assert.equal(refresh.unchangedInputCount, 5);
  assert.deepEqual(refresh.changedInputs.map((c) => c.path).sort(), [
    'apps/local-runtime/test/v10-high-findings-ledger.test.js',
    'docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md',
    'reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json',
    'reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json',
    'reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json',
    'reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json',
  ]);
  const pins = new Map(audit.inputs.map((i) => [i.path, i]));
  const refreshFinal = audit.inputPinRefreshW678Final;
  assert.ok(refreshFinal, 'W678Final input-pin refresh block present');
  assert.equal(refreshFinal.changedInputs.length, 3);
  assert.equal(refreshFinal.unchangedInputCount, 8);
  const refreshMarket = audit.inputPinRefreshW678Marketplace;
  assert.ok(refreshMarket, 'W678Marketplace input-pin refresh block present');
  assert.equal(refreshMarket.changedInputs.length, 3);
  assert.equal(refreshMarket.unchangedInputCount, 8);
  const refreshVanthor = audit.inputPinRefreshW678VanthorRebrand;
  assert.ok(refreshVanthor, 'W678VanthorRebrand input-pin refresh block present');
  assert.equal(refreshVanthor.changedInputs.length, 3);
  assert.equal(refreshVanthor.unchangedInputCount, 8);
  const refreshWave2 = audit.inputPinRefreshW678VanthorWave2;
  assert.ok(refreshWave2, 'W678VanthorWave2 input-pin refresh block present');
  assert.equal(refreshWave2.changedInputs.length, 3);
  assert.equal(refreshWave2.unchangedInputCount, 8);
  const refreshWave3 = audit.inputPinRefreshW678VanthorWave3;
  assert.ok(refreshWave3, 'W678VanthorWave3 input-pin refresh block present');
  assert.equal(refreshWave3.changedInputs.length, 3);
  assert.equal(refreshWave3.unchangedInputCount, 8);
  const refreshB2 = audit.inputPinRefreshW678B2Routing;
  assert.ok(refreshB2, 'W678B2Routing input-pin refresh block present');
  assert.equal(refreshB2.changedInputs.length, 3);
  assert.equal(refreshB2.unchangedInputCount, 8);
  const refreshB2Updates = audit.inputPinRefreshW678B2UpdatesPlan;
  assert.ok(refreshB2Updates, 'W678B2UpdatesPlan input-pin refresh block present');
  assert.equal(refreshB2Updates.changedInputs.length, 3);
  assert.equal(refreshB2Updates.unchangedInputCount, 8);
  const refreshB1Schedule = audit.inputPinRefreshW678B1Schedule;
  assert.ok(refreshB1Schedule, 'W678B1Schedule input-pin refresh block present');
  assert.equal(refreshB1Schedule.changedInputs.length, 3);
  assert.equal(refreshB1Schedule.unchangedInputCount, 8);
  const refreshB1History = audit.inputPinRefreshW678B1History;
  assert.ok(refreshB1History, 'W678B1History input-pin refresh block present');
  assert.equal(refreshB1History.changedInputs.length, 3);
  assert.equal(refreshB1History.unchangedInputCount, 8);
  const refreshB4Reliability = audit.inputPinRefreshW678B4Reliability;
  assert.ok(refreshB4Reliability, 'W678B4Reliability input-pin refresh block present');
  assert.equal(refreshB4Reliability.changedInputs.length, 3);
  assert.equal(refreshB4Reliability.unchangedInputCount, 8);
  const refreshB3AutoTeam = audit.inputPinRefreshW678B3AutoTeam;
  assert.ok(refreshB3AutoTeam, 'W678B3AutoTeam input-pin refresh block present');
  assert.equal(refreshB3AutoTeam.changedInputs.length, 3);
  assert.equal(refreshB3AutoTeam.unchangedInputCount, 8);
  const refreshC1Governance = audit.inputPinRefreshW678C1Governance;
  assert.ok(refreshC1Governance, 'W678C1Governance input-pin refresh block present');
  assert.equal(refreshC1Governance.changedInputs.length, 3);
  assert.equal(refreshC1Governance.unchangedInputCount, 8);
  const refreshC3ContextGovernance = audit.inputPinRefreshW678C3ContextGovernance;
  assert.ok(refreshC3ContextGovernance, 'W678C3ContextGovernance input-pin refresh block present');
  assert.equal(refreshC3ContextGovernance.changedInputs.length, 3);
  assert.equal(refreshC3ContextGovernance.unchangedInputCount, 8);
  const refreshC4Recovery = audit.inputPinRefreshW678C4Recovery;
  assert.ok(refreshC4Recovery, 'W678C4Recovery input-pin refresh block present');
  assert.equal(refreshC4Recovery.changedInputs.length, 3);
  assert.equal(refreshC4Recovery.unchangedInputCount, 8);
  const refreshE4OwnerReadiness = audit.inputPinRefreshW678E4OwnerReadiness;
  assert.ok(refreshE4OwnerReadiness, 'W678E4OwnerReadiness input-pin refresh block present');
  assert.equal(refreshE4OwnerReadiness.changedInputs.length, 3);
  assert.equal(refreshE4OwnerReadiness.unchangedInputCount, 8);
  const refreshB1RunNow = audit.inputPinRefreshW678B1RunNow;
  assert.ok(refreshB1RunNow, 'W678B1RunNow input-pin refresh block present');
  assert.equal(refreshB1RunNow.changedInputs.length, 3);
  assert.equal(refreshB1RunNow.unchangedInputCount, 8);
  const refreshW740Review = audit.inputPinRefreshW678W740Review;
  assert.ok(refreshW740Review, 'W678W740Review input-pin refresh block present');
  assert.equal(refreshW740Review.changedInputs.length, 3);
  assert.equal(refreshW740Review.unchangedInputCount, 8);
  const refreshB1RunNowApproval = audit.inputPinRefreshW678B1RunNowApproval;
  assert.ok(refreshB1RunNowApproval, 'W678B1RunNowApproval input-pin refresh block present');
  assert.equal(refreshB1RunNowApproval.changedInputs.length, 3);
  assert.equal(refreshB1RunNowApproval.unchangedInputCount, 8);
  const refreshW743ApprovalReview = audit.inputPinRefreshW678W743ApprovalReview;
  assert.ok(refreshW743ApprovalReview, 'W678W743ApprovalReview input-pin refresh block present');
  assert.equal(refreshW743ApprovalReview.changedInputs.length, 3);
  assert.equal(refreshW743ApprovalReview.unchangedInputCount, 8);
  const refreshW745OwnerHardening = audit.inputPinRefreshW678W745OwnerHardening;
  assert.ok(refreshW745OwnerHardening, 'W678W745OwnerHardening input-pin refresh block present');
  assert.equal(refreshW745OwnerHardening.changedInputs.length, 3);
  assert.equal(refreshW745OwnerHardening.unchangedInputCount, 8);
  const refreshSteerIntegration = audit.inputPinRefreshW678SteerIntegration;
  assert.ok(refreshSteerIntegration, 'W678SteerIntegration input-pin refresh block present');
  assert.equal(refreshSteerIntegration.changedInputs.length, 3);
  assert.equal(refreshSteerIntegration.unchangedInputCount, 8);
  const refreshW772W775P0Fixes = audit.inputPinRefreshW678W772W775P0Fixes;
  assert.ok(refreshW772W775P0Fixes, 'W678W772W775P0Fixes input-pin refresh block present');
  assert.equal(refreshW772W775P0Fixes.changedInputs.length, 3);
  assert.equal(refreshW772W775P0Fixes.unchangedInputCount, 8);
  const refreshFinal9ec22706 = audit.inputPinRefreshW678Final9ec22706;
  assert.ok(refreshFinal9ec22706, 'W678Final9ec22706 input-pin refresh block present');
  assert.equal(refreshFinal9ec22706.changedInputs.length, 3);
  assert.equal(refreshFinal9ec22706.unchangedInputCount, 8);
  const refreshRound230 = audit.inputPinRefreshW678Round230;
  assert.ok(refreshRound230, 'W678Round230 input-pin refresh block present');
  assert.equal(refreshRound230.changedInputs.length, 3);
  assert.equal(refreshRound230.unchangedInputCount, 8);
  const refreshRound230Final = audit.inputPinRefreshW678Round230Final;
  assert.ok(refreshRound230Final, 'W678Round230Final input-pin refresh block present');
  assert.equal(refreshRound230Final.changedInputs.length, 3);
  assert.equal(refreshRound230Final.unchangedInputCount, 8);
  const refreshRound230LineFix = audit.inputPinRefreshW678Round230LineFix;
  assert.ok(refreshRound230LineFix, 'W678Round230LineFix input-pin refresh block present');
  assert.equal(refreshRound230LineFix.changedInputs.length, 3);
  assert.equal(refreshRound230LineFix.unchangedInputCount, 8);
  const refreshRound231 = audit.inputPinRefreshW678Round231;
  assert.ok(refreshRound231, 'W678Round231 input-pin refresh block present');
  assert.equal(refreshRound231.changedInputs.length, 3);
  assert.equal(refreshRound231.unchangedInputCount, 8);
  const refreshRound232 = audit.inputPinRefreshW678Round232;
  assert.ok(refreshRound232, 'W678Round232 input-pin refresh block present');
  assert.equal(refreshRound232.changedInputs.length, 3);
  assert.equal(refreshRound232.unchangedInputCount, 8);
  const refreshRound233 = audit.inputPinRefreshW678Round233;
  assert.ok(refreshRound233, 'W678Round233 input-pin refresh block present');
  assert.equal(refreshRound233.changedInputs.length, 3);
  assert.equal(refreshRound233.unchangedInputCount, 8);
  const refreshRound234 = audit.inputPinRefreshW678Round234;
  assert.ok(refreshRound234, 'W678Round234 input-pin refresh block present');
  assert.equal(refreshRound234.changedInputs.length, 3);
  assert.equal(refreshRound234.unchangedInputCount, 8);
  const refreshRound235 = audit.inputPinRefreshW678Round235;
  assert.ok(refreshRound235, 'W678Round235 input-pin refresh block present');
  assert.equal(refreshRound235.changedInputs.length, 3);
  assert.equal(refreshRound235.unchangedInputCount, 8);
  const refreshRound236 = audit.inputPinRefreshW678Round236;
  assert.ok(refreshRound236, 'W678Round236 input-pin refresh block present');
  assert.equal(refreshRound236.changedInputs.length, 3);
  assert.equal(refreshRound236.unchangedInputCount, 8);
  const refreshRound237 = audit.inputPinRefreshW678Round237;
  assert.ok(refreshRound237, 'W678Round237 input-pin refresh block present');
  assert.equal(refreshRound237.changedInputs.length, 3);
  assert.equal(refreshRound237.unchangedInputCount, 8);
  const refreshRound238 = audit.inputPinRefreshW678Round238;
  assert.ok(refreshRound238, 'W678Round238 input-pin refresh block present');
  assert.equal(refreshRound238.changedInputs.length, 3);
  assert.equal(refreshRound238.unchangedInputCount, 8);
  const refreshRound239 = audit.inputPinRefreshW678Round239;
  assert.ok(refreshRound239, 'W678Round239 input-pin refresh block present');
  assert.equal(refreshRound239.changedInputs.length, 3);
  assert.equal(refreshRound239.unchangedInputCount, 8);
  const refreshRound240 = audit.inputPinRefreshW678Round240;
  assert.ok(refreshRound240, 'W678Round240 input-pin refresh block present');
  assert.equal(refreshRound240.changedInputs.length, 3);
  assert.equal(refreshRound240.unchangedInputCount, 8);
  const refreshRound241 = audit.inputPinRefreshW678Round241;
  assert.ok(refreshRound241, 'W678Round241 input-pin refresh block present');
  assert.equal(refreshRound241.changedInputs.length, 3);
  assert.equal(refreshRound241.unchangedInputCount, 8);
  const refreshRound242 = audit.inputPinRefreshW678Round242;
  assert.ok(refreshRound242, 'W678Round242 input-pin refresh block present');
  assert.equal(refreshRound242.changedInputs.length, 3);
  assert.equal(refreshRound242.unchangedInputCount, 8);
  const refreshRound244 = audit.inputPinRefreshW678Round244;
  assert.ok(refreshRound244, 'W678Round244 input-pin refresh block present');
  assert.equal(refreshRound244.changedInputs.length, 3);
  assert.equal(refreshRound244.unchangedInputCount, 8);
  const refreshRound245 = audit.inputPinRefreshW678Round245;
  assert.ok(refreshRound245, 'W678Round245 input-pin refresh block present');
  assert.equal(refreshRound245.changedInputs.length, 3);
  assert.equal(refreshRound245.unchangedInputCount, 8);
  const refreshRound247 = audit.inputPinRefreshW678Round247;
  assert.ok(refreshRound247, 'W678Round247 input-pin refresh block present');
  assert.equal(refreshRound247.changedInputs.length, 3);
  assert.equal(refreshRound247.unchangedInputCount, 8);
  const refreshRound249 = audit.inputPinRefreshW678Round249;
  assert.ok(refreshRound249, 'W678Round249 input-pin refresh block present');
  assert.equal(refreshRound249.changedInputs.length, 3);
  assert.equal(refreshRound249.unchangedInputCount, 8);
  const refreshRound250 = audit.inputPinRefreshW678Round250;
  assert.ok(refreshRound250, 'W678Round250 input-pin refresh block present');
  assert.equal(refreshRound250.changedInputs.length, 3);
  assert.equal(refreshRound250.unchangedInputCount, 8);
  const refreshRound251 = audit.inputPinRefreshW678Round251;
  assert.ok(refreshRound251, 'W678Round251 input-pin refresh block present');
  assert.equal(refreshRound251.changedInputs.length, 3);
  assert.equal(refreshRound251.unchangedInputCount, 8);
  const refreshRound252 = audit.inputPinRefreshW678Round252;
  assert.ok(refreshRound252, 'W678Round252 input-pin refresh block present');
  assert.equal(refreshRound252.changedInputs.length, 3);
  assert.equal(refreshRound252.unchangedInputCount, 8);
  for (const change of refresh.changedInputs) {
    // W678Final re-pinned the three R05 evidence inputs after the W632
    // snapshot: W632.after stays recorded as history and the W678Final block
    // carries the chain to the current pins.
    const superseded = refreshFinal.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, superseded ? superseded.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, superseded ? superseded.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
  }
  for (const change of refreshFinal.changedInputs) {
    // W678Marketplace re-pinned the three R05 evidence inputs after the
    // W678Final snapshot: W678Final.after stays recorded as history and the
    // W678Marketplace block carries the chain to the current pins.
    const supersededByMarket = refreshMarket.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByMarket ? supersededByMarket.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByMarket ? supersededByMarket.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refresh.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Final path must follow the W632 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshMarket.changedInputs) {
    // W678VanthorRebrand re-pinned the three R05 evidence inputs after the
    // W678Marketplace snapshot: W678Marketplace.after stays recorded as history
    // and the W678VanthorRebrand block carries the chain to the current pins.
    const supersededByVanthor = refreshVanthor.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByVanthor ? supersededByVanthor.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByVanthor ? supersededByVanthor.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshFinal.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Marketplace path must follow the W678Final pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshVanthor.changedInputs) {
    // W678VanthorWave2 re-pinned the three R05 evidence inputs after the
    // W678VanthorRebrand snapshot; the previous block's after stays as history.
    const supersededByWave2 = refreshWave2.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByWave2 ? supersededByWave2.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByWave2 ? supersededByWave2.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshMarket.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678VanthorRebrand path must follow the W678Marketplace pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshWave2.changedInputs) {
    // W678VanthorWave3 re-pinned the three R05 evidence inputs after the
    // W678VanthorWave2 snapshot; W678VanthorWave2.after stays as history.
    const supersededByWave3 = refreshWave3.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByWave3 ? supersededByWave3.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByWave3 ? supersededByWave3.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshVanthor.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678VanthorWave2 path must follow the W678VanthorRebrand pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshWave3.changedInputs) {
    // W678B2Routing re-pinned the three R05 evidence inputs after w727 added an
    // app.js line; W678VanthorWave3.after stays recorded as history.
    const supersededByB2 = refreshB2.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByB2 ? supersededByB2.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByB2 ? supersededByB2.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshWave2.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678VanthorWave3 path must follow the W678VanthorWave2 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshB2.changedInputs) {
    // W678B2UpdatesPlan re-pinned the three R05 evidence inputs after w728 added
    // an app.js line; W678B2Routing.after stays recorded as history.
    const supersededByUpdates = refreshB2Updates.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByUpdates ? supersededByUpdates.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByUpdates ? supersededByUpdates.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshWave3.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678B2Routing path must follow the W678VanthorWave3 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshB2Updates.changedInputs) {
    // W678B1Schedule re-pinned the three R05 evidence inputs after w729 added
    // two app.js lines; W678B2UpdatesPlan.after stays recorded as history.
    const supersededByB1 = refreshB1Schedule.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByB1 ? supersededByB1.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByB1 ? supersededByB1.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshB2.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678B2UpdatesPlan path must follow the W678B2Routing pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshB1Schedule.changedInputs) {
    // W678B1History re-pinned the three R05 evidence inputs after w730 made
    // same-line app.js edits; W678B1Schedule.after stays recorded as history.
    const supersededByB1History = refreshB1History.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByB1History ? supersededByB1History.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByB1History ? supersededByB1History.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshB2Updates.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678B1Schedule path must follow the W678B2UpdatesPlan pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshB1History.changedInputs) {
    // W678B4Reliability re-pinned the three R05 evidence inputs after w731 made
    // same-line app.js edits; W678B1History.after stays recorded as history.
    const supersededByB4 = refreshB4Reliability.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByB4 ? supersededByB4.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByB4 ? supersededByB4.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshB1Schedule.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678B1History path must follow the W678B1Schedule pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshB4Reliability.changedInputs) {
    // W678B3AutoTeam re-pinned the three R05 evidence inputs after w732 made
    // same-line app.js edits; W678B4Reliability.after stays recorded as history.
    const supersededByB3 = refreshB3AutoTeam.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByB3 ? supersededByB3.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByB3 ? supersededByB3.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshB1History.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678B4Reliability path must follow the W678B1History pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshB3AutoTeam.changedInputs) {
    // W678C1Governance re-pinned the three R05 evidence inputs after w733 made
    // same-line app.js edits; W678B3AutoTeam.after stays recorded as history.
    const supersededByC1 = refreshC1Governance.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByC1 ? supersededByC1.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByC1 ? supersededByC1.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshB4Reliability.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678B3AutoTeam path must follow the W678B4Reliability pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshC1Governance.changedInputs) {
    // W678C3ContextGovernance re-pinned the three R05 evidence inputs after w734
    // made same-line app.js edits; W678C1Governance.after stays as history.
    const supersededByC3 = refreshC3ContextGovernance.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByC3 ? supersededByC3.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByC3 ? supersededByC3.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshB3AutoTeam.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678C1Governance path must follow the W678B3AutoTeam pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshC3ContextGovernance.changedInputs) {
    // W678C4Recovery re-pinned the three R05 evidence inputs after w736 made
    // same-line app.js edits; W678C3ContextGovernance.after stays as history.
    const supersededByC4 = refreshC4Recovery.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByC4 ? supersededByC4.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByC4 ? supersededByC4.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshC1Governance.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678C3ContextGovernance path must follow the W678C1Governance pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshC4Recovery.changedInputs) {
    // W678E4OwnerReadiness re-pinned the three R05 evidence inputs after w737
    // made same-line app.js edits; W678C4Recovery.after stays as history.
    const supersededByE4 = refreshE4OwnerReadiness.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByE4 ? supersededByE4.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByE4 ? supersededByE4.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshC3ContextGovernance.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678C4Recovery path must follow the W678C3ContextGovernance pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshE4OwnerReadiness.changedInputs) {
    // W678B1RunNow re-pinned the three R05 evidence inputs after w738 made
    // same-line app.js edits; W678E4OwnerReadiness.after stays as history.
    const supersededByRunNow = refreshB1RunNow.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRunNow ? supersededByRunNow.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRunNow ? supersededByRunNow.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshC4Recovery.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678E4OwnerReadiness path must follow the W678C4Recovery pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshB1RunNow.changedInputs) {
    // W678W740Review re-pinned the three R05 evidence inputs after w740 made
    // same-line app.js edits; W678B1RunNow.after stays as history.
    const supersededByW740 = refreshW740Review.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByW740 ? supersededByW740.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByW740 ? supersededByW740.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshE4OwnerReadiness.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678B1RunNow path must follow the W678E4OwnerReadiness pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshW740Review.changedInputs) {
    // W678B1RunNowApproval re-pinned the three R05 evidence inputs after w741
    // made same-line app.js edits; W678W740Review.after stays as history.
    const supersededByRunNowApproval = refreshB1RunNowApproval.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRunNowApproval ? supersededByRunNowApproval.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRunNowApproval ? supersededByRunNowApproval.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshB1RunNow.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678W740Review path must follow the W678B1RunNow pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshB1RunNowApproval.changedInputs) {
    // W678W743ApprovalReview re-pinned the three R05 evidence inputs after w743
    // made same-line app.js edits; W678B1RunNowApproval.after stays as history.
    const supersededByW743 = refreshW743ApprovalReview.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByW743 ? supersededByW743.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByW743 ? supersededByW743.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshW740Review.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678B1RunNowApproval path must follow the W678W740Review pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshW743ApprovalReview.changedInputs) {
    // W678W745OwnerHardening re-pinned the three R05 evidence inputs after w745
    // made same-line app.js edits; W678W743ApprovalReview.after stays as history.
    const supersededByW745 = refreshW745OwnerHardening.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByW745 ? supersededByW745.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByW745 ? supersededByW745.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshB1RunNowApproval.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678W743ApprovalReview path must follow the W678B1RunNowApproval pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshW745OwnerHardening.changedInputs) {
    // W678SteerIntegration re-pinned the three R05 evidence inputs after the
    // STEER integration moved app.js; W678W745OwnerHardening.after stays as history.
    const supersededBySteer = refreshSteerIntegration.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededBySteer ? supersededBySteer.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededBySteer ? supersededBySteer.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshW743ApprovalReview.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678W745OwnerHardening path must follow the W678W743ApprovalReview pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshSteerIntegration.changedInputs) {
    // W678W772W775P0Fixes re-pinned the three R05 evidence inputs after the
    // MASTER DIRECTIVE head moved app.js; W678SteerIntegration.after stays as history.
    const supersededByP0 = refreshW772W775P0Fixes.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByP0 ? supersededByP0.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByP0 ? supersededByP0.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshW745OwnerHardening.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678SteerIntegration path must follow the W678W745OwnerHardening pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshW772W775P0Fixes.changedInputs) {
    // W678Final9ec22706 re-pinned the three R05 evidence inputs after 9ec22706
    // moved app.js; W678W772W775P0Fixes.after stays as history.
    const supersededByFinal9ec = refreshFinal9ec22706.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByFinal9ec ? supersededByFinal9ec.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByFinal9ec ? supersededByFinal9ec.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshSteerIntegration.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678W772W775P0Fixes path must follow the W678SteerIntegration pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshFinal9ec22706.changedInputs) {
    // W678Round230 re-pinned the three R05 evidence inputs after 0137617d moved
    // app.js; W678Final9ec22706.after stays as history.
    const supersededByRound230 = refreshRound230.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound230 ? supersededByRound230.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound230 ? supersededByRound230.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshW772W775P0Fixes.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Final9ec22706 path must follow the W678W772W775P0Fixes pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound230.changedInputs) {
    // W678Round230Final re-pinned the three R05 evidence inputs after f5cc7598
    // moved app.js; W678Round230.after stays as history.
    const supersededByRound230Final = refreshRound230Final.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound230Final ? supersededByRound230Final.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound230Final ? supersededByRound230Final.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshFinal9ec22706.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round230 path must follow the W678Final9ec22706 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound230Final.changedInputs) {
    // W678Round230LineFix re-pinned the three R05 evidence inputs after the
    // lead L4 line-fix commit 6081f6ad shortened app.js by one line.
    const supersededByLineFix = refreshRound230LineFix.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByLineFix ? supersededByLineFix.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByLineFix ? supersededByLineFix.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound230.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round230Final path must follow the W678Round230 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound230LineFix.changedInputs) {
    // W678Round231 re-pinned the three R05 evidence inputs after w801 moved app.js
    // from 16498 to 14979 lines; W678Round230LineFix.after stays as history.
    const supersededByRound231 = refreshRound231.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound231 ? supersededByRound231.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound231 ? supersededByRound231.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound230Final.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round230LineFix path must follow the W678Round230Final pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound231.changedInputs) {
    // W678Round232 re-pinned the three R05 evidence inputs after w805 moved app.js
    // from 16410 to 14979 lines; W678Round231.after stays as history.
    const supersededByRound232 = refreshRound232.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound232 ? supersededByRound232.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound232 ? supersededByRound232.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound230LineFix.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round231 path must follow the W678Round230LineFix pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound232.changedInputs) {
    // W678Round233 re-pinned the three R05 evidence inputs after w808 moved app.js
    // bytes/sha at unchanged 14979 lines; W678Round232.after stays as history.
    const supersededByRound233 = refreshRound233.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound233 ? supersededByRound233.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound233 ? supersededByRound233.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound231.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round232 path must follow the W678Round231 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound233.changedInputs) {
    // W678Round234 re-pinned the three R05 evidence inputs after w815 moved app.js
    // from 16459 to 14979 lines; W678Round233.after stays as history.
    const supersededByRound234 = refreshRound234.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound234 ? supersededByRound234.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound234 ? supersededByRound234.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound232.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round233 path must follow the W678Round232 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound234.changedInputs) {
    // W678Round235 re-pinned the three R05 evidence inputs after w817 moved app.js
    // from 16381 to 14979 lines; W678Round234.after stays as history.
    const supersededByRound235 = refreshRound235.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound235 ? supersededByRound235.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound235 ? supersededByRound235.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound233.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round234 path must follow the W678Round233 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound235.changedInputs) {
    // W678Round236 re-pinned the three R05 evidence inputs after w822 moved app.js
    // from 16332 to 14979 lines; W678Round235.after stays as history.
    const supersededByRound236 = refreshRound236.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound236 ? supersededByRound236.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound236 ? supersededByRound236.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound234.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round235 path must follow the W678Round234 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound236.changedInputs) {
    // W678Round237 re-pinned the three R05 evidence inputs after 031c7ff6
    // changed app.js bytes/sha and v3-client; W678Round236.after stays as history.
    const supersededByRound237 = refreshRound237.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound237 ? supersededByRound237.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound237 ? supersededByRound237.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound235.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round236 path must follow the W678Round235 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound237.changedInputs) {
    // W678Round238 re-pinned the three R05 evidence inputs after 9d9bf367
    // moved app.js to 14979 lines / 935036 bytes / 9c6d6823; W678Round237.after stays as history.
    const supersededByRound238 = refreshRound238.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound238 ? supersededByRound238.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound238 ? supersededByRound238.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound236.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round237 path must follow the W678Round236 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound238.changedInputs) {
    // W678Round239 re-pinned the three R05 evidence inputs after d52bef2f
    // changed app.js bytes/sha and v3-client; W678Round238.after stays as history.
    const supersededByRound239 = refreshRound239.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound239 ? supersededByRound239.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound239 ? supersededByRound239.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound237.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round238 path must follow the W678Round237 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound239.changedInputs) {
    // W678Round240 re-pinned the three R05 evidence inputs after 91e14712
    // changed app.js bytes/sha; W678Round239.after stays as history.
    const supersededByRound240 = refreshRound240.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound240 ? supersededByRound240.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound240 ? supersededByRound240.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound238.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round239 path must follow the W678Round238 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound240.changedInputs) {
    // W678Round241 re-pinned the three R05 evidence inputs after 0e340dc4
    // changed app.js bytes/sha and v3-client; W678Round240.after stays as history.
    const supersededByRound241 = refreshRound241.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound241 ? supersededByRound241.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound241 ? supersededByRound241.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound239.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round240 path must follow the W678Round239 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound241.changedInputs) {
    // W678Round242 re-pinned the three R05 evidence inputs after 74f9313e
    // changed app.js bytes/sha and v3-client; W678Round241.after stays as history.
    const supersededByRound242 = refreshRound242.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound242 ? supersededByRound242.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound242 ? supersededByRound242.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound240.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round241 path must follow the W678Round240 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound242.changedInputs) {
    // W678Round244 re-pinned the three R05 evidence inputs after 959fce69
    // moved app.js to 14979 lines / 911521 bytes / c0666296; W678Round242.after stays as history.
    const supersededByRound244 = refreshRound244.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound244 ? supersededByRound244.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound244 ? supersededByRound244.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound241.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round242 path must follow the W678Round241 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound244.changedInputs) {
    // W678Round245 re-pinned the three R05 evidence inputs after 720e5681
    // changed app.js bytes/sha to 935036 / 866de49e at unchanged 14979 lines.
    const supersededByRound245 = refreshRound245.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound245 ? supersededByRound245.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound245 ? supersededByRound245.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound242.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round244 path must follow the W678Round242 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound245.changedInputs) {
    // W678Round247 re-pinned the three R05 evidence inputs after 75f09292
    // changed app.js bytes/sha to 911795 / f2b73cd7 at unchanged 14979 lines.
    const supersededByRound247 = refreshRound247.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound247 ? supersededByRound247.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound247 ? supersededByRound247.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound244.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round245 path must follow the W678Round244 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound247.changedInputs) {
    // W678Round249 re-pinned the three R05 evidence inputs after 4b8ef9ad
    // changed app.js bytes/sha to 935036 / d064b2e7 at unchanged 14979 lines.
    const supersededByRound249 = refreshRound249.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound249 ? supersededByRound249.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound249 ? supersededByRound249.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound245.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round247 path must follow the W678Round245 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound249.changedInputs) {
    // W678Round250 re-pinned the three R05 evidence inputs after df76392a
    // moved app.js to 14979 lines / 935036 bytes / 0ac35a70.
    const supersededByRound250 = refreshRound250.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound250 ? supersededByRound250.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound250 ? supersededByRound250.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound247.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round249 path must follow the W678Round247 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound250.changedInputs) {
    // W678Round251 re-pinned the three R05 evidence inputs after 43b5aa44
    // moved app.js to 14979 lines / 935036 bytes / 7954a9b1 and changed v3-client/style.
    const supersededByRound251 = refreshRound251.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound251 ? supersededByRound251.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound251 ? supersededByRound251.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound249.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round250 path must follow the W678Round249 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound251.changedInputs) {
    // W678Round252 re-pinned the three R05 evidence inputs after af45d3b9
    // moved app.js to 14979 lines / 935036 bytes / 799f02fb and changed v3-client/style.
    const supersededByRound252 = refreshRound252.changedInputs.find((c) => c.path === change.path);
    assert.equal(change.after.bytes, supersededByRound252 ? supersededByRound252.before.bytes : pins.get(change.path).bytes);
    assert.equal(change.after.sha256, supersededByRound252 ? supersededByRound252.before.sha256 : pins.get(change.path).sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound250.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round251 path must follow the W678Round250 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  for (const change of refreshRound252.changedInputs) {
    assert.equal(pins.get(change.path).bytes, change.after.bytes);
    assert.equal(pins.get(change.path).sha256, change.after.sha256);
    assert.notEqual(change.after.sha256, change.before.sha256, `${change.path}: digest changed`);
    assert.notEqual(change.after.bytes, change.before.bytes, `${change.path}: byte length changed`);
    const prior = refreshRound251.changedInputs.find((c) => c.path === change.path);
    assert.ok(prior, `${change.path}: W678Round252 path must follow the W678Round251 pin`);
    assert.equal(change.before.sha256, prior.after.sha256);
    assert.equal(change.before.bytes, prior.after.bytes);
  }
  assert.equal(pins.size, 11, 'the 11 input pins have distinct paths');
  assert.equal(audit.inputs.length - refresh.changedInputs.length, 5);

  const snap = refresh.ledgerSnapshot;
  assert.equal(snap.baseCommit, LEDGER_BASE_COMMIT);
  assert.equal(snap.previousBaseCommit, LEDGER_PREVIOUS_BASE_COMMIT);
  assert.equal(snap.rows, 70);
  assert.deepEqual(snap.byStatus,
    { FIXED_VERIFIED: 66, PARTIAL: 4, OPEN: 0, STALE_EVIDENCE: 0, UNQUALIFIED: 0 });
  assert.equal(snap.flips.length, 0);
  assert.deepEqual(snap.activeLanes, []);

  const sa = refresh.snapshotAudit;
  assert.equal(sa.jsonDistinct40HexTokens, 180);
  assert.equal(sa.markdownDistinctCommitTokens, 364);
  assert.equal(sa.distinctCitedCommits, 364);
  assert.equal(sa.pathReferences, 1264);
  assert.equal(sa.distinctPaths, 292);
  assert.equal(sa.distinctVerificationTestFiles, 100);
  assert.equal(sa.caveatedRows, 9);
  assert.equal(sa.allCitedCommitsAncestorOfBase, true);
  assert.equal(sa.allCitedCommitsAncestorOfHead, true);
  assert.deepEqual(sa.digestPrefixes, Object.keys(DOCUMENTED_DIGEST_PREFIXES).sort());

  // Historical refresh blocks are preserved (w618 is the most recent prior one).
  assert.ok(audit.inputPinRefreshW618, 'SW-618 input-pin refresh block preserved');
  assert.equal(audit.inputPinRefreshW618.changedInputs.length, 6);
  assert.ok(audit.inputPinRefreshW600, 'SW-600 input-pin refresh block preserved');
  assert.equal(audit.inputPinRefreshW600.changedInputs.length, 3);
  assert.ok(audit.inputPinRefreshW552, 'SW-552 input-pin refresh block preserved');
  assert.equal(audit.inputPinRefreshW552.changedInputs.length, 3);
  assert.ok(audit.inputPinRefreshW547, 'SW-547 input-pin refresh block preserved');

  // NC-7c: a mutated pin digest no longer matches the file.
  const mutatedPin = { ...audit.inputs[0], sha256: '0'.repeat(64) };
  assert.notEqual(createSha256(readFileSync(resolve(REPO_ROOT, mutatedPin.path))), mutatedPin.sha256,
    'NC-7c: a mutated pin digest is detected');
  // NC-7d: newFilesSha256 records the current hashes of the edited validation
  // test, the audit doc and the handoff docs.
  for (const [path, sha256] of Object.entries(audit.newFilesSha256)) {
    assert.equal(createSha256(readFileSync(resolve(REPO_ROOT, path))), sha256,
      `${path}: newFilesSha256 must match the current file`);
  }
});

function createSha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
