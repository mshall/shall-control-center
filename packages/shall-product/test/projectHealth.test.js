import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  PROJECT_HEALTH_SCHEMA,
  PROJECT_HEALTH_VERSION,
  PROJECT_HEALTH_KIND,
  PROJECT_HEALTH_STATUSES,
  PROJECT_HEALTH_STATUS_RANK,
  PROJECT_HEALTH_SEVERITIES,
  PROJECT_HEALTH_SEVERITY_RANK,
  PROJECT_HEALTH_TREND_DIRECTIONS,
  PROJECT_HEALTH_DIMENSIONS,
  PROJECT_HEALTH_REASON_CLASSIFICATIONS,
  PROJECT_HEALTH_REASON_CATALOG,
  PROJECT_HEALTH_ACCESS,
  DEFAULT_PROJECT_HEALTH_POLICY,
  ProjectHealthError,
  evaluateProjectHealth,
  digestProjectHealth,
  redactSecrets,
} from '../src/projectHealth.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const RECENT = new Date(NOW - 2 * HOUR).toISOString();
const RECENT_DAY = new Date(NOW - DAY).toISOString();
const OLD = new Date(NOW - 30 * DAY).toISOString();
const FUTURE = new Date(NOW + HOUR).toISOString();

function healthyInput() {
  return {
    project: {
      id: 'project-synthetic',
      name: 'Synthetic Workspace',
      repository: 'acme/synthetic',
      defaultBranch: 'main',
    },
    owner: { id: 'owner-1', name: 'Avery Owner', role: 'owner' },
    ci: {
      runs: [
        {
          id: 'ci-build',
          workflow: 'build',
          mandatory: true,
          status: 'success',
          completedAt: RECENT,
          url: 'https://ci.example.test/runs/1',
          owner: 'Avery Owner',
        },
      ],
    },
    checks: [
      { id: 'check-unit', name: 'unit tests', mandatory: true, status: 'passed', completedAt: RECENT },
    ],
    risks: [],
    delivery: {
      deliveries: [
        { id: 'delivery-1', version: '1.4.0', status: 'succeeded', deployedAt: RECENT_DAY },
      ],
    },
    dependencies: [
      {
        id: 'dep-json',
        name: 'json-lib',
        version: '2.0.0',
        latestVersion: '2.0.0',
        lastCheckedAt: RECENT,
      },
    ],
    coverage: { percent: 82, observedAt: RECENT },
    security: { posture: 'passing', criticalFindings: 0, highFindings: 0, observedAt: RECENT },
  };
}

function assertHealthError(fn, code) {
  assert.throws(fn, (error) => error instanceof ProjectHealthError && error.code === code);
}

function reasonCodes(health) {
  return health.reasons.map((reason) => reason.code);
}

function expectStatus(input, expected, extra = {}) {
  const health = evaluateProjectHealth(input, { now: NOW, ...extra });
  assert.equal(health.status, expected);
  assert.equal(health.healthy, expected === 'healthy');
  return health;
}

test('healthy: a complete fresh snapshot is healthy, frozen and digest-verified', () => {
  const input = healthyInput();
  const health = evaluateProjectHealth(input, { now: NOW });

  assert.equal(health.schema, PROJECT_HEALTH_SCHEMA);
  assert.equal(health.version, PROJECT_HEALTH_VERSION);
  assert.equal(health.kind, PROJECT_HEALTH_KIND);
  assert.equal(health.evaluatedAt, NOW_ISO);
  assert.equal(health.status, 'healthy');
  assert.equal(health.severity, 'none');
  assert.equal(health.healthy, true);
  assert.deepEqual(health.reasons, []);
  assert.deepEqual(health.unhealthyReasons, []);
  assert.deepEqual(health.unknownReasons, []);
  assert.deepEqual(health.warningReasons, []);
  assert.deepEqual(health.nextActions, []);
  assert.deepEqual(health.trend, {
    direction: 'unknown',
    comparable: false,
    previous: null,
    statusChanged: false,
    severityChanged: false,
    severityDelta: null,
    addedReasonCodes: [],
    resolvedReasonCodes: [],
  });
  assert.deepEqual(health.owner, { id: 'owner-1', name: 'Avery Owner', role: 'owner' });
  assert.deepEqual(health.project, {
    id: 'project-synthetic',
    name: 'Synthetic Workspace',
    repository: 'acme/synthetic',
    defaultBranch: 'main',
  });
  assert.deepEqual(health.policy, DEFAULT_PROJECT_HEALTH_POLICY);
  for (const dimension of PROJECT_HEALTH_DIMENSIONS) {
    assert.equal(health.dimensions[dimension].status, 'healthy', `${dimension} should be healthy`);
    assert.equal(health.dimensions[dimension].severity, 'none');
    assert.deepEqual(health.dimensions[dimension].reasonCodes, []);
  }
  assert.equal(health.freshness.state, 'fresh');
  assert.equal(health.freshness.staleCount, 0);
  assert.equal(health.freshness.undatedCount, 0);
  assert.equal(health.freshness.futureCount, 0);
  assert.equal(health.redaction.applied, false);
  assert.equal(health.redaction.redactedValues, 0);
  assert.equal(health.access.readOnly, true);
  assert.equal(health.access.automatic, false);
  assert.equal(health.access.executesActions, false);
  assert.equal(health.access.grantsAuthorization, false);
  assert.equal(health.summary.reasonCount, 0);
  assert.equal(health.summary.blockerCount, 0);
  assert.equal(health.summary.coveragePercent, 82);
  assert.equal(health.summary.activeOwnerCount, 1);

  assert.match(health.digest, /^[0-9a-f]{64}$/);
  assert.equal(digestProjectHealth(health), health.digest);

  assert.equal(Object.isFrozen(health), true);
  assert.equal(Object.isFrozen(health.dimensions), true);
  assert.equal(Object.isFrozen(health.dimensions.ci.runs[0]), true);
  assert.equal(Object.isFrozen(health.nextActions), true);
  assert.equal(Object.isFrozen(PROJECT_HEALTH_REASON_CATALOG), true);
  assert.equal(Object.isFrozen(PROJECT_HEALTH_ACCESS), true);
  assert.equal(Object.isFrozen(DEFAULT_PROJECT_HEALTH_POLICY), true);
});

