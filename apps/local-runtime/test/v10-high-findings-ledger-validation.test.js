// V7.1 P0-12 / R05 — SW-490 independent read-only accuracy audit of the
// V10 HIGH/MEDIUM findings remediation ledger at the assigned HEAD 15c40a36.
//
// SCOPE: validation only. This file is NEW; it does not edit the ledger, the
// ledger evidence JSON, the ledger consistency test, or any product source.
// It independently re-derives the counts, checks every cited commit is an
// ancestor of BOTH the ledger's pinned base (3dd1b201) and the audit HEAD
// (15c40a36), checks every evidence path and every Markdown anchor resolves,
// checks the FIXED_VERIFIED artifact contract, and checks the gate numbers
// against the source evidence JSON (not against the ledger's own claims).
//
// Recorded findings (all remain open at this snapshot; no ledger edit is made
// here — the lead owns the follow-up refresh):
//   W490-F1 (Medium) The R05 progress parenthetical in ledger §7.1 conflicts
//                     with the w417/w436 evidence: w417 is 1/9 (only
//                     duplicate_events), not 2/9, and the three passing
//                     w436/w442 scenarios are process_loss_during_write,
//                     network_interruption and disk_pressure — not
//                     duplicate_events, model_exhaustion, disk_pressure.
//   W490-F2 (Medium) The ledger refresh was merged at 15c40a36 after w474,
//                     w480, w481 and w485 had merged; it still lists them as
//                     active/unmerged, so SW-395-F01's independent post-fix
//                     w481 validation and W480-F1/F2 are absent. True for the
//                     pinned base 3dd1b201, stale on arrival at the merge HEAD.
//   W490-F3 (Low)    The Markdown limitation for V10-R02-F01 still says
//                     "At 86f37fc5" while the JSON row says "At 3dd1b201".
//   W490-F4 (Low)    W359-F1/F2/G1 lack the promised "no separate independent
//                     post-fix re-audit" caveat: their verification docs are
//                     the pre-fix w359 audit plus the w366 fix doc, and w366
//                     itself rewrote the independent test's defect probes.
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

// The ledger's pinned evidence base and the base assigned to this audit.
const LEDGER_BASE_COMMIT = '3dd1b201b4e85ed1c5ed2acfe805c7ecbdf0d126';
const ASSIGNED_BASE_COMMIT = '15c40a3648baa239cc86149607c90b345403703e';

const SEVERITIES = ['high', 'medium', 'low'];
const STATUSES = ['FIXED_VERIFIED', 'PARTIAL', 'OPEN', 'STALE_EVIDENCE', 'UNQUALIFIED'];
const SEVERITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low' };
const PATH_FIELDS = ['fixDocs', 'verificationDocs', 'verificationTests', 'relatedDocs', 'relatedTests'];

// Exact expected matrix: 69 rows · 52 FIXED_VERIFIED / 10 PARTIAL / 7 OPEN.
const EXPECTED_COUNTS = {
  high: { FIXED_VERIFIED: 16, PARTIAL: 7, OPEN: 2, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 25 },
  medium: { FIXED_VERIFIED: 34, PARTIAL: 3, OPEN: 5, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 42 },
  low: { FIXED_VERIFIED: 2, PARTIAL: 0, OPEN: 0, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 2 },
};

