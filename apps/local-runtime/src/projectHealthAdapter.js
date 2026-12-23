// V7.1 P1-08 — read-only persisted runtime evidence -> projectHealth input.
//
// The pure deterministic evaluator (packages/shall-product/src/projectHealth.js)
// consumes caller-supplied evidence sections and an injected clock. This adapter
// reads the evidence the local runtime actually persists for one project and
// maps it into that input, then optionally runs the evaluator.
//
// What is mapped (real, persisted rows only):
//   - project + repository metadata (projects, repositories)
//   - ownership: active org_owner members of the project workspace organization
//     (org_members/users; workspaceLifecycle uses exactly this relation)
//   - checks: prompt run outcomes as mandatory execution checks named
//     prompt_run:<id>, and the latest check-bearing integration candidate /
//     lifecycle delivery per matching integration queue target
//   - risks: open/fixed verification findings and open/acknowledged/snoozed
//     proactive findings (stored severity/status/owner only)
//   - delivery: delivered lifecycle runs and integrated integration candidates
//     (failed integration conflicts are failed delivery attempts)
//
// What is deliberately NOT mapped because the runtime does not persist it:
//   CI runs, dependency inventory/vulnerability audits, coverage measurements
//   and security posture/secret-scan results. Those sections are absent from
//   the input and therefore evaluate as unknown — never as healthy, never as
//   an invented pass/fail.
//
// Hard boundaries:
//   - read-only: `DatabaseSync(dbPath, { readOnly: true })` plus SELECTs only.
//     No INSERT/UPDATE/DELETE/DDL, no runtime mutator, no HTTP request.
//   - content-free: prompt_text, output_text, error, prompt/verification titles,
//     finding details/evidence, proactive summaries/evidence, check messages
//     and command output are NEVER selected or copied. Risk titles are the
//     stable risk ids; check names are the persisted criterion/prompt-run ids.
//     Owner display names, project names and repository owner/name are the
//     only human-readable labels copied; the evaluator redacts them.
//   - no clock: this module never reads an ambient/wall clock; freshness and
//     recency are decided by evaluateProjectHealth from options.now/clock.
//   - no invented facts: source statuses/severities are normalized only through
//     explicit fixed alias tables; anything unrecognized stays unknown.
//   - the returned bundle is deeply frozen and contains no reference to the
//     source snapshot. Sources are never mutated.
//
// Directive anchors:
//   docs/implementation/workstreams/v71-p108-project-health.md
//   docs/implementation/workstreams/v71-p108-lifecycle-replay-adapter.md
//   docs/implementation/workstreams/v71-context-quality-adapter.md
//   packages/shall-product/src/projectHealth.js
//   apps/local-runtime/src/lifecycleRuntime.js
//   apps/local-runtime/src/lifecycleIntegration.js
//   apps/local-runtime/src/scorecardOutcomeAdapter.js
//   packages/shall-product/src/health.js (diagnose facts, read-only reference)

import { DatabaseSync } from 'node:sqlite';
import { evaluateProjectHealth, redactSecrets } from '../../../packages/shall-product/src/projectHealth.js';
import { integrationTargetKey } from '../../../packages/shall-product/src/integrationQueue.js';

export const PROJECT_HEALTH_ADAPTER_SCHEMA = 'shall.projectHealthAdapter.v1';
export const PROJECT_HEALTH_ADAPTER_VERSION = 1;
export const PROJECT_HEALTH_ADAPTER_INPUT_SCHEMA = 'shall.projectHealthAdapter.input.v1';
export const PROJECT_HEALTH_ADAPTER_PROVENANCE_SCHEMA = 'shall.projectHealthAdapter.provenance.v1';
export const PROJECT_HEALTH_ADAPTER_SOURCES_SCHEMA = 'shall.projectHealthAdapter.sources.v1';
export const PROJECT_HEALTH_ADAPTER_SOURCES_VERSION = 1;

/** Mirrored from lifecycleIntegration.js without importing its fs/git graph. */
export const PROJECT_HEALTH_INTEGRATION_SETTINGS_KEY = 'v7.lifecycle.integration.state';
export const PROJECT_HEALTH_INTEGRATION_STATE_SCHEMA = 'shall.v7Lifecycle.integration.state.v1';
export const PROJECT_HEALTH_INTEGRATION_STATE_VERSION = 1;
export const PROJECT_HEALTH_INTEGRATION_QUEUE_SCHEMA = 'shall.integrationQueue.state.v1';
export const PROJECT_HEALTH_INTEGRATION_QUEUE_VERSION = 1;
/** Mirrored from lifecycleRuntime.js. */
export const PROJECT_HEALTH_LIFECYCLE_SETTINGS_PREFIX = 'v7.lifecycle.run.';
export const PROJECT_HEALTH_LIFECYCLE_SCHEMA = 'shall.v7Lifecycle.run.v1';
export const PROJECT_HEALTH_LIFECYCLE_VERSION = 1;

/** The four health dimensions the runtime has a persisted source for. */
export const PROJECT_HEALTH_PERSISTED_DIMENSIONS = Object.freeze(['checks', 'risks', 'delivery', 'ownership']);
/** The four health dimensions the runtime does NOT persist: always unknown. */
export const PROJECT_HEALTH_UNBACKED_DIMENSIONS = Object.freeze(['ci', 'dependencies', 'coverage', 'security']);

export const PROJECT_HEALTH_DEFAULT_LIMITS = Object.freeze({
  promptRuns: 25,
  verificationFindings: 200,
  proactiveFindings: 200,
  lifecycleRuns: 200,
  deliveries: 200,
});

/**
 * Constant honesty limits returned with every bundle. They state what was not
 * observed and which mappings are proxies rather than direct measurements.
 */
