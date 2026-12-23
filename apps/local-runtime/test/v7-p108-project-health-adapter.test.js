// V7.1 P1-08 — persisted runtime evidence -> projectHealth adapter.
//
// Fixtures use the real migration schema in a temp SQLite file: tenants /
// organizations / workspaces / org_members / users / projects / repositories,
// prompt_runs, verification_runs + verification_findings, proactive_findings,
// and the real workforce_settings JSON documents for lifecycle runs and the
// lifecycle integration state. No app server, provider, network or owner data
// is touched.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { migrate } from '../../../packages/shall-store/src/migrate.js';
import { integrationTargetKey } from '../../../packages/shall-product/src/integrationQueue.js';
import {
  PROJECT_HEALTH_ACCESS,
  PROJECT_HEALTH_SCHEMA,
  ProjectHealthError,
} from '../../../packages/shall-product/src/projectHealth.js';
import {
  PROJECT_HEALTH_ADAPTER_INPUT_SCHEMA,
  PROJECT_HEALTH_ADAPTER_LIMITATIONS,
  PROJECT_HEALTH_ADAPTER_PROVENANCE_SCHEMA,
  PROJECT_HEALTH_ADAPTER_SCHEMA,
  PROJECT_HEALTH_ADAPTER_SOURCES_SCHEMA,
  PROJECT_HEALTH_ADAPTER_SOURCES_VERSION,
  PROJECT_HEALTH_ADAPTER_VERSION,
  PROJECT_HEALTH_DEFAULT_LIMITS,
  PROJECT_HEALTH_INTEGRATION_SETTINGS_KEY,
  PROJECT_HEALTH_LIFECYCLE_SETTINGS_PREFIX,
  PROJECT_HEALTH_PERSISTED_DIMENSIONS,
  PROJECT_HEALTH_UNBACKED_DIMENSIONS,
  ProjectHealthAdapterError,
  assessProjectHealthFromSqlite,
  buildProjectHealthBundle,
  loadProjectHealthSources,
  mapProjectHealthInput,
} from '../src/projectHealthAdapter.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const RECENT = new Date(NOW - 2 * HOUR).toISOString();
const RECENT_DAY = new Date(NOW - 1 * DAY).toISOString();
const OLD = new Date(NOW - 30 * DAY).toISOString();
const FUTURE = new Date(NOW + HOUR).toISOString();
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);

const PROJECT_ID = 'p-health';
const REAL_LOCAL_PATH = '/tmp/shall-w360-health-repo';
const REAL_REPO_URL = 'https://example.test/acme/health-app.git';
const OTHER_LOCAL_PATH = '/tmp/shall-w360-other-repo';

const PROMPT_BODY_SENTINEL = 'W360_PROMPT_BODY_SECRET_SENTINEL';
const PROMPT_TITLE_SENTINEL = 'W360_PROMPT_TITLE_SECRET_SENTINEL';
const PROMPT_OUTPUT_SENTINEL = 'W360_PROMPT_OUTPUT_SECRET_SENTINEL';
const PROMPT_ERROR_SENTINEL = 'W360_PROMPT_ERROR_SECRET_SENTINEL';
const VERIFY_TITLE_SENTINEL = 'W360_VERIFY_RUN_TITLE_SECRET_SENTINEL';
const VERIFY_DETAIL_SENTINEL = 'W360_VERIFY_FINDING_DETAIL_SECRET_SENTINEL';
const PROACTIVE_SUMMARY_SENTINEL = 'W360_PROACTIVE_SUMMARY_SECRET_SENTINEL';
const CHECK_MESSAGE_SENTINEL = 'W360_CHECK_OUTPUT_EXCERPT_SECRET_SENTINEL';
const LIFECYCLE_TITLE_SENTINEL = 'W360_LIFECYCLE_GOAL_SECRET_SENTINEL';
const GHP_SENTINEL = 'ghp_shortSyntheticToken123';
const PASSWORD_SENTINEL = 'password=W360OwnerSecret98765';

function tempDb(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w360-project-health-'));
  const path = join(dir, 'health.db');
  const db = new DatabaseSync(path);
  try {
    // The real migration runner opens WAL in production; take the temp fixture
    // back to a single-file journal so the read-only byte assertion is exact.
    db.exec('PRAGMA journal_mode = WAL');
    migrate(db);
    db.exec('PRAGMA journal_mode = DELETE');
  } finally { db.close(); }
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, path };
}

function openWriter(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}

function seedOrganization(db, options = {}) {
  const tenant = options.tenant ?? 'tenant-w360';
  const org = options.org ?? 'org-w360';
  const workspace = options.workspace ?? 'ws-w360';
  const owners = options.owners ?? [
    { id: 'user-org-owner', name: 'Avery Owner', role: 'org_owner', status: 'active', orgRole: 'org_owner' },
  ];
  db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?, ?, ?)').run(tenant, tenant, 'Personal');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run(org, tenant, 'W360 Org');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)').run(workspace, org, 'W360 Workspace');
  for (const owner of owners) {
    const id = owner.id;
    db.prepare(
      'INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(id, tenant, `${id}@example.invalid`, owner.name ?? 'Avery Owner', owner.role ?? 'org_owner', owner.status ?? 'active');
    if (owner.member !== false) {
      db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?, ?, ?)').run(org, id, owner.orgRole ?? 'org_owner');
    }
  }
}

function seedProject(db, options = {}) {
  const projectId = options.projectId ?? PROJECT_ID;
  const workspace = options.workspace ?? 'ws-w360';
  db.prepare('INSERT INTO projects (id, workspace_id, name, kind) VALUES (?, ?, ?, ?)')
    .run(projectId, workspace, options.name ?? `Health Project ${projectId}`, 'existing');
  if (options.repository !== false) {
    db.prepare(
      'INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      options.repositoryId ?? `repo-${projectId}`,
      projectId,
      'github',
      options.owner ?? 'acme',
      options.name ?? 'health-app',
      options.url ?? REAL_REPO_URL,
      options.defaultBranch ?? 'main',
      options.localPath ?? REAL_LOCAL_PATH,
    );
  }
}

function insertPromptRun(db, run) {
  db.prepare(
    'INSERT INTO prompt_runs (id, project_id, prompt_text, status, title, output_text, error, created_at, started_at, completed_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    run.id,
    run.projectId ?? PROJECT_ID,
    run.prompt_text ?? PROMPT_BODY_SENTINEL,
    run.status ?? 'completed',
    run.title ?? PROMPT_TITLE_SENTINEL,
    run.output_text ?? PROMPT_OUTPUT_SENTINEL,
    run.error ?? PROMPT_ERROR_SENTINEL,
    run.created_at ?? RECENT_DAY,
    run.started_at ?? RECENT_DAY,
    run.completed_at === undefined ? RECENT : run.completed_at,
    run.updated_at ?? RECENT,
  );
}

