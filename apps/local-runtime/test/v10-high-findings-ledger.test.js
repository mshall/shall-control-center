// V10 HIGH/MEDIUM findings remediation ledger — SW-397 / R07 / R08.
//
// Static, deterministic audit test. It starts no runtime, makes no network calls and uses no
// clock or randomness. It asserts that the consolidated ledger
//   docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md
// and its machine-readable companion
//   reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json
// are internally consistent at the merged base and that every row carries at least one
// evidence reference that exists as a repo file or resolves as a git commit reachable from
// the ledger's base commit.
//
//   node --test --test-reporter=spec apps/local-runtime/test/v10-high-findings-ledger.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const LEDGER_MD = 'docs/implementation/HIGH_FINDINGS_REMEDIATION_LEDGER.md';
const LEDGER_JSON = 'reports/evidence/v10-high-findings-remediation-ledger-2026-12-23.json';
const LEDGER_SCHEMA = 'shall.v10.highFindingsRemediationLedger.v1';
const SEVERITIES = ['high', 'medium', 'low'];
const STATUSES = ['FIXED_VERIFIED', 'PARTIAL', 'OPEN', 'STALE_EVIDENCE', 'UNQUALIFIED'];
const SEVERITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low' };
const REPO_PATH_FIELDS = ['fixDocs', 'verificationDocs', 'verificationTests', 'relatedDocs', 'relatedTests'];
const COMMIT_HASH = /^[0-9a-f]{40}$/;

function readLedger() {
  return JSON.parse(readFileSync(resolve(REPO_ROOT, LEDGER_JSON), 'utf8'));
}

function readMarkdown() {
  return readFileSync(resolve(REPO_ROOT, LEDGER_MD), 'utf8');
}

