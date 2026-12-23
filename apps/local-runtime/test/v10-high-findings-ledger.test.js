// V10 HIGH/MEDIUM findings remediation ledger — SW-632 / CI-STABLE-VALIDATION / P0-12 (follow-up of SW-618 / SW-600 / SW-557 / SW-546 / SW-536 / SW-510 / SW-502 / SW-492 / SW-486 / SW-483 / SW-475 / SW-465; originally SW-397 / R07 / R08).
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
const BASE = '580ab2c73875fad225223ec0612b50dfc1663677';
const PREVIOUS = '6292561cdb15aa002b9d3acffc6075aa42cc8941';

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
  assert.equal(ledger.asOf, '2026-12-23T20:05:00+04:00');
  assert.equal(ledger.branch, 'ci/stable-validation-finalization');
  assert.equal(ledger.refreshTaskId, 'SW-632 / CI-STABLE-VALIDATION / P0-12');
  assert.equal(ledger.previousBaseCommit, PREVIOUS);
  assert.equal(ledger.baseCommit, BASE);
  assert.equal(ledger.ledgerDoc, LEDGER_MD);
  assert.match(ledger.baseCommit, COMMIT_HASH);
  assert.ok(isCommit(ledger.baseCommit), 'baseCommit must be a real commit');
  assert.ok(isAncestor(ledger.baseCommit, 'HEAD'), 'baseCommit must be an ancestor of HEAD');
  // At 580ab2c7 all round-129 w620-w630 workstreams are merged; no active/unmerged lane
  // contributes a status or count.
  assert.deepEqual(ledger.activeWorkstreams, [], 'no active/unmerged lane at 580ab2c7');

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
  assert.equal(fixed.length, 66);
  assert.equal(ledger.rows.filter((r) => r.status === 'PARTIAL').length, 4);
  assert.equal(ledger.rows.filter((r) => r.status === 'OPEN').length, 0);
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

  // Snapshot at 580ab2c7: 70 rows (25 high / 43 medium / 2 legacy named low),
  // 66 FIXED_VERIFIED / 4 PARTIAL / 0 OPEN (High 23/2/0, Medium 41/2/0, Low 2/0/0).
  // No matrix flip since the previous snapshot (6292561c; same 66/4/0).
  assert.equal(ledger.matrix.total, 70);
  assert.equal(ledger.matrix.bySeverity.high, 25);
  assert.equal(ledger.matrix.bySeverity.medium, 43);
  assert.equal(ledger.matrix.bySeverity.low, 2);
  assert.equal(ledger.matrix.byStatus.FIXED_VERIFIED, 66);
  assert.equal(ledger.matrix.byStatus.PARTIAL, 4);
  assert.equal(ledger.matrix.byStatus.OPEN, 0);
  assert.deepEqual(ledger.matrix.counts.high, {
    FIXED_VERIFIED: 23, PARTIAL: 2, OPEN: 0, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 25,
  });
  assert.deepEqual(ledger.matrix.counts.medium, {
    FIXED_VERIFIED: 41, PARTIAL: 2, OPEN: 0, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 43,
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

test('named open/partial High findings, resolved rows and the w366 opt-in / w350 caveats are pinned', () => {
  const ledger = readLedger();
  const byId = new Map(ledger.rows.map((r) => [r.id, r]));
  const md = readMarkdown();

  // No High row is OPEN at 3aa3f402. Exactly two High rows remain PARTIAL.
  const openHigh = ledger.rows.filter((r) => r.severity === 'high' && r.status === 'OPEN')
    .map((r) => r.id).sort();
  assert.deepEqual(openHigh, []);
  const partialHigh = ledger.rows.filter((r) => r.severity === 'high' && r.status === 'PARTIAL')
    .map((r) => r.id).sort();
  assert.deepEqual(partialHigh, ['W378-G1', 'W378-G2']);
  // No Medium row is OPEN; the two PARTIAL Medium rows are W378-G4 and SW-357-F2.
  assert.deepEqual(ledger.rows.filter((r) => r.severity === 'medium' && r.status === 'OPEN').map((r) => r.id), []);
  assert.deepEqual(ledger.rows.filter((r) => r.severity === 'medium' && r.status === 'PARTIAL')
    .map((r) => r.id).sort(), ['SW-357-F2', 'W378-G4']);

  // R02: 10 rows flipped to FIXED_VERIFIED at 3aa3f402, with named fix commits from the
  // merged delivery-review wave and the remaining limits kept explicit.
  const r02Ids = ['W350-R02-RESIDUAL', 'V10-R02-F01', 'V10-R02-F02', 'V10-R02-F03', 'V10-R02-F04',
    'V10-R02-F06', 'V10-R02-F07', 'V10-R02-F08', 'V10-R02-F09', 'V10-R02-F10'];
  for (const id of r02Ids) {
    const row = byId.get(id);
    assert.equal(row.status, 'FIXED_VERIFIED', `${id}: R02 row fixed-verified at 3aa3f402`);
    for (const c of ['946850c8ba9f6cc940ec013288118ef9458f07b6', '630cce85bd33ebdbeab32f97328d99c3b7d2a39e',
      'eec147a1cd32ff90be0910072dc9028d191afbac', '6bf7b37b60ac70004634ab23672c2acb6faf2f67',
      '9e4d9cc0cba3c1b65cc53fe3b55e88d8e00d2fd5', '017ad73ac2470d8b2ddb84a5161f101cbe0e0b31']) {
      assert.ok(row.fixCommits.includes(c), `${id}: fix commit ${c.slice(0, 8)} present`);
    }
    assert.match(row.remainingLimitation, /R02\/C4/);
    assert.match(row.remainingLimitation, /W581-F2/);
    assert.match(row.remainingLimitation, /W581-F3/);
    assert.match(row.remainingLimitation, /W581-F4/);
    assert.match(row.remainingLimitation, /W598-F1/);
    assert.match(row.remainingLimitation, /W598-F2/);
    assert.match(row.remainingLimitation, /not R02\/C4 qualified|NOT R02\/C4 QUALIFIED|NOT qualified/i);
    assert.match(row.remainingLimitation, /no production release/i);
    assert.ok(row.verificationDocs.includes('docs/implementation/workstreams/v10-r02-isolated-restore-hardening-wiring-validation.md'));
    assert.ok(row.verificationTests.includes('apps/local-runtime/test/v10-r02-isolated-restore-hardening-wiring-validation.test.js'));
    assert.ok(row.verificationTests.includes('apps/local-runtime/test/v10-r02-account-security-runtime-ui-validation.test.js'));
  }
  assert.match(byId.get('W350-R02-RESIDUAL').remainingLimitation, /NOT R02\/C4 QUALIFIED/);
  assert.match(byId.get('W350-R02-RESIDUAL').remainingLimitation, /NOT accepted/);
  assert.match(byId.get('W350-R02-RESIDUAL').remainingLimitation, /restoreDrill pass with 0 blockers/);
  assert.match(byId.get('W350-R02-RESIDUAL').remainingLimitation, /legacy account-free/);
  assert.ok(byId.get('W350-R02-RESIDUAL').fixCommits.includes('946850c8ba9f6cc940ec013288118ef9458f07b6'));
  assert.match(byId.get('V10-R02-F05').remainingLimitation, /runtime-wired owner-only isolated restore path/);
  assert.match(byId.get('V10-R02-F04').remainingLimitation, /migration 0069|0069/);

  // SW-357-F2: w564 wired evidenceGate; w625 wired ownerReadinessReport (2 of 5 cores);
  // three pure cores remain unwired -> PARTIAL.
  const sw357 = byId.get('SW-357-F2');
  assert.equal(sw357.status, 'PARTIAL');
  assert.equal(sw357.fixWorkstream, 'w564+w625');
  assert.deepEqual(sw357.fixCommits, ['419ba17be902f8d074747bb0427e1635f235a896', '13884d7fba37ad4d063b8348d6edb6daef60a866']);
  assert.match(sw357.remainingLimitation, /verificationDossier/);
  assert.match(sw357.remainingLimitation, /ownerReadinessReport/);
  assert.match(sw357.remainingLimitation, /permissionRehearsal/);
  assert.match(sw357.remainingLimitation, /faultLab/);
  assert.match(sw357.remainingLimitation, /three pure cores remain NOT wired/i);
  assert.ok(sw357.verificationTests.includes('apps/local-runtime/test/v10-qa01-qualification-evidence-wiring.test.js'));

  // W378-G2: CLI parity closed by w565 + independent w571, still PARTIAL (production key /
  // codesign absent). W378-G1/G4 remain PARTIAL.
  const g2 = byId.get('W378-G2');
  assert.equal(g2.status, 'PARTIAL');
  assert.equal(g2.fixWorkstream, 'w484+w565');
  assert.ok(g2.fixCommits.includes('26f86857591a7cb98de911807cdbe8fa5513cc59'));
  assert.ok(g2.fixCommits.includes('e88cc8ea214fe97c9bb68e45dd74a390f1abe346'));
  assert.match(g2.remainingLimitation, /CLI parity gap is closed/);
  assert.match(g2.remainingLimitation, /w571/);
  assert.match(g2.remainingLimitation, /8\/8 tests PASS/);
  assert.match(g2.remainingLimitation, /no production trusted key/i);
  assert.match(g2.remainingLimitation, /codesign/);
  assert.ok(g2.verificationTests.includes('apps/local-runtime/test/v7-p012-update-signing-cli-engine-parity-validation.test.js'));
  const g1 = byId.get('W378-G1');
  assert.equal(g1.status, 'PARTIAL');
  assert.match(g1.remainingLimitation, /NOT fully closed/);
  assert.match(g1.remainingLimitation, /no producer/i);
  assert.match(g1.remainingLimitation, /unsigned declaration/i);
  const g4 = byId.get('W378-G4');
  assert.equal(g4.status, 'PARTIAL');
  assert.match(g4.remainingLimitation, /Stays PARTIAL at 580ab2c7/);
  assert.match(g4.remainingLimitation, /no producer emits build-info/i);
  assert.match(g4.remainingLimitation, /unchanged|unsigned|never Verified/i);
  assert.equal(byId.get('W378-G3').status, 'FIXED_VERIFIED');

  // Named resolved set (kept from SW-397) is FIXED_VERIFIED.
  for (const id of ['W353-D1', 'W353-F1', 'W353-R1', 'W356-D1', 'W356-D2', 'W356-D3', 'W356-D4',
    'W362-F1', 'W362-F2', 'W370-F1', 'W370-F2', 'W374-D1', 'W359-F1', 'W359-F2', 'W359-G1']) {
    assert.equal(byId.get(id).status, 'FIXED_VERIFIED', `${id} must be FIXED_VERIFIED`);
  }
  // w366 G1 is fixed but opt-in only / default OFF; the limitation says so.
  assert.match(byId.get('W359-G1').remainingLimitation, /OPT-IN ONLY/);
  assert.match(byId.get('W359-G1').remainingLimitation, /DEFAULT OFF/);
  assert.match(byId.get('W359-G1').remainingLimitation, /SHALL_V7_INTEGRATION_REQUIRE_APPROVAL=1/);
  for (const id of ['W359-F1', 'W359-F2', 'W359-G1']) {
    const row = byId.get(id);
    assert.match(row.remainingLimitation, /No separate independent post-fix re-audit/);
    assert.match(row.verificationNote, /w366 modified the w359 validator's defect probes/);
  }

  // SW-566-F1 fixed by w569: persisted current requirements observed; F2/F3 lows stay open.
  const sw396 = byId.get('SW-396-F1');
  assert.equal(sw396.status, 'FIXED_VERIFIED');
  assert.match(sw396.remainingLimitation, /w569/);
  assert.match(sw396.remainingLimitation, /SW-566-F1 FIXED/);
  assert.match(sw396.remainingLimitation, /observed:true/);
  assert.match(sw396.remainingLimitation, /SW-566-F2|w566 F2\/F3/);
  assert.match(md, /SW-566-F1/);

  // Wave facts pinned in the Markdown.
  assert.match(md, /REFRESHED AT MERGED BASE 580ab2c7/);
  assert.match(md, /\*\*70 rows\*\* tracked: \*\*High 25\*\*, \*\*Medium 43\*\*/);
  assert.match(md, /\*\*66 FIXED_VERIFIED\*\*, \*\*4 PARTIAL\*\*, \*\*0 OPEN\*\*/);
  assert.match(md, /\*\*No matrix flip since the previous snapshot \(6292561c\)\*\*/);
  assert.match(md, /High \*\*23\/2\/0\*\*, Medium \*\*41\/2\/0\*\*, legacy Low \*\*2\/0\/0\*\*/);
  assert.match(md, /R05 strict faultLab — evidence-level PASS, not qualification/);
  assert.match(md, /R02\/C4 — genuine model pass, NOT qualified/);
  assert.match(md, /Help — RED/);
  assert.match(md, /1,039 controls \/ 997 hooked \/ 42 missing \/ 95\.96% RED/);
  assert.match(md, /164 `\?` triggers/);
  assert.match(md, /384 expanded specs/);
  assert.match(md, /30 articles \/ 18 critical \/ 160 EN \+ 160 AR sections \/ 60 examples/);
  assert.match(md, /c4a50834/);
  assert.match(md, /12a655a3/);
  assert.match(md, /9\/9 scenarios/);
  assert.match(md, /31\/31 criteria/);
  assert.match(md, /31\/31 negative controls detected/);
  assert.match(md, /0 real qualification days/);
  assert.match(md, /Active lanes at 580ab2c7 \| \*\*none at assignment — all round-129 w620–w630 merged\*\*/);
  assert.match(md, /\bNo GO\b/);
  assert.match(md, /blocked exactly 2 `account_manifest_missing`/);
  assert.match(md, /W598-F1/);
  assert.match(md, /W598-F2/);
  assert.match(md, /W581-F2/);
  assert.match(md, /W581-F3/);
  assert.match(md, /W581-F4/);
  assert.match(md, /W572-O1/);
  assert.match(md, /W572-O2/);
  assert.match(md, /W573-F1/);
  assert.match(md, /W573-F2/);
  assert.match(md, /W590-F1/);
  assert.match(md, /W590-F2/);
  assert.match(md, /W591-G1/);
  assert.match(md, /W594-F2/);
  assert.match(md, /W561-F1/);
  assert.match(md, /W577-F1/);
  assert.match(md, /w601/);
  assert.match(md, /w599/);
  for (const s of ['w562', 'w574', 'w582', 'w575', 'w585', 'w592', 'w581', 'w598', 'w560', 'w568', 'w572',
    'w577', 'w583', 'w590', 'w561', 'w578', 'w580', 'w591', 'w595', 'w579', 'w586', 'w594', 'w596',
    'w588', 'w565', 'w571', 'w570', 'w573', 'w601', 'w602', 'w604', 'w606', 'w607', 'w608', 'w610',
    'w611', 'w613', 'w614', 'w615', 'w616', 'w617']) {
    assert.ok(md.includes(s), `wave reference ${s} present in ledger`);
  }

  const lowSection = md.slice(md.indexOf('### 7.2 Low findings'), md.indexOf('The two legacy low rows'));
  for (const id of ['W561-F1', 'W561-F2', 'W572-O1', 'W572-O2', 'W573-F1', 'W573-F2', 'W581-F2', 'W581-F3',
    'W581-F4', 'W590-F1', 'W590-F2', 'W591-G1', 'W594-F1', 'W594-F2', 'W598-F1', 'W598-F2',
    'W607-F01', 'W607-F02', 'W607-F03', 'W607-F04', 'W607-F05', 'W607-F06', 'W607-F07',
    'W613-F1', 'W613-F2', 'W613-F3', 'W615-F1', 'W615-F2', 'W615-F3']) {
    assert.ok(lowSection.includes(`\`${id}\``), `${id} recorded in §7.2`);
  }
  for (const segment of [
    '| `W598-F1` | Medium | **FIXED by w604 + independently validated by w613 (8/8 incl. 4 Chromium PASS)** |',
    '| `W598-F2` | Low | **FIXED by w604 + independently validated by w613 PASS; residual W613-F2 fixed w614** |',
    '| `W581-F2` | Low | **OPEN** |',
    '| `W581-F3` | Low | **OPEN** |',
    '| `W581-F4` | Low | **OPEN** |',
    '| `W572-O1` | Low | **FIXED by w608 (fix-commit tests only; no separate independent post-fix audit)** |',
    '| `W572-O2` | Low | **FIXED by w608 (fix-commit tests only; no separate independent post-fix audit)** |',
    '| `W573-F1` | Medium | **FIXED by w601 (fix-commit tests only; no separate independent post-fix audit)** |',
    '| `W573-F2` | Low | **FIXED (wording amended) by w601** |',
    '| `W590-F1` | Low | **FIXED by w592 + independently verified w598** |',
    '| `W590-F2` | Medium | **FIXED by w588** |',
    '| `W591-G1` | Medium | **FIXED by w595** |',
    '| `W594-F2` | Low | **FIXED by w596** |',
    '| `W561-F1` | Low | **FIXED by w561** |',
    '| `W561-F2` | Low | **FIXED by w561** |',
    '| `W577-F1` | Low | **FIXED by w577** |',
    '| `SW-566-F1` | Medium | **FIXED by w569** |',
  ]) {
    assert.ok(lowSection.includes(segment), `§7.2 row segment present: ${segment}`);
  }
  // The previous snapshot's historical lines are preserved as history and still marked stale.
  assert.match(md, /W554-F1/);
  assert.match(md, /W553-O1/);
  assert.match(md, /W544-F1/);
  assert.match(md, /W378-G3/);
  assert.match(md, /W480-F1/);
  assert.match(md, /W541-O1/);
  assert.match(md, /W487-F1|SW-487-F1/);
  assert.match(md, /W378-G4/);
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
  assert.equal(a.asOf, '2026-12-23T20:05:00+04:00', 'snapshot as-of must be fixed, not derived from the clock');
  // Row order is the deterministic source-workstream order used by the register.
  assert.deepEqual(a.rows.map((r) => r.id), b.rows.map((r) => r.id));
  const ids = a.rows.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
});