function insertVerificationRun(db, run) {
  db.prepare(
    'INSERT INTO verification_runs (id, project_id, prompt_id, title, status, reviewer, created_at, completed_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    run.id,
    run.projectId ?? PROJECT_ID,
    run.promptId ?? null,
    run.title ?? VERIFY_TITLE_SENTINEL,
    run.status ?? 'open',
    run.reviewer ?? 'Independent Reviewer',
    run.created_at ?? RECENT_DAY,
    run.completed_at ?? null,
    run.updated_at ?? RECENT,
  );
}

function insertVerificationFinding(db, finding) {
  db.prepare(
    'INSERT INTO verification_findings (id, run_id, severity, title, detail, reproducible_evidence, status, created_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    finding.id,
    finding.run_id,
    finding.severity ?? 'high',
    finding.title ?? VERIFY_DETAIL_SENTINEL,
    finding.detail ?? VERIFY_DETAIL_SENTINEL,
    finding.evidence ?? VERIFY_DETAIL_SENTINEL,
    finding.status ?? 'open',
    finding.created_at ?? RECENT,
    finding.updated_at ?? RECENT,
  );
}

function insertProactiveFinding(db, finding) {
  db.prepare(
    'INSERT INTO proactive_findings (id, fingerprint, project_id, category, severity, title, summary, evidence_json, confidence, status, owner, first_detected_at, created_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    finding.id,
    finding.fingerprint ?? `fp-${finding.id}`,
    finding.projectId ?? PROJECT_ID,
    finding.category ?? 'risk',
    finding.severity ?? 'high',
    finding.title ?? PROACTIVE_SUMMARY_SENTINEL,
    finding.summary ?? PROACTIVE_SUMMARY_SENTINEL,
    JSON.stringify([PROACTIVE_SUMMARY_SENTINEL]),
    finding.confidence ?? 1,
    finding.status ?? 'open',
    finding.owner ?? null,
    finding.first_detected_at ?? RECENT,
    finding.created_at ?? RECENT,
    finding.updated_at ?? RECENT,
  );
}

function upsertSetting(db, key, value, at = RECENT) {
  db.prepare(
    'INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?) '
    + 'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
  ).run(key, JSON.stringify(value), at);
}

function insertLifecycleRun(db, doc, at = RECENT) {
  upsertSetting(db, `${PROJECT_HEALTH_LIFECYCLE_SETTINGS_PREFIX}${doc.runId}`, {
    schema: 'shall.v7Lifecycle.run.v1',
    version: 1,
    title: LIFECYCLE_TITLE_SENTINEL,
    goal: { statement: LIFECYCLE_TITLE_SENTINEL },
    tasks: [],
    events: [],
    receipts: [],
    evidence: [],
    findings: [],
    ...doc,
  }, at);
}

function integrationState(bindings, queues, at = RECENT) {
  return {
    schema: 'shall.v7Lifecycle.integration.state.v1',
    version: 1,
    queue: { schema: 'shall.integrationQueue.state.v1', version: 1, queues },
    bindings,
    targetChecks: {},
    updatedAt: at,
  };
}

function queueFor(repository, targetBranch, candidates, at = RECENT) {
  const key = integrationTargetKey({ repository, targetBranch });
  return {
    key,
    queue: {
      schema: 'shall.integrationQueue.queue.v1',
      key,
      target: { repository, targetBranch },
      candidates,
      createdAt: at,
      updatedAt: at,
      candidateOrder: Object.keys(candidates),
    },
  };
}

function integrationTarget() {
  return {
    repository: REAL_LOCAL_PATH,
    targetBranch: 'main',
  };
}

function baseDb(t, options = {}) {
  const { dir, path } = tempDb(t);
  const db = openWriter(path);
  try {
    seedOrganization(db, { owners: options.owners });
    seedProject(db, options.project);
  } finally {
    db.close();
  }
  return { dir, path };
}

function readOnlySources(path, options = {}) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return loadProjectHealthSources(db, PROJECT_ID, options);
  } finally {
    db.close();
  }
}

function codes(report) {
  return report.reasons.map((reason) => reason.code);
}

function assertAdapterError(fn, code) {
  assert.throws(fn, (error) => error instanceof ProjectHealthAdapterError && error.code === code);
}

test('adapter exports: schema constants, persisted/unbacked dimension partition and honesty limits', () => {
  assert.equal(PROJECT_HEALTH_ADAPTER_SCHEMA, 'shall.projectHealthAdapter.v1');
  assert.equal(PROJECT_HEALTH_ADAPTER_VERSION, 1);
  assert.equal(PROJECT_HEALTH_ADAPTER_INPUT_SCHEMA, 'shall.projectHealthAdapter.input.v1');
  assert.equal(PROJECT_HEALTH_ADAPTER_PROVENANCE_SCHEMA, 'shall.projectHealthAdapter.provenance.v1');
  assert.equal(PROJECT_HEALTH_ADAPTER_SOURCES_SCHEMA, 'shall.projectHealthAdapter.sources.v1');
  assert.equal(PROJECT_HEALTH_ADAPTER_SOURCES_VERSION, 1);
  assert.equal(PROJECT_HEALTH_INTEGRATION_SETTINGS_KEY, 'v7.lifecycle.integration.state');
  assert.equal(PROJECT_HEALTH_LIFECYCLE_SETTINGS_PREFIX, 'v7.lifecycle.run.');
  assert.deepEqual(PROJECT_HEALTH_PERSISTED_DIMENSIONS, ['checks', 'risks', 'delivery', 'ownership']);
  assert.deepEqual(PROJECT_HEALTH_UNBACKED_DIMENSIONS, ['ci', 'dependencies', 'coverage', 'security']);
  assert.equal(Object.isFrozen(PROJECT_HEALTH_DEFAULT_LIMITS), true);
  assert.equal(PROJECT_HEALTH_DEFAULT_LIMITS.promptRuns, 25);
  assert.equal(Object.isFrozen(PROJECT_HEALTH_ADAPTER_LIMITATIONS), true);
  const joined = PROJECT_HEALTH_ADAPTER_LIMITATIONS.join('\n');
  for (const phrase of ['CI is not persisted', 'Dependency inventory', 'Coverage measurements', 'Security posture', 'wall clock']) {
    assert.equal(joined.includes(phrase), true, `limitation should mention ${phrase}`);
  }
});