export const PROJECT_HEALTH_ADAPTER_LIMITATIONS = Object.freeze([
  'CI is not persisted by the local runtime: there is no CI run or check-run store. The ci section is omitted and evaluates as unknown (ci_evidence_missing); no CI result is inferred.',
  'Dependency inventory and vulnerability audits are not persisted: the dependencies section is omitted and evaluates as unknown; nothing is inferred from package files or the network.',
  'Coverage measurements are not persisted: the coverage section is omitted and evaluates as unknown; no coverage percentage is inferred.',
  'Security posture, security findings and secret-scan results are not persisted: the security section is omitted and evaluates as unknown; no security posture is inferred.',
  'Ownership is the active org_owner membership of the project workspace organization (the workspaceLifecycle owner rule). Projects have no accountable-owner column, so this is organization ownership, not a per-project assignment.',
  'Prompt run outcomes are mapped to mandatory execution checks named prompt_run:<id>. They are work-execution outcomes, not CI or test results. Only the most recent promptRunLimit runs by activity are evaluated; older runs and non-terminal states are not guessed.',
  'Integration checks come from the latest check-bearing candidate per matching integration queue target, or from the latest delivered lifecycle run when it is newer. Only check name/passed/timestamp are copied; check messages and command output are discarded. They are exact-commit combined checks, not a continuous test suite.',
  'Risks come from open/fixed verification findings and open/acknowledged/snoozed proactive findings only. Severity and status are the stored values mapped to the evaluator vocabulary; titles, summaries and evidence are never copied. A finding with no stored owner stays ownerless.',
  'Delivery records come from persisted delivered lifecycle runs and integrated integration-queue candidates; a conflicted integration candidate is a failed delivery attempt. Rejected candidates and ordinary prompt completions are not deliveries.',
  'Audit events and live health diagnoses are not used as health evidence: HealthService.diagnose is computed transiently, and repair audit rows describe repairs, not current project health. ContextManager state and in-memory plugin health probes carry no project health evidence and are not read.',
  'The adapter never reads the wall clock. Freshness, recency and staleness are decided by evaluateProjectHealth from the caller-injected now/clock; omitting both makes the evaluator throw missing_clock.',
  'The report is a read-only evaluation with descriptor-only next actions. It executes nothing, writes nothing, persists nothing and grants no authorization.',
]);

const MAX_ID = 160;
const PROMPT_RUN_OUTCOMES = Object.freeze({
  completed: 'passed',
  failed: 'failed',
  blocked: 'failed',
  queued: 'pending',
  running: 'pending',
  waiting: 'pending',
  cancelled: 'skipped',
});
const PROMPT_STATUS_BUCKETS = Object.freeze([
  'completed', 'failed', 'blocked', 'queued', 'running', 'waiting', 'cancelled', 'other',
]);
const VERIFICATION_STATUSES_OPEN = new Set(['open', 'fixed']);
const PROACTIVE_STATUSES_OPEN = new Set(['open', 'acknowledged', 'snoozed']);

export class ProjectHealthAdapterError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.name = 'ProjectHealthAdapterError';
    this.code = code;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const nonEmptyString = (value) => (typeof value === 'string' && value.trim() !== '' ? value : null);

function fail(code, message) {
  throw new ProjectHealthAdapterError(code, message);
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function timeOrder(value) {
  if (typeof value !== 'string') return -Infinity;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : -Infinity;
}

function compareEvidence(a, b) {
  const byTime = timeOrder(a.at) - timeOrder(b.at);
  if (byTime !== 0) return byTime;
  return compareStrings(a.tieKey ?? '', b.tieKey ?? '');
}

function normalizeLimit(options, key) {
  const value = options[key];
  if (value === undefined) return PROJECT_HEALTH_DEFAULT_LIMITS[key];
  if (!Number.isInteger(value) || value < 1 || value > 5000) {
    fail('project_health/invalid_options', `${key} must be an integer between 1 and 5000`);
  }
  return value;
}

function resolveLimits(options) {
  if (options === undefined || options === null) {
    return {
      promptRuns: PROJECT_HEALTH_DEFAULT_LIMITS.promptRuns,
      verificationFindings: PROJECT_HEALTH_DEFAULT_LIMITS.verificationFindings,
      proactiveFindings: PROJECT_HEALTH_DEFAULT_LIMITS.proactiveFindings,
      lifecycleRuns: PROJECT_HEALTH_DEFAULT_LIMITS.lifecycleRuns,
      deliveries: PROJECT_HEALTH_DEFAULT_LIMITS.deliveries,
    };
  }
  if (!isRecord(options)) fail('project_health/invalid_options', 'options must be a plain object');
  return {
    promptRuns: normalizeLimit(options, 'promptRuns'),
    verificationFindings: normalizeLimit(options, 'verificationFindings'),
    proactiveFindings: normalizeLimit(options, 'proactiveFindings'),
    lifecycleRuns: normalizeLimit(options, 'lifecycleRuns'),
    deliveries: normalizeLimit(options, 'deliveries'),
  };
}

// ---------------------------------------------------------------------------
// Probe/availability helpers
// ---------------------------------------------------------------------------

function arrayOrNull(value, key) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) fail('project_health/invalid_sources', `${key} must be an array or null`);
  return value;
}

function addIntegrationTarget(targets, repository, targetBranch) {
  if (typeof repository !== 'string' || repository.trim() === '') return;
  if (typeof targetBranch !== 'string' || targetBranch.trim() === '') return;
  try {
    targets.add(integrationTargetKey({ repository, targetBranch }));
  } catch {
    // An invalid persisted repository/branch cannot name a queue target; it is
    // not guessed and simply contributes no target.
  }
}

function repositoryForms(repo) {
  const forms = [];
  const push = (value) => {
    if (typeof value === 'string' && value.trim() !== '') forms.push(value);
  };
  push(repo.localPath);
  push(repo.url);
  if (nonEmptyString(repo.owner) && nonEmptyString(repo.name)) push(`${repo.owner}/${repo.name}`);
  return forms;
}

/**
 * Compute the canonical integration queue targets a source snapshot can name.
 * Targets come only from the project's lifecycle integration metadata,
 * project-scoped integration bindings and repository rows — none is guessed.
 */
function collectTargetKeys(sources) {
  const targets = new Set();
  const lifecycle = Array.isArray(sources.lifecycleRuns) ? sources.lifecycleRuns : [];
  for (const run of lifecycle) {
    if (!isRecord(run) || !isRecord(run.integration)) continue;
    addIntegrationTarget(targets, run.integration.repository, run.integration.targetBranch);
  }
  if (isRecord(sources.integrationState) && isRecord(sources.integrationState.bindings)) {
    for (const binding of Object.values(sources.integrationState.bindings)) {
      if (!isRecord(binding)) continue;
      addIntegrationTarget(targets, binding.repository, binding.targetBranch);
    }
  }
  const repositories = Array.isArray(sources.repositories) ? sources.repositories : [];
  for (const repo of repositories) {
    if (!isRecord(repo)) continue;
    const branch = nonEmptyString(repo.defaultBranch);
    if (!branch) continue;
    for (const form of repositoryForms(repo)) addIntegrationTarget(targets, form, branch);
  }
  return targets;
}