// Post-base merges present at audit HEAD (15c40a36) but NOT in the ledger's
// pinned base (3dd1b201). Used for finding W490-F2 and as an ancestry
// negative control.
const POST_BASE = {
  w474: { tip: '3612c3a0481cdd72e4efa883f3fd760f12ef3f57', merge: '38743934838799f33c20fd43a1b1f1272d5c5899' },
  w480: { tip: 'f2889487d63488d0a92389a1a5b48a8b0bfbe30a', merge: '0a5d36fa0fc64fccfcb2c5cf3c7a999f4a76bb10' },
  w481: { tip: '64f85c05fe6343d9dace55d95ce4cc41d0741c20', merge: 'db72d6b4385bd1b6d09709f5642de8c39fe5012f' },
  w485: { tip: 'f4970391bfc5d61591c9ad7f62b104a78e02087b', merge: 'c4ae0957714a6cbb77cc618f365f7c60ceb2e3a1' },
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
// the ledger Markdown. Every one is a commit at this snapshot; the union by
// full SHA is the set of distinct cited commits.
function citedCommits() {
  const jsonTokens = [...readText(LEDGER_JSON).matchAll(/\b[0-9a-f]{40}\b/g)].map((m) => m[0]);
  const mdTokens = [...readText(LEDGER_MD).matchAll(/\b[0-9a-f]{7,40}\b/g)].map((m) => m[0]);
  const tokens = [...new Set([...jsonTokens, ...mdTokens])];
  const byFull = new Map();
  for (const token of tokens) {
    const full = fullCommit(token);
    assert.ok(full, `cited hex token does not resolve to a commit: ${token}`);
    byFull.set(full, token);
  }
  return { jsonTokenCount: new Set(jsonTokens).size, mdTokenCount: new Set(mdTokens).size, byFull };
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

test('ledger JSON counts recompute exactly: 69 rows, 52 FIXED_VERIFIED / 10 PARTIAL / 7 OPEN; High 16/7/2, Medium 34/3/5, Low 2/0/0', () => {
  const ledger = readJson(LEDGER_JSON);
  assert.equal(ledger.rows.length, 69);
  assert.equal(ledger.matrix.total, 69);

  const computed = computeMatrix(ledger.rows);
  assert.deepEqual(computed.counts, EXPECTED_COUNTS);
  assert.deepEqual(ledger.matrix.counts, computed.counts);
  assert.deepEqual(ledger.matrix.byStatus, computed.byStatus);
  assert.deepEqual(ledger.matrix.bySeverity, computed.bySeverity);
  assert.deepEqual(ledger.matrix.bySource, computed.bySource);

  assert.equal(ledger.matrix.byStatus.FIXED_VERIFIED, 52);
  assert.equal(ledger.matrix.byStatus.PARTIAL, 10);
  assert.equal(ledger.matrix.byStatus.OPEN, 7);
  assert.equal(ledger.matrix.byStatus.STALE_EVIDENCE, 0);
  assert.equal(ledger.matrix.byStatus.UNQUALIFIED, 0);
  assert.equal(ledger.matrix.bySeverity.high, 25);
  assert.equal(ledger.matrix.bySeverity.medium, 42);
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
    '69',
  ]);

  // Headline and by-source prose agree with the recomputed matrix.
  const md = readText(LEDGER_MD);
  assert.match(md, /\*\*69 rows\*\* tracked: \*\*High 25\*\*, \*\*Medium 42\*\*/);
  assert.match(md, /\*\*52 FIXED_VERIFIED\*\*, \*\*10 PARTIAL\*\*, \*\*7 OPEN\*\*/);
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
    'SW-357-F2', 'W374-F2', 'W374-O1', 'W378-G3', 'W378-G4',
  ]);
  assert.deepEqual(ids((r) => r.severity === 'medium' && r.status === 'PARTIAL'), [
    'V10-R02-F07', 'V10-R02-F09', 'V10-R02-F10',
  ]);
  // W378: G1 PARTIAL (route+UI wired, facts missing); G2/G3/G4 OPEN; no update gate merged at base.
  const byId = new Map(ledger.rows.map((r) => [r.id, r]));
  assert.equal(byId.get('W378-G1').status, 'PARTIAL');
  for (const id of ['W378-G2', 'W378-G3', 'W378-G4']) assert.equal(byId.get(id).status, 'OPEN');
  assert.equal(byId.get('W378-G2').fixCommits.length, 0);
});

