// Focused, offline policy tests for the VANTHOR historical-evidence allowlist.
// Reads the committed allowlist and runs the real guard read-only over this
// checkout. No network, live data, credentials or external services are used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALLOWLIST_SCHEMA,
  evaluateGuard,
} from '../../../scripts/branding/check-legacy-branding.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const ALLOWLIST_REL = 'scripts/branding/allowlist.json';
const allowlist = JSON.parse(readFileSync(path.join(ROOT, ALLOWLIST_REL), 'utf8'));
const historical = allowlist.entries.filter((entry) => entry.category === 'historical-evidence');
const compatibility = allowlist.entries.filter((entry) => entry.category === 'compatibility-fixture');
const otherReviewed = allowlist.entries.filter((entry) => entry.id === 'BG-001' || entry.id === 'BG-002');

// The original historical-evidence scope stays bounded; the wider reviewed baseline
// additions are pinned separately by vanthor-tests-compat-policy.test.js.

function isReviewedHistoricalPath(filePath) {
  if (filePath.startsWith('reports/evidence/')) return true;
  if (/^reports\/[^/]+\.md$/.test(filePath)) return true;
  if (filePath === 'reports/screenshots/phase2-visual-qa.json') return true;
  if (filePath === 'docs/implementation/workstreams/vanthor-brand-guard.md') return true; // pre-existing BG-002
  if (filePath.startsWith('docs/implementation/workstreams/')) {
    return filePath.endsWith('.md')
      && !filePath.startsWith('docs/implementation/workstreams/v8-shall-marketplace-');
  }
  if (filePath.startsWith('docs/implementation/capability-gap-2026-12-25/')) {
    return /^docs\/implementation\/capability-gap-2026-12-25\/[A-Za-z0-9_-]+\.(?:md|json)$/.test(filePath);
  }
  return /^docs\/implementation\/[A-Za-z0-9_-]+\.md$/.test(filePath);
}

test('the two pre-existing self-artifact entries are preserved and historical entries carry reviewed metadata', () => {
  assert.equal(allowlist.schema, ALLOWLIST_SCHEMA);
  assert.deepEqual(otherReviewed.map((entry) => entry.id), ['BG-001', 'BG-002']);
  assert.equal(otherReviewed[0].category, 'guard-self-test');
  assert.equal(otherReviewed[0].path, 'apps/local-runtime/test/vanthor-brand-guard.test.js');
  assert.equal(otherReviewed[1].category, 'migration');
  assert.equal(otherReviewed[1].path, 'docs/implementation/workstreams/vanthor-brand-guard.md');

  assert.ok(historical.length > 0, 'expected reviewed historical-evidence entries');
  assert.equal(new Set(allowlist.entries.map((entry) => entry.id)).size, allowlist.entries.length);
  for (const entry of historical) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.match(entry.risk, /^low\b/i, entry.id);
    assert.equal(entry.migrationStrategy, 'preserve historical evidence; do not rewrite', entry.id);
    assert.match(entry.reviewCondition, /archived\/deprecated under records policy/i, entry.id);
    assert.ok(typeof entry.reason === 'string' && entry.reason.trim().length >= 8, entry.id);
    assert.equal(entry.variant, undefined, entry.id);
    assert.equal(entry.expires, undefined, entry.id);
    assert.ok(!/[*?[\]{}]/.test(entry.path), entry.id);
    assert.ok(!entry.path.endsWith('/') && !entry.path.includes('..'), entry.id);
    assert.ok(isReviewedHistoricalPath(entry.path), `${entry.id}: ${entry.path}`);
  }
});

test('the original historical-evidence block is sorted by path with BG-141 and BG-150 pruned after evidence refreshes', () => {
  const original = historical.filter((entry) => Number(entry.id.split('-')[1]) <= 200);
  assert.equal(original.length, 196);
  assert.deepEqual(
    original.map((entry) => entry.path),
    [...original.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  const expectedIds = [];
  for (let n = 3; n <= 200; n += 1) if (n !== 150 && n !== 141) expectedIds.push(`BG-${String(n).padStart(3, '0')}`);
  assert.deepEqual(original.map((entry) => entry.id), expectedIds);
});

test('historical-evidence additions beyond the original block are dated implementation records', () => {
  const appended = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 201 && n <= 466;
  });
  assert.equal(appended.length, 26);
  for (const entry of appended) {
    assert.ok(entry.path.startsWith('docs/implementation/'), entry.id);
    assert.equal(entry.category, 'historical-evidence', entry.id);
  }
});