/**
 * Project-scoped view of an integration state document: only bindings of this
 * project's lifecycle runs and only candidate fields that map to safe evidence.
 */
function projectIntegrationState(doc, projectRunIds, repositories) {
  if (!isRecord(doc)) return null;
  if (doc.schema !== PROJECT_HEALTH_INTEGRATION_STATE_SCHEMA || doc.version !== PROJECT_HEALTH_INTEGRATION_STATE_VERSION) {
    fail('project_health/invalid_integration_state', 'integration state has an unsupported schema or version');
  }
  if (!isRecord(doc.queue) || doc.queue.schema !== PROJECT_HEALTH_INTEGRATION_QUEUE_SCHEMA
    || doc.queue.version !== PROJECT_HEALTH_INTEGRATION_QUEUE_VERSION || !isRecord(doc.queue.queues)
    || !isRecord(doc.bindings)) {
    fail('project_health/invalid_integration_state', 'integration state has an unsupported shape');
  }
  const bindings = {};
  for (const [runId, binding] of Object.entries(doc.bindings)) {
    if (!projectRunIds.has(runId) || !isRecord(binding)) continue;
    bindings[runId] = {
      runId,
      repository: typeof binding.repository === 'string' ? binding.repository : null,
      targetBranch: typeof binding.targetBranch === 'string' ? binding.targetBranch : null,
      candidateId: typeof binding.candidateId === 'string' ? binding.candidateId : null,
    };
  }
  const targets = collectTargetKeys({ lifecycleRuns: [], integrationState: { bindings }, repositories });
  const queues = {};
  for (const [key, queue] of Object.entries(doc.queue.queues)) {
    if (!targets.has(key) || !isRecord(queue)) continue;
    const candidates = {};
    const rawCandidates = isRecord(queue.candidates) ? queue.candidates : {};
    for (const [candidateId, candidate] of Object.entries(rawCandidates)) {
      if (!isRecord(candidate)) continue;
      const out = {
        id: typeof candidate.id === 'string' ? candidate.id : candidateId,
        status: typeof candidate.status === 'string' ? candidate.status : null,
        candidateSha: typeof candidate.candidateSha === 'string' ? candidate.candidateSha : null,
        enqueuedAt: typeof candidate.enqueuedAt === 'string' ? candidate.enqueuedAt : null,
        updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : null,
        integrated: null,
        validation: null,
      };
      if (isRecord(candidate.integrated)) {
        out.integrated = {
          integratedSha: typeof candidate.integrated.integratedSha === 'string' ? candidate.integrated.integratedSha : null,
          candidateSha: typeof candidate.integrated.candidateSha === 'string' ? candidate.integrated.candidateSha : null,
          baseSha: typeof candidate.integrated.baseSha === 'string' ? candidate.integrated.baseSha : null,
          verifiedAt: typeof candidate.integrated.verifiedAt === 'string' ? candidate.integrated.verifiedAt : null,
          checks: stripChecks(candidate.integrated.checks),
        };
      }
      if (isRecord(candidate.validation)) {
        const validation = candidate.validation;
        out.validation = {
          status: typeof validation.status === 'string' ? validation.status : null,
          stage: typeof validation.stage === 'string' ? validation.stage : null,
          at: typeof validation.at === 'string' ? validation.at : null,
          reportedPass: validation.reportedPass === true,
          checks: stripChecks(validation.checks),
          missingRequiredChecks: Array.isArray(validation.missingRequiredChecks)
            ? validation.missingRequiredChecks.filter((value) => typeof value === 'string')
            : [],
        };
      }
      candidates[candidateId] = out;
    }
    const target = isRecord(queue.target) ? queue.target : null;
    queues[key] = {
      key: typeof queue.key === 'string' ? queue.key : key,
      target: {
        repository: target && typeof target.repository === 'string' ? target.repository : null,
        targetBranch: target && typeof target.targetBranch === 'string' ? target.targetBranch : null,
      },
      candidates,
    };
  }
  return { schema: doc.schema, version: doc.version, queue: { schema: doc.queue.schema, version: doc.queue.version, queues }, bindings };
}

function stripChecks(checks) {
  if (!Array.isArray(checks)) return null;
  const out = [];
  for (const check of checks) {
    if (!isRecord(check) || typeof check.name !== 'string') continue;
    out.push({ name: check.name, passed: check.passed === true ? true : check.passed === false ? false : null });
  }
  return out;
}

// ---------------------------------------------------------------------------
// SQLite loader (SELECT only; caller supplies a read-only connection)
// ---------------------------------------------------------------------------

function optionalRows(db, sql, params) {
  try {
    return { rows: db.prepare(sql).all(...params), available: true };
  } catch {
    return { rows: null, available: false };
  }
}

function rowsOrNull(result) {
  return result.available ? result.rows : null;
}

/**
 * Load a content-free, project-scoped evidence snapshot from a SQLite handle.
 * Only SELECT statements are prepared. Optional tables that do not exist are
 * returned as `null` (source unavailable), never as an empty list.
 *
 * @param {object} db node:sqlite DatabaseSync-like handle exposing prepare()
 * @param {string} projectId
 * @param {object} [options] { promptRuns?, verificationFindings?, proactiveFindings?, lifecycleRuns?, deliveries? }
 * @returns {object} deeply frozen shall.projectHealthAdapter.sources.v1
 */