test('deterministic: identical inputs give identical bytes; input order does not matter; inputs are not mutated', () => {
  const input = healthyInput();
  input.ci.runs.push({
    id: 'ci-lint',
    workflow: 'lint',
    mandatory: false,
    status: 'success',
    completedAt: RECENT,
  });
  input.checks.push({ id: 'check-a11y', name: 'a11y', mandatory: false, status: 'passed', completedAt: RECENT });
  input.risks.push({
    id: 'risk-1',
    title: 'Synthetic medium risk',
    severity: 'medium',
    status: 'open',
    owner: 'Avery Owner',
  });
  input.dependencies.push({
    id: 'dep-types',
    name: 'types-lib',
    version: '1.0.0',
    latestVersion: '1.0.0',
    lastCheckedAt: RECENT,
  });
  input.delivery.deliveries.unshift({
    id: 'delivery-0',
    version: '1.3.0',
    status: 'succeeded',
    deployedAt: new Date(NOW - 2 * DAY).toISOString(),
  });
  input.owners = [
    { id: 'owner-2', name: 'Jordan Maintainer', role: 'maintainer' },
    { id: 'owner-1', name: 'Avery Owner', role: 'owner', primary: true },
  ];
  delete input.owner;

  const before = JSON.stringify(input);
  const first = evaluateProjectHealth(input, { now: NOW });
  const second = evaluateProjectHealth(input, { now: NOW });
  assert.equal(JSON.stringify(input), before, 'input must not be mutated');
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(first.digest, second.digest);
  assert.equal(first.status, 'degraded');
  assert.equal(first.owner.name, 'Avery Owner');

  const reversed = JSON.parse(before);
  reversed.ci.runs.reverse();
  reversed.checks.reverse();
  reversed.risks.reverse();
  reversed.dependencies.reverse();
  reversed.delivery.deliveries.reverse();
  reversed.owners.reverse();
  const shuffled = evaluateProjectHealth(reversed, { now: NOW });
  assert.equal(shuffled.digest, first.digest, 'array input order must not change the canonical result');
  assert.equal(JSON.stringify(shuffled), JSON.stringify(first));
});

test('deterministic clock: options.now and options.clock agree; the clock is called once; same data ages differently with the clock', () => {
  const input = healthyInput();
  let calls = 0;
  const viaClock = evaluateProjectHealth(input, {
    clock: () => {
      calls += 1;
      return new Date(NOW);
    },
  });
  assert.equal(calls, 1);
  assert.equal(viaClock.evaluatedAt, NOW_ISO);
  const viaNow = evaluateProjectHealth(input, { now: NOW });
  assert.deepEqual(viaClock, viaNow);
  assert.equal(viaClock.digest, viaNow.digest);

  const later = evaluateProjectHealth(input, { now: NOW + 2 * DAY });
  assert.equal(later.healthy, false);
  assert.equal(later.status, 'unhealthy');
  assert.equal(later.severity, 'high');
  assert.equal(later.freshness.state, 'stale');
  assert.ok(later.freshness.staleEvidence.length > 0);
  assert.ok(reasonCodes(later).includes('ci_evidence_stale'));
  assert.ok(reasonCodes(later).includes('security_evidence_stale'));
  assert.equal(JSON.stringify(input), JSON.stringify(healthyInput()), 'input unchanged after all evaluations');
});

test('failing mandatory CI is unhealthy; optional CI is a degraded warning; the latest run per workflow supersedes older runs', () => {
  const failing = healthyInput();
  failing.ci.runs[0].status = 'failure';
  const unhealthy = expectStatus(failing, 'unhealthy');
  assert.equal(unhealthy.severity, 'high');
  assert.equal(unhealthy.summary.failingMandatoryCiCount, 1);
  assert.deepEqual(unhealthy.dimensions.ci.failingMandatoryRunIds, ['ci-build']);
  assert.deepEqual(unhealthy.unhealthyReasons.map((reason) => reason.code), ['mandatory_ci_failed']);
  assert.equal(unhealthy.dimensions.ci.status, 'unhealthy');
  const action = unhealthy.nextActions.find((entry) => entry.code === 'mandatory_ci_failed');
  assert.ok(action);
  assert.equal(action.priority, 'high');
  assert.deepEqual(action.evidenceIds, ['ci-build']);
  assert.equal(action.owner.name, 'Avery Owner');
  assert.equal(action.reasonCodes[0], 'mandatory_ci_failed');

  const optional = healthyInput();
  optional.ci.runs.push({
    id: 'ci-nightly',
    workflow: 'nightly',
    mandatory: false,
    status: 'failure',
    completedAt: RECENT,
  });
  const degraded = expectStatus(optional, 'degraded');
  assert.equal(degraded.severity, 'medium');
  assert.deepEqual(degraded.warningReasons.map((reason) => reason.code), ['optional_ci_failed']);
  assert.equal(degraded.summary.failingMandatoryCiCount, 0);

  const superseded = healthyInput();
  superseded.ci.runs.push({
    id: 'ci-build-old',
    workflow: 'build',
    mandatory: true,
    status: 'failure',
    completedAt: new Date(NOW - DAY).toISOString(),
  });
  const replaced = expectStatus(superseded, 'healthy');
  assert.equal(replaced.dimensions.ci.counts.superseded, 1);
  assert.equal(replaced.dimensions.ci.counts.failedMandatory, 0);
  assert.equal(replaced.dimensions.ci.runs.find((run) => run.id === 'ci-build-old').current, false);
  assert.equal(replaced.dimensions.ci.runs.find((run) => run.id === 'ci-build').current, true);

  const refailed = healthyInput();
  refailed.ci.runs[0].completedAt = new Date(NOW - DAY).toISOString();
  refailed.ci.runs.push({
    id: 'ci-build-new',
    workflow: 'build',
    mandatory: true,
    status: 'failure',
    completedAt: RECENT,
  });
  expectStatus(refailed, 'unhealthy');

  const pending = healthyInput();
  pending.ci.runs[0].status = 'in_progress';
  delete pending.ci.runs[0].completedAt;
  pending.ci.runs[0].startedAt = RECENT;
  const unknownHealth = expectStatus(pending, 'unknown');
  assert.ok(reasonCodes(unknownHealth).includes('mandatory_ci_pending'));

  const missing = healthyInput();
  missing.ci = { runs: [] };
  const noCi = expectStatus(missing, 'unknown');
  assert.ok(reasonCodes(noCi).includes('ci_evidence_missing'));
});