test('the follow-up historical-evidence block covers only dated docs and reports records from 2026-12-25', () => {
  const followUp = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 467 && n <= 475;
  });
  assert.equal(followUp.length, 8);
  for (const entry of followUp) {
    assert.ok(
      entry.path.startsWith('docs/implementation/') || entry.path.startsWith('reports/'),
      entry.id,
    );
    assert.equal(entry.category, 'historical-evidence', entry.id);
  }
});

test('the disk-pressure audit historical-evidence entries are dated docs and reports records from 2026-12-25', () => {
  const diskAudit = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 476 && n <= 478;
  });
  assert.equal(diskAudit.length, 2);
  assert.deepEqual(diskAudit.map((entry) => entry.id), ['BG-477', 'BG-478']);
  for (const entry of diskAudit) {
    assert.ok(
      entry.path.startsWith('docs/implementation/') || entry.path.startsWith('reports/'),
      entry.id,
    );
    assert.equal(entry.category, 'historical-evidence', entry.id);
  }
});

test('the capability-gap audit historical-evidence block is dated docs records from 2026-12-25', () => {
  const capabilityGap = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 479 && n <= 485;
  });
  assert.equal(capabilityGap.length, 7);
  assert.deepEqual(
    capabilityGap.map((entry) => entry.id),
    capabilityGap.map((_, index) => `BG-${String(479 + index)}`),
  );
  for (const entry of capabilityGap) {
    assert.ok(
      entry.path.startsWith('docs/implementation/capability-gap-2026-12-25/'),
      entry.id,
    );
    assert.equal(entry.category, 'historical-evidence', entry.id);
  }
});

test('the real guard accepts every allowlist entry with zero errors, no unused entry, and no unallowed finding', () => {
  const { report } = evaluateGuard({ root: ROOT });
  assert.equal(report.summary.allowlistErrors, 0, JSON.stringify(report.errors.slice(0, 5)));
  assert.equal(report.errors.length, 0);
  assert.equal(report.summary.expiredEntries, 0);
  assert.equal(report.summary.allowlistEntries, allowlist.entries.length);
  assert.equal(report.summary.allowlistMatchedEntries, allowlist.entries.length);
  assert.equal(report.summary.allowlistUnusedEntries, 0, JSON.stringify(report.allowlist.unusedEntryIds.slice(0, 10)));
  assert.equal(report.summary.allowlistCategories['historical-evidence'], historical.length);
  assert.equal(report.summary.unallowed, 0, 'reviewed baseline: every remaining finding is allowlisted');
});

test('all reports evidence and reviewed historical records are covered by their own entries', () => {
  const { report } = evaluateGuard({ root: ROOT });

  const unallowedReports = report.findings.filter(
    (finding) => !finding.allowlisted && finding.path.startsWith('reports/'),
  );
  assert.deepEqual(unallowedReports, []);

  for (const entry of historical) {
    const findings = report.findings.filter((finding) => finding.path === entry.path);
    assert.ok(findings.length > 0, `${entry.id} has no finding: ${entry.path}`);
    assert.ok(
      findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id),
      `${entry.id}: ${entry.path}`,
    );
  }

  for (const filePath of [
    'docs/implementation/CURRENT_CHECKPOINT.md',
    'docs/implementation/MASTER_SPECIFICATION.md',
  ]) {
    const entry = allowlist.entries.find((candidate) => candidate.path === filePath);
    assert.ok(entry && entry.category === 'historical-evidence', `${filePath} must be a reviewed historical record`);
    const findings = report.findings.filter((finding) => finding.path === filePath);
    assert.ok(findings.length > 0, `${filePath} expected to remain covered as a historical record`);
    assert.ok(findings.every((finding) => finding.allowlisted && finding.allowlistId === entry.id), filePath);
  }
});