export function loadProjectHealthSources(db, projectId, options = {}) {
  if (!db || typeof db.prepare !== 'function') {
    fail('project_health/invalid_db', 'db must expose prepare()');
  }
  if (typeof projectId !== 'string' || projectId.trim() === '') {
    fail('project_health/invalid_project_id', 'projectId must be a non-empty string');
  }
  const limits = resolveLimits(options);
  const unavailable = [];

  let projectRow;
  try {
    projectRow = db.prepare(
      'SELECT p.id, p.name, p.workspace_id, p.status, w.org_id AS org_id '
      + 'FROM projects p LEFT JOIN workspaces w ON w.id = p.workspace_id WHERE p.id = ?',
    ).get(projectId);
  } catch (error) {
    fail('project_health/sqlite_read_failed', `could not read project: ${error?.message ?? error}`);
  }
  if (!projectRow) fail('project_health/project_not_found', 'project was not found');

  const project = {
    id: projectRow.id,
    name: projectRow.name,
    workspaceId: projectRow.workspace_id ?? null,
    status: projectRow.status ?? null,
  };

  let repositories = [];
  {
    const result = optionalRows(db, 'SELECT id, owner, name, url, default_branch, local_path FROM repositories WHERE project_id = ? ORDER BY id ASC', [projectId]);
    if (result.available) {
      repositories = result.rows.map((row) => ({
        id: row.id,
        owner: row.owner ?? null,
        name: row.name ?? null,
        url: row.url ?? null,
        defaultBranch: row.default_branch ?? null,
        localPath: row.local_path ?? null,
      }));
    } else {
      unavailable.push('repositories');
    }
  }

  let owners = [];
  if (typeof projectRow.org_id === 'string' && projectRow.org_id !== '') {
    const result = optionalRows(
      db,
      'SELECT u.id AS id, u.display_name AS name, u.status AS status, u.role AS role '
      + 'FROM org_members m JOIN users u ON u.id = m.user_id '
      + "WHERE m.org_id = ? AND m.org_role = 'org_owner' ORDER BY u.id ASC",
      [projectRow.org_id],
    );
    if (result.available) {
      owners = result.rows.map((row) => ({
        id: row.id,
        name: row.name,
        active: row.status === 'active' && row.role === 'org_owner',
      }));
    } else {
      unavailable.push('owners');
    }
  }
  // No org_id means there is no organization owner to discover (empty, known).

  let promptRuns = null;
  let promptRunsTruncated = false;
  {
    const result = optionalRows(
      db,
      'SELECT id, status, created_at, started_at, completed_at, updated_at FROM prompt_runs '
      + 'WHERE project_id = ? ORDER BY COALESCE(completed_at, updated_at, started_at, created_at) DESC, id DESC LIMIT ?',
      [projectId, limits.promptRuns + 1],
    );
    if (result.available) {
      promptRunsTruncated = result.rows.length > limits.promptRuns;
      promptRuns = result.rows.slice(0, limits.promptRuns).map((row) => ({
        id: row.id,
        status: row.status,
        createdAt: row.created_at ?? null,
        startedAt: row.started_at ?? null,
        completedAt: row.completed_at ?? null,
        updatedAt: row.updated_at ?? null,
      }));
    } else {
      unavailable.push('promptRuns');
    }
  }

  let verificationFindings = null;
  let verificationFindingsTruncated = false;
  {
    const result = optionalRows(
      db,
      'SELECT f.id AS id, f.run_id AS run_id, f.severity AS severity, f.status AS status, f.created_at AS created_at '
      + 'FROM verification_findings f JOIN verification_runs r ON r.id = f.run_id '
      + "WHERE r.project_id = ? AND f.status IN ('open','fixed') "
      + "ORDER BY CASE f.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END, "
      + 'f.created_at DESC, f.id DESC LIMIT ?',
      [projectId, limits.verificationFindings + 1],
    );
    if (result.available) {
      verificationFindingsTruncated = result.rows.length > limits.verificationFindings;
      verificationFindings = result.rows.slice(0, limits.verificationFindings).map((row) => ({
        id: row.id,
        runId: row.run_id,
        severity: row.severity ?? null,
        status: row.status,
        createdAt: row.created_at ?? null,
      }));
    } else {
      unavailable.push('verificationFindings');
    }
  }

  let proactiveFindings = null;
  let proactiveFindingsTruncated = false;
  {
    const result = optionalRows(
      db,
      'SELECT id, severity, status, owner, first_detected_at, created_at FROM proactive_findings '
      + "WHERE project_id = ? AND status IN ('open','acknowledged','snoozed') "
      + "ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END, "
      + 'created_at DESC, id DESC LIMIT ?',
      [projectId, limits.proactiveFindings + 1],
    );
    if (result.available) {
      proactiveFindingsTruncated = result.rows.length > limits.proactiveFindings;
      proactiveFindings = result.rows.slice(0, limits.proactiveFindings).map((row) => ({
        id: row.id,
        severity: row.severity ?? null,
        status: row.status,
        owner: typeof row.owner === 'string' ? row.owner : null,
        openedAt: row.first_detected_at ?? row.created_at ?? null,
      }));
    } else {
      unavailable.push('proactiveFindings');
    }
  }

  // Lifecycle runs are documents in workforce_settings (no table). Parse all
  // rows of the prefix, keep only this project's and only mapped fields.
  const projectRunIds = new Set();
  let lifecycleRuns = null;
  let lifecycleRunsTruncated = false;
  let lifecycleUnreadable = 0;
  let lifecycleSkippedOtherProject = 0;
  {
    const result = optionalRows(
      db,
      'SELECT key, value_json FROM workforce_settings WHERE key LIKE ? ORDER BY key ASC',
      [`${PROJECT_HEALTH_LIFECYCLE_SETTINGS_PREFIX}%`],
    );
    if (result.available) {
      const matched = [];
      for (const row of result.rows) {
        let doc;
        try {
          doc = JSON.parse(row.value_json);
        } catch {
          lifecycleUnreadable += 1;
          continue;
        }
        if (!isRecord(doc) || doc.schema !== PROJECT_HEALTH_LIFECYCLE_SCHEMA || doc.version !== PROJECT_HEALTH_LIFECYCLE_VERSION) {
          lifecycleUnreadable += 1;
          continue;
        }
        if (typeof doc.runId !== 'string' || typeof row.key !== 'string' || row.key !== `${PROJECT_HEALTH_LIFECYCLE_SETTINGS_PREFIX}${doc.runId}`) {
          lifecycleUnreadable += 1;
          continue;
        }
        if (doc.projectId !== projectId) {
          lifecycleSkippedOtherProject += 1;
          continue;
        }
        projectRunIds.add(doc.runId);
        matched.push({
          runId: doc.runId,
          status: typeof doc.status === 'string' ? doc.status : null,
          updatedAt: typeof doc.updatedAt === 'string' ? doc.updatedAt : null,
          delivery: projectLifecycleDelivery(doc.delivery),
          integration: projectLifecycleIntegration(doc.integration),
        });
      }
      matched.sort((a, b) => compareStrings(b.updatedAt ?? '', a.updatedAt ?? '') || compareStrings(a.runId, b.runId));
      lifecycleRunsTruncated = matched.length > limits.lifecycleRuns;
      lifecycleRuns = matched.slice(0, limits.lifecycleRuns);
    } else {
      unavailable.push('lifecycleRuns');
    }
  }

  let integrationState = null;
  {
    let row = null;
    let rowAvailable = true;
    try {
      row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(PROJECT_HEALTH_INTEGRATION_SETTINGS_KEY) ?? null;
    } catch {
      rowAvailable = false;
    }
    if (!rowAvailable) {
      unavailable.push('integrationState');
    } else if (row) {
      let doc;
      try {
        doc = JSON.parse(row.value_json);
      } catch {
        fail('project_health/invalid_integration_state', 'integration state is not valid JSON');
      }
      integrationState = projectIntegrationState(doc, projectRunIds, repositories);
    }
  }

  return deepFreeze({
    schema: PROJECT_HEALTH_ADAPTER_SOURCES_SCHEMA,
    version: PROJECT_HEALTH_ADAPTER_SOURCES_VERSION,
    projectId,
    project,
    repositories,
    owners,
    promptRuns,
    verificationFindings,
    proactiveFindings,
    lifecycleRuns,
    integrationState,
    unavailable: [...new Set(unavailable)].sort(compareStrings),
    limits,
    truncated: {
      promptRuns: promptRunsTruncated,
      verificationFindings: verificationFindingsTruncated,
      proactiveFindings: proactiveFindingsTruncated,
      lifecycleRuns: lifecycleRunsTruncated,
    },
    unreadable: {
      lifecycleRuns: lifecycleUnreadable,
      lifecycleRunsOtherProject: lifecycleSkippedOtherProject,
    },
  });
}