test('failing checks: mandatory failure blocks health, optional failure degrades, mandatory pending is unknown', () => {
  const mandatoryFailure = healthyInput();
  mandatoryFailure.checks[0].status = 'failure';
  const unhealthy = expectStatus(mandatoryFailure, 'unhealthy');
  assert.deepEqual(unhealthy.unhealthyReasons.map((reason) => reason.code), ['mandatory_check_failed']);
  assert.deepEqual(unhealthy.dimensions.checks.failingMandatoryCheckIds, ['check-unit']);
  assert.equal(unhealthy.dimensions.checks.status, 'unhealthy');

  const optionalFailure = healthyInput();
  optionalFailure.checks.push({ id: 'check-lint', name: 'lint', mandatory: false, status: 'failed', completedAt: RECENT });
  const degraded = expectStatus(optionalFailure, 'degraded');
  assert.ok(reasonCodes(degraded).includes('optional_check_failed'));
  assert.equal(degraded.summary.failingMandatoryCheckCount, 0);

  const pending = healthyInput();
  pending.checks[0].status = 'in_progress';
  delete pending.checks[0].completedAt;
  pending.checks[0].observedAt = RECENT;
  const unknown = expectStatus(pending, 'unknown');
  assert.ok(reasonCodes(unknown).includes('mandatory_check_pending'));

  const noChecks = healthyInput();
  delete noChecks.checks;
  const missing = expectStatus(noChecks, 'unknown');
  assert.ok(reasonCodes(missing).includes('checks_evidence_missing'));

  const explicitlyEmpty = healthyInput();
  explicitlyEmpty.checks = [];
  expectStatus(explicitlyEmpty, 'healthy');
});

test('risks: open critical blocks; high degrades; closed/accepted are not open; overdue is a warning', () => {
  const critical = healthyInput();
  critical.risks.push({
    id: 'risk-critical',
    title: 'Synthetic critical risk',
    severity: 'critical',
    status: 'open',
    owner: 'Avery Owner',
  });
  const unhealthy = expectStatus(critical, 'unhealthy');
  assert.equal(unhealthy.severity, 'critical');
  assert.deepEqual(unhealthy.unhealthyReasons.map((reason) => reason.code), ['critical_risk_open']);
  assert.equal(unhealthy.dimensions.risks.counts.openCritical, 1);
  assert.equal(unhealthy.summary.openCriticalRiskCount, 1);
  assert.deepEqual(unhealthy.dimensions.risks.openCriticalRiskIds, ['risk-critical']);

  const closedCritical = healthyInput();
  closedCritical.risks.push({
    id: 'risk-closed',
    title: 'Synthetic closed risk',
    severity: 'critical',
    status: 'closed',
  });
  expectStatus(closedCritical, 'healthy');

  const acceptedCritical = healthyInput();
  acceptedCritical.risks.push({
    id: 'risk-accepted',
    title: 'Synthetic accepted risk',
    severity: 'critical',
    status: 'accepted',
  });
  expectStatus(acceptedCritical, 'healthy');

  const high = healthyInput();
  high.risks.push({ id: 'risk-high', title: 'Synthetic high risk', severity: 'high', status: 'open', owner: 'Avery Owner' });
  const degraded = expectStatus(high, 'degraded');
  assert.equal(degraded.severity, 'high');
  assert.ok(reasonCodes(degraded).includes('high_risk_open'));

  const overdue = healthyInput();
  overdue.risks.push({
    id: 'risk-overdue',
    title: 'Synthetic overdue risk',
    severity: 'medium',
    status: 'open',
    owner: 'Avery Owner',
    dueAt: new Date(NOW - DAY).toISOString(),
  });
  const overdueHealth = expectStatus(overdue, 'degraded');
  assert.ok(reasonCodes(overdueHealth).includes('risk_overdue'));
  assert.equal(overdueHealth.dimensions.risks.risks[0].overdue, true);

  const unowned = healthyInput();
  unowned.risks.push({ id: 'risk-unowned', title: 'Synthetic high risk', severity: 'high', status: 'open' });
  const unownedHealth = expectStatus(unowned, 'degraded');
  assert.ok(reasonCodes(unownedHealth).includes('risk_owner_missing'));
  assert.ok(reasonCodes(unownedHealth).includes('high_risk_open'));

  const unknownSeverity = healthyInput();
  unknownSeverity.risks.push({ id: 'risk-unknown', title: 'Synthetic unclear risk', status: 'open' });
  const unknownHealth = expectStatus(unknownSeverity, 'unknown');
  assert.ok(reasonCodes(unknownHealth).includes('risk_severity_unknown'));

  const noRisks = healthyInput();
  delete noRisks.risks;
  const missing = expectStatus(noRisks, 'unknown');
  assert.ok(reasonCodes(missing).includes('risk_evidence_missing'));
});

test('stale dependencies are flagged and cannot be healthy; critical vulnerabilities block; outdated degrades', () => {
  const stale = healthyInput();
  stale.dependencies[0].lastCheckedAt = OLD;
  const staleHealth = expectStatus(stale, 'degraded');
  assert.deepEqual(reasonCodes(staleHealth), ['dependency_evidence_stale']);
  assert.deepEqual(staleHealth.dimensions.dependencies.staleDependencyIds, ['dep-json']);
  assert.equal(staleHealth.summary.staleDependencyCount, 1);
  assert.ok(staleHealth.freshness.staleEvidence.some((entry) => entry.category === 'dependencies' && entry.id === 'dep-json'));
  assert.equal(staleHealth.freshness.state, 'stale');
  assert.equal(staleHealth.dimensions.dependencies.dependencies[0].stale, true);

  const marked = healthyInput();
  marked.dependencies[0].stale = true;
  const markedHealth = expectStatus(marked, 'degraded');
  assert.ok(reasonCodes(markedHealth).includes('dependency_evidence_stale'));
  assert.equal(markedHealth.freshness.staleEvidence[0].reason, 'caller_marked_stale');

  const criticalVuln = healthyInput();
  criticalVuln.dependencies[0].vulnerabilities = { critical: 1, high: 0, total: 1 };
  const unhealthy = expectStatus(criticalVuln, 'unhealthy');
  assert.ok(reasonCodes(unhealthy).includes('dependency_critical_vulnerability'));
  assert.equal(unhealthy.severity, 'critical');
  assert.equal(unhealthy.dimensions.dependencies.counts.criticalVulnerabilities, 1);

  const highVuln = healthyInput();
  highVuln.dependencies[0].vulnerabilities = { high: 2, total: 2 };
  const highHealth = expectStatus(highVuln, 'degraded');
  assert.ok(reasonCodes(highHealth).includes('dependency_high_vulnerability'));
  assert.equal(highHealth.dimensions.dependencies.counts.totalVulnerabilities, 2);

  const outdated = healthyInput();
  outdated.dependencies[0].latestVersion = '2.1.0';
  const outdatedHealth = expectStatus(outdated, 'degraded');
  assert.ok(reasonCodes(outdatedHealth).includes('dependency_outdated'));
  assert.deepEqual(outdatedHealth.dimensions.dependencies.outdatedDependencyIds, ['dep-json']);

  const undated = healthyInput();
  delete undated.dependencies[0].lastCheckedAt;
  const undatedHealth = expectStatus(undated, 'unknown');
  assert.ok(reasonCodes(undatedHealth).includes('dependency_evidence_undated'));

  const missing = healthyInput();
  delete missing.dependencies;
  const missingHealth = expectStatus(missing, 'unknown');
  assert.ok(reasonCodes(missingHealth).includes('dependency_evidence_missing'));
});