test('the 9ec22706 integration historical-evidence block is BG-491..BG-500 dated reports records from 2026-12-25', () => {
  const finalIntegration = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 486 && n <= 503;
  });
  assert.equal(finalIntegration.length, 10);
  assert.deepEqual(finalIntegration.map((entry) => entry.id), finalIntegration.map((_, index) => `BG-${String(491 + index)}`));
  assert.deepEqual(
    finalIntegration.map((entry) => entry.path),
    [...finalIntegration.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  for (const entry of finalIntegration) {
    assert.ok(entry.path.startsWith('reports/evidence/'), entry.id);
    assert.equal(entry.category, 'historical-evidence', entry.id);
  }
});


test('the round 230 historical-evidence block is BG-504..BG-515 dated docs and reports records from 2026-12-25', () => {
  const round230 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 504 && n <= 516;
  });
  assert.equal(round230.length, 12);
  assert.deepEqual(round230.map((entry) => entry.id), round230.map((_, index) => `BG-${String(504 + index)}`));
  assert.deepEqual(
    round230.map((entry) => entry.path),
    [...round230.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  for (const entry of round230) {
    assert.ok(entry.path.startsWith('docs/implementation/') || entry.path.startsWith('reports/evidence/'), entry.id);
    assert.equal(entry.category, 'historical-evidence', entry.id);
  }
});


test('the final round 230 historical-evidence entry BG-517 is the dated device-B gate integration result', () => {
  const finalRound230 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 517 && n <= 517;
  });
  assert.equal(finalRound230.length, 1);
  assert.equal(finalRound230[0].id, 'BG-517');
  assert.equal(finalRound230[0].path, 'reports/evidence/device-b-git-gate-2026-12-25/integration-result.json');
  assert.equal(finalRound230[0].category, 'historical-evidence');
});


test('the round 231 historical-evidence block is BG-518..BG-521 dated Device B CI placement/gate records', () => {
  const round231 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 518 && n <= 521;
  });
  assert.equal(round231.length, 4);
  assert.deepEqual(round231.map((entry) => entry.id), round231.map((_, index) => `BG-${String(518 + index)}`));
  assert.deepEqual(
    round231.map((entry) => entry.path),
    [...round231.map((entry) => entry.path)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  for (const entry of round231) {
    assert.ok(entry.path.startsWith('reports/evidence/device-b-'), entry.id);
    assert.equal(entry.category, 'historical-evidence', entry.id);
  }
});


test('the round 232 historical-evidence block is BG-522..BG-523 dated Device B gate records', () => {
  const round232 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 522 && n <= 523;
  });
  assert.equal(round232.length, 2);
  assert.deepEqual(round232.map((entry) => entry.id), ['BG-522', 'BG-523']);
  for (const entry of round232) {
    assert.ok(entry.path.startsWith('reports/evidence/device-b-git-gate-2026-12-25-r232/'), entry.id);
    assert.equal(entry.category, 'historical-evidence', entry.id);
  }
});


test('the round 233 historical-evidence block is BG-525..BG-528 dated Device B change-impact/gate records', () => {
  const round233 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 524 && n <= 528;
  });
  assert.equal(round233.length, 4);
  assert.deepEqual(round233.map((entry) => entry.id), round233.map((_, index) => `BG-${String(525 + index)}`));
  for (const entry of round233) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(entry.path.includes('device-b-'), entry.id);
  }
});


test('the round 234 historical-evidence block is BG-529..BG-537 dated Device B cache-policy/gate records', () => {
  const round234 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 529 && n <= 537;
  });
  assert.equal(round234.length, 9);
  assert.deepEqual(round234.map((entry) => entry.id), round234.map((_, index) => `BG-${String(529 + index)}`));
  for (const entry of round234) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(entry.path.startsWith('reports/evidence/device-b-'), entry.id);
  }
});


test('the round 235 historical-evidence block is BG-538..BG-544 dated distributed CI/local-AI records', () => {
  const round235 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 538 && n <= 545;
  });
  assert.equal(round235.length, 7);
  assert.deepEqual(round235.map((entry) => entry.id), round235.map((_, index) => `BG-${String(538 + index)}`));
  for (const entry of round235) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(entry.path.startsWith('reports/evidence/'), entry.id);
  }
});