test('map: empty sources leave every evidence section unknown, owner_missing, never healthy; source is not mutated and output is frozen', () => {
  const sources = { projectId: 'p-empty' };
  const before = JSON.stringify(sources);
  const mapped = mapProjectHealthInput(sources);
  assert.equal(JSON.stringify(sources), before, 'sources must not be mutated');
  assert.equal(mapped.schema, PROJECT_HEALTH_ADAPTER_INPUT_SCHEMA);
  assert.equal(mapped.readOnly, true);
  assert.deepEqual(mapped.input, {});
  for (const dim of [...PROJECT_HEALTH_PERSISTED_DIMENSIONS, ...PROJECT_HEALTH_UNBACKED_DIMENSIONS]) {
    assert.equal(mapped.provenance.sections[dim].supplied, false, `${dim} must not be claimed supplied`);
  }
  for (const dim of PROJECT_HEALTH_UNBACKED_DIMENSIONS) {
    assert.equal(mapped.provenance.sections[dim].reason, 'not_persisted');
    assert.deepEqual(mapped.provenance.sections[dim].sources, []);
  }
  assert.equal(Object.isFrozen(mapped), true);
  assert.equal(Object.isFrozen(mapped.input), true);
  assert.equal(Object.isFrozen(mapped.provenance), true);

  const bundle = buildProjectHealthBundle(sources, { now: NOW });
  assert.equal(bundle.schema, PROJECT_HEALTH_ADAPTER_SCHEMA);
  assert.equal(bundle.readOnly, true);
  assert.equal(bundle.limitations, PROJECT_HEALTH_ADAPTER_LIMITATIONS);
  assert.equal(bundle.report.schema, PROJECT_HEALTH_SCHEMA);
  assert.equal(bundle.report.status, 'unhealthy');
  assert.equal(bundle.report.healthy, false);
  assert.deepEqual(codes(bundle.report), [
    'owner_missing',
    'checks_evidence_missing',
    'ci_evidence_missing',
    'coverage_missing',
    'delivery_evidence_missing',
    'dependency_evidence_missing',
    'risk_evidence_missing',
    'security_evidence_missing',
  ]);
  for (const dim of PROJECT_HEALTH_UNBACKED_DIMENSIONS) {
    assert.equal(bundle.report.dimensions[dim].status, 'unknown');
  }
  assert.equal(bundle.report.dimensions.ownership.status, 'unhealthy');
  assert.equal(bundle.report.owner, null);
  assert.equal(Object.isFrozen(bundle), true);
  assert.equal(Object.isFrozen(bundle.report), true);
  assert.equal(Object.isFrozen(bundle.provenance), true);
  assert.equal(bundle.report.access, PROJECT_HEALTH_ACCESS);
});

test('map: explicit empty risk sources are supplied as none, while missing arrays stay unknown', () => {
  const none = mapProjectHealthInput({ verificationFindings: [], proactiveFindings: [] });
  assert.deepEqual(none.input.risks, []);
  assert.equal(none.provenance.sections.risks.supplied, true);
  assert.deepEqual(none.provenance.sections.risks.sources, ['verification_findings', 'proactive_findings']);
  const missing = mapProjectHealthInput({ project: { id: 'p' } });
  assert.equal(missing.provenance.sections.risks.supplied, false);
  assert.equal('risks' in missing.input, false);
});

test('sqlite: a persisted project + active org owner with no evidence stays unknown (never healthy), and only the four unbacked dimensions are absent', (t) => {
  const { path } = baseDb(t);
  const sources = readOnlySources(path);
  assert.equal(sources.schema, PROJECT_HEALTH_ADAPTER_SOURCES_SCHEMA);
  assert.equal(sources.version, PROJECT_HEALTH_ADAPTER_SOURCES_VERSION);
  assert.equal(sources.project.id, PROJECT_ID);
  assert.equal(sources.repositories.length, 1);
  assert.equal(sources.repositories[0].localPath, REAL_LOCAL_PATH);
  assert.equal(sources.owners.length, 1);
  assert.equal(sources.owners[0].name, 'Avery Owner');
  assert.equal(sources.owners[0].active, true);
  assert.deepEqual(sources.promptRuns, []);
  assert.deepEqual(sources.verificationFindings, []);
  assert.deepEqual(sources.proactiveFindings, []);
  assert.deepEqual(sources.lifecycleRuns, []);
  assert.equal(sources.integrationState, null);
  assert.equal(Object.isFrozen(sources), true);

  const bundle = buildProjectHealthBundle(sources, { now: NOW });
  assert.equal(bundle.report.owner.name, 'Avery Owner');
  assert.equal(bundle.report.dimensions.ownership.status, 'healthy');
  assert.equal(bundle.report.dimensions.risks.status, 'healthy');
  assert.equal(bundle.report.dimensions.checks.status, 'unknown');
  for (const dim of PROJECT_HEALTH_UNBACKED_DIMENSIONS) {
    assert.equal(bundle.report.dimensions[dim].status, 'unknown');
  }
  assert.equal(bundle.report.status, 'unknown');
  assert.equal(bundle.report.healthy, false);
  assert.ok(codes(bundle.report).includes('checks_evidence_missing'));
  assert.ok(codes(bundle.report).includes('no_recent_delivery'));
  assert.ok(codes(bundle.report).includes('ci_evidence_missing'));
  assert.ok(codes(bundle.report).includes('security_evidence_missing'));
  assert.ok(codes(bundle.report).includes('dependency_evidence_missing'));
  assert.ok(codes(bundle.report).includes('coverage_missing'));
  assert.equal(bundle.provenance.sections.ci.supplied, false);
  assert.equal(bundle.provenance.sections.security.supplied, false);
  assert.equal(bundle.provenance.sections.dependencies.supplied, false);
  assert.equal(bundle.provenance.sections.coverage.supplied, false);
  assert.equal(bundle.provenance.sections.ownership.supplied, true);
  assert.equal(bundle.provenance.sections.risks.supplied, true);
  assert.equal(bundle.provenance.sections.delivery.supplied, true);
  assert.equal(bundle.provenance.observed.owners.active, 1);
  assert.equal(bundle.report.redaction.applied, false);
});

test('sqlite: a failed prompt run becomes a failing mandatory execution check -> unhealthy', (t) => {
  const { path } = baseDb(t);
  const db = openWriter(path);
  try {
    insertPromptRun(db, { id: 'run-good', status: 'completed', completed_at: RECENT, updated_at: RECENT });
    insertPromptRun(db, { id: 'run-bad', status: 'failed', completed_at: RECENT, updated_at: RECENT });
  } finally {
    db.close();
  }
  const sources = readOnlySources(path);
  assert.equal(sources.promptRuns.length, 2);
  const names = sources.promptRuns.map((run) => run.id).sort();
  assert.deepEqual(names, ['run-bad', 'run-good']);

  const bundle = buildProjectHealthBundle(sources, { now: NOW });
  const checks = bundle.report.dimensions.checks;
  assert.equal(checks.status, 'unhealthy');
  assert.equal(checks.counts.checks, 2);
  assert.equal(checks.counts.failedMandatory, 1);
  assert.deepEqual(checks.failingMandatoryCheckIds, ['prompt_run:run-bad']);
  assert.ok(codes(bundle.report).includes('mandatory_check_failed'));
  assert.equal(bundle.report.status, 'unhealthy');
  assert.equal(bundle.report.healthy, false);
  assert.equal(bundle.provenance.sections.checks.supplied, true);
  assert.deepEqual(bundle.provenance.sections.checks.sources, ['prompt_runs']);
  assert.equal(bundle.provenance.observed.promptRuns.checks, 2);
  assert.equal(bundle.provenance.observed.promptRuns.byStatus.completed, 1);
  assert.equal(bundle.provenance.observed.promptRuns.byStatus.failed, 1);
  // The prompt text/title/output/error never enter the bundle.
  const serialized = JSON.stringify(bundle);
  for (const sentinel of [PROMPT_BODY_SENTINEL, PROMPT_TITLE_SENTINEL, PROMPT_OUTPUT_SENTINEL, PROMPT_ERROR_SENTINEL]) {
    assert.equal(serialized.includes(sentinel), false, `prompt content leaked: ${sentinel}`);
  }
});