test('unknown: any missing evidence section is unknown, never healthy; unknown outranks warnings', () => {
  for (const section of ['ci', 'checks', 'risks', 'delivery', 'dependencies', 'coverage', 'security']) {
    const input = healthyInput();
    delete input[section];
    const health = evaluateProjectHealth(input, { now: NOW });
    assert.equal(health.status, 'unknown', `${section} missing should be unknown`);
    assert.equal(health.healthy, false);
    assert.ok(health.unknownReasons.length > 0, `${section} missing should add an unknown reason`);
  }

  const noCoverage = healthyInput();
  noCoverage.coverage = { observedAt: RECENT };
  const coverageUnknown = expectStatus(noCoverage, 'unknown');
  assert.ok(reasonCodes(coverageUnknown).includes('coverage_invalid'));

  const ciAndWarning = healthyInput();
  delete ciAndWarning.ci;
  ciAndWarning.checks[0].mandatory = false;
  ciAndWarning.checks[0].status = 'failure';
  const mixed = expectStatus(ciAndWarning, 'unknown');
  assert.ok(mixed.unknownReasons.some((reason) => reason.code === 'ci_evidence_missing'));
  assert.ok(mixed.warningReasons.some((reason) => reason.code === 'optional_check_failed'));
  assert.equal(mixed.unhealthyReasons.length, 0);

  const empty = evaluateProjectHealth({}, { now: NOW });
  assert.equal(empty.healthy, false);
  assert.equal(empty.status, 'unhealthy');
  assert.ok(reasonCodes(empty).includes('owner_missing'));
  assert.ok(empty.unknownReasons.length >= 7);

  for (const reason of empty.reasons) {
    assert.equal(reason.classification === 'blocker', empty.unhealthyReasons.some((entry) => entry.code === reason.code));
    assert.equal(reason.owner === null || typeof reason.owner === 'object', true);
  }
});

test('missing owner: no accountable owner blocks health; owner fallbacks and inactive owners are handled', () => {
  const missing = healthyInput();
  delete missing.owner;
  const health = expectStatus(missing, 'unhealthy');
  assert.equal(health.severity, 'high');
  assert.deepEqual(reasonCodes(health), ['owner_missing']);
  assert.equal(health.owner, null);
  assert.equal(health.dimensions.ownership.status, 'unhealthy');
  assert.equal(health.dimensions.ownership.missing, true);
  assert.equal(health.summary.activeOwnerCount, 0);
  const action = health.nextActions.find((entry) => entry.code === 'owner_missing');
  assert.ok(action);
  assert.equal(action.owner, null);

  const emptyOwners = healthyInput();
  emptyOwners.owners = [];
  delete emptyOwners.owner;
  expectStatus(emptyOwners, 'unhealthy');

  const inactive = healthyInput();
  delete inactive.owner;
  inactive.owners = [{ id: 'o-inactive', name: 'Inactive Owner', role: 'owner', active: false }];
  const inactiveHealth = expectStatus(inactive, 'unhealthy');
  assert.ok(reasonCodes(inactiveHealth).includes('owner_missing'));
  assert.equal(inactiveHealth.owner, null);
  assert.equal(inactiveHealth.dimensions.ownership.owners[0].active, false);

  const shorthand = healthyInput();
  shorthand.owner = 'Jordan Owner';
  const shorthandHealth = expectStatus(shorthand, 'healthy');
  assert.equal(shorthandHealth.owner.name, 'Jordan Owner');
  assert.equal(shorthandHealth.owner.id, null);
  assert.equal(shorthandHealth.owner.role, 'owner');

  const team = healthyInput();
  delete team.owner;
  team.owners = [
    { id: 'team-b', name: 'Bea Maintainer', role: 'maintainer' },
    { id: 'team-a', name: 'Ada Accountable', role: 'accountable' },
  ];
  const teamHealth = expectStatus(team, 'healthy');
  assert.equal(teamHealth.owner.name, 'Ada Accountable', 'accountable role wins over maintainer');

  const flagged = healthyInput();
  delete flagged.owner;
  flagged.owners = [
    { id: 'team-b', name: 'Bea Maintainer', role: 'maintainer' },
    { id: 'team-c', name: 'Cam Primary', role: 'member', primary: true },
  ];
  const flaggedHealth = expectStatus(flagged, 'healthy');
  assert.equal(flaggedHealth.owner.name, 'Cam Primary');
});