test('the round 236 historical-evidence block is BG-546..BG-550 dated Device B worktree-ownership gate records', () => {
  const round236 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 546 && n <= 550;
  });
  assert.equal(round236.length, 5);
  assert.deepEqual(round236.map((entry) => entry.id), round236.map((_, index) => `BG-${String(546 + index)}`));
  for (const entry of round236) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(entry.path.startsWith('reports/evidence/device-b-'), entry.id);
  }
});


test('the round 237 historical-evidence block is BG-551..BG-556 dated distributed CI records', () => {
  const round237 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 551 && n <= 556;
  });
  assert.equal(round237.length, 6);
  assert.deepEqual(round237.map((entry) => entry.id), round237.map((_, index) => `BG-${String(551 + index)}`));
  for (const entry of round237) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(entry.path.startsWith('reports/evidence/device-b-distributed-ci-r237/'), entry.id);
  }
});


test('the round 238 historical-evidence block is BG-557..BG-563 dated Device B local-model concurrency gate records', () => {
  const round238 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 557 && n <= 563;
  });
  assert.equal(round238.length, 7);
  assert.deepEqual(round238.map((entry) => entry.id), round238.map((_, index) => `BG-${String(557 + index)}`));
  for (const entry of round238) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(entry.path.startsWith('reports/evidence/device-b-'), entry.id);
  }
});


test('the round 239 historical-evidence block is BG-564..BG-570 dated Device B budget-forecast gate records', () => {
  const round239 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 564 && n <= 570;
  });
  assert.equal(round239.length, 7);
  assert.deepEqual(round239.map((entry) => entry.id), round239.map((_, index) => `BG-${String(564 + index)}`));
  for (const entry of round239) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(entry.path.startsWith('reports/evidence/device-b-'), entry.id);
  }
});


test('the round 240 historical-evidence block is BG-571..BG-579 dated Device B model-broker gate records', () => {
  const round240 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 571 && n <= 579;
  });
  assert.equal(round240.length, 9);
  assert.deepEqual(round240.map((entry) => entry.id), round240.map((_, index) => `BG-${String(571 + index)}`));
  for (const entry of round240) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(entry.path.startsWith('reports/evidence/device-b-'), entry.id);
  }
});


test('the round 241 historical-evidence block is BG-580..BG-585 dated distributed CI records', () => {
  const round241 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 580 && n <= 585;
  });
  assert.equal(round241.length, 6);
  assert.deepEqual(round241.map((entry) => entry.id), round241.map((_, index) => `BG-${String(580 + index)}`));
  for (const entry of round241) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(entry.path.startsWith('reports/evidence/device-b-distributed-ci-r241/'), entry.id);
  }
});


test('the round 243 historical-evidence block is BG-586..BG-596 dated Device B pool-controller gate records', () => {
  const round243 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 586 && n <= 596;
  });
  assert.equal(round243.length, 11);
  assert.deepEqual(round243.map((entry) => entry.id), round243.map((_, index) => `BG-${String(586 + index)}`));
  for (const entry of round243) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(entry.path.startsWith('reports/evidence/device-b-'), entry.id);
  }
});


test('the round 244 historical-evidence block is BG-600..BG-606 (7 of the mixed BG-597..606 block)', () => {
  const round244 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 597 && n <= 606;
  });
  assert.equal(round244.length, 7);
  assert.deepEqual(round244.map((entry) => entry.id), round244.map((_, index) => `BG-${String(600 + index)}`));
  for (const entry of round244) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(entry.path.startsWith('reports/evidence/'), entry.id);
  }
});


test('the round 245 historical-evidence block is BG-608..BG-620 inside the mixed BG-607..621 block', () => {
  const round245 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 607 && n <= 621;
  });
  assert.equal(round245.length, 13);
  assert.deepEqual(round245.map((entry) => entry.id), round245.map((_, index) => `BG-${String(608 + index)}`));
  for (const entry of round245) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(entry.path.startsWith('reports/evidence/device-b-'), entry.id);
  }
});