function projectLifecycleDelivery(raw) {
  if (!isRecord(raw)) return null;
  return {
    status: typeof raw.status === 'string' ? raw.status : null,
    integratedSha: typeof raw.integratedSha === 'string' ? raw.integratedSha : null,
    verifiedRefSha: typeof raw.verifiedRefSha === 'string' ? raw.verifiedRefSha : null,
    deliveredAt: typeof raw.deliveredAt === 'string' ? raw.deliveredAt : null,
    verifiedAt: typeof raw.verifiedAt === 'string' ? raw.verifiedAt : null,
    candidateId: typeof raw.candidateId === 'string' ? raw.candidateId : null,
    checks: stripChecks(raw.checks),
  };
}

function projectLifecycleIntegration(raw) {
  if (!isRecord(raw)) return null;
  return {
    candidateId: typeof raw.candidateId === 'string' ? raw.candidateId : null,
    repository: typeof raw.repository === 'string' ? raw.repository : null,
    targetBranch: typeof raw.targetBranch === 'string' ? raw.targetBranch : null,
  };
}

// ---------------------------------------------------------------------------
// Pure source -> evaluateProjectHealth input mapping
// ---------------------------------------------------------------------------

function mapProject(sources) {
  const raw = isRecord(sources.project) ? sources.project : null;
  if (!raw) return undefined;
  const project = {};
  for (const key of ['id', 'name']) {
    if (nonEmptyString(raw[key])) project[key] = raw[key];
  }
  const repositories = Array.isArray(sources.repositories) ? sources.repositories.filter(isRecord) : [];
  const repo = repositories.find((item) => nonEmptyString(item.owner) && nonEmptyString(item.name))
    ?? repositories.find((item) => nonEmptyString(item.name));
  if (repo) {
    const owner = nonEmptyString(repo.owner);
    const name = nonEmptyString(repo.name);
    project.repository = owner && name ? `${owner}/${name}` : name;
    if (nonEmptyString(repo.defaultBranch)) project.defaultBranch = repo.defaultBranch;
  }
  return Object.keys(project).length > 0 ? project : undefined;
}

function mapOwners(sources) {
  const raw = arrayOrNull(sources.owners, 'owners');
  if (raw === null) return undefined;
  const owners = [];
  for (const owner of raw) {
    if (!isRecord(owner)) continue;
    const name = nonEmptyString(owner.name) ?? nonEmptyString(owner.id);
    if (!name) continue;
    const mapped = { name, role: 'owner', active: owner.active !== false };
    if (nonEmptyString(owner.id)) mapped.id = owner.id;
    if (owner.primary === true) mapped.primary = true;
    owners.push(mapped);
  }
  return owners;
}

function mapRisks(sources) {
  const verification = arrayOrNull(sources.verificationFindings, 'verificationFindings');
  const proactive = arrayOrNull(sources.proactiveFindings, 'proactiveFindings');
  if (verification === null && proactive === null) return { supplied: false, risks: undefined, sources: [] };
  const risks = [];
  const used = [];
  if (verification !== null) {
    used.push('verification_findings');
    for (const finding of verification) {
      if (!isRecord(finding) || !VERIFICATION_STATUSES_OPEN.has(finding.status)) continue;
      const id = nonEmptyString(finding.id);
      if (!id) continue;
      const risk = {
        id: `verification_finding:${id}`,
        // Persisted verification 'fixed' still awaits independent verification
        // (health.diagnose counts open+fixed) so it stays an open risk here.
        status: 'open',
      };
      if (nonEmptyString(finding.severity)) risk.severity = finding.severity;
      if (nonEmptyString(finding.createdAt)) risk.openedAt = finding.createdAt;
      risks.push(risk);
    }
  }
  if (proactive !== null) {
    used.push('proactive_findings');
    for (const finding of proactive) {
      if (!isRecord(finding) || !PROACTIVE_STATUSES_OPEN.has(finding.status)) continue;
      const id = nonEmptyString(finding.id);
      if (!id) continue;
      const risk = { id: `proactive_finding:${id}`, status: 'open' };
      if (nonEmptyString(finding.severity)) risk.severity = finding.severity;
      if (nonEmptyString(finding.openedAt)) risk.openedAt = finding.openedAt;
      if (nonEmptyString(finding.owner)) risk.owner = finding.owner;
      risks.push(risk);
    }
  }
  return { supplied: true, risks, sources: used };
}