test('sqlite: prompt status normalization stays conservative: blocked is failing, pending is unknown, cancelled is skipped, unknown is unknown', (t) => {
  const cases = [
    ['run-blocked', 'blocked', 'mandatory_check_failed', 'unhealthy'],
    ['run-waiting', 'waiting', 'mandatory_check_pending', 'unknown'],
  ];
  for (const [id, status, expectedCode, expectedStatus] of cases) {
    const { path: casePath } = baseDb(t);
    const db = openWriter(casePath);
    try { insertPromptRun(db, { id, status, completed_at: RECENT }); } finally { db.close(); }
    const bundle = buildProjectHealthBundle(readOnlySources(casePath), { now: NOW });
    assert.ok(codes(bundle.report).includes(expectedCode), `${status} should produce ${expectedCode}`);
    assert.equal(bundle.report.dimensions.checks.status, expectedStatus);
  }

  // prompt_runs.status is CHECK-constrained in the real schema; an unknown
  // status can still arrive through a direct sources snapshot and must stay
  // unknown (never a pass).
  const unknownStatus = buildProjectHealthBundle({
    promptRuns: [{ id: 'run-mystery', status: 'mystery', completedAt: RECENT, updatedAt: RECENT }],
  }, { now: NOW });
  assert.ok(codes(unknownStatus.report).includes('check_status_unknown'));
  assert.equal(unknownStatus.report.dimensions.checks.status, 'unknown');

  const cancelled = baseDb(t);
  const db = openWriter(cancelled.path);
  try { insertPromptRun(db, { id: 'run-cancelled', status: 'cancelled', completed_at: RECENT }); } finally { db.close(); }
  const cancelledBundle = buildProjectHealthBundle(readOnlySources(cancelled.path), { now: NOW });
  assert.ok(codes(cancelledBundle.report).includes('mandatory_check_pending'));
  assert.equal(cancelledBundle.report.dimensions.checks.status, 'unknown');
});

test('sqlite: an open critical verification finding or proactive finding blocks health; fixed stays open; verified is ignored', (t) => {
  const { path } = baseDb(t);
  const db = openWriter(path);
  try {
    insertVerificationRun(db, { id: 'vr-1', title: VERIFY_TITLE_SENTINEL });
    insertVerificationFinding(db, { id: 'vf-critical', run_id: 'vr-1', severity: 'critical', status: 'open' });
    insertVerificationFinding(db, { id: 'vf-verified', run_id: 'vr-1', severity: 'critical', status: 'verified' });
    insertVerificationFinding(db, { id: 'vf-accepted', run_id: 'vr-1', severity: 'critical', status: 'accepted_risk' });
    insertProactiveFinding(db, { id: 'pf-low', severity: 'low', status: 'resolved' });
  } finally { db.close(); }

  const sources = readOnlySources(path);
  assert.equal(sources.verificationFindings.length, 1);
  assert.equal(sources.verificationFindings[0].id, 'vf-critical');
  assert.equal(sources.proactiveFindings.length, 0);
  const bundle = buildProjectHealthBundle(sources, { now: NOW });
  assert.equal(bundle.report.dimensions.risks.status, 'unhealthy');
  assert.equal(bundle.report.dimensions.risks.counts.openCritical, 1);
  assert.ok(codes(bundle.report).includes('critical_risk_open'));
  assert.ok(codes(bundle.report).includes('risk_owner_missing'));
  assert.equal(bundle.report.status, 'unhealthy');
  assert.equal(bundle.report.severity, 'critical');
  assert.deepEqual(bundle.report.dimensions.risks.openCriticalRiskIds, ['verification_finding:vf-critical']);
  assert.deepEqual(bundle.provenance.sections.risks.sources, ['verification_findings', 'proactive_findings']);
  const serialized = JSON.stringify(bundle);
  for (const sentinel of [VERIFY_TITLE_SENTINEL, VERIFY_DETAIL_SENTINEL, PROACTIVE_SUMMARY_SENTINEL]) {
    assert.equal(serialized.includes(sentinel), false, `finding content leaked: ${sentinel}`);
  }
});

test('sqlite: fixed verification findings remain open; verified / accepted_risk and resolved proactive findings do not block', (t) => {
  const { path } = baseDb(t);
  const db = openWriter(path);
  try {
    insertVerificationRun(db, { id: 'vr-2' });
    insertVerificationFinding(db, { id: 'vf-fixed', run_id: 'vr-2', severity: 'high', status: 'fixed' });
    insertVerificationFinding(db, { id: 'vf-ok', run_id: 'vr-2', severity: 'critical', status: 'verified' });
    insertProactiveFinding(db, { id: 'pf-open', severity: 'critical', status: 'open', owner: 'Avery Owner' });
    insertProactiveFinding(db, { id: 'pf-snoozed', severity: 'high', status: 'snoozed' });
    insertProactiveFinding(db, { id: 'pf-resolved', severity: 'critical', status: 'resolved' });
    insertProactiveFinding(db, { id: 'pf-dismissed', severity: 'critical', status: 'dismissed' });
  } finally { db.close(); }

  const sources = readOnlySources(path);
  assert.deepEqual(sources.verificationFindings.map((finding) => finding.id).sort(), ['vf-fixed']);
  assert.deepEqual(sources.proactiveFindings.map((finding) => finding.id).sort(), ['pf-open', 'pf-snoozed']);
  const bundle = buildProjectHealthBundle(sources, { now: NOW });
  assert.equal(bundle.report.dimensions.risks.counts.open, 3);
  assert.deepEqual(bundle.report.dimensions.risks.openCriticalRiskIds, ['proactive_finding:pf-open']);
  assert.ok(codes(bundle.report).includes('critical_risk_open'));
  assert.ok(codes(bundle.report).includes('high_risk_open'));
  // The stored proactive owner is copied (and redacted only if it looks like a secret).
  const openRisk = bundle.report.dimensions.risks.risks.find((risk) => risk.id === 'proactive_finding:pf-open');
  assert.equal(openRisk.owner.name, 'Avery Owner');
  assert.equal(openRisk.title, 'proactive_finding:pf-open');
  assert.equal(bundle.provenance.sections.risks.sources.includes('verification_findings'), true);
});

