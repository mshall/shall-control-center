// V10 HIGH/MEDIUM findings remediation ledger — SW-475 / P0-12 (follow-up of SW-465; originally SW-397 / R07 / R08).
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
  assert.equal(ledger.asOf, '2026-12-23T10:10:00+04:00');
  assert.equal(ledger.branch, 'swarm/v7-high-findings-ledger-followup');
  assert.equal(ledger.refreshTaskId, 'SW-475 / P0-12');
  assert.equal(ledger.previousBaseCommit, '20ae087a6b10ef4b3cbe23b787e5f1c824ea4f45');
  assert.equal(ledger.baseCommit, 'a3a8a204517bb6a3d42215905808841c8d7b4d6e');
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

  // Refreshed snapshot at a3a8a204: 69 rows (25 high / 42 medium / 2 legacy named low),
  // 51 FIXED_VERIFIED / 11 PARTIAL / 7 OPEN (High 16/7/2, Medium 33/4/5).
  assert.equal(ledger.matrix.total, 69);
  assert.equal(ledger.matrix.bySeverity.high, 25);
  assert.equal(ledger.matrix.bySeverity.medium, 42);
  assert.equal(ledger.matrix.bySeverity.low, 2);
  assert.equal(ledger.matrix.byStatus.FIXED_VERIFIED, 51);
  assert.equal(ledger.matrix.byStatus.PARTIAL, 11);
  assert.equal(ledger.matrix.byStatus.OPEN, 7);
  assert.deepEqual(ledger.matrix.counts.high, {
    FIXED_VERIFIED: 16, PARTIAL: 7, OPEN: 2, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 25,
  });
  assert.deepEqual(ledger.matrix.counts.medium, {
    FIXED_VERIFIED: 33, PARTIAL: 4, OPEN: 5, STALE_EVIDENCE: 0, UNQUALIFIED: 0, total: 42,
  });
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

  // Exactly these two High rows are OPEN at a3a8a204.
  const openHigh = ledger.rows.filter((r) => r.severity === 'high' && r.status === 'OPEN')
    .map((r) => r.id).sort();
  assert.deepEqual(openHigh, ['W350-R02-RESIDUAL', 'W378-G2'].sort());

  // Seven High rows are PARTIAL: the six w350 additive/unwired rows plus the routed-but-incomplete W378-G1.
  const partialHigh = ledger.rows.filter((r) => r.severity === 'high' && r.status === 'PARTIAL')
    .map((r) => r.id).sort();
  assert.deepEqual(partialHigh, ['V10-R02-F01', 'V10-R02-F02', 'V10-R02-F03', 'V10-R02-F04',
    'V10-R02-F06', 'V10-R02-F08', 'W378-G1'].sort());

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
  assert.match(residual.remainingLimitation, /a3a8a204/);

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
  for (const id of ['W378-G2', 'W378-G3', 'W378-G4']) {
    assert.equal(byId.get(id).status, 'OPEN', `${id} must stay OPEN`);
  }
  assert.match(byId.get('W378-G2').remainingLimitation, /no signature\/notarization\/provenance gate/i);

  // w382 F1 (w399) and F2 (w408/w412/w424 + w437) are fixed-verified; plugin-health route stays unwired.
  assert.equal(byId.get('SW-382-F1').status, 'FIXED_VERIFIED');
  assert.equal(byId.get('SW-382-F2').status, 'FIXED_VERIFIED');
  assert.match(byId.get('SW-382-F2').remainingLimitation, /still unwired/i);

  // w386 version mismatch fixed by w389 and validated by w415.
  assert.equal(byId.get('W386-V1').status, 'FIXED_VERIFIED');

  // w350-F05 runtime manifest sealed (w398, validated w414), still additive/unwired.
  assert.equal(byId.get('V10-R02-F05').status, 'FIXED_VERIFIED');
  assert.match(byId.get('V10-R02-F05').remainingLimitation, /NOT runtime-wired/);

  // New post-snapshot rows and their statuses at a3a8a204.
  // SW-395-F01 is the only remaining PARTIAL of the 16 post-snapshot rows.
  assert.equal(byId.get('SW-395-F01').status, 'PARTIAL');
  for (const id of ['SW-396-F1', 'SW-396-F2', 'SW-396-F3', 'W414-F1', 'G-W417-5', 'SW-435-F1', 'G-W436-1',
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

  // Graph F1-F4 independently confirmed by w460; route still UNWIRED; residual Low W460-R1 open.
  for (const id of ['SW-440-F1', 'SW-440-F2', 'SW-440-F3', 'SW-440-F4']) {
    const row = byId.get(id);
    assert.equal(row.status, 'FIXED_VERIFIED');
    assert.ok(row.verificationDocs.includes('docs/implementation/workstreams/v71-p108-project-graph-route-fixes-validation.md'));
    assert.match(row.remainingLimitation, /w460/);
    assert.match(row.remainingLimitation, /UNWIRED/);
  }
  // Health F1/F2/F4 independently confirmed by w462; w458 wired validation; route wired w445.
  for (const id of ['SW-447-F1', 'SW-447-F2', 'SW-447-F4']) {
    const row = byId.get(id);
    assert.equal(row.status, 'FIXED_VERIFIED');
    assert.ok(row.verificationDocs.includes('docs/implementation/workstreams/v71-p108-project-health-route-fixes-validation.md'));
    assert.match(row.remainingLimitation, /w462/);
    assert.match(row.remainingLimitation, /w458/);
  }
  // G-W436-1 no longer says the HTTP outbox gap is open.
  assert.doesNotMatch(byId.get('G-W436-1').remainingLimitation, /SW-452-F1, OPEN/);
  assert.match(byId.get('G-W436-1').remainingLimitation, /FIXED_VERIFIED/);

  // Prerequisite caveats stay explicit in the Markdown.
  const md = readMarkdown();
  assert.match(md, /R05 strict faultLab verdict still FAIL \(3\/9 scenarios pass/);
  assert.match(md, /11\/31 criteria passed/);
  assert.match(md, /6\/9 blocked/);
  assert.match(md, /40 blocking blockers/);
  assert.match(md, /0 real qualification days/);
  assert.match(md, /18 critical articles still pending independent review/);
  assert.match(md, /W454-F1[^\n]*OPEN/);
  assert.match(md, /W460-R1[^\n]*OPEN/);
  assert.match(md, /SW-453-F1[^\n]*FIXED_VERIFIED/);
  assert.match(md, /still blocked with exactly \*\*2\*\* `account_manifest_missing` blockers/);
  assert.match(md, /w460 `3ff386e2`/);
  assert.match(md, /w462 `73a86e68`/);
  assert.match(md, /w467 `9b0ffefa`/);
  assert.match(md, /w472 pending/);
  assert.match(md, /w468 pending/);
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
  assert.equal(a.asOf, '2026-12-23T10:10:00+04:00', 'snapshot as-of must be fixed, not derived from the clock');
  // Row order is the deterministic source-workstream order used by the register.
  assert.deepEqual(a.rows.map((r) => r.id), b.rows.map((r) => r.id));
  const ids = a.rows.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
});