function promptRunOutcome(status) {
  const value = typeof status === 'string' ? status.trim().toLowerCase() : '';
  return PROMPT_RUN_OUTCOMES[value] ?? 'unknown';
}

function promptStatusBucket(status) {
  const value = typeof status === 'string' ? status.trim().toLowerCase() : '';
  return PROMPT_STATUS_BUCKETS.includes(value) ? value : 'other';
}

function mapPromptRunChecks(promptRuns, checks) {
  let mapped = 0;
  for (const run of promptRuns) {
    if (!isRecord(run) || !nonEmptyString(run.id)) continue;
    const id = `prompt_run:${run.id}`;
    const check = {
      id,
      name: id,
      mandatory: true,
      outcome: promptRunOutcome(run.status),
    };
    if (nonEmptyString(run.completedAt)) check.completedAt = run.completedAt;
    const observedAt = nonEmptyString(run.updatedAt) ?? nonEmptyString(run.startedAt) ?? nonEmptyString(run.createdAt);
    if (observedAt) check.observedAt = observedAt;
    checks.push(check);
    mapped += 1;
  }
  return mapped;
}

function candidateCheckEvidence(candidate) {
  if (!isRecord(candidate)) return null;
  if (isRecord(candidate.integrated) && Array.isArray(candidate.integrated.checks)) {
    return {
      candidateId: nonEmptyString(candidate.id) ?? '',
      kind: 'integrated',
      at: nonEmptyString(candidate.integrated.verifiedAt) ?? nonEmptyString(candidate.updatedAt),
      checks: candidate.integrated.checks,
      validation: null,
      tieKey: nonEmptyString(candidate.id) ?? '',
    };
  }
  if (isRecord(candidate.validation)
    && candidate.validation.status === 'failed'
    && candidate.validation.stage === 'combined_checks'
    && Array.isArray(candidate.validation.checks)) {
    return {
      candidateId: nonEmptyString(candidate.id) ?? '',
      kind: 'failed_validation',
      at: nonEmptyString(candidate.validation.at) ?? nonEmptyString(candidate.updatedAt),
      checks: candidate.validation.checks,
      validation: candidate.validation,
      tieKey: nonEmptyString(candidate.id) ?? '',
    };
  }
  return null;
}

function lifecycleDeliveryCheckEvidence(run, targetKey) {
  if (!isRecord(run) || !isRecord(run.delivery)) return null;
  const delivery = run.delivery;
  if (delivery.status !== 'delivered' || !Array.isArray(delivery.checks)) return null;
  const at = nonEmptyString(delivery.deliveredAt) ?? nonEmptyString(delivery.verifiedAt);
  return {
    candidateId: nonEmptyString(delivery.candidateId) ?? nonEmptyString(run.runId) ?? '',
    kind: 'lifecycle_delivery',
    at,
    checks: delivery.checks,
    validation: null,
    tieKey: `lifecycle:${nonEmptyString(run.runId) ?? ''}`,
    targetKey,
  };
}

function queueTargetKey(queue) {
  if (!isRecord(queue)) return null;
  if (nonEmptyString(queue.key)) return queue.key;
  if (!isRecord(queue.target)) return null;
  try {
    return integrationTargetKey({ repository: queue.target.repository, targetBranch: queue.target.targetBranch });
  } catch {
    return null;
  }
}

function mapIntegrationChecks(sources, checks, stats) {
  const integration = isRecord(sources.integrationState) ? sources.integrationState : null;
  const targets = collectTargetKeys(sources);
  stats.integrationTargets = targets.size;
  if (targets.size === 0) return { mapped: 0, sourcesUsed: [] };

  const bestByTarget = new Map();
  const consider = (targetKey, evidence) => {
    if (!targetKey || !evidence || !Array.isArray(evidence.checks)) return;
    const existing = bestByTarget.get(targetKey);
    if (!existing || compareEvidence(evidence, existing) > 0) bestByTarget.set(targetKey, evidence);
  };

  if (integration && isRecord(integration.queue) && isRecord(integration.queue.queues)) {
    for (const queue of Object.values(integration.queue.queues)) {
      if (!isRecord(queue)) continue;
      const key = queueTargetKey(queue);
      if (!key || !targets.has(key)) continue;
      stats.integrationQueues += 1;
      const candidates = isRecord(queue.candidates) ? Object.values(queue.candidates) : [];
      for (const candidate of candidates) {
        if (!isRecord(candidate)) continue;
        stats.integrationCandidates += 1;
        const evidence = candidateCheckEvidence(candidate);
        if (evidence) {
          evidence.targetKey = key;
          stats.integrationCheckSets += 1;
          consider(key, evidence);
        }
      }
    }
  }

  const lifecycle = Array.isArray(sources.lifecycleRuns) ? sources.lifecycleRuns : [];
  for (const run of lifecycle) {
    if (!isRecord(run)) continue;
    let targetKey = null;
    if (isRecord(run.delivery)) {
      const repository = nonEmptyString(run.integration?.repository);
      const branch = nonEmptyString(run.integration?.targetBranch);
      if (repository && branch) {
        try { targetKey = integrationTargetKey({ repository, targetBranch: branch }); } catch { targetKey = null; }
      }
    }
    const evidence = lifecycleDeliveryCheckEvidence(run, targetKey);
    if (evidence && targetKey && targets.has(targetKey)) {
      consider(targetKey, evidence);
      if (bestByTarget.get(targetKey) === evidence) stats.lifecycleCheckSets += 1;
    }
  }

  let mapped = 0;
  const used = [];
  for (const evidence of bestByTarget.values()) {
    const names = new Set();
    let evidenceHasFailedCheck = false;
    for (let index = 0; index < evidence.checks.length; index += 1) {
      const check = evidence.checks[index];
      if (!isRecord(check)) continue;
      const name = nonEmptyString(check.name) ?? `integration_check:${evidence.candidateId || 'candidate'}:${index + 1}`;
      if (names.has(name)) continue;
      names.add(name);
      const outcome = check.passed === true ? 'passed' : check.passed === false ? 'failed' : 'unknown';
      const mappedCheck = { id: name, name, mandatory: true, outcome };
      if (nonEmptyString(evidence.at)) mappedCheck.completedAt = evidence.at;
      checks.push(mappedCheck);
      if (outcome === 'failed') evidenceHasFailedCheck = true;
      mapped += 1;
    }
    if (evidence.validation) {
      const validation = evidence.validation;
      const missing = Array.isArray(validation.missingRequiredChecks) ? validation.missingRequiredChecks : [];
      for (const name of missing) {
        if (!nonEmptyString(name) || names.has(name)) continue;
        names.add(name);
        const mappedCheck = { id: name, name, mandatory: true, outcome: 'failed' };
        if (nonEmptyString(evidence.at)) mappedCheck.completedAt = evidence.at;
        checks.push(mappedCheck);
        evidenceHasFailedCheck = true;
        mapped += 1;
      }
      if (validation.status === 'failed' && !evidenceHasFailedCheck) {
        const id = `integration_validation:${evidence.candidateId || 'candidate'}`;
        if (!names.has(id)) {
          const mappedCheck = { id, name: id, mandatory: true, outcome: 'failed' };
          if (nonEmptyString(evidence.at)) mappedCheck.completedAt = evidence.at;
          checks.push(mappedCheck);
          mapped += 1;
        }
      }
    }
    if (evidence.kind === 'integrated' || evidence.kind === 'failed_validation') used.push('integration_queue');
    else if (evidence.kind === 'lifecycle_delivery') used.push('lifecycle_runs');
  }
  return { mapped, sourcesUsed: [...new Set(used)] };
}