function git(args) {
  return execFileSync('git', args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function isCommit(hash) {
  if (typeof hash !== 'string' || !COMMIT_HASH.test(hash)) return false;
  try {
    git(['cat-file', '-e', `${hash}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

function isAncestor(commit, base) {
  try {
    git(['merge-base', '--is-ancestor', commit, base]);
    return true;
  } catch {
    return false;
  }
}

function assertExistingRepoFile(path, where) {
  assert.equal(typeof path, 'string', `${where}: path must be a string`);
  assert.ok(path.length > 0, `${where}: path must not be empty`);
  assert.ok(!isAbsolute(path), `${where}: path must be repo-relative, got ${path}`);
  assert.ok(!path.split('/').includes('..'), `${where}: path must not escape the repo: ${path}`);
  const absolute = resolve(REPO_ROOT, path);
  assert.ok(
    absolute === REPO_ROOT || absolute.startsWith(REPO_ROOT + sep),
    `${where}: path resolves outside the repo: ${path}`,
  );
  assert.ok(existsSync(absolute), `${where}: missing evidence file ${path}`);
  assert.ok(statSync(absolute).isFile(), `${where}: evidence path is not a file ${path}`);
}

test('ledger JSON is valid, has the expected schema and unique well-formed rows', () => {
  const ledger = readLedger();
  assert.equal(ledger.schema, LEDGER_SCHEMA);
  assert.equal(ledger.taskId, 'SW-397 / R07 / R08');
  assert.equal(ledger.generatedAt, '2026-12-23');
  assert.equal(ledger.asOf, '2026-12-23T06:33:35+04:00');
  assert.equal(ledger.branch, 'swarm/v10-high-findings-remediation-ledger');
  assert.equal(ledger.ledgerDoc, LEDGER_MD);
  assert.match(ledger.baseCommit, COMMIT_HASH);
  assert.ok(isCommit(ledger.baseCommit), 'baseCommit must be a real commit');
  assert.ok(isAncestor(ledger.baseCommit, 'HEAD'), 'baseCommit must be an ancestor of HEAD');

  for (const status of STATUSES) {
    assert.equal(typeof ledger.statusDefinitions[status], 'string', `missing status definition ${status}`);
  }
  for (const severity of SEVERITIES) {
    assert.equal(typeof ledger.severityDefinitions[severity], 'string', `missing severity definition ${severity}`);
  }

  assert.ok(Array.isArray(ledger.rows), 'rows must be an array');
  assert.equal(ledger.rows.length, ledger.matrix.total, 'rows.length must equal matrix.total');
  assert.ok(ledger.rows.length > 0);

  const ids = new Set();
  for (const row of ledger.rows) {
    for (const field of ['id', 'sourceWorkstream', 'title', 'remainingLimitation']) {
      assert.equal(typeof row[field], 'string', `${row.id || '?'}: ${field} must be a string`);
      assert.ok(row[field].length > 0, `${row.id || '?'}: ${field} must not be empty`);
    }
    assert.ok(!ids.has(row.id), `duplicate row id ${row.id}`);
    ids.add(row.id);
    assert.ok(SEVERITIES.includes(row.severity), `${row.id}: invalid severity ${row.severity}`);
    assert.ok(STATUSES.includes(row.status), `${row.id}: invalid status ${row.status}`);
    assert.ok(Array.isArray(row.aliases), `${row.id}: aliases must be an array`);
    for (const field of ['fixCommits', 'fixDocs', 'verificationDocs', 'verificationTests',
      'relatedCommits', 'relatedDocs', 'relatedTests', 'evidence']) {
      assert.ok(Array.isArray(row[field]), `${row.id}: ${field} must be an array`);
    }
    assert.ok(row.remainingLimitation.length > 10, `${row.id}: remaining limitation is too short`);
  }
});

test('every row has evidence references that exist as a repo file or a reachable commit', () => {
  const ledger = readLedger();
  for (const row of ledger.rows) {
    assert.ok(row.evidence.length > 0, `${row.id}: evidence must not be empty`);
    for (const ref of row.evidence) {
      if (typeof ref === 'string' && ref.startsWith('commit:')) {
        const hash = ref.slice('commit:'.length);
        assert.ok(isCommit(hash), `${row.id}: evidence commit is not a commit: ${ref}`);
        assert.ok(isAncestor(hash, ledger.baseCommit),
          `${row.id}: evidence commit is not an ancestor of baseCommit: ${ref}`);
      } else {
        assertExistingRepoFile(ref, `${row.id}.evidence`);
      }
    }
    for (const field of REPO_PATH_FIELDS) {
      for (const path of row[field]) assertExistingRepoFile(path, `${row.id}.${field}`);
    }
    for (const field of ['fixCommits', 'relatedCommits']) {
      for (const hash of row[field]) {
        assert.ok(isCommit(hash), `${row.id}: ${field} is not a commit: ${hash}`);
        assert.ok(isAncestor(hash, ledger.baseCommit),
          `${row.id}: ${field} is not merged into the base: ${hash}`);
      }
    }
  }
});

test('FIXED_VERIFIED rows have a merged fix commit plus verification docs/tests; OPEN rows have no fix commit', () => {
  const ledger = readLedger();
  const fixed = [];
  for (const row of ledger.rows) {
    if (row.status === 'FIXED_VERIFIED') {
      fixed.push(row.id);
      assert.ok(row.fixCommits.length > 0, `${row.id}: FIXED_VERIFIED without a fix commit`);
      assert.ok(row.fixDocs.length > 0, `${row.id}: FIXED_VERIFIED without a fix doc`);
      assert.ok(row.verificationDocs.length > 0, `${row.id}: FIXED_VERIFIED without verification doc`);
      assert.ok(row.verificationTests.length > 0, `${row.id}: FIXED_VERIFIED without verification test`);
      assert.equal(typeof row.fixWorkstream, 'string', `${row.id}: FIXED_VERIFIED without fixWorkstream`);
    }
    if (row.status === 'OPEN') {
      assert.equal(row.fixCommits.length, 0, `${row.id}: OPEN row must not claim a merged fix commit`);
    }
    if (row.status === 'PARTIAL') {
      assert.ok(row.fixCommits.length > 0 || row.relatedCommits.length > 0,
        `${row.id}: PARTIAL without a partial/remediation commit reference`);
    }
  }
  assert.ok(fixed.length > 0);
});

test('matrix counts recomputed from rows match the JSON matrix exactly', () => {
  const ledger = readLedger();
  const computed = {};
  for (const severity of SEVERITIES) {
    computed[severity] = {};
    for (const status of [...STATUSES, 'total']) computed[severity][status] = 0;
  }
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  const bySeverity = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
  const bySource = {};

  for (const row of ledger.rows) {
    computed[row.severity][row.status] += 1;
    computed[row.severity].total += 1;
    byStatus[row.status] += 1;
    bySeverity[row.severity] += 1;
    bySource[row.sourceWorkstream] = (bySource[row.sourceWorkstream] || 0) + 1;
  }

  assert.deepEqual(ledger.matrix.counts, computed);
  assert.deepEqual(ledger.matrix.byStatus, byStatus);
  assert.deepEqual(ledger.matrix.bySeverity, bySeverity);
  assert.deepEqual(ledger.matrix.bySource, bySource);
  assert.equal(ledger.matrix.total, ledger.rows.length);
  assert.equal(ledger.matrix.bySeverity.high + ledger.matrix.bySeverity.medium + ledger.matrix.bySeverity.low,
    ledger.matrix.total);
  assert.equal(Object.values(ledger.matrix.byStatus).reduce((a, b) => a + b, 0), ledger.matrix.total);

  // The snapshot this ledger captures: 53 rows (24 high / 27 medium / 2 named low),
  // 19 FIXED_VERIFIED / 9 PARTIAL / 25 OPEN.
  assert.equal(ledger.matrix.total, 53);
  assert.equal(ledger.matrix.bySeverity.high, 24);
  assert.equal(ledger.matrix.bySeverity.medium, 27);
  assert.equal(ledger.matrix.bySeverity.low, 2);
  assert.equal(ledger.matrix.byStatus.FIXED_VERIFIED, 19);
  assert.equal(ledger.matrix.byStatus.PARTIAL, 9);
  assert.equal(ledger.matrix.byStatus.OPEN, 25);
});

test('Markdown summary matrix matches the JSON matrix and the register matches the JSON rows', () => {
  const ledger = readLedger();
  const md = readMarkdown();
  const lines = md.split(/\r?\n/);

  // Header order used by the Markdown matrix.
  assert.ok(lines.some((line) =>
    /^\| Severity \| FIXED_VERIFIED \| PARTIAL \| OPEN \| STALE_EVIDENCE \| UNQUALIFIED \| Total \|$/.test(line)),
  'Markdown matrix header not found in expected column order');

  function matrixRow(label) {
    const line = lines.find((l) => l.startsWith(`| ${label} |`));
    assert.ok(line, `Markdown matrix row not found: ${label}`);
    return line.split('|').slice(1, -1).map((c) => c.trim().replaceAll('*', ''));
  }

  for (const severity of SEVERITIES) {
    const label = SEVERITY_LABEL[severity];
    const cells = matrixRow(label);
    assert.equal(cells.length, 7, `${label} matrix row must have 7 cells`);
    const expected = [
      label,
      ...STATUSES.map((s) => String(ledger.matrix.counts[severity][s])),
      String(ledger.matrix.bySeverity[severity]),
    ];
    assert.deepEqual(cells, expected, `Markdown ${label} row does not match JSON matrix`);
  }
  const totalCells = matrixRow('**Total**');
  assert.deepEqual(totalCells, [
    'Total',
    ...STATUSES.map((s) => String(ledger.matrix.byStatus[s])),
    String(ledger.matrix.total),
  ], 'Markdown total row does not match JSON matrix');

  // Full register: parse only the table inside §6 (between "## 6." and "## 7.").
  const start = md.indexOf('## 6. Full register');
  const end = md.indexOf('## 7. Reproduce and verify');
  assert.ok(start > 0 && end > start, 'full register section not found');
  const section = md.slice(start, end);
  const registerLines = section.split(/\r?\n/).filter((l) => /^\| `[^`]+` \|/.test(l));
  assert.equal(registerLines.length, ledger.rows.length, 'register row count must equal JSON rows');

  const parsed = registerLines.map((line) => {
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    return {
      id: cells[0].replaceAll('`', ''),
      severity: cells[1],
      source: cells[2],
      status: cells[3].replaceAll('*', ''),
    };
  });
  const expected = ledger.rows.map((r) => ({
    id: r.id,
    severity: SEVERITY_LABEL[r.severity],
    source: r.sourceWorkstream,
    status: r.status,
  }));
  assert.deepEqual(parsed, expected, 'Markdown register rows must match the JSON rows in order');
});

test('named open High findings, resolved rows and the w366 opt-in / w350 unwired caveats are pinned', () => {
  const ledger = readLedger();
  const byId = new Map(ledger.rows.map((r) => [r.id, r]));

  // Exactly these seven High rows are OPEN at the base.
  const openHigh = ledger.rows.filter((r) => r.severity === 'high' && r.status === 'OPEN')
    .map((r) => r.id).sort();
  assert.deepEqual(openHigh, [
    'W350-R02-RESIDUAL', 'W373-F1', 'W376-F1', 'W378-G1', 'W378-G2', 'W384-F1', 'W387-F1',
  ].sort());

  // w350: only additive, unwired service — none of the high findings is fixed.
  for (const id of ['V10-R02-F01', 'V10-R02-F02', 'V10-R02-F03', 'V10-R02-F04', 'V10-R02-F06', 'V10-R02-F08']) {
    assert.equal(byId.get(id).severity, 'high');
    assert.equal(byId.get(id).status, 'PARTIAL', `${id} must stay PARTIAL, not fixed`);
    assert.match(byId.get(id).remainingLimitation.toLowerCase(), /(not runtime-wired|unwired|not wired)/);
  }
  const residual = byId.get('W350-R02-RESIDUAL');
  assert.equal(residual.status, 'OPEN');
  assert.match(residual.remainingLimitation, /NOT qualified/i);
  assert.match(`${residual.title} ${residual.remainingLimitation}`, /3 blockers/i);

  // Named resolved set (parent assignment) is FIXED_VERIFIED.
  for (const id of ['W353-D1', 'W353-F1', 'W353-R1', 'W356-D1', 'W356-D2', 'W356-D3', 'W356-D4',
    'W362-F1', 'W362-F2', 'W370-F1', 'W370-F2', 'W374-D1', 'W359-F1', 'W359-F2', 'W359-G1']) {
    assert.equal(byId.get(id).status, 'FIXED_VERIFIED', `${id} must be FIXED_VERIFIED`);
  }

  // w366 G1 is fixed but opt-in only / default OFF; the limitation says so.
  const g1 = byId.get('W359-G1');
  assert.equal(g1.severity, 'medium');
  assert.equal(g1.fixWorkstream, 'w366');
  assert.match(g1.remainingLimitation, /OPT-IN ONLY/);
  assert.match(g1.remainingLimitation, /DEFAULT OFF/);
  assert.match(g1.remainingLimitation, /SHALL_V7_INTEGRATION_REQUIRE_APPROVAL=1/);

  // w384 F1 is open pending an unmerged w388 fix.
  const w384 = byId.get('W384-F1');
  assert.equal(w384.status, 'OPEN');
  assert.match(w384.remainingLimitation, /w388/);
  assert.match(w384.remainingLimitation.toLowerCase(), /pending/);
  assert.match(w384.remainingLimitation.toLowerCase(), /not merged/);

  // w391 collector and w386 adapter exist but are explicitly unwired.
  assert.match(byId.get('W373-F1').remainingLimitation, /NOT wired/);
  assert.match(byId.get('W378-G1').remainingLimitation, /NOT imported by app\.js/);

  // The new w392 medium is OPEN; the old w371 medium size row is FIXED_VERIFIED.
  assert.equal(byId.get('W392-A11Y-003').status, 'OPEN');
  assert.equal(byId.get('W371-A11Y-003-SIZE').status, 'FIXED_VERIFIED');
});

test('ledger derivation is deterministic: same inputs produce the same canonical summary', () => {
  function canonical(ledger) {
    return JSON.stringify({
      schema: ledger.schema,
      baseCommit: ledger.baseCommit,
      generatedAt: ledger.generatedAt,
      asOf: ledger.asOf,
      matrix: ledger.matrix,
      rows: ledger.rows.map((r) => [r.id, r.severity, r.sourceWorkstream, r.status]),
    });
  }
  const a = readLedger();
  const b = readLedger();
  assert.equal(canonical(a), canonical(b));
  assert.equal(readMarkdown(), readMarkdown());
  assert.equal(a.generatedAt, '2026-12-23', 'snapshot date must be fixed, not derived from the clock');
  assert.equal(a.asOf, '2026-12-23T06:33:35+04:00', 'snapshot as-of must be fixed, not derived from the clock');
  // Row order is the deterministic source-workstream order used by the register.
  assert.deepEqual(a.rows.map((r) => r.id), b.rows.map((r) => r.id));
  const ids = a.rows.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
});
