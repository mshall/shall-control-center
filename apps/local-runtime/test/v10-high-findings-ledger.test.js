// V10 HIGH/MEDIUM findings remediation ledger — SW-557 / P0-12 (follow-up of SW-546 / SW-536 / SW-510 / SW-502 / SW-492 / SW-486 / SW-483 / SW-475 / SW-465; originally SW-397 / R07 / R08).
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
  assert.equal(ledger.asOf, '2026-12-23T15:10:00+04:00');
  assert.equal(ledger.branch, 'swarm/v7-high-findings-ledger-followup-9');
  assert.equal(ledger.refreshTaskId, 'SW-557 / P0-12');
  assert.equal(ledger.previousBaseCommit, '56d2a476eab514cb857f07230353d52e61617782');
  assert.equal(ledger.baseCommit, '939638b0fd8acd73cee3c23c3766d7a2cbe3a6e8');
  assert.equal(ledger.ledgerDoc, LEDGER_MD);
  assert.match(ledger.baseCommit, COMMIT_HASH);
  assert.ok(isCommit(ledger.baseCommit), 'baseCommit must be a real commit');
  assert.ok(isAncestor(ledger.baseCommit, 'HEAD'), 'baseCommit must be an ancestor of HEAD');
  // No other active lanes at assignment: all w548–w556 workstreams merged before 939638b0.
  assert.deepEqual(ledger.activeWorkstreams, []);
  assert.equal(ledger.activeWorkstreams.length, 0, 'no unmerged lane contributes a claim at this snapshot');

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

  // Snapshot at 939638b0: 70 rows (25 high / 43 medium / 2 legacy named low),
  // 56 FIXED_VERIFIED / 12 PARTIAL / 2 OPEN (High 16/8/1, Medium 38/4/1, Low 2/0/0).
  // No matrix flip since 56d2a476 (the one flip was W378-G4 OPEN → PARTIAL at 56d2a476, w539 + independent w544);
  // round 127 adds no row: W541-O1 + delivery tally fixed-verified, new Lows W553-O1/W554-F1/W554-F2, Info W553-O2/W554-O1;
  // lows are tracked in the Markdown §7.2, not in the matrix.
  assert.equal(ledger.matrix.total, 70);
  assert.equal(ledger.matrix.bySeverity.high, 25);
  assert.equal(ledger.matrix.bySeverity.medium, 43);
  assert.equal(ledger.matrix.bySeverity.low, 2);
  assert.equal(ledger.matrix.byStatus.FIXED_VERIFIED, 56);
  assert.equal(ledger.matrix.byStatus.PARTIAL, 12);
  assert.equal(ledger.matrix.byStatus.OPEN, 2);
  assert.deepEqual(ledger.matrix.counts.high, {
    FIXED_VERIFIED: 16, PARTIAL: 8, OPEN: 1, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 25,
  });
  assert.deepEqual(ledger.matrix.counts.medium, {
    FIXED_VERIFIED: 38, PARTIAL: 4, OPEN: 1, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 43,
  });
  assert.equal(ledger.matrix.counts.low.total, 2);
  assert.equal(ledger.matrix.bySource.w480, 1);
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
  const end = md.indexOf('## 7. Post-snapshot gate status');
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