test('security posture: failing or stale blocks; critical findings block; attention/high findings degrade; undated is unknown', () => {
  const failing = healthyInput();
  failing.security.posture = 'failing';
  const failingHealth = expectStatus(failing, 'unhealthy');
  assert.equal(failingHealth.severity, 'critical');
  assert.ok(reasonCodes(failingHealth).includes('security_posture_failing'));

  const stale = healthyInput();
  stale.security.observedAt = OLD;
  const staleHealth = expectStatus(stale, 'unhealthy');
  assert.equal(staleHealth.severity, 'high');
  assert.deepEqual(reasonCodes(staleHealth), ['security_evidence_stale']);
  assert.ok(staleHealth.freshness.staleEvidence.some((entry) => entry.category === 'security'));
  assert.equal(staleHealth.freshness.state, 'stale');

  const markedStale = healthyInput();
  markedStale.security.stale = true;
  const markedHealth = expectStatus(markedStale, 'unhealthy');
  assert.ok(reasonCodes(markedHealth).includes('security_evidence_stale'));

  const undated = healthyInput();
  delete undated.security.observedAt;
  const undatedHealth = expectStatus(undated, 'unknown');
  assert.ok(reasonCodes(undatedHealth).includes('security_evidence_undated'));

  const criticalFinding = healthyInput();
  criticalFinding.security.criticalFindings = 1;
  const findingHealth = expectStatus(criticalFinding, 'unhealthy');
  assert.ok(reasonCodes(findingHealth).includes('security_critical_findings'));

  const attention = healthyInput();
  attention.security.posture = 'attention';
  const attentionHealth = expectStatus(attention, 'degraded');
  assert.ok(reasonCodes(attentionHealth).includes('security_posture_degraded'));

  const highFinding = healthyInput();
  highFinding.security.highFindings = 3;
  const highHealth = expectStatus(highFinding, 'degraded');
  assert.ok(reasonCodes(highHealth).includes('security_high_findings'));

  const secretFailed = healthyInput();
  secretFailed.security.secretScan = { status: 'failed' };
  const secretHealth = expectStatus(secretFailed, 'unhealthy');
  assert.ok(reasonCodes(secretHealth).includes('secret_scan_failed'));

  const secretUnknown = healthyInput();
  secretUnknown.security.secretScan = { status: 'pending' };
  const secretUnknownHealth = expectStatus(secretUnknown, 'unknown');
  assert.ok(reasonCodes(secretUnknownHealth).includes('secret_scan_unknown'));

  const missing = healthyInput();
  delete missing.security;
  const missingHealth = expectStatus(missing, 'unknown');
  assert.ok(reasonCodes(missingHealth).includes('security_evidence_missing'));
});

test('coverage posture: below target degrades, staleness is flagged, bad or missing data is unknown, policy is overridable', () => {
  const below = healthyInput();
  below.coverage.percent = 50;
  const belowHealth = expectStatus(below, 'degraded');
  assert.deepEqual(reasonCodes(belowHealth), ['coverage_below_target']);
  assert.equal(belowHealth.dimensions.coverage.belowTarget, true);
  assert.equal(belowHealth.dimensions.coverage.status, 'degraded');

  const stale = healthyInput();
  stale.coverage.observedAt = OLD;
  const staleHealth = expectStatus(stale, 'degraded');
  assert.ok(reasonCodes(staleHealth).includes('coverage_evidence_stale'));
  assert.ok(staleHealth.freshness.staleEvidence.some((entry) => entry.category === 'coverage'));

  const undated = healthyInput();
  delete undated.coverage.observedAt;
  const undatedHealth = expectStatus(undated, 'unknown');
  assert.ok(reasonCodes(undatedHealth).includes('coverage_evidence_undated'));

  const invalid = healthyInput();
  invalid.coverage.percent = 140;
  const invalidHealth = expectStatus(invalid, 'unknown');
  assert.ok(reasonCodes(invalidHealth).includes('coverage_invalid'));

  const policyOverride = evaluateProjectHealth(healthyInput(), {
    now: NOW,
    policy: { minimumCoveragePercent: 90 },
  });
  assert.equal(policyOverride.status, 'degraded');
  assert.ok(reasonCodes(policyOverride).includes('coverage_below_target'));
  assert.equal(policyOverride.policy.minimumCoveragePercent, 90);

  const numericCoverage = healthyInput();
  numericCoverage.coverage = 100;
  const noTimestamp = expectStatus(numericCoverage, 'unknown');
  assert.ok(reasonCodes(noTimestamp).includes('coverage_evidence_undated'));
});

test('freshness: stale non-security evidence is flagged; undated and future timestamps are unknown; thresholds are clock-relative', () => {
  const staleCi = healthyInput();
  staleCi.ci.runs[0].completedAt = new Date(NOW - 25 * HOUR).toISOString();
  const staleHealth = expectStatus(staleCi, 'degraded');
  assert.ok(reasonCodes(staleHealth).includes('ci_evidence_stale'));
  assert.ok(staleHealth.freshness.staleEvidence.some((entry) => entry.category === 'ci' && entry.id === 'ci-build'));
  assert.equal(staleHealth.freshness.staleCount >= 1, true);
  assert.equal(staleHealth.dimensions.ci.staleRunIds[0], 'ci-build');

  const exactlyAtThreshold = healthyInput();
  exactlyAtThreshold.ci.runs[0].completedAt = new Date(NOW - 24 * HOUR).toISOString();
  const notStale = expectStatus(exactlyAtThreshold, 'healthy');
  assert.equal(notStale.freshness.staleCount, 0);

  const justOverThreshold = healthyInput();
  justOverThreshold.ci.runs[0].completedAt = new Date(NOW - 24 * HOUR - 1).toISOString();
  const over = expectStatus(justOverThreshold, 'degraded');
  assert.ok(reasonCodes(over).includes('ci_evidence_stale'));

  const futureCheck = healthyInput();
  futureCheck.checks[0].completedAt = FUTURE;
  const futureHealth = expectStatus(futureCheck, 'unknown');
  assert.ok(reasonCodes(futureHealth).includes('check_timestamp_future'));
  assert.ok(futureHealth.freshness.futureEvidence.some((entry) => entry.category === 'checks'));

  const undatedCheck = healthyInput();
  delete undatedCheck.checks[0].completedAt;
  const undatedHealth = expectStatus(undatedCheck, 'unknown');
  assert.ok(reasonCodes(undatedHealth).includes('check_evidence_undated'));
  assert.ok(undatedHealth.freshness.undatedEvidence.some((entry) => entry.category === 'checks'));

  const customPolicy = evaluateProjectHealth(healthyInput(), {
    now: NOW,
    policy: { staleAfterHours: 1, securityStaleAfterHours: 1 },
  });
  assert.equal(customPolicy.status, 'unhealthy');
  assert.ok(reasonCodes(customPolicy).includes('ci_evidence_stale'));
  assert.ok(reasonCodes(customPolicy).includes('check_evidence_stale'));
  assert.ok(reasonCodes(customPolicy).includes('coverage_evidence_stale'));
  assert.ok(reasonCodes(customPolicy).includes('security_evidence_stale'));
});