test('sqlite: owner missing or inactive produces owner_missing and an unhealthy ownership dimension', (t) => {
  const noOwner = tempDb(t);
  const db = openWriter(noOwner.path);
  try {
    seedOrganization(db, { owners: [] });
    seedProject(db);
  } finally { db.close(); }
  const noOwnerSources = readOnlySources(noOwner.path);
  assert.deepEqual(noOwnerSources.owners, []);
  const noOwnerBundle = buildProjectHealthBundle(noOwnerSources, { now: NOW });
  assert.equal(noOwnerBundle.report.owner, null);
  assert.equal(noOwnerBundle.report.dimensions.ownership.status, 'unhealthy');
  assert.equal(noOwnerBundle.report.dimensions.ownership.missing, true);
  assert.ok(codes(noOwnerBundle.report).includes('owner_missing'));
  assert.equal(noOwnerBundle.report.status, 'unhealthy');
  assert.equal(noOwnerBundle.provenance.sections.ownership.supplied, true);
  assert.equal(noOwnerBundle.provenance.observed.owners.active, 0);

  const inactive = tempDb(t);
  const inactiveDb = openWriter(inactive.path);
  try {
    seedOrganization(inactiveDb, {
      owners: [{ id: 'user-suspended', name: 'Suspended Owner', role: 'org_owner', status: 'suspended', orgRole: 'org_owner' }],
    });
    seedProject(inactiveDb);
  } finally { inactiveDb.close(); }
  const inactiveSources = readOnlySources(inactive.path);
  assert.equal(inactiveSources.owners.length, 1);
  assert.equal(inactiveSources.owners[0].active, false);
  const inactiveBundle = buildProjectHealthBundle(inactiveSources, { now: NOW });
  assert.equal(inactiveBundle.report.owner, null);
  assert.ok(codes(inactiveBundle.report).includes('owner_missing'));
  assert.equal(inactiveBundle.provenance.observed.owners.active, 0);
});

test('sqlite: integration queue latest check-bearing candidate feeds checks and integrated delivery; conflicts are failed deliveries', (t) => {
  const { path } = baseDb(t);
  const db = openWriter(path);
  try {
    const target = integrationTarget();
    const key = integrationTargetKey(target);
    const queues = {
      [key]: {
        schema: 'shall.integrationQueue.queue.v1',
        key,
        target: { repository: REAL_LOCAL_PATH, targetBranch: 'main' },
        candidates: {
          'cand-old-fail': {
            id: 'cand-old-fail',
            status: 'conflict',
            candidateSha: SHA_A,
            updatedAt: OLD,
            validation: {
              status: 'failed', stage: 'combined_checks', at: OLD,
              checks: [{ name: 'criterion:lr-old:t1:c1', passed: false, message: CHECK_MESSAGE_SENTINEL }],
              missingRequiredChecks: [],
            },
            integrated: null,
            title: LIFECYCLE_TITLE_SENTINEL,
          },
          'cand-new': {
            id: 'cand-new',
            status: 'integrated',
            candidateSha: SHA_B,
            updatedAt: RECENT,
            validation: { status: 'passed', stage: 'combined_checks', at: RECENT, checks: [{ name: 'criterion:lr-new:t1:c1', passed: true, message: CHECK_MESSAGE_SENTINEL }] },
            integrated: {
              candidateSha: SHA_B, baseSha: SHA_A, integratedSha: SHA_C, verifiedAt: RECENT,
              checks: [
                { name: 'criterion:lr-new:t1:c1', passed: true, message: CHECK_MESSAGE_SENTINEL },
                { name: 'criterion:lr-new:t1:c2', passed: true, message: CHECK_MESSAGE_SENTINEL },
              ],
            },
            title: LIFECYCLE_TITLE_SENTINEL,
          },
        },
      },
    };
    upsertSetting(db, PROJECT_HEALTH_INTEGRATION_SETTINGS_KEY, integrationState({}, queues));
  } finally { db.close(); }

  const sources = readOnlySources(path);
  assert.ok(sources.integrationState);
  assert.equal(Object.keys(sources.integrationState.queue.queues).length, 1);
  const bundle = buildProjectHealthBundle(sources, { now: NOW });
  assert.equal(bundle.report.dimensions.checks.status, 'healthy');
  assert.equal(bundle.report.dimensions.checks.counts.checks, 2);
  assert.deepEqual(
    bundle.report.dimensions.checks.checks.map((check) => check.id).sort(),
    ['criterion:lr-new:t1:c1', 'criterion:lr-new:t1:c2'],
  );
  assert.equal(bundle.report.dimensions.checks.counts.failedMandatory, 0);
  assert.equal(bundle.provenance.sections.checks.sources.includes('integration_queue'), true);
  assert.ok(bundle.provenance.observed.integration.integrationTargets >= 1);
  assert.equal(bundle.provenance.observed.integration.integrationQueues, 1);
  assert.equal(bundle.provenance.observed.integration.integrationCandidates, 2);
  assert.equal(bundle.report.dimensions.delivery.counts.recentSucceeded, 1, 'latest integrated candidate is a recent successful delivery');
  assert.equal(bundle.report.dimensions.delivery.deliveries[0].version, SHA_C);
  assert.equal(bundle.provenance.observed.deliveries.rows, 2, 'the old conflict is a failed attempt, the integrated candidate is a delivery');
  assert.equal(bundle.report.dimensions.delivery.counts.recentFailed, 0, 'the old conflict is outside the delivery window');
  // Check message / output excerpt / candidate title are never copied.
  for (const sentinel of [CHECK_MESSAGE_SENTINEL, LIFECYCLE_TITLE_SENTINEL]) {
    assert.equal(JSON.stringify(bundle).includes(sentinel), false, `integration content leaked: ${sentinel}`);
  }

  // A latest failed combined check supersedes the previous passing checks.
  const failedDb = openWriter(path);
  try {
    const state = JSON.parse(failedDb.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(PROJECT_HEALTH_INTEGRATION_SETTINGS_KEY).value_json);
    const queues = state.queue.queues;
    const queue = queues[Object.keys(queues)[0]];
    queue.candidates['cand-new'].status = 'conflict';
    queue.candidates['cand-new'].integrated = null;
    queue.candidates['cand-new'].updatedAt = RECENT;
    queue.candidates['cand-new'].validation = {
      status: 'failed', stage: 'combined_checks', at: RECENT,
      checks: [{ name: 'criterion:lr-new:t1:c1', passed: false, message: CHECK_MESSAGE_SENTINEL }],
      missingRequiredChecks: ['criterion:lr-new:t1:c2'],
    };
    upsertSetting(failedDb, PROJECT_HEALTH_INTEGRATION_SETTINGS_KEY, state);
  } finally { failedDb.close(); }
  const failedBundle = buildProjectHealthBundle(readOnlySources(path), { now: NOW });
  assert.equal(failedBundle.report.dimensions.checks.status, 'unhealthy');
  assert.equal(failedBundle.report.dimensions.checks.counts.failedMandatory, 2);
  assert.ok(codes(failedBundle.report).includes('mandatory_check_failed'));
  assert.ok(codes(failedBundle.report).includes('recent_delivery_failed'));
  assert.equal(failedBundle.report.dimensions.delivery.counts.recentFailed, 1);
  assert.equal(failedBundle.report.status, 'unhealthy');
});