test('the round 246 historical-evidence block is BG-623..BG-628 inside the mixed BG-622..628 block', () => {
  const round246 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 622 && n <= 628;
  });
  assert.equal(round246.length, 6);
  assert.deepEqual(round246.map((entry) => entry.id), round246.map((_, index) => `BG-${String(623 + index)}`));
  for (const entry of round246) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(entry.path.startsWith('reports/evidence/device-b-distributed-ci-r246/'), entry.id);
  }
});


test('the round 246 audit-fix historical-evidence block is BG-629..BG-630', () => {
  const round246AuditFix = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 629 && n <= 630;
  });
  assert.equal(round246AuditFix.length, 2);
  assert.deepEqual(round246AuditFix.map((entry) => entry.id), round246AuditFix.map((_, index) => `BG-${String(629 + index)}`));
  for (const entry of round246AuditFix) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(/w857-repro-after-fix\.txt$/.test(entry.path), entry.id);
  }
});


test('the round 247 historical-evidence block is BG-631..BG-633 dated audit-fix verification logs', () => {
  const round247 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 631 && n <= 633;
  });
  assert.equal(round247.length, 3);
  assert.deepEqual(round247.map((entry) => entry.id), round247.map((_, index) => `BG-${String(631 + index)}`));
  for (const entry of round247) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(entry.path.startsWith('reports/evidence/'), entry.id);
  }
});


test('the round 248 historical-evidence block is BG-634..BG-645 dated task-router and w865 pin-probe records', () => {
  const round248 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 634 && n <= 645;
  });
  assert.equal(round248.length, 12);
  assert.deepEqual(round248.map((entry) => entry.id), round248.map((_, index) => `BG-${String(634 + index)}`));
  for (const entry of round248) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(entry.path.startsWith('reports/evidence/'), entry.id);
  }
});


test('the round 249 historical-evidence block is BG-647..BG-656; BG-646 is the narrow migration doc', () => {
  const round249 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 646 && n <= 656;
  });
  assert.equal(round249.length, 10);
  assert.deepEqual(round249.map((entry) => entry.id), round249.map((_, index) => `BG-${String(647 + index)}`));
  for (const entry of round249) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(entry.path.startsWith('reports/evidence/'), entry.id);
  }
});


test('the round 250 historical-evidence block is BG-657..BG-660 dated remote-worker identity recovery records', () => {
  const round250 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 657 && n <= 660;
  });
  assert.equal(round250.length, 4);
  assert.deepEqual(round250.map((entry) => entry.id), round250.map((_, index) => `BG-${String(657 + index)}`));
  for (const entry of round250) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.ok(entry.path.startsWith('reports/evidence/remote-worker-identity-recovery-2026-12-26/'), entry.id);
  }
});


test('the round 251 historical tail is BG-663..BG-664 after two reviewed compatibility-fixture entries', () => {
  const round251 = historical.filter((entry) => {
    const n = Number(entry.id.split('-')[1]);
    return n >= 661 && n <= 664;
  });
  assert.equal(round251.length, 2);
  assert.deepEqual(round251.map((entry) => entry.id), ['BG-663', 'BG-664']);
  assert.deepEqual(round251.map((entry) => entry.path), [
    'docs/implementation/workstreams/w876-g1-local-ai-app-injection.md',
    'reports/evidence/w877-ops-center-ui-overview/live-run.txt',
  ]);
  for (const entry of round251) {
    assert.equal(entry.category, 'historical-evidence', entry.id);
    assert.equal(entry.owner, 'Lead', entry.id);
    assert.equal(entry.migrationStrategy, 'preserve historical evidence; do not rewrite', entry.id);
  }
});


test('the round 252 historical tail is BG-666 after the BG-665 compatibility fixture', () => {
  const round252 = historical.filter((entry) => Number(entry.id.split('-')[1]) >= 665);
  assert.equal(round252.length, 1);
  assert.deepEqual(round252.map((entry) => entry.id), ['BG-666']);
  assert.equal(round252[0].path, 'reports/evidence/w891-ops-approvals-center/live-run.txt');
  assert.equal(round252[0].category, 'historical-evidence');
  assert.equal(round252[0].owner, 'Lead');
  assert.equal(round252[0].migrationStrategy, 'preserve historical evidence; do not rewrite');
});
