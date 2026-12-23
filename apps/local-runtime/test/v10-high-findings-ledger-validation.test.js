// V7.1 P0-12 / R05 — independent read-only validation of the V10 HIGH/MEDIUM
// findings remediation ledger, refreshed for the SW-492 follow-up 4 snapshot
// (ledger base 5085e4bf; merged at main 88631d50) and the SW-498 pin refresh.
//
// SCOPE: validation only. This file does not edit the ledger, the ledger
// evidence JSON, the ledger consistency test, or any product source. It
// independently re-derives the counts, checks every cited commit is an ancestor
// of BOTH the ledger's pinned base (5085e4bf) and HEAD, checks every evidence
// path and every Markdown anchor resolves, checks the FIXED_VERIFIED artifact
// contract, and checks the gate numbers against the source evidence JSON (not
// against the ledger's own claims).
//
// History: SW-490 audited the prior 69-row snapshot (base 3dd1b201) at HEAD
// 15c40a36 and recorded four accuracy findings. SW-492 (9c98abd5, merged
// 88631d50) refreshed the ledger to 70 rows (52/10/8; adds Medium OPEN
// W480-F1) and fixed all four, so this test now asserts the fixed state:
//   W490-F1 — R05 progression reads w400 (0/9) → w417 (1/9: duplicate_events)
//             → w436 → w442 (3/9: process_loss_during_write,
//             network_interruption, disk_pressure); no w417 (2/9) remains.
//   W490-F2 — w474/w480/w481/w485 are recorded at 5085e4bf, w481's independent
//             PASS is cited for SW-395-F01, new Medium OPEN row W480-F1 and
//             Low note W480-F2 exist, and the active lanes are the seven at
//             5085e4bf (w484, w488, w489, w490, w491, w493, w494).
//   W490-F3 — V10-R02-F01 Markdown and JSON agree at 5085e4bf.
//   W490-F4 — W359-F1/F2/G1 carry the no-separate-independent-re-audit caveat.
// The original audit snapshot stays in reports/evidence/
// v7-high-findings-ledger-accuracy-audit-2026-12-23.json.
//
// SW-498/P0-12/R05 pin refresh (validation-only, 2026-12-23): after w488
// (timestamp fix), w496 (final app.js fingerprint refresh) and w492 (ledger
// follow-up 4) the audit's recorded input pins were stale. The audit JSON's
// `inputs` byte/SHA-256 pins were re-pinned to the current files (w417, w436,
// w480 evidence JSONs, the ledger MD/JSON, the ledger consistency test), the
// unchanged 5 still match, and counts/gate facts are re-derived from source.
// The negative controls (NC-1..NC-7) are unchanged.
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

// The refreshed ledger's pinned evidence base; the previous (SW-490) ledger
// base; the base assigned to the original SW-490 audit.
const LEDGER_BASE_COMMIT = '5085e4bf2a2d3c1d8e7092441c31045f333e27f1';
const LEDGER_PREVIOUS_BASE_COMMIT = '3dd1b201b4e85ed1c5ed2acfe805c7ecbdf0d126';
const AUDIT_BASE_COMMIT = '15c40a3648baa239cc86149607c90b345403703e';

const SEVERITIES = ['high', 'medium', 'low'];
const STATUSES = ['FIXED_VERIFIED', 'PARTIAL', 'OPEN', 'STALE_EVIDENCE', 'UNQUALIFIED'];
const SEVERITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low' };
const PATH_FIELDS = ['fixDocs', 'verificationDocs', 'verificationTests', 'relatedDocs', 'relatedTests'];

// Exact expected matrix: 70 rows · 52 FIXED_VERIFIED / 10 PARTIAL / 8 OPEN.
const EXPECTED_COUNTS = {
  high: { FIXED_VERIFIED: 16, PARTIAL: 7, OPEN: 2, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 25 },
  medium: { FIXED_VERIFIED: 34, PARTIAL: 3, OPEN: 6, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 43 },
  low: { FIXED_VERIFIED: 2, PARTIAL: 0, OPEN: 0, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 2 },
};