test('sqlite: a delivered lifecycle run supplies its delivery and latest lifecycle check evidence without an integration-state row', (t) => {
  const { path } = baseDb(t);
  const db = openWriter(path);
  try {
    insertLifecycleRun(db, {
      runId: 'lr_delivered',
      projectId: PROJECT_ID,
      status: 'delivered',
      updatedAt: RECENT,
      integration: { candidateId: 'cand-lc', repository: REAL_LOCAL_PATH, targetBranch: 'main' },
      delivery: {
        status: 'delivered',
        integratedSha: SHA_A,
        verifiedRefSha: SHA_A,
        deliveredAt: RECENT,
        verifiedAt: RECENT,
        candidateId: 'cand-lc',
        checks: [
          { name: 'criterion:lr_delivered:t1:c1', passed: true, message: CHECK_MESSAGE_SENTINEL },
          { name: 'criterion:lr_delivered:t1:c2', passed: false, message: CHECK_MESSAGE_SENTINEL },
        ],
      },
    });
    insertLifecycleRun(db, {
      runId: 'lr_other_project',
      projectId: 'p-other',
      status: 'delivered',
      updatedAt: RECENT,
      integration: { candidateId: 'cand-other', repository: OTHER_LOCAL_PATH, targetBranch: 'main' },
      delivery: { status: 'delivered', integratedSha: SHA_B, verifiedRefSha: SHA_B, deliveredAt: RECENT, checks: [] },
    });
  } finally { db.close(); }

  const sources = readOnlySources(path);
  assert.deepEqual(sources.lifecycleRuns.map((run) => run.runId), ['lr_delivered']);
  assert.equal(sources.unreadable.lifecycleRunsOtherProject, 1);
  assert.equal(sources.integrationState, null);
  const bundle = buildProjectHealthBundle(sources, { now: NOW });
  assert.equal(bundle.report.dimensions.checks.status, 'unhealthy');
  assert.deepEqual(bundle.report.dimensions.checks.failingMandatoryCheckIds, ['criterion:lr_delivered:t1:c2']);
  assert.equal(bundle.report.dimensions.delivery.counts.recentSucceeded, 1);
  assert.equal(bundle.report.dimensions.delivery.deliveries[0].version, SHA_A);
  assert.equal(bundle.report.dimensions.delivery.counts.recentFailed, 0);
  assert.equal(bundle.provenance.sections.checks.sources.includes('lifecycle_runs'), true);
  assert.equal(bundle.provenance.sections.delivery.sources.includes('lifecycle_runs'), true);
  assert.equal(bundle.provenance.observed.lifecycleRuns.rows, 1);
  for (const sentinel of [CHECK_MESSAGE_SENTINEL, LIFECYCLE_TITLE_SENTINEL]) {
    assert.equal(JSON.stringify(bundle).includes(sentinel), false, `lifecycle content leaked: ${sentinel}`);
  }
});

test('sqlite: integration queues for other repositories are ignored; only project targets contribute checks/delivery', (t) => {
  const { path } = baseDb(t);
  const db = openWriter(path);
  try {
    const foreignKey = integrationTargetKey({ repository: OTHER_LOCAL_PATH, targetBranch: 'main' });
    upsertSetting(db, PROJECT_HEALTH_INTEGRATION_SETTINGS_KEY, integrationState({}, {
      [foreignKey]: {
        key: foreignKey,
        target: { repository: OTHER_LOCAL_PATH, targetBranch: 'main' },
        candidates: {
          'cand-foreign': {
            id: 'cand-foreign', status: 'integrated', candidateSha: SHA_A, updatedAt: RECENT,
            integrated: { integratedSha: SHA_B, verifiedAt: RECENT, checks: [{ name: 'criterion:lr_other:t1:c1', passed: false }] },
          },
        },
      },
    }));
  } finally { db.close(); }
  const sources = readOnlySources(path);
  assert.equal(Object.keys(sources.integrationState.queue.queues).length, 0);
  const bundle = buildProjectHealthBundle(sources, { now: NOW });
  assert.equal(bundle.report.dimensions.checks.status, 'unknown');
  assert.ok(codes(bundle.report).includes('checks_evidence_missing'));
  assert.equal(bundle.report.dimensions.delivery.counts.deliveries, 0);
  assert.equal(bundle.provenance.observed.integration.integrationQueues, 0);
});

test('sqlite: a project lifecycle binding names its integration target even when no repositories row matches', (t) => {
  const { path } = baseDb(t, { project: { repository: false } });
  const db = openWriter(path);
  try {
    const repository = 'example.test/acme/binding-only';
    const branch = 'release';
    const key = integrationTargetKey({ repository, targetBranch: branch });
    insertLifecycleRun(db, {
      runId: 'lr_bound',
      projectId: PROJECT_ID,
      status: 'ready_for_integration',
      updatedAt: RECENT,
      integration: { candidateId: 'cand-bound', repository, targetBranch: branch },
      delivery: null,
    });
    upsertSetting(db, PROJECT_HEALTH_INTEGRATION_SETTINGS_KEY, integrationState(
      { lr_bound: { runId: 'lr_bound', repository, targetBranch: branch, candidateId: 'cand-bound' } },
      {
        [key]: {
          key,
          target: { repository, targetBranch: branch },
          candidates: {
            'cand-bound': {
              id: 'cand-bound',
              status: 'conflict',
              candidateSha: SHA_A,
              updatedAt: RECENT,
              validation: {
                status: 'failed',
                stage: 'combined_checks',
                at: RECENT,
                checks: [{ name: 'criterion:lr_bound:t1:c1', passed: false, message: CHECK_MESSAGE_SENTINEL }],
                missingRequiredChecks: [],
              },
              integrated: null,
            },
          },
        },
      },
    ));
  } finally { db.close(); }

  const sources = readOnlySources(path);
  assert.equal(sources.repositories.length, 0);
  assert.deepEqual(Object.keys(sources.integrationState.bindings), ['lr_bound']);
  assert.equal(Object.keys(sources.integrationState.queue.queues).length, 1);
  const bundle = buildProjectHealthBundle(sources, { now: NOW });
  assert.equal(bundle.report.dimensions.checks.status, 'unhealthy');
  assert.ok(codes(bundle.report).includes('mandatory_check_failed'));
  assert.equal(bundle.report.dimensions.delivery.counts.recentFailed, 1);
  assert.equal(JSON.stringify(bundle).includes(CHECK_MESSAGE_SENTINEL), false);
});

test('sqlite: limits truncate deterministically and provenance reports it; invalid limits fail closed', (t) => {
  const { path } = baseDb(t);
  const db = openWriter(path);
  try {
    insertPromptRun(db, { id: 'run-old', status: 'completed', completed_at: OLD, updated_at: OLD });
    insertPromptRun(db, { id: 'run-mid', status: 'completed', completed_at: RECENT_DAY, updated_at: RECENT_DAY });
    insertPromptRun(db, { id: 'run-new', status: 'completed', completed_at: RECENT, updated_at: RECENT });
  } finally { db.close(); }

  const dbRead = new DatabaseSync(path, { readOnly: true });
  let sources;
  try {
    sources = loadProjectHealthSources(dbRead, PROJECT_ID, { promptRuns: 2 });
  } finally { dbRead.close(); }
  assert.equal(sources.promptRuns.length, 2);
  assert.deepEqual(sources.promptRuns.map((run) => run.id), ['run-new', 'run-mid']);
  assert.equal(sources.truncated.promptRuns, true);
  assert.equal(sources.limits.promptRuns, 2);
  const bundle = buildProjectHealthBundle(sources, { now: NOW });
  assert.equal(bundle.provenance.observed.promptRuns.rows, 2);
  assert.equal(bundle.provenance.observed.promptRuns.truncated, true);
  assert.ok(bundle.provenance.notes.some((note) => note.includes('truncated')));

  assertAdapterError(() => loadProjectHealthSources(dbRead, PROJECT_ID, { promptRuns: 0 }), 'project_health/invalid_options');
  assertAdapterError(() => loadProjectHealthSources(dbRead, PROJECT_ID, { promptRuns: 'nope' }), 'project_health/invalid_options');
  assertAdapterError(() => loadProjectHealthSources(dbRead, PROJECT_ID, { promptRuns: 1.5 }), 'project_health/invalid_options');
});