function mapDeliveries(sources, stats, limit) {
  const lifecycle = Array.isArray(sources.lifecycleRuns) ? sources.lifecycleRuns : [];
  const integration = isRecord(sources.integrationState) ? sources.integrationState : null;
  const sourceAvailable = Array.isArray(sources.lifecycleRuns) || integration !== null;
  if (!sourceAvailable) return { supplied: false, deliveries: undefined, sources: [] };

  const deliveries = [];
  const seenShas = new Set();
  const used = new Set();

  for (const run of lifecycle) {
    if (!isRecord(run) || !isRecord(run.delivery)) continue;
    if (run.status !== 'delivered' || run.delivery.status !== 'delivered') continue;
    const runId = nonEmptyString(run.runId) ?? 'run';
    const sha = nonEmptyString(run.delivery.integratedSha);
    const record = { id: `lifecycle_delivery:${runId}` };
    const passed = !!sha && sha === run.delivery.verifiedRefSha && /^[0-9a-f]{40,64}$/.test(sha);
    record.outcome = passed ? 'passed' : 'unknown';
    if (sha) record.version = sha;
    const at = nonEmptyString(run.delivery.deliveredAt) ?? nonEmptyString(run.delivery.verifiedAt);
    if (at) record.completedAt = at;
    deliveries.push(record);
    used.add('lifecycle_runs');
    if (sha) seenShas.add(sha);
  }

  if (integration && isRecord(integration.queue) && isRecord(integration.queue.queues)) {
    const targets = collectTargetKeys(sources);
    for (const queue of Object.values(integration.queue.queues)) {
      if (!isRecord(queue)) continue;
      const key = queueTargetKey(queue);
      if (!key || !targets.has(key)) continue;
      const candidates = isRecord(queue.candidates) ? Object.values(queue.candidates) : [];
      for (const candidate of candidates) {
        if (!isRecord(candidate) || !nonEmptyString(candidate.id)) continue;
        if (candidate.status === 'integrated' && isRecord(candidate.integrated)) {
          const sha = nonEmptyString(candidate.integrated.integratedSha) ?? nonEmptyString(candidate.candidateSha);
          if (sha && seenShas.has(sha)) continue;
          const record = { id: `integration_candidate:${candidate.id}`, outcome: 'passed' };
          if (sha) record.version = sha;
          const at = nonEmptyString(candidate.integrated.verifiedAt) ?? nonEmptyString(candidate.updatedAt);
          if (at) record.completedAt = at;
          deliveries.push(record);
          used.add('integration_queue');
          if (sha) seenShas.add(sha);
        } else if (candidate.status === 'conflict' && isRecord(candidate.validation)) {
          const record = { id: `integration_candidate:${candidate.id}`, outcome: 'failed' };
          if (nonEmptyString(candidate.candidateSha)) record.version = candidate.candidateSha;
          const at = nonEmptyString(candidate.validation.at) ?? nonEmptyString(candidate.updatedAt);
          if (at) record.completedAt = at;
          deliveries.push(record);
          used.add('integration_queue');
        }
      }
    }
  }

  deliveries.sort((a, b) => timeOrder(b.completedAt) - timeOrder(a.completedAt) || compareStrings(a.id, b.id));
  const limited = deliveries.slice(0, limit);
  stats.deliveriesTotal = deliveries.length;
  stats.deliveriesTruncated = deliveries.length > limited.length;
  return { supplied: true, deliveries: limited, sources: [...used].sort(compareStrings) };
}

function section(reason, sources = [], supplied = false) {
  return { supplied, reason, sources };
}

/**
 * Map a project evidence snapshot into evaluateProjectHealth input. Pure: no
 * clock, no I/O, no source mutation. The returned input contains only the
 * allowlisted mapped fields; raw source records are never returned.
 *
 * @param {object} sources a shall.projectHealthAdapter.sources.v1 snapshot or an equivalent plain object
 * @param {object} [options] reserved for future adapter options (unused by mapping)
 * @returns {object} deeply frozen { schema, version, readOnly, input, provenance, limitations }
 */