// Merges after the previous ledger snapshot (3dd1b201) that the refresh now
// records: all four are ancestors of the refreshed ledger base 5085e4bf and
// of HEAD (W490-F2 fixed).
const SINCE_PREVIOUS_SNAPSHOT = {
  w474: { tip: '3612c3a0481cdd72e4efa883f3fd760f12ef3f57', merge: '38743934838799f33c20fd43a1b1f1272d5c5899' },
  w480: { tip: 'f2889487d63488d0a92389a1a5b48a8b0bfbe30a', merge: '0a5d36fa0fc64fccfcb2c5cf3c7a999f4a76bb10' },
  w481: { tip: '64f85c05fe6343d9dace55d95ce4cc41d0741c20', merge: 'db72d6b4385bd1b6d09709f5642de8c39fe5012f' },
  w485: { tip: 'f4970391bfc5d61591c9ad7f62b104a78e02087b', merge: 'c4ae0957714a6cbb77cc618f365f7c60ceb2e3a1' },
};

// Commits after the refreshed ledger base 5085e4bf (the SW-492 ledger fix and
// its merge). They are ancestors of HEAD but NOT of the base — used for the
// ancestry negative control and to prove the ledger base is a real boundary.
const POST_BASE = {
  w492Fix: '9c98abd5ed722191d664a6a2220680b88cb4b66a',
  w492Merge: '88631d50806a1e7729da5533202d021463078bd8',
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

test('ledger JSON counts recompute exactly: 70 rows, 52 FIXED_VERIFIED / 10 PARTIAL / 8 OPEN; High 16/7/2, Medium 34/3/6, Low 2/0/0', () => {
  const ledger = readJson(LEDGER_JSON);
  assert.equal(ledger.rows.length, 70);
  assert.equal(ledger.matrix.total, 70);

  const computed = computeMatrix(ledger.rows);
  assert.deepEqual(computed.counts, EXPECTED_COUNTS);
  assert.deepEqual(ledger.matrix.counts, computed.counts);
  assert.deepEqual(ledger.matrix.byStatus, computed.byStatus);
  assert.deepEqual(ledger.matrix.bySeverity, computed.bySeverity);
  assert.deepEqual(ledger.matrix.bySource, computed.bySource);

  assert.equal(ledger.matrix.byStatus.FIXED_VERIFIED, 52);
  assert.equal(ledger.matrix.byStatus.PARTIAL, 10);
  assert.equal(ledger.matrix.byStatus.OPEN, 8);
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
  assert.match(md, /\*\*52 FIXED_VERIFIED\*\*, \*\*10 PARTIAL\*\*, \*\*8 OPEN\*\*/);
  const sourceLine = lines.find((l) => l.startsWith('Rows by source workstream:'));
  assert.ok(sourceLine, 'by-source line not found');
  const bySourceProse = Object.fromEntries([...sourceLine.matchAll(/(w\d+)=(\d+)/g)].map((m) => [m[1], Number(m[2])]));
  assert.deepEqual(bySourceProse, computed.bySource);

  // High OPEN/PARTIAL sets pinned in the narrative.
  const ids = (f) => ledger.rows.filter(f).map((r) => r.id).sort();
  assert.deepEqual(ids((r) => r.severity === 'high' && r.status === 'OPEN'), ['W350-R02-RESIDUAL', 'W378-G2']);
  assert.deepEqual(ids((r) => r.severity === 'high' && r.status === 'PARTIAL'), [
    'V10-R02-F01', 'V10-R02-F02', 'V10-R02-F03', 'V10-R02-F04', 'V10-R02-F06', 'V10-R02-F08', 'W378-G1',
  ]);
  assert.deepEqual(ids((r) => r.severity === 'medium' && r.status === 'OPEN'), [
    'SW-357-F2', 'W374-F2', 'W374-O1', 'W378-G3', 'W378-G4', 'W480-F1',
  ]);
  assert.deepEqual(ids((r) => r.severity === 'medium' && r.status === 'PARTIAL'), [
    'V10-R02-F07', 'V10-R02-F09', 'V10-R02-F10',
  ]);
  // W378: G1 PARTIAL (route+UI wired, facts missing); G2/G3/G4 OPEN; no update gate merged at base.
  const byId = new Map(ledger.rows.map((r) => [r.id, r]));
  assert.equal(byId.get('W378-G1').status, 'PARTIAL');
  for (const id of ['W378-G2', 'W378-G3', 'W378-G4']) assert.equal(byId.get(id).status, 'OPEN');
  assert.equal(byId.get('W378-G2').fixCommits.length, 0);

  // The one move since 3dd1b201 is the new Medium OPEN W480-F1 row (w480);
  // it is an addition, not a status flip, and by-source gains w480=1.
  const w480f1 = byId.get('W480-F1');
  assert.equal(w480f1.severity, 'medium');
  assert.equal(w480f1.status, 'OPEN');
  assert.equal(w480f1.sourceWorkstream, 'w480');
  assert.equal(w480f1.fixCommits.length, 0);
  assert.equal(ledger.matrix.bySource.w480, 1);
});

test('every cited commit exists and is an ancestor of the refreshed ledger base 5085e4bf AND of HEAD; the SW-490 audit stays historical', () => {
  const ledger = readJson(LEDGER_JSON);
  assert.equal(ledger.baseCommit, LEDGER_BASE_COMMIT);
  assert.equal(ledger.previousBaseCommit, LEDGER_PREVIOUS_BASE_COMMIT);

  const headAncestors = revList('HEAD');
  const baseAncestors = revList(LEDGER_BASE_COMMIT);
  assert.ok(headAncestors.has(LEDGER_BASE_COMMIT), 'ledger base must be an ancestor of HEAD');
  assert.ok(headAncestors.has(AUDIT_BASE_COMMIT), 'audit base 15c40a36 must remain an ancestor of HEAD');
  assert.ok(baseAncestors.has(AUDIT_BASE_COMMIT), 'audit base 15c40a36 must be an ancestor of the refreshed ledger base');
  assert.ok(baseAncestors.has(LEDGER_PREVIOUS_BASE_COMMIT), 'previous ledger base 3dd1b201 must be an ancestor of 5085e4bf');

  const cited = citedCommits();
  assert.equal(cited.jsonTokenCount, 98, '98 distinct 40-hex tokens in the ledger JSON');
  assert.equal(cited.mdTokenCount, 122, '122 distinct commit hex tokens in the ledger Markdown');
  assert.deepEqual(cited.digestTokens, ['4c07f7c6'],
    'the only non-commit hex token is the documented w417 report digest prefix 4c07f7c6…');
  assert.equal(cited.byFull.size, 120, '120 distinct cited commits after abbreviation resolution');
  const outsideBase = [];
  for (const [full, token] of cited.byFull) {
    assert.ok(headAncestors.has(full), `cited commit ${token} (${full}) is NOT an ancestor of HEAD`);
    if (!baseAncestors.has(full)) outsideBase.push(token);
  }
  // Only the documented post-snapshot w490 audit merge may be cited outside the
  // base. The ledger JSON and its matrix rows cite no post-base commit.
  assert.deepEqual(outsideBase.sort(), ['3d82d077'],
    'the only cited commit outside 5085e4bf is the documented post-snapshot w490 audit merge');
  assert.equal(readText(LEDGER_JSON).includes('3d82d077'), false, 'the ledger JSON cites no post-base commit');
  const ledgerMd = readText(LEDGER_MD);
  assert.match(ledgerMd, /w490 independent ledger accuracy audit merged at `3d82d077`/);
  assert.match(ledgerMd, /not an ancestor of `baseCommit`/);
  assert.match(ledgerMd, /w490 itself is not evidence for any status or count at this base/);

  // The SW-490 audit evidence JSON keeps its historical snapshot (69 rows at
  // ledger base 3dd1b201, assigned audit HEAD 15c40a36); its four findings were
  // fixed by SW-492, which is after the audit and after its ledger base.
  const audit = readJson(AUDIT_JSON);
  assert.equal(audit.ledgerBaseCommit, LEDGER_PREVIOUS_BASE_COMMIT);
  assert.equal(audit.baseCommit, AUDIT_BASE_COMMIT);
  assert.ok(headAncestors.has(audit.baseCommit), 'audit baseCommit must be an ancestor of HEAD');
  assert.equal(audit.counts.rows, 69, 'the SW-490 audit preserves its 69-row snapshot');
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
  assert.equal(referenceCount, 768, '768 path references across 70 rows (incl. evidence files)');
  assert.equal(allPaths.size, 199, '199 distinct evidence paths');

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

test('FIXED_VERIFIED artifact contract: 52 rows have a merged fix commit, fix doc, verification docs/tests; eight rows carry the honest no-independent caveat', () => {
  const ledger = readJson(LEDGER_JSON);
  const fixed = ledger.rows.filter((r) => r.status === 'FIXED_VERIFIED');
  assert.equal(fixed.length, 52);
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
  assert.equal(verificationTests.size, 67, '67 distinct verification test files across the 52 FIXED_VERIFIED rows');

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

test('gates at 5085e4bf: R05 strict faultLab is fail 3/9 scenarios, 11/31 criteria, 20 missing, 6/9 blocked, 40 blockers; R02 blocked on 2 account blockers; Help RED; no GO', () => {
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
  assert.match(md, /still blocked with exactly \*\*2\*\* `account_manifest_missing` blockers/);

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
  assert.match(md, /18 critical articles still pending independent review/);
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

test('finding W490-F2 fixed: at base 5085e4bf the ledger records w474/w480/w481/w485, w481 PASS for SW-395-F01, the new W480-F1 OPEN row and the seven active lanes', () => {
  const md = readText(LEDGER_MD);
  const ledger = readJson(LEDGER_JSON);
  const headAncestors = revList('HEAD');
  const baseAncestors = revList(LEDGER_BASE_COMMIT);

  // w474/w480/w481/w485 merged after the previous snapshot and are now
  // ancestors of both the refreshed ledger base 5085e4bf and HEAD.
  for (const [lane, { tip, merge }] of Object.entries(SINCE_PREVIOUS_SNAPSHOT)) {
    assert.ok(headAncestors.has(tip), `${lane} tip ${tip} must be in HEAD`);
    assert.ok(headAncestors.has(merge), `${lane} merge ${merge} must be in HEAD`);
    assert.ok(baseAncestors.has(tip), `${lane} tip ${tip} must be in the refreshed ledger base 5085e4bf`);
    assert.ok(baseAncestors.has(merge), `${lane} merge ${merge} must be in the refreshed ledger base 5085e4bf`);
  }

  // The refreshed active-lane list is the seven lanes at 5085e4bf; w481 is no
  // longer recorded as active/unmerged.
  assert.deepEqual(ledger.activeWorkstreams.map((w) => w.agent),
    ['w484', 'w488', 'w489', 'w490', 'w491', 'w493', 'w494']);
  assert.equal(ledger.activeWorkstreams.some((w) => w.agent === 'w481'), false);
  for (const lane of ledger.activeWorkstreams) {
    assert.match(lane.state, /not merged at 5085e4bf/, `${lane.agent} is not evidence at base`);
  }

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
  assert.match(md, /Active lanes at 5085e4bf/);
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
  // W480-F2 (Low). Both are now recorded: W480-F1 is a new Medium OPEN matrix
  // row and W480-F2 a Low note (not a matrix row); neither is claimed fixed.
  const w480 = readJson('reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json');
  assert.deepEqual(w480.findings.map((f) => f.id).sort(), ['W480-F1', 'W480-F2']);
  assert.equal(w480.findings.find((f) => f.id === 'W480-F1').severity, 'Medium');
  assert.equal(w480.findings.find((f) => f.id === 'W480-F2').severity, 'Low');
  const w480row = ledger.rows.find((r) => r.id === 'W480-F1');
  assert.equal(w480row.severity, 'medium');
  assert.equal(w480row.status, 'OPEN');
  assert.equal(w480row.fixCommits.length, 0);
  assert.match(w480row.remainingLimitation, /observedAt/);
  assert.match(w480row.remainingLimitation, /not merged at 5085e4bf/i);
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
  assert.match(md, /4563 tests, 4485 pass, 4 fail, 74 skipped/);

  // The CP-331 figures stay pinned as the historical snapshot; w485's baseline
  // is recorded beside them and no green claim is made.
  assert.equal(w485.repo.baseCommit, 'c2a2341601473e36350ca41fbe6d4aceed49df57');
  assert.match(md, /w479 CP-331 checkpoint/);
});

test('finding W490-F3 fixed: V10-R02-F01 Markdown and JSON limitations agree at 5085e4bf; the stale At 86f37fc5 label is gone', () => {
  const md = readText(LEDGER_MD);
  const ledger = readJson(LEDGER_JSON);
  const start = md.indexOf('## 6. Full register');
  const end = md.indexOf('## 7. Post-snapshot gate status');
  const line = md.slice(start, end).split(/\r?\n/).find((l) => l.startsWith('| `V10-R02-F01` |'));
  assert.ok(line);
  const cells = line.split('|').slice(1, -1).map((c) => c.trim());
  assert.match(cells[6], /At 5085e4bf restoreDrill reports blocked/);
  const row = ledger.rows.find((r) => r.id === 'V10-R02-F01');
  assert.match(row.remainingLimitation, /At 5085e4bf restoreDrill reports blocked/);
  assert.equal(cells[6], row.remainingLimitation,
    'the Markdown limitation equals the JSON row exactly at the refreshed snapshot');
  assert.equal(md.includes('At 86f37fc5 restoreDrill reports blocked'), false,
    'the stale At 86f37fc5 snapshot label is gone');
});

test('negative controls: count flips, post-base ancestry, missing artifacts, missing paths and gate mutations are all detected', () => {
  const ledger = readJson(LEDGER_JSON);
  const baseAncestors = revList(LEDGER_BASE_COMMIT);
  const headAncestors = revList('HEAD');

  // NC-1: flipping one OPEN row to FIXED_VERIFIED fails the recomputed counts.
  const flipped = structuredClone(ledger.rows);
  flipped.find((r) => r.id === 'W378-G2').status = 'FIXED_VERIFIED';
  assert.notDeepEqual(computeMatrix(flipped).counts, EXPECTED_COUNTS);
  // NC-1b: the new W480-F1 OPEN row is also load-bearing for the 70/52/10/8 counts.
  const flipped480 = structuredClone(ledger.rows);
  flipped480.find((r) => r.id === 'W480-F1').status = 'FIXED_VERIFIED';
  assert.notDeepEqual(computeMatrix(flipped480).counts, EXPECTED_COUNTS);

  // NC-2: an ancestry check on the post-base SW-492 commits distinguishes HEAD
  // from the refreshed ledger base 5085e4bf.
  assert.equal(headAncestors.has(POST_BASE.w492Fix), true);
  assert.equal(baseAncestors.has(POST_BASE.w492Fix), false);
  assert.equal(headAncestors.has(POST_BASE.w492Merge), true);
  assert.equal(baseAncestors.has(POST_BASE.w492Merge), false);

  // NC-3: a fake hash is not a commit.
  assert.equal(fullCommit('f'.repeat(40)), null);

  // NC-4: removing a fix commit from a FIXED_VERIFIED row is flagged.
  const broken = structuredClone(ledger.rows);
  broken.find((r) => r.id === 'W376-F1').fixCommits = [];
  const problems = fixedArtifactProblems(broken);
  assert.ok(problems.some((p) => p.startsWith('W376-F1: no fix commit')));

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
});

function createSha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