test('sqlite: secrets and free-text content stay out of the bundle; credential-shaped persisted labels are redacted by the evaluator', (t) => {
  const { path } = baseDb(t, {
    project: { name: `Health project ${PASSWORD_SENTINEL}` },
    owners: [{ id: 'user-org-owner', name: `Avery Owner ${GHP_SENTINEL}`, role: 'org_owner', status: 'active', orgRole: 'org_owner' }],
  });
  const db = openWriter(path);
  try {
    insertPromptRun(db, { id: 'run-secret', status: 'failed', prompt_text: PROMPT_BODY_SENTINEL, title: PROMPT_TITLE_SENTINEL });
    insertVerificationRun(db, { id: 'vr-secret', title: VERIFY_TITLE_SENTINEL });
    insertVerificationFinding(db, {
      id: 'vf-secret', run_id: 'vr-secret', severity: 'high', status: 'open',
      title: VERIFY_DETAIL_SENTINEL, detail: VERIFY_DETAIL_SENTINEL, evidence: VERIFY_DETAIL_SENTINEL,
    });
    insertProactiveFinding(db, { id: 'pf-secret', severity: 'low', status: 'open', summary: PROACTIVE_SUMMARY_SENTINEL, owner: 'Avery Owner' });
    const target = integrationTarget();
    const key = integrationTargetKey(target);
    upsertSetting(db, PROJECT_HEALTH_INTEGRATION_SETTINGS_KEY, integrationState({}, {
      [key]: {
        key,
        target: { repository: REAL_LOCAL_PATH, targetBranch: 'main' },
        candidates: {
          'cand-secret': {
            id: 'cand-secret', status: 'conflict', candidateSha: SHA_A, updatedAt: RECENT, title: LIFECYCLE_TITLE_SENTINEL,
            validation: {
              status: 'failed', stage: 'combined_checks', at: RECENT,
              checks: [{ name: 'criterion:lr_secret:t1:c1', passed: false, message: `${CHECK_MESSAGE_SENTINEL} ${PASSWORD_SENTINEL}` }],
              missingRequiredChecks: [],
            },
          },
        },
      },
    }));
  } finally { db.close(); }

  const sources = readOnlySources(path);
  const sourceJson = JSON.stringify(sources);
  const sentinels = [
    PROMPT_BODY_SENTINEL, PROMPT_TITLE_SENTINEL, PROMPT_OUTPUT_SENTINEL, PROMPT_ERROR_SENTINEL,
    VERIFY_TITLE_SENTINEL, VERIFY_DETAIL_SENTINEL, PROACTIVE_SUMMARY_SENTINEL,
    CHECK_MESSAGE_SENTINEL, LIFECYCLE_TITLE_SENTINEL,
  ];
  for (const sentinel of sentinels) {
    assert.equal(sourceJson.includes(sentinel), false, `loader must not select content: ${sentinel}`);
  }

  const bundle = buildProjectHealthBundle(sources, { now: NOW });
  const serialized = JSON.stringify(bundle);
  for (const sentinel of sentinels) {
    assert.equal(serialized.includes(sentinel), false, `bundle must not contain content: ${sentinel}`);
  }
  assert.equal(serialized.includes(GHP_SENTINEL), false, 'github-token-shaped owner text must be redacted');
  assert.equal(serialized.includes('W360OwnerSecret98765'), false, 'password-shaped project text must be redacted');
  assert.equal(bundle.report.redaction.applied, true);
  assert.ok(bundle.report.redaction.redactedValues > 0);
  assert.equal(bundle.report.project.name.includes('[REDACTED]'), true);
  assert.equal(bundle.report.owner.name.includes('[REDACTED]'), true);
  assert.equal(JSON.stringify(bundle.provenance).includes('Avery Owner'), false, 'provenance carries counts, not owner labels');
  assert.equal(JSON.stringify(bundle.provenance).includes('Health project'), false, 'provenance carries counts, not project labels');
});

test('sqlite: read-only loader issues SELECTs only and assessProjectHealthFromSqlite leaves database bytes and sidecar files unchanged', (t) => {
  const { dir, path } = baseDb(t);
  const db = openWriter(path);
  try {
    insertPromptRun(db, { id: 'run-hash', status: 'completed', completed_at: RECENT });
    insertVerificationRun(db, { id: 'vr-hash' });
    insertVerificationFinding(db, { id: 'vf-hash', run_id: 'vr-hash', severity: 'medium', status: 'open' });
  } finally { db.close(); }

  const hashFile = (file) => createHash('sha256').update(readFileSync(join(dir, file))).digest('hex');
  const listing = () => readdirSync(dir).sort();
  const beforeListing = listing();
  const beforeHashes = Object.fromEntries(beforeListing.map((file) => [file, hashFile(file)]));

  const handle = new DatabaseSync(path, { readOnly: true });
  const statements = [];
  const spy = {
    prepare(sql) {
      statements.push(sql);
      assert.match(sql, /^\s*SELECT\b/i, `only SELECT statements may be prepared: ${sql}`);
      return handle.prepare(sql);
    },
  };
  let loaded;
  try {
    loaded = loadProjectHealthSources(spy, PROJECT_ID);
  } finally {
    handle.close();
  }
  assert.ok(statements.length >= 6);
  assert.equal(statements.every((sql) => /^\s*SELECT\b/i.test(sql)), true);
  assert.equal(loaded.project.id, PROJECT_ID);
  assert.equal(loaded.unavailable.length, 0);

  const direct = buildProjectHealthBundle(loaded, { now: NOW });
  const viaSqlite = assessProjectHealthFromSqlite(path, PROJECT_ID, { now: NOW });
  assert.equal(viaSqlite.schema, PROJECT_HEALTH_ADAPTER_SCHEMA);
  assert.equal(viaSqlite.readOnly, true);
  assert.equal(viaSqlite.report.digest, direct.report.digest);
  assert.equal(JSON.stringify(viaSqlite), JSON.stringify(direct));

  const afterListing = listing();
  assert.deepEqual(afterListing, beforeListing, 'no sqlite sidecar/journal file may be created');
  for (const file of afterListing) {
    assert.equal(hashFile(file), beforeHashes[file], `${file} bytes must be unchanged`);
  }
});