test('named open/partial High findings, resolved rows and the w366 opt-in / w350 unwired caveats are pinned', () => {
  const ledger = readLedger();
  const byId = new Map(ledger.rows.map((r) => [r.id, r]));

  // Exactly this one High row is OPEN at 9bc5ccd1.
  const openHigh = ledger.rows.filter((r) => r.severity === 'high' && r.status === 'OPEN')
    .map((r) => r.id).sort();
  assert.deepEqual(openHigh, ['W350-R02-RESIDUAL']);

  // Eight High rows are PARTIAL: the six w350 additive/unwired rows, the routed-but-incomplete
  // W378-G1, and W378-G2 (w484 owner content-update-route gate only).
  const partialHigh = ledger.rows.filter((r) => r.severity === 'high' && r.status === 'PARTIAL')
    .map((r) => r.id).sort();
  assert.deepEqual(partialHigh, ['V10-R02-F01', 'V10-R02-F02', 'V10-R02-F03', 'V10-R02-F04',
    'V10-R02-F06', 'V10-R02-F08', 'W378-G1', 'W378-G2'].sort());

  // w350: only additive, unwired service — none of the high findings is fixed.
  for (const id of ['V10-R02-F01', 'V10-R02-F02', 'V10-R02-F03', 'V10-R02-F04', 'V10-R02-F06', 'V10-R02-F08']) {
    assert.equal(byId.get(id).severity, 'high');
    assert.equal(byId.get(id).status, 'PARTIAL', `${id} must stay PARTIAL, not fixed`);
    assert.match(byId.get(id).remainingLimitation.toLowerCase(), /(not runtime-wired|unwired|not wired)/);
  }
  const residual = byId.get('W350-R02-RESIDUAL');
  assert.equal(residual.status, 'OPEN');
  assert.match(residual.remainingLimitation, /NOT qualified/i);
  assert.match(`${residual.title} ${residual.remainingLimitation}`, /2 blockers/i);
  assert.match(residual.remainingLimitation, /account_manifest_missing/);
  assert.match(residual.remainingLimitation, /9bc5ccd1/);
  assert.match(residual.remainingLimitation, /w489/);
  assert.match(residual.remainingLimitation, /13 owner decisions/);

  // Named resolved set (kept from SW-397) is FIXED_VERIFIED.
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
  // W490-F4: W359-F1/F2/G1 must carry the honest no-separate-independent-post-fix-re-audit caveat
  // (w366 modified the w359 validator's defect probes in 03832f5).
  for (const id of ['W359-F1', 'W359-F2', 'W359-G1']) {
    const row = byId.get(id);
    assert.match(row.remainingLimitation, /No separate independent post-fix re-audit/);
    assert.match(row.remainingLimitation, /w366 fix \(03832f5\)/);
    assert.match(row.verificationNote, /w366 modified the w359 validator's defect probes/);
  }
  // W490-F3: V10-R02-F01 Markdown and JSON snapshot date agree at 9bc5ccd1.
  const mdEarly = readMarkdown();
  assert.match(byId.get('V10-R02-F01').remainingLimitation, /At 9bc5ccd1 restoreDrill reports blocked/);
  assert.match(mdEarly, /At 9bc5ccd1 restoreDrill reports blocked with exactly 2 account_manifest_missing blockers/);
  assert.doesNotMatch(mdEarly, /At 86f37fc5 restoreDrill reports blocked/);

  // Post-snapshot flips: w388 + independent w405 close w384 and the goal-button containment defect.
  for (const id of ['W384-F1', 'W384-F2', 'W384-F3', 'W392-A11Y-003']) {
    assert.equal(byId.get(id).status, 'FIXED_VERIFIED', `${id} must be FIXED_VERIFIED after w388/w405`);
  }
  assert.match(byId.get('W384-F1').remainingLimitation, /w405/);

  // Readiness F1-F3 fixed by w401 and independently revalidated by w410.
  for (const id of ['W373-F1', 'W373-F2', 'W373-F3']) {
    assert.equal(byId.get(id).status, 'FIXED_VERIFIED', `${id} must be FIXED_VERIFIED after w401/w410`);
  }
  // Qualification mid-run readiness (w381) fixed; 0 real days stays explicit.
  assert.equal(byId.get('W376-F1').status, 'FIXED_VERIFIED');
  assert.match(byId.get('W376-F1').remainingLimitation, /0 real qualification days/i);

  // Token / status / RTL / touch drift fixed by w406 and independently audited by w422.
  for (const id of ['W387-F1', 'W387-F2', 'W387-F3', 'W387-F4', 'W387-F9']) {
    assert.equal(byId.get(id).status, 'FIXED_VERIFIED', `${id} must be FIXED_VERIFIED after w406/w422`);
  }

  // w378: G1 is only PARTIAL (route + UI wired, facts still missing); G2/G3/G4 stay OPEN.
  const w378g1 = byId.get('W378-G1');
  assert.equal(w378g1.status, 'PARTIAL');
  assert.match(w378g1.remainingLimitation, /NOT fully closed/);
  assert.match(w378g1.remainingLimitation, /W454-F1/);
  assert.match(w378g1.remainingLimitation, /w468/);
  assert.match(w378g1.remainingLimitation, /w477/);
  assert.match(w378g1.remainingLimitation, /independently confirmed fixed by w477/);
  assert.ok(w378g1.verificationDocs.includes('docs/implementation/workstreams/v7-p010-release-ui-nested-forgery-fix.md'));
  assert.ok(w378g1.verificationTests.includes('apps/local-runtime/test/v10-p010-release-ui-nested-forgery.test.js'));
  assert.ok(w378g1.verificationDocs.includes('docs/implementation/workstreams/v7-p010-release-ui-nested-forgery-validation.md'));
  assert.ok(w378g1.verificationTests.includes('apps/local-runtime/test/v10-p010-release-ui-nested-forgery-validation.test.js'));
  // w484 flips: G2 PARTIAL at the owner content-update routes only; G3 PARTIAL at the
  // update gate only (the releaseProvenance model still ignores teamIdentifier); G4 stays OPEN.
  const w378g2 = byId.get('W378-G2');
  assert.equal(w378g2.status, 'PARTIAL');
  assert.equal(w378g2.fixWorkstream, 'w484');
  assert.ok(w378g2.fixCommits.includes('26f86857591a7cb98de911807cdbe8fa5513cc59'));
  assert.ok(w378g2.fixDocs.includes('docs/implementation/workstreams/v7-p012-update-signing-provenance-gate.md'));
  assert.ok(w378g2.verificationTests.includes('apps/local-runtime/test/v7-p012-update-signing-provenance-gate.test.js'));
  assert.match(w378g2.remainingLimitation, /503/);
  assert.match(w378g2.remainingLimitation, /update_signing_unavailable/);
  assert.match(w378g2.remainingLimitation, /CLI( and |\/)direct/);
  assert.match(w378g2.remainingLimitation, /no production trusted key/i);
  assert.match(w378g2.remainingLimitation, /w495/);
  assert.match(w378g2.verificationNote, /7 new tests/);
  assert.match(w378g2.verificationNote, /w495/);
  const w378g3 = byId.get('W378-G3');
  assert.equal(w378g3.status, 'FIXED_VERIFIED');
  assert.equal(w378g3.fixWorkstream, 'w517+w526');
  assert.ok(w378g3.fixCommits.includes('b3ec010fa049e80b898b726c6e8be0c87efb677d'));
  assert.ok(w378g3.fixCommits.includes('cd4fb886291b14d7c775a53e63ad178d39897d05'));
  assert.ok(w378g3.verificationTests.includes('apps/local-runtime/test/v7-p010-release-provenance-team-identity-validation.test.js'));
  assert.ok(w378g3.verificationTests.includes('apps/local-runtime/test/v7-p010-release-provenance-identity-conflict.test.js'));
  assert.match(w378g3.remainingLimitation, /w517/);
  assert.match(w378g3.remainingLimitation, /w519/);
  assert.match(w378g3.remainingLimitation, /w526/);
  assert.match(w378g3.remainingLimitation, /independently verified by w540/);
  assert.match(w378g3.remainingLimitation, /55\/55 manifest conflict cases/);
  assert.match(w378g3.remainingLimitation, /60\/60 role conflict cases/);
  assert.ok(w378g3.verificationDocs.includes('docs/implementation/workstreams/v7-p010-release-provenance-identity-conflict-validation.md'));
  assert.ok(w378g3.verificationTests.includes('apps/local-runtime/test/v7-p010-release-provenance-identity-conflict-validation.test.js'));
  assert.match(w378g3.remainingLimitation, /teamIdentifier/);
  assert.match(w378g3.remainingLimitation, /caller-attested/);
  assert.doesNotMatch(w378g3.remainingLimitation, /still OPEN/);

  // SW-536 refresh: W374-F2 and W374-O1 flipped OPEN → FIXED_VERIFIED (w513/w523 and w514/w518).
  const w374f2 = byId.get('W374-F2');
  assert.equal(w374f2.status, 'FIXED_VERIFIED');
  assert.equal(w374f2.fixWorkstream, 'w513');
  assert.ok(w374f2.fixCommits.includes('36dd795c3478f69d9ddccb90dc1540685cdc6d60'));
  assert.ok(w374f2.verificationDocs.includes('docs/implementation/workstreams/v7-p003-permission-admin-safety-validation.md'));
  assert.ok(w374f2.verificationTests.includes('apps/local-runtime/test/v7-p003-permission-admin-safety-validation.test.js'));
  assert.match(w374f2.remainingLimitation, /w523/);
  assert.match(w374f2.verificationNote, /pre-fix 1 pass \/ 3 fail/);
  const w374o1 = byId.get('W374-O1');
  assert.equal(w374o1.status, 'FIXED_VERIFIED');
  assert.equal(w374o1.fixWorkstream, 'w514');
  assert.ok(w374o1.fixCommits.includes('8d9f19061acd5139ea0b66b1e6dc047731a994ac'));
  assert.ok(w374o1.verificationDocs.includes('docs/implementation/workstreams/v7-p003-egress-consume-once-validation.md'));
  assert.ok(w374o1.verificationTests.includes('apps/local-runtime/test/v7-p003-egress-consume-once-validation.test.js'));
  assert.match(w374o1.remainingLimitation, /w518/);
  assert.match(w374o1.remainingLimitation, /W374-O2/);
  assert.match(w374o1.remainingLimitation, /documented OPEN limit/);
  const w378g4 = byId.get('W378-G4');
  assert.equal(w378g4.status, 'PARTIAL');
  assert.equal(w378g4.severity, 'medium');
  assert.equal(w378g4.fixWorkstream, 'w539+w549');
  assert.ok(w378g4.fixCommits.includes('f554281b01dbb3190b0535ff7600f829a2787b0b'));
  assert.ok(w378g4.fixDocs.includes('docs/implementation/workstreams/v7-p010-release-provenance-beta-channel.md'));
  assert.ok(w378g4.verificationDocs.includes('docs/implementation/workstreams/v7-p010-release-provenance-beta-channel-validation.md'));
  assert.ok(w378g4.verificationTests.includes('apps/local-runtime/test/v7-p010-release-provenance-beta-channel.test.js'));
  assert.ok(w378g4.verificationTests.includes('apps/local-runtime/test/v7-p010-release-provenance-beta-channel-validation.test.js'));
  assert.match(w378g4.remainingLimitation, /939638b0/);
  assert.match(w378g4.remainingLimitation, /w539/);
  assert.match(w378g4.remainingLimitation, /w544/);
  assert.match(w378g4.remainingLimitation, /PASS 14\/14 tests/);
  assert.match(w378g4.remainingLimitation, /no producer emits build-info/i);
  assert.match(w378g4.remainingLimitation, /no beta artifact/i);
  assert.match(w378g4.remainingLimitation, /stable\/development only/);
  assert.match(w378g4.remainingLimitation, /W544-F1/);
  assert.match(w378g4.remainingLimitation, /W544-O1/);
  assert.doesNotMatch(w378g4.remainingLimitation, /No fix merged/);
  // Round-127 (SW-557) W378-G4 phase 2 pins: server-owned runtime build observation, independent w554, w556 lows.
  assert.match(w378g4.remainingLimitation, /w549/);
  assert.match(w378g4.remainingLimitation, /122640b9/);
  assert.match(w378g4.remainingLimitation, /eaea4553/);
  assert.match(w378g4.remainingLimitation, /w554/);
  assert.match(w378g4.remainingLimitation, /ee4dafa4/);
  assert.match(w378g4.remainingLimitation, /20eadb3f/);
  assert.match(w378g4.remainingLimitation, /w556/);
  assert.match(w378g4.remainingLimitation, /d7bcf5f1/);
  assert.match(w378g4.remainingLimitation, /939638b0/);
  assert.match(w378g4.remainingLimitation, /no producer/i);
  assert.match(w378g4.remainingLimitation, /unsigned/i);
  assert.match(w378g4.remainingLimitation, /never Verified/i);
  assert.match(w378g4.remainingLimitation, /W554-F1/);
  assert.match(w378g4.remainingLimitation, /W554-F2/);
  assert.match(w378g4.remainingLimitation, /W554-O1/);
  assert.ok(w378g4.fixCommits.includes('122640b9b4b03fb8accebf953cf06aed9fbf1ad4'));
  assert.ok(w378g4.fixDocs.includes('docs/implementation/workstreams/v7-p010-release-runtime-build-observation.md'));
  assert.ok(w378g4.verificationDocs.includes('docs/implementation/workstreams/v7-p010-release-runtime-build-observation-validation.md'));
  assert.ok(w378g4.verificationDocs.includes('docs/implementation/workstreams/v7-p010-release-build-observation-lows.md'));
  assert.ok(w378g4.verificationTests.includes('apps/local-runtime/test/v7-p010-release-runtime-build-observation.test.js'));
  assert.ok(w378g4.verificationTests.includes('apps/local-runtime/test/v7-p010-release-runtime-build-observation-validation.test.js'));
  assert.ok(w378g4.verificationTests.includes('apps/local-runtime/test/v7-p010-release-build-observation-lows.test.js'));
  assert.ok(w378g4.relatedCommits.includes('eaea455372fb968841f2cb67a18a3686c924c72b'));
  assert.ok(w378g4.relatedCommits.includes('20eadb3f4263ecba937312440217181f5068598b'));
  assert.ok(w378g4.relatedCommits.includes('d7bcf5f1fd830ddbd11f11e1d7a9c5651436c5ba'));
  assert.match(w378g1.remainingLimitation, /w549/);
  assert.match(w378g1.remainingLimitation, /w554/);
  assert.match(w378g1.remainingLimitation, /never Verified/);

  // w382 F1 (w399) and F2 (w408/w412/w424 + w437) are fixed-verified; plugin-health route wired by w521.
  assert.equal(byId.get('SW-382-F1').status, 'FIXED_VERIFIED');
  assert.equal(byId.get('SW-382-F2').status, 'FIXED_VERIFIED');
  assert.match(byId.get('SW-382-F2').remainingLimitation, /now WIRED by w521/);
  assert.match(byId.get('SW-382-F1').remainingLimitation, /w542/);
  assert.match(byId.get('SW-382-F2').remainingLimitation, /w542/);
  assert.match(byId.get('SW-382-F1').remainingLimitation, /SW-542-O1/);
  assert.ok(byId.get('SW-382-F1').verificationTests.includes('apps/local-runtime/test/v7-p106-plugin-health-route-wired-validation.test.js'));

  // w386 version mismatch fixed by w389 and validated by w415.
  assert.equal(byId.get('W386-V1').status, 'FIXED_VERIFIED');

  // w350-F05 runtime manifest sealed (w398, validated w414), still additive/unwired.
  assert.equal(byId.get('V10-R02-F05').status, 'FIXED_VERIFIED');
  assert.match(byId.get('V10-R02-F05').remainingLimitation, /NOT runtime-wired/);

  // The original 16 post-snapshot rows and their statuses at 3dd1b201. All 16 are FIXED_VERIFIED:
  // SW-395-F01 flipped PARTIAL -> FIXED_VERIFIED at the 86f37fc5 follow-up (w473, flag-ON fail-closed).
  const sw395 = byId.get('SW-395-F01');
  assert.equal(sw395.status, 'FIXED_VERIFIED');
  assert.equal(sw395.severity, 'medium');
  assert.ok(sw395.fixWorkstream.includes('w473'));
  assert.ok(sw395.fixCommits.includes('a898508ce82a9beb24f174bb130e599525169c1a'));
  assert.ok(sw395.verificationDocs.includes('docs/implementation/workstreams/v7-p011-plugin-action-boundary-wiring.md'));
  assert.ok(sw395.verificationTests.includes('apps/local-runtime/test/v7-p011-plugin-action-boundary-wired.test.js'));
  assert.match(sw395.remainingLimitation, /v7BoundaryFacadeOn/);
  assert.match(sw395.remainingLimitation, /default OFF/);
  assert.match(sw395.remainingLimitation, /remote allow/i);
  assert.match(sw395.remainingLimitation, /host-metadata/);
  assert.match(sw395.remainingLimitation, /independent post-fix validation w481/i);
  assert.match(sw395.remainingLimitation, /fail-closed/i);
  assert.match(sw395.remainingLimitation, /remote allow is helper-level only/i);
  assert.match(sw395.verificationNote, /8a28ccaf/);
  // w481 (64f85c05, merged db72d6b4) independently validated the w473 wiring: 9 tests PASS, 0 findings.
  assert.ok(sw395.verificationDocs.includes('docs/implementation/workstreams/v7-p011-plugin-action-boundary-wiring-validation.md'));
  assert.ok(sw395.verificationTests.includes('apps/local-runtime/test/v7-p011-plugin-action-boundary-wiring-validation.test.js'));
  assert.match(sw395.verificationNote, /w481/);
  assert.match(sw395.verificationNote, /9 new tests PASS/);
  assert.match(sw395.verificationNote, /0 new findings/i);
  assert.ok(sw395.evidence.includes('commit:db72d6b4385bd1b6d09709f5642de8c39fe5012f'));
  for (const id of ['SW-395-F01', 'SW-396-F1', 'SW-396-F2', 'SW-396-F3', 'W414-F1', 'G-W417-5', 'SW-435-F1', 'G-W436-1',
    'SW-440-F1', 'SW-440-F2', 'SW-440-F3', 'SW-440-F4', 'SW-447-F1', 'SW-447-F2', 'SW-447-F4']) {
    assert.equal(byId.get(id).status, 'FIXED_VERIFIED', `${id} must be FIXED_VERIFIED`);
  }

  // Follow-up flips at a3a8a204: SW-452-F1 (w461 + independent w467) and SW-396-F1 (w438 route + w457 UI).
  const sw452 = byId.get('SW-452-F1');
  assert.equal(sw452.status, 'FIXED_VERIFIED');
  assert.equal(sw452.fixWorkstream, 'w461');
  assert.ok(sw452.fixCommits.includes('bec88e271072df4606035d2beba457ad7caae080'));
  assert.ok(sw452.verificationDocs.includes('docs/implementation/workstreams/v7-offline-outbox-http-disk-validation.md'));
  assert.ok(sw452.verificationTests.includes('apps/local-runtime/test/v7-offline-outbox-http-disk-validation.test.js'));
  assert.match(sw452.verificationNote, /w467 independent validation/);
  assert.match(sw452.remainingLimitation, /FIXED_VERIFIED/);

  const sw396f1 = byId.get('SW-396-F1');
  assert.equal(sw396f1.status, 'FIXED_VERIFIED');
  assert.equal(sw396f1.fixWorkstream, 'w438+w457');
  assert.ok(sw396f1.fixCommits.includes('15c173fee5c616d81abfd51319867b31a9be8db0'));
  assert.ok(sw396f1.fixDocs.includes('docs/implementation/workstreams/v71-p108-context-quality-ui.md'));
  assert.ok(sw396f1.verificationTests.includes('apps/local-runtime/test/v10-p108-context-quality-ui.test.js'));
  assert.match(sw396f1.remainingLimitation, /owner Context Quality UI/);
  assert.match(sw396f1.remainingLimitation, /Persisted-state-only/);
  assert.ok(sw396f1.verificationDocs.includes('docs/implementation/workstreams/v71-p108-context-quality-ui-validation.md'));
  assert.ok(sw396f1.verificationTests.includes('apps/local-runtime/test/v10-p108-context-quality-ui-validation.test.js'));
  assert.match(sw396f1.verificationNote, /w469 independent Chromium audit/);
  assert.match(sw396f1.remainingLimitation, /W469-O1/);
  assert.match(sw396f1.remainingLimitation, /W469-O2/);
  assert.match(sw396f1.remainingLimitation, /9 forged 200 payloads rejected/);
  assert.match(sw396f1.remainingLimitation, /real corrupt-state 503/i);

  // Graph F1-F4 independently confirmed by w460; route WIRED by w531; Low W460-R1 fixed by w470 and
  // independently confirmed by w476.
  for (const id of ['SW-440-F1', 'SW-440-F2', 'SW-440-F3', 'SW-440-F4']) {
    const row = byId.get(id);
    assert.equal(row.status, 'FIXED_VERIFIED');
    assert.ok(row.verificationDocs.includes('docs/implementation/workstreams/v71-p108-project-graph-route-fixes-validation.md'));
    assert.ok(row.verificationDocs.includes('docs/implementation/workstreams/v71-p108-project-graph-route-root-names.md'));
    assert.ok(row.verificationDocs.includes('docs/implementation/workstreams/v71-p108-project-graph-route-root-names-validation.md'));
    assert.ok(row.verificationTests.includes('apps/local-runtime/test/v7-p108-project-graph-route-root-names.test.js'));
    assert.ok(row.verificationTests.includes('apps/local-runtime/test/v7-p108-project-graph-route-root-names-validation.test.js'));
    assert.match(row.remainingLimitation, /w460/);
    assert.match(row.remainingLimitation, /WIRED by w531/);
    assert.match(row.verificationNote, /w476 independent validation/);
    assert.match(row.verificationNote, /now WIRED by w531/);
    assert.match(row.verificationNote, /185\/185 recorded evaluations/);
    assert.match(row.remainingLimitation, /w543/);
    assert.match(row.remainingLimitation, /W543-DL1/);
    assert.ok(row.verificationTests.includes('apps/local-runtime/test/v7-p108-project-graph-route-wired-validation.test.js'));
  }
  const sw440f4 = byId.get('SW-440-F4');
  assert.match(sw440f4.remainingLimitation, /W460-R1/);
  assert.match(sw440f4.remainingLimitation, /w470/);
  assert.match(sw440f4.remainingLimitation, /w476/);
  assert.match(sw440f4.remainingLimitation, /independently confirmed fixed by w476/);
  assert.match(sw440f4.remainingLimitation, /185\/185 evaluations/);
  assert.doesNotMatch(sw440f4.remainingLimitation, /is OPEN/);
  // Health F1/F2/F4 independently confirmed by w462; w458 wired validation; route wired w445.
  // w474 revalidated the wired 16-case suite (F3/F4 runtime fixed, F1/F2 handler probes fixed);
  // w478 merged the owner Project Health UI (a644c450) with stale no-UI assertions refreshed at 5085e4bf.
  for (const id of ['SW-447-F1', 'SW-447-F2', 'SW-447-F4']) {
    const row = byId.get(id);
    assert.equal(row.status, 'FIXED_VERIFIED');
    assert.ok(row.verificationDocs.includes('docs/implementation/workstreams/v71-p108-project-health-route-fixes-validation.md'));
    assert.ok(row.verificationDocs.includes('docs/implementation/workstreams/v71-p108-project-health-wired-fixes-validation.md'));
    assert.ok(row.verificationDocs.includes('docs/implementation/workstreams/v71-p108-project-health-ui.md'));
    assert.ok(row.verificationTests.includes('apps/local-runtime/test/v10-p108-project-health-ui.test.js'));
    assert.match(row.remainingLimitation, /w462/);
    assert.match(row.remainingLimitation, /w458/);
    assert.match(row.remainingLimitation, /w474 wired validation 16\/16/);
    assert.match(row.remainingLimitation, /w478, a644c450/);
    assert.match(row.remainingLimitation, /5085e4bf/);
    assert.match(row.remainingLimitation, /w491 independent UI audit PASS/);
    assert.match(row.remainingLimitation, /W491-O1 was fixed by w504/);
    assert.match(row.remainingLimitation, /w509 independent validation PASS/);
    assert.match(row.remainingLimitation, /83-case matrix 70\/83/);
    assert.match(row.verificationNote, /16\/16 PASS/);
    assert.match(row.verificationNote, /w478/);
    assert.ok(row.evidence.includes('commit:38743934838799f33c20fd43a1b1f1272d5c5899'));
    assert.ok(row.evidence.includes('commit:a644c450551e84a5344d6aaac1d548e767442f24'));
    assert.match(row.remainingLimitation, /w541/);
    assert.match(row.remainingLimitation, /W541-O1/);
    assert.ok(row.verificationTests.includes('apps/local-runtime/test/v10-p108-project-health-ui-freshness-lows-validation.test.js'));
    // Round-127: W541-O1 + delivery tally fixed-verified by w548 + independent w553; new Low W553-O1 / Info W553-O2.
    assert.match(row.remainingLimitation, /w548/);
    assert.match(row.remainingLimitation, /3181aa43/);
    assert.match(row.remainingLimitation, /w553/);
    assert.match(row.remainingLimitation, /3dba3ffb/);
    assert.match(row.remainingLimitation, /W553-O1/);
    assert.match(row.remainingLimitation, /W553-O2/);
    assert.match(row.verificationNote, /59-probe matrix 59\/59 refused/);
    assert.ok(row.verificationTests.includes('apps/local-runtime/test/v10-p108-project-health-ui-ci-freshness.test.js'));
    assert.ok(row.verificationTests.includes('apps/local-runtime/test/v10-p108-project-health-ui-ci-freshness-validation.test.js'));
    assert.ok(row.relatedCommits.includes('3181aa43d3f70b5185fe07a982a5e6f2b345442d'));
    assert.ok(row.relatedCommits.includes('b38e336c6051cb3461f75649ebd5b32d55abbbcb'));
    assert.ok(row.relatedCommits.includes('3dba3ffba2befb39242306941af0989e5cfd45e1'));
    assert.ok(row.relatedCommits.includes('bc2f96b3c6e2369853abebcd3baa7797ee930f60'));
  }
  // SW-395-F01 closure stays flag-ON only, now independently validated by w481 PASS (no active-lane caveat).
  assert.match(byId.get('SW-395-F01').remainingLimitation, /independent post-fix validation w481 PASS/i);
  assert.doesNotMatch(byId.get('SW-395-F01').remainingLimitation, /active plugin-action audit lane is not evidence/);
  // W480-F1 (Medium) was flipped OPEN -> FIXED_VERIFIED by w488 (strict replay accepted;
  // observedAt corrected) and its cascading app.js pins refreshed by w496.
  const w480 = byId.get('W480-F1');
  assert.equal(w480.severity, 'medium');
  assert.equal(w480.status, 'FIXED_VERIFIED');
  assert.equal(w480.sourceWorkstream, 'w480');
  assert.equal(w480.fixWorkstream, 'w488');
  assert.ok(w480.fixCommits.includes('215ba5961e2997c963008b9c52a0fdba553e8152'));
  assert.ok(w480.fixDocs.includes('docs/implementation/workstreams/v10-r05-evidence-timestamp-chain-fix.md'));
  assert.ok(w480.verificationDocs.includes('docs/implementation/workstreams/v10-r05-evidence-chain-validation.md'));
  assert.ok(w480.verificationDocs.includes('docs/implementation/workstreams/v10-r05-evidence-final-pin-refresh.md'));
  assert.ok(w480.verificationTests.includes('apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js'));
  assert.ok(w480.verificationTests.includes('apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js'));
  assert.ok(w480.relatedCommits.includes('bec434088ab18a8481fb934be6f5e296596f0cee'));
  assert.ok(w480.relatedCommits.includes('1ce9bd7991508fca1b86f6f34e069569c26c417b'));
  assert.match(w480.remainingLimitation, /observedAt/);
  assert.match(w480.remainingLimitation, /10:00:09/);
  assert.match(w480.remainingLimitation, /strict(ly)? replays?/i);
  assert.match(w480.remainingLimitation, /w496/);
  assert.match(w480.remainingLimitation, /48 fingerprints/);
  assert.match(w480.remainingLimitation, /fail verdict/);
  assert.match(w480.remainingLimitation, /remains BLOCKED/i);
  // G-W436-1 no longer says the HTTP outbox gap is open.
  assert.doesNotMatch(byId.get('G-W436-1').remainingLimitation, /SW-452-F1, OPEN/);
  assert.match(byId.get('G-W436-1').remainingLimitation, /FIXED_VERIFIED/);

  // Prerequisite caveats stay explicit in the Markdown.
  const md = readMarkdown();
  assert.match(md, /R05 strict faultLab verdict still FAIL \(3\/9 scenarios pass/);
  // W490-F1: the R05 progression must not over-credit w417 or mix w436's passing scenarios.
  assert.match(md, /w400 \(0\/9\) → w417 \(1\/9: duplicate_events\) → w436 → w442 \(3\/9: process_loss_during_write, network_interruption, disk_pressure\)/);
  assert.doesNotMatch(md, /w417 \(2\/9\)/);
  assert.doesNotMatch(md, /3\/9: duplicate_events, model_exhaustion, disk_pressure/);
  // W490-F2: the w490 accuracy audit was merged before this base and is acknowledged, not counted.
  assert.match(md, /w490 independent ledger accuracy audit merged at `3d82d077`/);
  assert.match(md, /not a matrix row/);
  assert.match(md, /W490-F1/);
  assert.match(md, /W490-F4/);
  assert.match(md, /11\/31 criteria passed/);
  assert.match(md, /6\/9 blocked/);
  assert.match(md, /40 blocking blockers/);
  assert.match(md, /0 real qualification days/);
  assert.match(md, /18 critical articles pending independent review/);
  assert.match(md, /blocked with exactly \*\*2\*\* `account_manifest_missing` blockers/);
  assert.match(md, /w460 `3ff386e2`/);
  assert.match(md, /w462 `73a86e68`/);
  assert.match(md, /w467 `9b0ffefa`/);
  // w468/w470/w472/w473/w469 merged facts remain cited.
  assert.match(md, /w468 `b6d4f358`/);
  assert.match(md, /w470 `e2fc5c4c`/);
  assert.match(md, /w472 `77d4e773`/);
  assert.match(md, /w473 `a898508c`/);
  assert.match(md, /w469 independent real-Chromium audit/);
  // Merged earlier: w477/w476 confirmations, w482 R05 refresh, w479 CP-331.
  assert.match(md, /w477 `963f2559`/);
  assert.match(md, /w476 `2beb7e59`/);
  assert.match(md, /w482/);
  assert.match(md, /27\/27/);
  assert.match(md, /w479 CP-331/);
  assert.match(md, /4527 tests, 4450 pass, 4 fail, 73 skipped/);
  // Refresh at 939638b0 (SW-557): no matrix flip (70 rows 56/12/2); round-127 w548–w556 facts pinned below.
  assert.match(md, /REFRESHED AT MERGED BASE 939638b0/);
  assert.match(md, /56 FIXED_VERIFIED[\s\S]{0,160}12 PARTIAL[\s\S]{0,160}2 OPEN/);
  assert.match(md, /W378-G2`?[^\n]*OPEN → \*\*PARTIAL\*\*/);
  assert.match(md, /W378-G3`?[^\n]*OPEN → \*\*PARTIAL\*\*/);
  assert.match(md, /W480-F1`[^\n]*OPEN → \*\*FIXED_VERIFIED\*\*/);
  assert.match(md, /w484 update signing gate/);
  assert.match(md, /a823ff34/);
  assert.match(md, /W480-F1\/F2 are fixed by w488/);
  assert.match(md, /bec43408/);
  assert.match(md, /w520\/w529\/w533/);
  assert.match(md, /1ce9bd79/);
  assert.match(md, /w487 Help anchors audit/);
  assert.match(md, /45713ed2/);
  assert.match(md, /w494 H08 inventory refresh/);
  assert.match(md, /7afad40e/);
  assert.match(md, /931 controls · 893 hooked · 38 missing · 95\.92% RED/);
  assert.match(md, /SW-487-F1/);
  assert.match(md, /SW-487-F2/);
  assert.match(md, /SW-487-F3/);
  assert.match(md, /13 owner decisions/);
  assert.match(md, /OD-1…OD-13/);
  assert.match(md, /w489/);
  assert.match(md, /w493/);
  assert.match(md, /w497/);
  assert.match(md, /4602 tests · 4521 pass · 6 fail · 75 skipped/);
  assert.match(md, /Active lanes at 939638b0/);
  assert.match(md, /w491/);
  assert.match(md, /w495/);
  assert.match(md, /w498/);
  assert.match(md, /w500/);
  assert.match(md, /w501/);
  assert.match(md, /w485 read-only full-suite baseline/);
  assert.match(md, /4563 tests · 4485 pass · 4 fail · 74 skipped/);
  assert.match(md, /w481/);
  assert.match(md, /64f85c05/);
  assert.match(md, /db72d6b4/);
  assert.match(md, /w474/);
  assert.match(md, /3612c3a0/);
  assert.match(md, /38743934/);
  assert.match(md, /w478 owner Project Health UI merged `a644c450`/);
  assert.match(md, /w478 owner UI/);
  assert.match(md, /stale no-UI assertions refreshed at `5085e4bf`/);
  assert.match(md, /w491 independent UI audit PASS/);
  assert.match(md, /independent real-Chromium audit/);
  assert.match(md, /W491-O1 Low → FIXED/);
  assert.match(md, /W491-O2 Info stays OPEN/);
  assert.match(md, /14cd727a/);
  assert.match(md, /112b62b9/);
  assert.match(md, /w509 independent validation/);
  assert.match(md, /w495 update signing gate independent validation/);
  assert.match(md, /3f7461c2/);
  assert.match(md, /w503/);
  assert.match(md, /30-row matrix \*\*11 accept \/ 19 reject\*\*/);
  assert.match(md, /w500 H08 inventory validation/);
  assert.match(md, /w507/);
  assert.match(md, /6ca115a9/);
  assert.match(md, /±1 Git-plugin/);
  assert.match(md, /SW-500-F1/);
  assert.match(md, /stale-later/);
  assert.match(md, /W480-F1/);
  assert.match(md, /W480-F2/);
  assert.match(md, /faultLab\/observation-before-plan/);
  assert.match(md, /10:00:09Z/);
  assert.match(md, /33\/33 fingerprints/);
  assert.match(md, /independently confirmed by w477/);
  assert.match(md, /independently confirmed by w476/);
  // The low-finding table now records W480-F2 fixed by w488, the help lows, and the confirmations.
  const lowSection = md.slice(md.indexOf('### 7.2 Low findings'), md.indexOf('The two legacy low rows'));
  assert.doesNotMatch(lowSection, /independently pending/);
  assert.doesNotMatch(lowSection, /w477 independent (re-)?audit pending/);
  assert.doesNotMatch(lowSection, /w476 independent (re-)?audit pending/);
  assert.match(lowSection, /\| `W454-F1` \| Low \| \*\*FIXED_VERIFIED/);
  assert.match(lowSection, /\| `W460-R1` \| Low \| \*\*FIXED_VERIFIED/);
  assert.match(lowSection, /\| `SW-453-F1` \| Low \| \*\*FIXED_VERIFIED/);
  assert.match(lowSection, /\| `W454-F1` \| Low \| \*\*FIXED_VERIFIED \(independently confirmed\)\*\*/);
  assert.match(lowSection, /\| `W460-R1` \| Low \| \*\*FIXED_VERIFIED \(independently confirmed\)\*\*/);
  assert.match(lowSection, /\| `W469-O1` \| Low \| \*\*FIXED_VERIFIED \(independently confirmed\)\*\*/);
  assert.match(lowSection, /\| `W469-O2` \| Info \|/);
  assert.match(lowSection, /\| `W477-O1` \| Low \| \*\*FIXED_VERIFIED \(independently confirmed\)\*\*/);
  assert.match(lowSection, /\| `W477-O2` \| Low \| \*\*FIXED_VERIFIED \(independently confirmed\)\*\*/);
  assert.match(lowSection, /\| `W491-O1` \| Low \| \*\*FIXED_VERIFIED \(independently confirmed by w509\)\*\*/);
  assert.match(lowSection, /\| `W491-O2` \| Info \| observation/);
  assert.match(lowSection, /\| `SW-500-F1` \| Low \| \*\*FIXED by SW-507\*\*/);
  assert.match(lowSection, /\| `W480-F2` \| Low \| \*\*FIXED_VERIFIED by w488\*\*/);
  assert.match(lowSection, /\| `SW-487-F2` \| Low \| \*\*FIXED — fix-commit tests \+ live H08 inventory/);
  assert.match(lowSection, /\| `SW-487-F3` \| Low \| \*\*RESOLVED by SW-494 refresh\*\*/);
  assert.doesNotMatch(lowSection, /\| `W454-F1` \| Low \| \*\*OPEN\*\*/);
  // SW-536 refresh: W509-O1/O2 fixed-verified; W524/O1/O2 and W519/F1-F3 fixed with the audit caveat;
  // W374-O3 fixed-verified; W374-O2 documented limit; SW-525-F1 wording open; SW-487-F2 no longer open.
  assert.match(lowSection, /\| `W509-O1`, `W509-O2` \| Low \| \*\*FIXED_VERIFIED \(independently confirmed by w524\)\*\*/);
  assert.match(lowSection, /\| `W524-O1`, `W524-O2` \| Low \| \*\*FIXED_VERIFIED \(independently confirmed by w541\)\*\*/);
  assert.match(lowSection, /\| `W519-F1`, `W519-F2`, `W519-F3` \| Low \| \*\*FIXED_VERIFIED \(independently confirmed by w540\)\*\*/);
  assert.match(lowSection, /\| `W374-O3` \| Low \| \*\*FIXED_VERIFIED \(independently confirmed by w523\)\*\*/);
  assert.match(lowSection, /\| `W374-O2` \| Low \| \*\*OPEN — documented limit \(confirmed observed by w518\)\*\*/);
  assert.match(lowSection, /\| `SW-525-F1` \| Low \| \*\*FIXED_VERIFIED \(independently confirmed by w545\)\*\*/);
  assert.match(lowSection, /\| `SW-525-F2` \| Low \| \*\*RESOLVED by pin refreshes/);
  // SW-546 merged facts pinned in the Markdown.
  assert.match(md, /W378-G4\*\* Medium OPEN → \*\*PARTIAL\*\*/);
  assert.match(md, /w538 `8c7a0a47` merged `53973518`/);
  assert.match(md, /w545 `921eceac` merged `46a39cd1`/);
  assert.match(md, /w539 `f554281b` merged `7c7af8c2`/);
  assert.match(md, /w544 `90fbcc25` merged `8d321586`/);
  assert.match(md, /w540 `eccd4dae` merged `ed365f46`/);
  assert.match(md, /w541 `4b86de6d` merged `56d2a476`/);
  assert.match(md, /w542 `7da2f613` merged `4fabba9d`/);
  assert.match(md, /w543 `54e17381` merged `fe5e6f37`/);
  assert.match(md, /W544-F1/);
  assert.match(md, /W544-O1/);
  assert.match(md, /W541-O1/);
  assert.match(md, /SW-542-O1/);
  assert.match(md, /W543-DL1/);
  assert.match(md, /delivery-category undated\/future tally/);
  assert.match(md, /fbe11368/);
  assert.match(md, /455747/);
  assert.match(md, /26 articles \/ 18 critical \/ 127\+127 sections \/ 52 examples/);
  assert.match(md, /CP-338/);
  assert.match(md, /4788 tests · 4710 pass · 1 fail · 77 skipped/);
  assert.match(md, /5ff0e8ee/);
  assert.match(md, /935 controls \/ 898 hooked \/ 37 missing \/ 96\.04% RED/);
  assert.match(md, /102 `\?` triggers/);
  assert.match(md, /d1a7f94b/);
  assert.match(md, /8f6fa92b/);
  assert.match(md, /999858 bytes/);
  assert.match(md, /w521/);
  assert.match(md, /w531/);
  assert.match(md, /SW-557 \/ P0-12/);
  // Round-127 (SW-557) merged facts pinned in the Markdown.
  assert.match(md, /w548 `3181aa43` merged `b38e336c`/);
  assert.match(md, /w553 `3dba3ffb` merged `bc2f96b3`/);
  assert.match(md, /w549 `122640b9` merged `eaea4553`/);
  assert.match(md, /w554 `ee4dafa4` merged `20eadb3f`/);
  assert.match(md, /w556 `d7bcf5f1` merged `939638b0`/);
  assert.match(md, /w550 `22f405c8` merged `dce524db`/);
  assert.match(md, /w551 `96c3312a` merged `bfcff74b`/);
  assert.match(md, /w552 `63b331ce` merged `359bf11a`/);
  assert.match(md, /W553-O1/);
  assert.match(md, /W553-O2/);
  assert.match(md, /W554-F1/);
  assert.match(md, /W554-F2/);
  assert.match(md, /W554-O1/);
  assert.match(md, /59\/59 forged refused vs 49\/59 pre-fix/);
  assert.match(md, /122640b9/);
  assert.match(md, /ee4dafa4/);
  assert.match(md, /20eadb3f/);
  assert.match(md, /d7bcf5f1/);
  assert.match(md, /939638b0/);
  assert.match(md, /no producer emits build-info/i);
  assert.match(md, /unsigned declaration only/i);
  assert.match(md, /never Verified/i);
  assert.match(md, /1d14cca5/);
  assert.match(md, /999901/);
  assert.match(md, /CP-339/);
  assert.match(md, /4873 tests · 4795 pass · 1 fail · 77 skipped/);
  assert.match(md, /ac8a380f/);
  assert.match(md, /W541-O1/);
  assert.match(lowSection, /\| `W541-O1` \| Low \| \*\*FIXED_VERIFIED \(w548 \+ independent w553\)\*\*/);
  assert.match(lowSection, /\| delivery-category tally residual \| Low \| \*\*FIXED_VERIFIED \(w548 \+ independent w553\)\*\*/);
  assert.match(lowSection, /\| `W553-O1` \| Low .*\*\*OPEN/);
  assert.match(lowSection, /\| `W553-O2` \| Info \|/);
  assert.match(lowSection, /\| `W554-F1` \| Low \| \*\*FIXED by w556/);
  assert.match(lowSection, /\| `W554-F2` \| Low \(docs\/limitation\) \| \*\*FIXED by w556\*\*/);
  assert.match(lowSection, /\| `W554-O1` \| Info \|/);
  assert.doesNotMatch(lowSection, /\| `W460-R1` \| Low \| \*\*OPEN\*\*/);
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
  assert.equal(a.asOf, '2026-12-23T15:10:00+04:00', 'snapshot as-of must be fixed, not derived from the clock');
  // Row order is the deterministic source-workstream order used by the register.
  assert.deepEqual(a.rows.map((r) => r.id), b.rows.map((r) => r.id));
  const ids = a.rows.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
});