test('delivery: a recent successful delivery is healthy; missing/dormant/failed/undated records are surfaced', () => {
  const dormant = healthyInput();
  dormant.delivery.deliveries[0].deployedAt = new Date(NOW - 30 * DAY).toISOString();
  const dormantHealth = expectStatus(dormant, 'degraded');
  assert.ok(reasonCodes(dormantHealth).includes('no_recent_delivery'));
  assert.equal(dormantHealth.dimensions.delivery.counts.olderThanWindow, 1);

  const failed = healthyInput();
  failed.delivery.deliveries.push({
    id: 'delivery-bad',
    version: '1.4.1',
    status: 'failed',
    deployedAt: RECENT,
  });
  const failedHealth = expectStatus(failed, 'degraded');
  assert.ok(reasonCodes(failedHealth).includes('recent_delivery_failed'));
  assert.equal(failedHealth.dimensions.delivery.counts.recentFailed, 1);
  assert.equal(failedHealth.dimensions.delivery.counts.recentSucceeded, 1);

  const undated = healthyInput();
  delete undated.delivery.deliveries[0].deployedAt;
  const undatedHealth = expectStatus(undated, 'unknown');
  assert.ok(reasonCodes(undatedHealth).includes('delivery_evidence_undated'));

  const future = healthyInput();
  future.delivery.deliveries[0].deployedAt = FUTURE;
  const futureHealth = expectStatus(future, 'unknown');
  assert.ok(reasonCodes(futureHealth).includes('delivery_timestamp_future'));

  const unknownStatus = healthyInput();
  unknownStatus.delivery.deliveries[0].status = 'mystery';
  const unknownStatusHealth = expectStatus(unknownStatus, 'unknown');
  assert.ok(reasonCodes(unknownStatusHealth).includes('delivery_status_unknown'));

  const empty = healthyInput();
  empty.delivery = { deliveries: [] };
  const emptyHealth = expectStatus(empty, 'degraded');
  assert.ok(reasonCodes(emptyHealth).includes('no_recent_delivery'));

  const missing = healthyInput();
  delete missing.delivery;
  const missingHealth = expectStatus(missing, 'unknown');
  assert.ok(reasonCodes(missingHealth).includes('delivery_evidence_missing'));
});

test('trend: compares status then severity with a prior snapshot and reports added/resolved reasons', () => {
  const healthy = evaluateProjectHealth(healthyInput(), { now: NOW });

  const brokenInput = healthyInput();
  brokenInput.ci.runs[0].status = 'failure';
  const broken = evaluateProjectHealth(brokenInput, { now: NOW, previous: healthy });
  assert.equal(broken.trend.direction, 'declining');
  assert.equal(broken.trend.comparable, true);
  assert.equal(broken.trend.statusChanged, true);
  assert.equal(broken.trend.severityChanged, true);
  assert.equal(broken.trend.severityDelta, 3, 'none(0) -> high(3)');
  assert.deepEqual(broken.trend.addedReasonCodes, ['mandatory_ci_failed']);
  assert.deepEqual(broken.trend.resolvedReasonCodes, []);
  assert.deepEqual(broken.trend.previous, { status: 'healthy', severity: 'none', evaluatedAt: NOW_ISO });

  const recoveredInput = healthyInput();
  const recovered = evaluateProjectHealth(recoveredInput, { now: NOW + HOUR, previous: broken });
  assert.equal(recovered.trend.direction, 'improving');
  assert.equal(recovered.trend.severityDelta, -3);
  assert.deepEqual(recovered.trend.addedReasonCodes, []);
  assert.deepEqual(recovered.trend.resolvedReasonCodes, ['mandatory_ci_failed']);
  assert.equal(recovered.trend.previous.status, 'unhealthy');

  const stable = evaluateProjectHealth(healthyInput(), { now: NOW + HOUR, previous: healthy });
  assert.equal(stable.trend.direction, 'stable');
  assert.equal(stable.trend.statusChanged, false);
  assert.equal(stable.trend.severityChanged, false);
  assert.equal(stable.trend.severityDelta, 0);

  const minimalPrevious = { status: 'degraded', severity: 'medium' };
  const fromMinimal = evaluateProjectHealth(healthyInput(), { now: NOW, previous: minimalPrevious });
  assert.equal(fromMinimal.trend.direction, 'improving');
  assert.equal(fromMinimal.trend.comparable, true);
  assert.equal(fromMinimal.trend.previous.evaluatedAt, null);
  assert.equal(PROJECT_HEALTH_TREND_DIRECTIONS.includes(fromMinimal.trend.direction), true);

  // unknown -> healthy improves; healthy -> unknown declines.
  const unknownSnapshot = evaluateProjectHealth({ ...healthyInput(), ci: undefined }, { now: NOW });
  assert.equal(unknownSnapshot.status, 'unknown');
  const fromUnknown = evaluateProjectHealth(healthyInput(), { now: NOW, previous: unknownSnapshot });
  assert.equal(fromUnknown.trend.direction, 'improving');
  const toUnknown = evaluateProjectHealth({ ...healthyInput(), ci: undefined }, { now: NOW, previous: healthy });
  assert.equal(toUnknown.trend.direction, 'declining');

  const tampered = { ...healthy, status: 'unhealthy' };
  assertHealthError(() => evaluateProjectHealth(healthyInput(), { now: NOW, previous: tampered }), 'previous_digest_mismatch');
  assertHealthError(() => evaluateProjectHealth(healthyInput(), { now: NOW, previous: { status: 'nope', severity: 'none' } }), 'invalid_previous');
  assertHealthError(() => evaluateProjectHealth(healthyInput(), { now: NOW, previous: 42 }), 'invalid_previous');
  assertHealthError(() => evaluateProjectHealth(healthyInput(), { now: NOW, previous: { status: 'healthy', severity: 'none', reasons: 'nope' } }), 'invalid_previous');

  assert.deepEqual(PROJECT_HEALTH_STATUS_RANK, { healthy: 0, degraded: 1, unknown: 2, unhealthy: 3 });
  assert.equal(PROJECT_HEALTH_SEVERITY_RANK.critical > PROJECT_HEALTH_SEVERITY_RANK.high, true);
});