test('fail-closed: invalid db/path/project/sources/options throw typed adapter errors; the evaluator keeps enforcing the injected clock', (t) => {
  const { path } = baseDb(t);
  assertAdapterError(() => loadProjectHealthSources(null, PROJECT_ID), 'project_health/invalid_db');
  assertAdapterError(() => loadProjectHealthSources({ prepare: () => { throw new Error('read'); } }, PROJECT_ID), 'project_health/sqlite_read_failed');
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    assertAdapterError(() => loadProjectHealthSources(db, ''), 'project_health/invalid_project_id');
    assertAdapterError(() => loadProjectHealthSources(db, 'p-does-not-exist'), 'project_health/project_not_found');
  } finally { db.close(); }
  assertAdapterError(() => assessProjectHealthFromSqlite('', PROJECT_ID, { now: NOW }), 'project_health/invalid_db_path');
  assertAdapterError(() => assessProjectHealthFromSqlite(join(path, 'not-a-file'), PROJECT_ID, { now: NOW }), 'project_health/sqlite_open_failed');
  assertAdapterError(() => assessProjectHealthFromSqlite(path, 'p-does-not-exist', { now: NOW }), 'project_health/project_not_found');
  assertAdapterError(() => mapProjectHealthInput(null), 'project_health/invalid_sources');
  assertAdapterError(() => mapProjectHealthInput({ promptRuns: 'nope' }), 'project_health/invalid_sources');
  assertAdapterError(() => mapProjectHealthInput({}, 'nope'), 'project_health/invalid_options');

  const sources = readOnlySources(path);
  assert.throws(() => buildProjectHealthBundle(sources, {}), (error) => error instanceof ProjectHealthError && error.code === 'missing_clock');
  assert.throws(() => buildProjectHealthBundle(sources, { clock: 'nope' }), (error) => error instanceof ProjectHealthError && error.code === 'invalid_clock');
  const viaNow = buildProjectHealthBundle(sources, { now: NOW });
  let calls = 0;
  const viaClock = buildProjectHealthBundle(sources, { clock: () => { calls += 1; return NOW; } });
  assert.equal(calls, 1);
  assert.equal(viaClock.report.digest, viaNow.report.digest);
  assert.equal(JSON.stringify(viaClock), JSON.stringify(viaNow));
});

test('sqlite: invalid integration-state JSON/shape fails closed; corrupt lifecycle rows are counted and skipped', (t) => {
  const { path } = baseDb(t);
  const db = openWriter(path);
  try {
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
      .run(PROJECT_HEALTH_LIFECYCLE_SETTINGS_PREFIX + 'lr_broken', '{not json', RECENT);
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
      .run(PROJECT_HEALTH_LIFECYCLE_SETTINGS_PREFIX + 'lr_wrong_schema', JSON.stringify({ schema: 'other', version: 1, runId: 'lr_wrong_schema' }), RECENT);
    upsertSetting(db, PROJECT_HEALTH_INTEGRATION_SETTINGS_KEY, { schema: 'not-the-integration-state', version: 1 });
  } finally { db.close(); }
  assertAdapterError(() => readOnlySources(path), 'project_health/invalid_integration_state');

  const db2 = openWriter(path);
  try {
    db2.prepare('DELETE FROM workforce_settings WHERE key = ?').run(PROJECT_HEALTH_INTEGRATION_SETTINGS_KEY);
  } finally { db2.close(); }
  const sources = readOnlySources(path);
  assert.equal(sources.unreadable.lifecycleRuns, 2);
  assert.deepEqual(sources.lifecycleRuns, []);
  assert.ok(sources.unavailable.length === 0);
  const bundle = buildProjectHealthBundle(sources, { now: NOW });
  assert.ok(bundle.provenance.notes.some((note) => note.includes('unreadable lifecycle')));
  assert.equal(bundle.report.healthy, false);
});

test('determinism/purity: same sources + injected clock => identical bytes; sources are not mutated; adapter source has no wall clock or mutating SQL', () => {
  const sourcesJson = JSON.stringify({
    schema: PROJECT_HEALTH_ADAPTER_SOURCES_SCHEMA,
    version: PROJECT_HEALTH_ADAPTER_SOURCES_VERSION,
    projectId: PROJECT_ID,
    project: { id: PROJECT_ID, name: 'Health Project', workspaceId: 'ws', status: 'active' },
    repositories: [{ id: 'r1', owner: 'acme', name: 'health-app', url: 'https://example.test/acme/health-app.git', defaultBranch: 'main', localPath: REAL_LOCAL_PATH }],
    owners: [{ id: 'user-org-owner', name: 'Avery Owner', active: true }],
    promptRuns: [{ id: 'run-1', status: 'completed', createdAt: RECENT_DAY, startedAt: RECENT_DAY, completedAt: RECENT, updatedAt: RECENT }],
    verificationFindings: [],
    proactiveFindings: [],
    lifecycleRuns: [],
    integrationState: null,
    unavailable: [],
    limits: { ...PROJECT_HEALTH_DEFAULT_LIMITS },
    truncated: { promptRuns: false, verificationFindings: false, proactiveFindings: false, lifecycleRuns: false },
    unreadable: { lifecycleRuns: 0, lifecycleRunsOtherProject: 0 },
  });
  const sources = JSON.parse(sourcesJson);
  const before = JSON.stringify(sources);
  const first = buildProjectHealthBundle(sources, { now: NOW });
  const second = buildProjectHealthBundle(sources, { now: NOW });
  assert.equal(JSON.stringify(sources), before, 'sources must not be mutated');
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(first.report.digest, second.report.digest);
  assert.equal(Object.isFrozen(first.report.dimensions.checks.checks[0]), true);

  const sourcePath = fileURLToPath(new URL('../src/projectHealthAdapter.js', import.meta.url));
  const source = readFileSync(sourcePath, 'utf8');
  assert.equal(/Date\.now/.test(source), false, 'no wall clock');
  assert.equal(/new Date\s*\(/.test(source), false, 'no implicit wall clock');
  assert.equal(/Math\.random/.test(source), false, 'no randomness');
  assert.equal(/\bfetch\s*\(/.test(source), false, 'no network fetch');
  assert.equal(/node:(fs|net|http|https|dgram|tls|child_process)/.test(source), false, 'no fs/net/process imports');
  assert.equal(/setTimeout|setInterval/.test(source), false, 'no timers');
  assert.equal(/\bprocess\./.test(source), false, 'no process access');
  assert.equal(/\.\s*(run|exec)\s*\(/.test(source), false, 'no statement execution (only prepare + all/get)');
  assert.equal(/\b(UPDATE\s+|INSERT\s+INTO|DELETE\s+FROM|ALTER\s+TABLE|DROP\s+TABLE|REPLACE\s+INTO|CREATE\s+TABLE)/.test(source), false, 'no mutating SQL');
  assert.equal(/readOnly:\s*true/.test(source), true, 'DatabaseSync readOnly option present');
  assert.equal(/DatabaseSync\(dbPath, \{ readOnly: true \}\)/.test(source), true, 'SQLite file is opened read-only');
});