export function mapProjectHealthInput(sources, options = {}) {
  if (!isRecord(sources)) fail('project_health/invalid_sources', 'sources must be a plain object');
  if (options !== undefined && options !== null && !isRecord(options)) {
    fail('project_health/invalid_options', 'options must be a plain object');
  }
  const input = {};

  const project = mapProject(sources);
  if (project !== undefined) input.project = project;

  const owners = mapOwners(sources);
  if (owners !== undefined) input.owners = owners;

  const checks = [];
  const promptRuns = arrayOrNull(sources.promptRuns, 'promptRuns');
  let promptChecksMapped = 0;
  let promptByStatus = {};
  if (promptRuns !== null) {
    promptByStatus = Object.fromEntries(PROMPT_STATUS_BUCKETS.map((bucket) => [bucket, 0]));
    for (const run of promptRuns) {
      if (!isRecord(run)) continue;
      promptByStatus[promptStatusBucket(run.status)] += 1;
    }
    promptChecksMapped = mapPromptRunChecks(promptRuns, checks);
  }

  const integrationStats = {
    integrationTargets: 0,
    integrationQueues: 0,
    integrationCandidates: 0,
    integrationCheckSets: 0,
    lifecycleCheckSets: 0,
  };
  const integrationCheckResult = mapIntegrationChecks(sources, checks, integrationStats);

  const checksSources = [];
  if (promptChecksMapped > 0) checksSources.push('prompt_runs');
  for (const source of integrationCheckResult.sourcesUsed) checksSources.push(source);
  if (checks.length > 0) input.checks = checks;

  const riskResult = mapRisks(sources);
  if (riskResult.supplied) input.risks = riskResult.risks;

  const deliveryStats = { deliveriesTotal: 0, deliveriesTruncated: false };
  const deliveryLimit = isRecord(sources.limits) && Number.isInteger(sources.limits.deliveries) && sources.limits.deliveries > 0
    ? sources.limits.deliveries
    : PROJECT_HEALTH_DEFAULT_LIMITS.deliveries;
  const deliveryResult = mapDeliveries(sources, deliveryStats, deliveryLimit);
  if (deliveryResult.supplied) input.delivery = { deliveries: deliveryResult.deliveries };

  const sections = {
    project: section(project === undefined ? 'source_unavailable' : null, project === undefined ? [] : ['projects', 'repositories'], project !== undefined),
    ci: section('not_persisted', [], false),
    checks: section(
      checks.length > 0 ? null : (promptRuns === null ? 'source_unavailable' : 'no_rows'),
      checksSources,
      checks.length > 0,
    ),
    risks: section(riskResult.supplied ? null : 'source_unavailable', riskResult.sources, riskResult.supplied),
    delivery: section(deliveryResult.supplied ? null : 'source_unavailable', deliveryResult.sources, deliveryResult.supplied),
    dependencies: section('not_persisted', [], false),
    coverage: section('not_persisted', [], false),
    security: section('not_persisted', [], false),
    ownership: section(
      owners === undefined ? 'source_unavailable' : null,
      owners === undefined ? [] : ['org_members', 'users'],
      owners !== undefined,
    ),
  };

  const provenance = {
    schema: PROJECT_HEALTH_ADAPTER_PROVENANCE_SCHEMA,
    version: 1,
    readOnly: true,
    projectId: typeof sources.projectId === 'string' ? redactSecrets(sources.projectId, MAX_ID) : null,
    sections,
    observed: {
      repositories: Array.isArray(sources.repositories) ? sources.repositories.length : null,
      owners: {
        rows: Array.isArray(sources.owners) ? sources.owners.length : null,
        active: Array.isArray(sources.owners) ? owners.filter((owner) => owner.active).length : null,
      },
      promptRuns: {
        rows: promptRuns === null ? null : promptRuns.length,
        checks: promptChecksMapped,
        byStatus: promptRuns === null ? null : promptByStatus,
        truncated: sources.truncated?.promptRuns === true,
      },
      verificationFindings: {
        rows: Array.isArray(sources.verificationFindings) ? sources.verificationFindings.length : null,
        truncated: sources.truncated?.verificationFindings === true,
      },
      proactiveFindings: {
        rows: Array.isArray(sources.proactiveFindings) ? sources.proactiveFindings.length : null,
        truncated: sources.truncated?.proactiveFindings === true,
      },
      lifecycleRuns: {
        rows: Array.isArray(sources.lifecycleRuns) ? sources.lifecycleRuns.length : null,
        truncated: sources.truncated?.lifecycleRuns === true,
        unreadable: typeof sources.unreadable?.lifecycleRuns === 'number' ? sources.unreadable.lifecycleRuns : null,
      },
      integration: integrationStats,
      deliveries: {
        rows: deliveryStats.deliveriesTotal,
        truncated: deliveryStats.deliveriesTruncated,
      },
    },
    notes: [],
  };
  if (Array.isArray(sources.unavailable) && sources.unavailable.length > 0) {
    provenance.notes.push(`Unavailable persisted sources (queried but the table could not be read): ${sources.unavailable.join(', ')}.`);
  }
  if (sources.truncated && Object.values(sources.truncated).some((value) => value === true)) {
    provenance.notes.push('One or more source lists was truncated by the configured adapter limit; older rows were not evaluated.');
  }
  if (typeof sources.unreadable?.lifecycleRuns === 'number' && sources.unreadable.lifecycleRuns > 0) {
    provenance.notes.push(`${sources.unreadable.lifecycleRuns} unreadable lifecycle document(s) were skipped.`);
  }

  return deepFreeze({
    schema: PROJECT_HEALTH_ADAPTER_INPUT_SCHEMA,
    version: PROJECT_HEALTH_ADAPTER_VERSION,
    readOnly: true,
    input,
    provenance,
    limitations: PROJECT_HEALTH_ADAPTER_LIMITATIONS,
  });
}

/**
 * Map sources and run evaluateProjectHealth. The evaluator (not this adapter)
 * enforces the injected clock. Returns a frozen bundle with the report,
 * provenance and the constant limitations list.
 */
export function buildProjectHealthBundle(sources, options = {}) {
  const mapped = mapProjectHealthInput(sources);
  const report = evaluateProjectHealth(mapped.input, options);
  return deepFreeze({
    schema: PROJECT_HEALTH_ADAPTER_SCHEMA,
    version: PROJECT_HEALTH_ADAPTER_VERSION,
    readOnly: true,
    report,
    provenance: mapped.provenance,
    limitations: mapped.limitations,
  });
}

/**
 * Open a SQLite file strictly read-only, load the project evidence snapshot and
 * build the bundle. Never writes: only SELECTs on a readOnly connection.
 */
export function assessProjectHealthFromSqlite(dbPath, projectId, options = {}) {
  if (typeof dbPath !== 'string' || dbPath.trim() === '') {
    fail('project_health/invalid_db_path', 'dbPath must be a non-empty string');
  }
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch (error) {
    fail('project_health/sqlite_open_failed', `could not open database read-only: ${error?.message ?? error}`);
  }
  try {
    const sources = loadProjectHealthSources(db, projectId, options);
    return buildProjectHealthBundle(sources, options);
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
}