test('redaction: credentials and sensitive markers never reach the DTO or the digest input', () => {
  const secrets = [
    's3cr3t-passphrase-98765',
    'hunter2-url-password',
    'abc123urlqueryvalue',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzeW50aGV0aWMifQ.c2lnbmF0dXJlLXN5bnRoZXRpYw',
    'ghp_shortSyntheticToken123',
    'sk-synthetic-secret-value-12345',
    'Project-Marker-Zebra-42',
  ];
  const input = healthyInput();
  input.project.name = 'Workspace Project-Marker-Zebra-42';
  input.ci.runs[0].url = 'https://ci-user:hunter2-url-password@ci.example.test/run?token=abc123urlqueryvalue';
  input.ci.runs[0].owner = 'Avery Owner password=s3cr3t-passphrase-98765';
  input.checks[0].name = `check with Bearer ${secrets[3]}`;
  input.risks.push({
    id: 'risk-secret',
    title: 'Risk title with ghp_shortSyntheticToken123 and sk-synthetic-secret-value-12345',
    severity: 'high',
    status: 'open',
    owner: 'Avery Owner',
    url: 'https://ci-user:hunter2-url-password@ci.example.test/x?token=abc123urlqueryvalue',
  });
  input.dependencies[0].name = 'dep password=s3cr3t-passphrase-98765';

  const health = evaluateProjectHealth(input, { now: NOW, sensitiveMarkers: ['Project-Marker-Zebra-42'] });
  const serialized = JSON.stringify(health);
  for (const secret of secrets) {
    assert.equal(serialized.includes(secret), false, `secret leaked: ${secret}`);
  }
  assert.equal(serialized.includes('[REDACTED]'), true);
  assert.equal(health.redaction.applied, true);
  assert.ok(health.redaction.redactedValues > 0);
  assert.equal(health.project.name.includes('[REDACTED]'), true);
  assert.equal(health.dimensions.ci.runs[0].url.includes('hunter2-url-password'), false);
  assert.equal(health.dimensions.ci.runs[0].url.includes('abc123urlqueryvalue'), false);
  assert.equal(health.dimensions.ci.runs[0].url.includes('link details omitted'), true);
  assert.equal(health.digest, digestProjectHealth(health));
  assert.equal(health.evaluatedAt, NOW_ISO);
  // Redacted text is still deterministic for the same input and clock.
  const again = evaluateProjectHealth(input, { now: NOW, sensitiveMarkers: ['Project-Marker-Zebra-42'] });
  assert.equal(again.digest, health.digest);

  assert.equal(redactSecrets('password=hunter2'), 'password=[REDACTED]');
  assert.equal(redactSecrets('Bearer abc.def.ghi').includes('[REDACTED]'), true);
  assert.equal(redactSecrets('https://user:pass@example.test/p?token=abc').includes('pass'), false);
  assert.equal(redactSecrets(42), '');
  assert.equal(redactSecrets('x'.repeat(200), 20).length <= 20, true);
  assert.equal(redactSecrets('marker-Zebra-42', 100, ['Zebra-42']), 'marker-[REDACTED]');
});

test('hard gate: no snapshot is healthy with a failing mandatory CI, open critical risk, stale security or missing owner', () => {
  const mutations = [
    ['mandatory CI failed', (input) => { input.ci.runs[0].status = 'failure'; }],
    ['mandatory check failed', (input) => { input.checks[0].status = 'failure'; }],
    ['open critical risk', (input) => {
      input.risks.push({ id: 'r', title: 'Critical', severity: 'critical', status: 'open', owner: 'Avery Owner' });
    }],
    ['stale security', (input) => { input.security.observedAt = OLD; }],
    ['failing security', (input) => { input.security.posture = 'failing'; }],
    ['missing owner', (input) => { delete input.owner; }],
    ['critical dependency vulnerability', (input) => {
      input.dependencies[0].vulnerabilities = { critical: 1, total: 1 };
    }],
    ['missing mandatory CI evidence', (input) => { delete input.ci; }],
    ['missing security evidence', (input) => { delete input.security; }],
  ];
  for (const [label, mutate] of mutations) {
    const input = healthyInput();
    mutate(input);
    const health = evaluateProjectHealth(input, { now: NOW });
    assert.equal(health.healthy, false, `${label} must not be healthy`);
    assert.notEqual(health.status, 'healthy', `${label} must not be healthy`);
    assert.ok(health.reasons.length > 0, `${label} must explain itself`);
    assert.equal(health.digest, digestProjectHealth(health));
  }
});

test('reason catalog and DTO invariants: classifications partition, ordering is stable, actions map one-to-one', () => {
  assert.deepEqual(
    PROJECT_HEALTH_REASON_CLASSIFICATIONS,
    ['blocker', 'unknown', 'warning'],
  );
  const codes = Object.keys(PROJECT_HEALTH_REASON_CATALOG);
  assert.ok(codes.length >= 40);
  const actions = new Set();
  for (const code of codes) {
    const entry = PROJECT_HEALTH_REASON_CATALOG[code];
    assert.equal(entry.code, code);
    assert.equal(PROJECT_HEALTH_DIMENSIONS.includes(entry.category), true, `${code} category`);
    assert.equal(PROJECT_HEALTH_REASON_CLASSIFICATIONS.includes(entry.classification), true);
    assert.equal(PROJECT_HEALTH_SEVERITIES.includes(entry.severity), true);
    assert.ok(entry.message.length > 0);
    assert.ok(entry.action.length > 0);
    assert.equal(actions.has(entry.action), false, `duplicate action for ${code}`);
    actions.add(entry.action);
  }

  const input = healthyInput();
  input.ci.runs[0].status = 'failure';
  input.risks.push({ id: 'risk-critical', title: 'Critical', severity: 'critical', status: 'open' });
  input.dependencies[0].lastCheckedAt = OLD;
  input.coverage.percent = 10;
  delete input.security.observedAt;
  input.delivery.deliveries[0].deployedAt = OLD;
  const health = evaluateProjectHealth(input, { now: NOW });

  assert.equal(health.status, 'unhealthy');
  assert.equal(health.severity, 'critical');
  assert.equal(health.healthy, false);

  const all = [...health.unhealthyReasons, ...health.unknownReasons, ...health.warningReasons];
  assert.equal(all.length, health.reasons.length);
  assert.deepEqual(
    all.map((reason) => reason.code).sort(),
    health.reasons.map((reason) => reason.code).sort(),
  );
  assert.equal(health.unhealthyReasons.every((reason) => reason.classification === 'blocker'), true);
  assert.equal(health.unknownReasons.every((reason) => reason.classification === 'unknown'), true);
  assert.equal(health.warningReasons.every((reason) => reason.classification === 'warning'), true);

  assert.equal(health.nextActions.length, health.reasons.length);
  for (let index = 0; index < health.reasons.length; index += 1) {
    const reason = health.reasons[index];
    const action = health.nextActions[index];
    assert.equal(action.code, reason.code);
    assert.equal(action.category, reason.category);
    assert.equal(action.priority, reason.severity);
    assert.equal(action.action, PROJECT_HEALTH_REASON_CATALOG[reason.code].action);
    assert.deepEqual(action.reasonCodes, [reason.code]);
    assert.deepEqual(action.evidenceIds, reason.evidenceIds);
    assert.deepEqual(action.owner, reason.owner);
  }

  for (const dimension of PROJECT_HEALTH_DIMENSIONS) {
    const dim = health.dimensions[dimension];
    const dimReasons = health.reasons.filter((reason) => reason.category === dimension);
    assert.deepEqual(dim.reasonCodes, dimReasons.map((reason) => reason.code));
    assert.equal(dim.blockerCount, dimReasons.filter((reason) => reason.classification === 'blocker').length);
    assert.equal(dim.unknownCount, dimReasons.filter((reason) => reason.classification === 'unknown').length);
    assert.equal(dim.warningCount, dimReasons.filter((reason) => reason.classification === 'warning').length);
  }
  assert.equal(health.dimensions.security.status, 'unknown');
  assert.equal(health.dimensions.ci.status, 'unhealthy');
  assert.equal(health.dimensions.dependencies.status, 'degraded');
  assert.equal(health.dimensions.ownership.status, 'healthy');
  assert.equal(health.summary.blockerCount, health.unhealthyReasons.length);
  assert.equal(health.summary.unknownCount, health.unknownReasons.length);
  assert.equal(health.summary.warningCount, health.warningReasons.length);

  // Deterministic ordering: blockers first (by severity desc, code), then unknown, then warnings.
  const classRank = { blocker: 0, unknown: 1, warning: 2 };
  for (let i = 1; i < health.reasons.length; i += 1) {
    const prev = health.reasons[i - 1];
    const next = health.reasons[i];
    const ordered = classRank[prev.classification] < classRank[next.classification]
      || (prev.classification === next.classification
        && (PROJECT_HEALTH_SEVERITY_RANK[prev.severity] > PROJECT_HEALTH_SEVERITY_RANK[next.severity]
          || (prev.severity === next.severity && prev.code < next.code)));
    assert.equal(ordered, true, `${prev.code} should sort before ${next.code}`);
  }
});