test('every cited commit exists and is an ancestor of the ledger base 3dd1b201 AND of audit HEAD 15c40a36', () => {
  const ledger = readJson(LEDGER_JSON);
  assert.equal(ledger.baseCommit, LEDGER_BASE_COMMIT);
  assert.equal(ledger.previousBaseCommit, '86f37fc5f5414f1643c9e3adbaa47ef05ddf7ca7');

  const headAncestors = revList('HEAD');
  const baseAncestors = revList(LEDGER_BASE_COMMIT);
  assert.ok(headAncestors.has(LEDGER_BASE_COMMIT), 'ledger base must be an ancestor of HEAD');
  assert.ok(headAncestors.has(ASSIGNED_BASE_COMMIT), 'assigned base 15c40a36 must remain an ancestor of HEAD');

  const cited = citedCommits();
  assert.equal(cited.jsonTokenCount, 90, '90 distinct 40-hex tokens in the ledger JSON');
  assert.equal(cited.mdTokenCount, 107, '107 distinct hex tokens in the ledger Markdown');
  assert.equal(cited.byFull.size, 108, '108 distinct cited commits after abbreviation resolution');
  for (const [full, token] of cited.byFull) {
    assert.ok(baseAncestors.has(full), `cited commit ${token} (${full}) is NOT an ancestor of 3dd1b201`);
    assert.ok(headAncestors.has(full), `cited commit ${token} (${full}) is NOT an ancestor of HEAD`);
  }

  // The audit evidence JSON names the assigned base and both ledger files.
  const audit = readJson(AUDIT_JSON);
  assert.equal(audit.ledgerBaseCommit, LEDGER_BASE_COMMIT);
  assert.equal(audit.baseCommit, ASSIGNED_BASE_COMMIT);
  assert.ok(headAncestors.has(audit.baseCommit), 'audit baseCommit must be an ancestor of HEAD');
  assert.ok(Array.isArray(audit.findings) && audit.findings.length > 0);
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
  assert.equal(referenceCount, 734, '734 path references across 69 rows (incl. evidence files)');
  assert.equal(allPaths.size, 188, '188 distinct evidence paths');

  const start = md.indexOf('## 6. Full register');
  const end = md.indexOf('## 7. Post-snapshot gate status');
  assert.ok(start > 0 && end > start, 'full register section not found');
  const registerLines = md.slice(start, end).split(/\r?\n/).filter((l) => /^\| `[^`]+` \|/.test(l));
  assert.equal(registerLines.length, 69, 'Markdown register must have 69 rows');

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

test('FIXED_VERIFIED artifact contract: 52 rows have a merged fix commit, fix doc, verification docs/tests; six rows carry the honest no-independent caveat', () => {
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
  assert.equal(verificationTests.size, 65, '65 distinct verification test files across the 52 FIXED_VERIFIED rows');

  // Rows the ledger itself marks as resting on fix-commit tests / the validator's
  // own flipped defect probe, with no separate independent post-fix re-audit.
  const caveated = fixed
    .filter((r) => CAVEAT.test(`${r.verificationNote ?? ''} ${r.remainingLimitation}`))
    .map((r) => r.id)
    .sort();
  assert.deepEqual(caveated, ['SW-382-F1', 'SW-395-F01', 'SW-396-F2', 'SW-396-F3', 'W376-F1', 'W414-F1']);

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

test('finding W490-F4: W359-F1/F2/G1 do not state the promised no-separate-independent-post-fix-re-audit caveat; w366 itself rewrote the independent test probes', () => {
  const ledger = readJson(LEDGER_JSON);
  const byId = new Map(ledger.rows.map((r) => [r.id, r]));

  for (const id of ['W359-F1', 'W359-F2', 'W359-G1']) {
    const row = byId.get(id);
    assert.equal(row.status, 'FIXED_VERIFIED');
    assert.doesNotMatch(row.verificationNote ?? '', /independent|re-?audit/i,
      `${id}: verificationNote does not itself cite a post-fix independent re-audit`);
    assert.doesNotMatch(row.remainingLimitation, CAVEAT,
      `${id}: current limitation has no explicit no-independent-re-audit caveat`);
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

  // Negative control: the one row with an explicit caveat does match the predicate.
  assert.match(byId.get('W376-F1').remainingLimitation,
    /No separate independent post-fix re-audit/);
});

test('gates at 15c40a36: R05 strict faultLab is fail 3/9 scenarios, 11/31 criteria, 20 missing, 6/9 blocked, 40 blockers; R02 blocked on 2 account blockers; Help RED; no GO', () => {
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

test('finding W490-F1: the R05 progress parenthetical contradicts the w417/w436 evidence (w417 1/9 not 2/9; wrong passing scenario triple)', () => {
  const md = readText(LEDGER_MD);
  const w417 = readJson('reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json');
  const w436 = readJson('reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json');

  const sentence = 'w400 (0/9) → w417 (2/9) → w436 → w442 (3/9: duplicate_events, model_exhaustion, disk_pressure)';
  assert.ok(md.includes(sentence), 'the inaccurate §7.1 parenthetical is still present');

  const m = sentence.match(/w417 \((\d+)\/9\) → w436 → w442 \(3\/9: ([^)]+)\)/);
  assert.ok(m);
  assert.equal(Number(m[1]), 2);
  assert.deepEqual(m[2].split(',').map((s) => s.trim()),
    ['duplicate_events', 'model_exhaustion', 'disk_pressure']);

  // Contrast with the source evidence.
  assert.equal(w417.report.counts.scenariosPassed, 1);
  assert.deepEqual(w417.passedScenarios, ['duplicate_events']);
  assert.equal(w417.report.counts.scenariosBlocked, 8);
  assert.equal(Number(m[1]) === w417.report.counts.scenariosPassed, false,
    'W490-F1: ledger w417 count is not the evidence count');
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

test('finding W490-F2: at audit HEAD four post-base lanes are merged (w474/w480/w481/w485) but the ledger still lists them active/unmerged; w481 now independently validates SW-395-F01', () => {
  const md = readText(LEDGER_MD);
  const ledger = readJson(LEDGER_JSON);
  const headAncestors = revList('HEAD');
  const baseAncestors = revList(LEDGER_BASE_COMMIT);

  for (const [lane, { tip, merge }] of Object.entries(POST_BASE)) {
    assert.ok(headAncestors.has(tip), `${lane} tip ${tip} must be in audit HEAD`);
    assert.ok(headAncestors.has(merge), `${lane} merge ${merge} must be in audit HEAD`);
    assert.equal(baseAncestors.has(tip), false, `${lane} tip must NOT be in the pinned ledger base`);
    assert.equal(baseAncestors.has(merge), false, `${lane} merge must NOT be in the pinned ledger base`);
  }

  // The ledger still records the lane as active and says its audit is not evidence.
  assert.ok(ledger.activeWorkstreams.some((w) => w.agent === 'w481'));
  const sw395 = ledger.rows.find((r) => r.id === 'SW-395-F01');
  assert.match(sw395.remainingLimitation, /w481 active plugin-action audit lane is not evidence/);
  assert.match(md, /an independent post-fix audit \(w481\) is active at assignment and not merged at base/);
  assert.match(md, /Active lanes at 3dd1b201/);

  // w481's own merged validation says PASS 9/9, 0 new findings.
  const w481 = readJson('reports/evidence/v7-p011-plugin-action-boundary-wiring-validation-2026-12-23.json');
  assert.equal(w481.verification.newSuite.tests, 9);
  assert.equal(w481.verification.newSuite.pass, 9);
  assert.equal(w481.verification.newSuite.fail, 0);
  assert.deepEqual(w481.findings.new, []);
  assert.match(readText('docs/implementation/workstreams/v7-p011-plugin-action-boundary-wiring-validation.md'),
    /VALIDATION_ONLY.*PASS/);

  // w480's merged evidence chain validation carries W480-F1 (Medium) and W480-F2 (Low); the ledger has no mention.
  const w480 = readJson('reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json');
  assert.deepEqual(w480.findings.map((f) => f.id).sort(), ['W480-F1', 'W480-F2']);
  assert.equal(w480.findings.find((f) => f.id === 'W480-F1').severity, 'Medium');
  assert.equal(w480.findings.find((f) => f.id === 'W480-F2').severity, 'Low');
  assert.equal(md.includes('W480-F1'), false);
  assert.equal(md.includes('W480-F2'), false);

  // w474 revalidates the wired project health probes 16/16 after w455.
  const w474 = readJson('reports/evidence/v71-p108-project-health-wired-fixes-validation-2026-12-23.json');
  assert.equal(w474.verification.newFile.tests, 16);
  assert.equal(w474.verification.newFile.pass, 16);
  assert.equal(w474.findings.length, 0);
  // w485 baseline: 4563 / 4485 / 4 / 74 at c2a23416 (not the ledger's 4527/4450/4/73 CP-331 numbers).
  const w485 = readJson('reports/evidence/v7-full-suite-baseline-audit-2026-12-23.json');
  assert.equal(w485.fullSuite.totals.tests, 4563);
  assert.equal(w485.fullSuite.totals.pass, 4485);
  assert.equal(w485.fullSuite.totals.fail, 4);
  assert.equal(w485.fullSuite.totals.skipped, 74);
  assert.equal(w485.secretScan.findings, 0);
  assert.match(md, /4527 tests, 4450 pass, 4 fail, 73 skipped/);

  // The ledger's pinned base is honest about the <3dd1b201 snapshot; keep the
  // CP-331 figures at that base pinned as historically correct.
  assert.equal(w485.repo.baseCommit, 'c2a2341601473e36350ca41fbe6d4aceed49df57');
  assert.match(md, /w479 CP-331 checkpoint/);
});

test('finding W490-F3: V10-R02-F01 Markdown limitation still says At 86f37fc5 while its JSON row says At 3dd1b201', () => {
  const md = readText(LEDGER_MD);
  const ledger = readJson(LEDGER_JSON);
  const start = md.indexOf('## 6. Full register');
  const end = md.indexOf('## 7. Post-snapshot gate status');
  const line = md.slice(start, end).split(/\r?\n/).find((l) => l.startsWith('| `V10-R02-F01` |'));
  assert.ok(line);
  const cells = line.split('|').slice(1, -1).map((c) => c.trim());
  assert.match(cells[6], /At 86f37fc5 restoreDrill reports blocked/);
  const row = ledger.rows.find((r) => r.id === 'V10-R02-F01');
  assert.match(row.remainingLimitation, /At 3dd1b201 restoreDrill reports blocked/);
  assert.equal(cells[6].includes('At 3dd1b201'), false);
  assert.equal(cells[6].replace('At 86f37fc5', 'At 3dd1b201'), row.remainingLimitation,
    'the Markdown limitation differs from the JSON row only by the stale snapshot label');
});

test('negative controls: count flips, post-base ancestry, missing artifacts, missing paths and gate mutations are all detected', () => {
  const ledger = readJson(LEDGER_JSON);
  const baseAncestors = revList(LEDGER_BASE_COMMIT);
  const headAncestors = revList('HEAD');

  // NC-1: flipping one OPEN row to FIXED_VERIFIED fails the recomputed counts.
  const flipped = structuredClone(ledger.rows);
  flipped.find((r) => r.id === 'W378-G2').status = 'FIXED_VERIFIED';
  assert.notDeepEqual(computeMatrix(flipped).counts, EXPECTED_COUNTS);

  // NC-2: an ancestry check on a post-base merge distinguishes HEAD from base.
  assert.equal(headAncestors.has(POST_BASE.w481.tip), true);
  assert.equal(baseAncestors.has(POST_BASE.w481.tip), false);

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

  // NC-7: the audit test is read-only — the three pinned ledger artifacts are
  // byte-identical to the fingerprints recorded in this audit's evidence JSON.
  const audit = readJson(AUDIT_JSON);
  for (const input of audit.inputs) {
    const bytes = readFileSync(resolve(REPO_ROOT, input.path));
    assert.equal(bytes.length, input.bytes, `${input.path}: recorded byte length must match`);
    assert.equal(createSha256(bytes), input.sha256, `${input.path}: recorded sha256 must match`);
  }
});

function createSha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