test('invalid input and options fail closed with structured ProjectHealthError codes', () => {
  const ok = healthyInput();
  assertHealthError(() => evaluateProjectHealth(null, { now: NOW }), 'invalid_input');
  assertHealthError(() => evaluateProjectHealth([], { now: NOW }), 'invalid_input');
  assertHealthError(() => evaluateProjectHealth(ok), 'missing_clock');
  assertHealthError(() => evaluateProjectHealth(ok, { clock: 'not a function' }), 'invalid_clock');
  assertHealthError(() => evaluateProjectHealth(ok, { clock: () => { throw new Error('boom'); } }), 'invalid_clock');
  assertHealthError(() => evaluateProjectHealth(ok, { now: 'not-a-date' }), 'invalid_clock');
  assertHealthError(() => evaluateProjectHealth(ok, { now: NOW, policy: { staleAfterHours: -1 } }), 'invalid_policy');
  assertHealthError(() => evaluateProjectHealth(ok, { now: NOW, policy: { minimumCoveragePercent: 101 } }), 'invalid_policy');
  assertHealthError(() => evaluateProjectHealth(ok, { now: NOW, policy: 'nope' }), 'invalid_policy');
  assertHealthError(() => evaluateProjectHealth(ok, { now: NOW, sensitiveMarkers: 'nope' }), 'invalid_options');
  assertHealthError(() => digestProjectHealth({}), 'invalid_health');
  assertHealthError(() => digestProjectHealth(null), 'invalid_health');

  const badOwners = healthyInput();
  badOwners.owners = 'Avery';
  assertHealthError(() => evaluateProjectHealth(badOwners, { now: NOW }), 'invalid_input');

  const badCi = healthyInput();
  badCi.ci = 42;
  assertHealthError(() => evaluateProjectHealth(badCi, { now: NOW }), 'invalid_input');

  const badDeps = healthyInput();
  badDeps.dependencies = 'json-lib';
  assertHealthError(() => evaluateProjectHealth(badDeps, { now: NOW }), 'invalid_input');

  const badRisk = healthyInput();
  badRisk.risks = 'none';
  assertHealthError(() => evaluateProjectHealth(badRisk, { now: NOW }), 'invalid_input');

  const badSecurity = healthyInput();
  badSecurity.security = 'passing';
  assertHealthError(() => evaluateProjectHealth(badSecurity, { now: NOW }), 'invalid_input');

  const badProject = healthyInput();
  badProject.project = 42;
  assertHealthError(() => evaluateProjectHealth(badProject, { now: NOW }), 'invalid_input');

  // A malformed timestamp is treated as missing evidence, not a crash.
  const badTimestamp = healthyInput();
  badTimestamp.checks[0].completedAt = 'definitely not a date';
  const timestampHealth = evaluateProjectHealth(badTimestamp, { now: NOW });
  assert.equal(timestampHealth.status, 'unknown');
  assert.ok(reasonCodes(timestampHealth).includes('check_evidence_undated'));
});

test('is pure: no ambient clock, filesystem, network, randomness, timers or process access; injected clock only', () => {
  const sourcePath = fileURLToPath(new URL('../src/projectHealth.js', import.meta.url));
  const source = readFileSync(sourcePath, 'utf8');
  assert.equal(/Date\.now/.test(source), false);
  assert.equal(/new Date\(\s*\)/.test(source), false);
  assert.equal(/Math\.random/.test(source), false);
  assert.equal(/node:(fs|net|http|https|dgram|tls|child_process)/.test(source), false);
  assert.equal(/\bfetch\s*\(/.test(source), false);
  assert.equal(/require\s*\(/.test(source), false);
  assert.equal(/setTimeout|setInterval/.test(source), false);
  assert.equal(/\bprocess\./.test(source), false);
  assert.equal(/node:crypto/.test(source), true);

  let calls = 0;
  const input = healthyInput();
  const before = JSON.stringify(input);
  const health = evaluateProjectHealth(input, {
    clock: () => {
      calls += 1;
      return NOW;
    },
  });
  assert.equal(calls, 1);
  assert.equal(health.evaluatedAt, NOW_ISO);
  assert.equal(JSON.stringify(input), before);
  assert.equal(PROJECT_HEALTH_STATUSES.length, 4);
  assert.equal(PROJECT_HEALTH_DIMENSIONS.length, 8);
});
