// B4-SLICE (tree tree-5b69afa374319480, leaf b4-reliability) — read-only
// reliability diagnostics over the existing B4 watchdog observations and the
// durable recovery checkpoint/fence/receipt tables (SW-560 / SW-568).
//
// Safety contract
// - GET only. No observation is recorded, no checkpoint/fence/receipt is
//   written, no runtime state row is persisted and no lazy table is created.
//   When the two recovery tables do not exist (a runtime that never dispatched
//   a prompt) the reader only reads sqlite_master and returns tablesPresent:false.
// - No automatic action: findings carry owner-review recommendations only. This
//   module never kills, reassigns, retries, resumes or mutates a checkpoint.
// - Bounded output: `limit` (1..100) caps the runs/checkpoints inspected;
//   findings are generated only from those bounded sets. Every string is clipped.
// - Deterministic: the same inputs and injected clock produce identical JSON.
//   Time is never read from the wall clock here.
import { createHash } from 'node:crypto';
import { stableStringify } from '../../../packages/shall-execute/src/runWatchdog.js';

export const RELIABILITY_DIAGNOSTICS_SCHEMA = 'shall.reliability.diagnostics.v1';
export const RELIABILITY_DIAGNOSTICS_VERSION = 1;
export const RELIABILITY_DIAGNOSTICS_PATH = '/api/v1/v7/reliability/diagnostics';
export const RELIABILITY_DIAGNOSTICS_DEFAULT_LIMIT = 25;
export const RELIABILITY_DIAGNOSTICS_MAX_LIMIT = 100;

const RECOVERY_CHECKPOINT_TABLE = 'watchdog_recovery_checkpoints';
const RECOVERY_RECEIPT_TABLE = 'watchdog_recovery_receipts';
const RECOVERY_CHECKPOINT_SCHEMA = 'shall.watchdogRecovery.checkpoint.v1';
const PROMPT_CHECKPOINT_KEY = /^prompt:(.+):g(\d+)$/;
const TERMINAL_PROMPT_STATUSES = new Set(['completed', 'failed', 'blocked', 'cancelled']);
const UNSAFE_SIDE_EFFECT_STATES = new Set(['in_flight', 'uncertain', 'quarantined']);
const DEFAULT_STALE_AFTER_MS = 300_000;
const SEVERITY_RANK = Object.freeze({ info: 0, warning: 1, critical: 2 });

const RECOMMENDATIONS = Object.freeze({
  review_escalation: 'Review the escalation evidence and choose an explicit owner action; no automatic retry, reassignment or kill was performed.',
  refresh_observation: 'Refresh the run observation through the existing owner observe route before relying on this stale snapshot.',
  reconcile_side_effects: 'Reconcile the reported side effects before any retry or reassignment; work may already have been applied.',
  capture_checkpoint: 'Capture a verified recovery checkpoint before any retry or reassignment.',
  inspect_run_evidence: 'Inspect the run evidence and the recorded watchdog condition; the advisory decision was already recorded by existing policy.',
  do_not_resume_checkpoint: 'Do not resume or alter this checkpoint; inspect the failed read-only integrity check first.',
  do_not_assume_owned: 'Do not treat this checkpoint as owned or resumable until its ownership is clear.',
  inspect_checkpoint_ownership: 'Inspect why the open checkpoint has no recorded owner worker.',
  review_terminal_checkpoint: 'A terminal prompt run still has an open recovery checkpoint; review the run outcome and checkpoint before any manual recovery.',
  inspect_checkpoint_run_link: 'Inspect the checkpoint-to-prompt-run link; the referenced prompt run row is missing.',
});

const LIMITATIONS = Object.freeze([
  'Read-only projection only: it records no observation, creates or changes no checkpoint, and performs no retry, reassignment or kill.',
  'A stale observation is older than the larger of heartbeatTimeoutMs and noProgressTimeoutMs; staleness alone does not prove that a worker is stuck.',
  'Advisory watchdog ownershipEpoch and durable recovery fenceEpoch are independent counters and are not compared.',
  'Durable recovery tables are read only when they already exist; this endpoint never creates them.',
  'Only bounded identifiers, states, counts and timestamps are returned; prompt text, provider errors and checkpoint state are omitted.',
  'Checkpoint keys from very long prompt run ids are hashed by the wiring; these are reported as unmapped rather than as a missing prompt run.',
  'When truncated is true only the most recently reported rows were inspected; absence of other rows is not asserted.',
]);

function clipText(value, max) {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, max) : null;
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function positiveInteger(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Parse the single bounded `?limit=` query parameter. Returns null for every
 * malformed or out-of-range value (the route answers 400); an absent value
 * uses the default.
 */
export function parseReliabilityDiagnosticsLimit(raw) {
  if (raw === undefined) return RELIABILITY_DIAGNOSTICS_DEFAULT_LIMIT;
  if (typeof raw !== 'string' || !/^[1-9]\d{0,2}$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > RELIABILITY_DIAGNOSTICS_MAX_LIMIT) return null;
  return value;
}

function assertLimit(limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > RELIABILITY_DIAGNOSTICS_MAX_LIMIT) {
    throw new RangeError(`limit must be an integer from 1 to ${RELIABILITY_DIAGNOSTICS_MAX_LIMIT}`);
  }
}

function tableExists(db, name) {
  return db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)?.present === 1;
}

/**
 * Read-only verification of a persisted checkpoint row. Mirrors the canonical
 * checkpoint-digest contract in watchdogRecovery.js without calling its store
 * (whose constructor would CREATE TABLE IF NOT EXISTS).
 */
function verifyCheckpointRow(row) {
  let state = null;
  let parsed = false;
  try {
    state = JSON.parse(row.state_json);
    parsed = true;
  } catch { parsed = false; }
  const schemaValid = row.schema === RECOVERY_CHECKPOINT_SCHEMA;
  let canonical = false;
  let digestMatches = false;
  if (parsed) {
    try {
      canonical = stableStringify(state) === row.state_json;
      if (canonical) {
        const digest = `sha256:${createHash('sha256').update(stableStringify({
          schema: RECOVERY_CHECKPOINT_SCHEMA,
          runId: row.run_id,
          cursor: row.cursor,
          state,
        })).digest('hex')}`;
        digestMatches = digest === row.checkpoint_digest;
      }
    } catch { canonical = false; digestMatches = false; }
  }
  let reason = null;
  if (!schemaValid) reason = 'checkpoint_schema_mismatch';
  else if (!parsed) reason = 'checkpoint_unreadable';
  else if (!canonical) reason = 'checkpoint_noncanonical';
  else if (!digestMatches) reason = 'checkpoint_digest_mismatch';
  return { verified: schemaValid && parsed && canonical && digestMatches, reason };
}

/**
 * Read the durable recovery snapshot with SELECTs only. The recovery tables are
 * created lazily by watchdogRecoveryWiring on first dispatch; until then this
 * returns tablesPresent:false without issuing any DDL.
 */
export function readRecoverySnapshot(db, { limit = RELIABILITY_DIAGNOSTICS_DEFAULT_LIMIT } = {}) {
  if (!db || typeof db.prepare !== 'function') {
    throw new TypeError('readRecoverySnapshot requires a SQLite database handle');
  }
  assertLimit(limit);

  const tableRows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?, ?)")
    .all(RECOVERY_CHECKPOINT_TABLE, RECOVERY_RECEIPT_TABLE);
  const tables = new Set(tableRows.map((row) => row?.name));
  const tablesPresent = tables.has(RECOVERY_CHECKPOINT_TABLE);
  const receiptsTablePresent = tables.has(RECOVERY_RECEIPT_TABLE);
  const promptTablePresent = tableExists(db, 'prompt_runs');

  if (!tablesPresent) {
    return {
      tablesPresent: false,
      receiptsTablePresent,
      promptTablePresent,
      checkpoints: [],
      totalCheckpoints: 0,
      truncated: false,
    };
  }

  const totalCheckpoints = Number(db.prepare('SELECT COUNT(*) AS c FROM watchdog_recovery_checkpoints').get()?.c) || 0;
  const rows = db.prepare(`SELECT run_id, schema, cursor, state_json, checkpoint_digest, fence_epoch,
    owner_worker, status, created_at, updated_at, completed_at
    FROM watchdog_recovery_checkpoints
    ORDER BY updated_at DESC, rowid DESC LIMIT ?`).all(limit + 1);
  const truncated = rows.length > limit;
  const selected = rows.slice(0, limit);

  const promptStatement = promptTablePresent
    ? db.prepare('SELECT id, status, attempts FROM prompt_runs WHERE id = ?')
    : null;
  const receiptStatement = receiptsTablePresent
    ? db.prepare('SELECT COUNT(*) AS count, MAX(fence_epoch) AS max_epoch FROM watchdog_recovery_receipts WHERE run_id = ?')
    : null;

  const checkpoints = selected.map((row) => {
    const checkpointId = clipText(String(row.run_id), 200);
    const match = PROMPT_CHECKPOINT_KEY.exec(checkpointId ?? '');
    const parsedPromptRunId = match ? clipText(match[1], 200) : null;
    const generation = match ? Number(match[2]) : null;
    let promptRun = null;
    if (promptStatement && parsedPromptRunId) {
      promptRun = promptStatement.get(parsedPromptRunId) ?? null;
    }
    // keyBase() hashes prompt ids longer than 184 chars into a 64-hex token;
    // that token is not a prompt_runs id and must not look like a missing run.
    const promptRunId = (parsedPromptRunId !== null
      && /^[0-9a-f]{64}$/.test(parsedPromptRunId) && promptRun === null) ? null : parsedPromptRunId;
    let receiptCount = 0;
    let receiptMaxEpoch = null;
    if (receiptStatement) {
      const receipt = receiptStatement.get(row.run_id);
      receiptCount = Number(receipt?.count) || 0;
      receiptMaxEpoch = finiteNumber(receipt?.max_epoch);
    }
    const verification = verifyCheckpointRow(row);
    return {
      checkpointId,
      generation,
      promptRunId,
      promptRunExists: promptRunId === null ? null : (promptTablePresent ? promptRun !== null : null),
      promptRunStatus: clipText(promptRun?.status, 40),
      promptRunAttempts: finiteNumber(promptRun?.attempts),
      status: clipText(row.status, 20) ?? 'unknown',
      cursor: finiteNumber(row.cursor),
      fenceEpoch: finiteNumber(row.fence_epoch),
      ownerWorker: clipText(row.owner_worker, 200),
      verified: verification.verified,
      verifyReason: verification.reason,
      createdAt: finiteNumber(row.created_at),
      updatedAt: finiteNumber(row.updated_at),
      completedAt: finiteNumber(row.completed_at),
      receiptCount,
      receiptMaxEpoch,
    };
  }).sort((a, b) => compareText(a.checkpointId, b.checkpointId));

  return {
    tablesPresent: true,
    receiptsTablePresent,
    promptTablePresent,
    checkpoints,
    totalCheckpoints,
    truncated,
  };
}

function normalizeDecision(decision) {
  if (!decision || typeof decision !== 'object' || Array.isArray(decision)) return null;
  const checkpoint = decision.checkpoint && typeof decision.checkpoint === 'object' ? decision.checkpoint : null;
  const reassign = decision.reassign && typeof decision.reassign === 'object' ? decision.reassign : null;
  return {
    condition: clipText(decision.condition, 80),
    severity: clipText(decision.severity, 20),
    action: clipText(decision.action, 20),
    reason: clipText(decision.reason, 120),
    checkpointRecommended: checkpoint?.recommended === true,
    checkpointAvailable: checkpoint?.available === true,
    reassignAllowed: reassign?.allowed === true,
    reassignBlockedReasons: Array.isArray(reassign?.blockedReasons)
      ? reassign.blockedReasons.filter((value) => typeof value === 'string').slice(0, 10).map((value) => value.slice(0, 80))
      : [],
  };
}

function normalizeRun(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const runId = clipText(raw.runId, 200);
  if (runId === null) return null;
  return {
    runId,
    provider: clipText(raw.provider, 120),
    lastSeq: finiteNumber(raw.lastSeq),
    lastAt: finiteNumber(raw.lastAt),
    lastHeartbeatAt: finiteNumber(raw.lastHeartbeatAt),
    lastProgressAt: finiteNumber(raw.lastProgressAt),
    lastProgressTokens: finiteNumber(raw.lastProgressTokens),
    lastCondition: clipText(raw.lastCondition, 80) ?? 'unknown',
    lastAction: clipText(raw.lastAction, 40) ?? 'unknown',
    sideEffectState: clipText(raw.sideEffectState, 40) ?? 'unknown',
    ownershipEpoch: finiteNumber(raw.ownershipEpoch),
    retriesUsed: finiteNumber(raw.retriesUsed),
    reassignmentsUsed: finiteNumber(raw.reassignmentsUsed),
    reassignAllowed: raw.reassignAllowed === true,
    checkpoint: raw.checkpoint && clipText(raw.checkpoint.id, 200) !== null
      ? { id: clipText(raw.checkpoint.id, 200), at: finiteNumber(raw.checkpoint.at) }
      : null,
    lastDecision: normalizeDecision(raw.lastDecision),
  };
}

function normalizeCheckpoint(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const checkpointId = clipText(raw.checkpointId, 200);
  if (checkpointId === null) return null;
  const match = PROMPT_CHECKPOINT_KEY.exec(checkpointId);
  const promptRunId = raw.promptRunId !== undefined
    ? clipText(raw.promptRunId, 200)
    : (match ? clipText(match[1], 200) : null);
  const generation = Number.isInteger(raw.generation) ? raw.generation : (match ? Number(match[2]) : null);
  return {
    checkpointId,
    generation,
    promptRunId,
    promptRunExists: raw.promptRunExists === true ? true : raw.promptRunExists === false ? false : null,
    promptRunStatus: clipText(raw.promptRunStatus, 40),
    promptRunAttempts: finiteNumber(raw.promptRunAttempts),
    status: clipText(raw.status, 20) ?? 'unknown',
    cursor: finiteNumber(raw.cursor),
    fenceEpoch: finiteNumber(raw.fenceEpoch),
    ownerWorker: clipText(raw.ownerWorker, 200),
    verified: raw.verified === true,
    verifyReason: clipText(raw.verifyReason, 80),
    createdAt: finiteNumber(raw.createdAt),
    updatedAt: finiteNumber(raw.updatedAt),
    completedAt: finiteNumber(raw.completedAt),
    receiptCount: Number.isInteger(raw.receiptCount) && raw.receiptCount >= 0 ? raw.receiptCount : 0,
    receiptMaxEpoch: finiteNumber(raw.receiptMaxEpoch),
  };
}

function recommendation(code) {
  return { code, text: RECOMMENDATIONS[code] ?? null };
}

function addFinding(findings, { severity, code, runId = null, checkpointId = null, message, recommendationCode }) {
  findings.push({
    id: `${code}:${runId ?? '-'}:${checkpointId ?? '-'}`,
    severity,
    code,
    runId,
    checkpointId,
    message,
    recommendation: recommendation(recommendationCode),
    automaticAction: 'none',
  });
}

/**
 * Pure deterministic projection over an already-read watchdog status and
 * recovery snapshot. Does not touch a database, clock, network or process.
 */
export function buildReliabilityDiagnostics({
  now,
  watchdog = null,
  recovery = null,
  limit = RELIABILITY_DIAGNOSTICS_DEFAULT_LIMIT,
} = {}) {
  assertLimit(limit);
  if (typeof now !== 'number' || !Number.isFinite(now) || now < 0) {
    throw new RangeError('now must be a finite non-negative epoch millisecond value');
  }
  const nowMs = Math.floor(now);

  const rawPolicy = watchdog && typeof watchdog === 'object' ? watchdog.policy : null;
  const heartbeatTimeoutMs = positiveInteger(rawPolicy?.heartbeatTimeoutMs);
  const noProgressTimeoutMs = positiveInteger(rawPolicy?.noProgressTimeoutMs);
  const staleAfterMs = Math.max(heartbeatTimeoutMs ?? 0, noProgressTimeoutMs ?? 0) || DEFAULT_STALE_AFTER_MS;

  const rawRuns = Array.isArray(watchdog?.runs) ? watchdog.runs : [];
  const normalizedRuns = rawRuns.map(normalizeRun).filter(Boolean)
    .sort((a, b) => compareText(a.runId, b.runId));
  const runCount = Number.isInteger(watchdog?.runCount) && watchdog.runCount >= normalizedRuns.length
    ? watchdog.runCount
    : normalizedRuns.length;
  const runsTruncated = normalizedRuns.length > limit;
  const boundedRuns = normalizedRuns.slice(0, limit);

  const rawRecovery = recovery && typeof recovery === 'object' ? recovery : {};
  const recoveryTablesPresent = rawRecovery.tablesPresent === true;
  const recoveryTruncated = rawRecovery.truncated === true;
  const rawCheckpoints = Array.isArray(rawRecovery.checkpoints) ? rawRecovery.checkpoints : [];
  const allCheckpoints = rawCheckpoints.map(normalizeCheckpoint).filter(Boolean)
    .sort((a, b) => compareText(a.checkpointId, b.checkpointId));
  const checkpointsTruncated = recoveryTruncated || allCheckpoints.length > limit;
  const boundedCheckpoints = allCheckpoints.slice(0, limit);
  const totalCheckpoints = Number.isInteger(rawRecovery.totalCheckpoints) && rawRecovery.totalCheckpoints >= allCheckpoints.length
    ? rawRecovery.totalCheckpoints
    : allCheckpoints.length;

  const latestCheckpointByPromptRun = new Map();
  for (const checkpoint of boundedCheckpoints) {
    if (!checkpoint.promptRunId) continue;
    const existing = latestCheckpointByPromptRun.get(checkpoint.promptRunId);
    const newer = !existing
      || (checkpoint.generation ?? -1) > (existing.generation ?? -1)
      || ((checkpoint.generation ?? -1) === (existing.generation ?? -1)
        && (checkpoint.updatedAt ?? -1) > (existing.updatedAt ?? -1));
    if (newer) latestCheckpointByPromptRun.set(checkpoint.promptRunId, checkpoint);
  }

  const findings = [];
  const runs = boundedRuns.map((run) => {
    const ageMs = run.lastAt === null ? null : Math.max(0, nowMs - run.lastAt);
    const stale = ageMs !== null && ageMs > staleAfterMs;
    const linked = latestCheckpointByPromptRun.get(run.runId) ?? null;
    const condition = run.lastCondition;
    const adverseCondition = condition !== 'healthy' && condition !== 'long_build' && condition !== 'unknown';

    if (run.lastAction === 'escalate') {
      addFinding(findings, {
        severity: 'warning',
        code: 'run_escalated',
        runId: run.runId,
        message: `Run "${run.runId}" was recorded as escalated by watchdog condition "${condition}"; no automatic retry, reassignment or kill was performed.`,
        recommendationCode: 'review_escalation',
      });
    }
    if (UNSAFE_SIDE_EFFECT_STATES.has(run.sideEffectState)) {
      addFinding(findings, {
        severity: 'warning',
        code: 'side_effects_unreconciled',
        runId: run.runId,
        message: `Run "${run.runId}" has side-effect state "${run.sideEffectState}".`,
        recommendationCode: 'reconcile_side_effects',
      });
    }
    if (stale) {
      addFinding(findings, {
        severity: 'warning',
        code: 'observation_stale',
        runId: run.runId,
        message: `The last watchdog observation for run "${run.runId}" is ${ageMs}ms old (staleness threshold ${staleAfterMs}ms).`,
        recommendationCode: 'refresh_observation',
      });
    }
    if (run.lastDecision?.checkpointRecommended === true && run.lastDecision?.checkpointAvailable === false) {
      addFinding(findings, {
        severity: 'warning',
        code: 'checkpoint_not_observed',
        runId: run.runId,
        message: `The last watchdog decision for run "${run.runId}" recommends a checkpoint that the observation did not include.`,
        recommendationCode: 'capture_checkpoint',
      });
    }
    if (adverseCondition && run.lastAction !== 'escalate') {
      addFinding(findings, {
        severity: 'info',
        code: 'adverse_condition_observed',
        runId: run.runId,
        message: `Run "${run.runId}" last condition is "${condition}" (recorded action "${run.lastAction}").`,
        recommendationCode: 'inspect_run_evidence',
      });
    }

    return {
      ...run,
      ageMs,
      stale,
      durableRecovery: linked ? {
        checkpointId: linked.checkpointId,
        status: linked.status,
        verified: linked.verified,
        fenceEpoch: linked.fenceEpoch,
        ownerWorker: linked.ownerWorker,
      } : null,
    };
  });

  const checkpoints = boundedCheckpoints.map((checkpoint) => {
    const ageMs = checkpoint.updatedAt === null ? null : Math.max(0, nowMs - checkpoint.updatedAt);
    if (!checkpoint.verified) {
      addFinding(findings, {
        severity: 'critical',
        code: 'checkpoint_integrity_failed',
        checkpointId: checkpoint.checkpointId,
        message: `Recovery checkpoint "${checkpoint.checkpointId}" failed read-only verification (${checkpoint.verifyReason ?? 'unknown'}).`,
        recommendationCode: 'do_not_resume_checkpoint',
      });
    }
    if (checkpoint.status === 'open') {
      if (checkpoint.fenceEpoch === null || checkpoint.fenceEpoch < 1) {
        addFinding(findings, {
          severity: 'warning',
          code: 'checkpoint_unfenced',
          checkpointId: checkpoint.checkpointId,
          message: `Open recovery checkpoint "${checkpoint.checkpointId}" has no fence epoch; ownership has never been claimed.`,
          recommendationCode: 'do_not_assume_owned',
        });
      }
      if (checkpoint.ownerWorker === null) {
        addFinding(findings, {
          severity: 'warning',
          code: 'checkpoint_without_owner',
          checkpointId: checkpoint.checkpointId,
          message: `Open recovery checkpoint "${checkpoint.checkpointId}" has no recorded owner worker.`,
          recommendationCode: 'inspect_checkpoint_ownership',
        });
      }
      if (checkpoint.promptRunId !== null && checkpoint.promptRunExists === false) {
        addFinding(findings, {
          severity: 'warning',
          code: 'checkpoint_prompt_run_missing',
          checkpointId: checkpoint.checkpointId,
          message: `Recovery checkpoint "${checkpoint.checkpointId}" references prompt run "${checkpoint.promptRunId}", which is not present in prompt_runs.`,
          recommendationCode: 'inspect_checkpoint_run_link',
        });
      }
      if (checkpoint.promptRunExists === true && checkpoint.promptRunStatus !== null
        && TERMINAL_PROMPT_STATUSES.has(checkpoint.promptRunStatus)) {
        addFinding(findings, {
          severity: 'warning',
          code: 'terminal_run_with_open_checkpoint',
          checkpointId: checkpoint.checkpointId,
          message: `Prompt run "${checkpoint.promptRunId}" is ${checkpoint.promptRunStatus} but its recovery checkpoint "${checkpoint.checkpointId}" is still open.`,
          recommendationCode: 'review_terminal_checkpoint',
        });
      }
    }
    return { ...checkpoint, ageMs };
  });

  findings.sort((a, b) => (SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])
    || compareText(a.code, b.code)
    || compareText(a.runId ?? '', b.runId ?? '')
    || compareText(a.checkpointId ?? '', b.checkpointId ?? ''));

  const bySeverity = { critical: 0, warning: 0, info: 0 };
  for (const finding of findings) bySeverity[finding.severity] += 1;

  const actions = new Map();
  for (const finding of findings) {
    const code = finding.recommendation.code;
    if (!actions.has(code)) {
      actions.set(code, {
        code,
        text: finding.recommendation.text,
        highestSeverity: finding.severity,
        automatic: false,
      });
    }
  }
  const recommendedOwnerActions = [...actions.values()].sort((a, b) => (SEVERITY_RANK[b.highestSeverity] - SEVERITY_RANK[a.highestSeverity])
    || compareText(a.code, b.code));

  const truncated = runsTruncated || checkpointsTruncated;
  const hasInputs = runs.length > 0 || checkpoints.length > 0;
  const highestSeverity = findings.length > 0 ? findings[0].severity : null;
  const status = !hasInputs ? 'no_observations' : (bySeverity.critical + bySeverity.warning > 0 ? 'attention' : 'nominal');

  return {
    schema: RELIABILITY_DIAGNOSTICS_SCHEMA,
    version: RELIABILITY_DIAGNOSTICS_VERSION,
    route: { method: 'GET', path: RELIABILITY_DIAGNOSTICS_PATH },
    readOnly: true,
    actionsAvailable: false,
    automaticActions: [],
    asOf: new Date(nowMs).toISOString(),
    nowMs,
    policy: {
      staleAfterMs,
      staleAfterRule: 'max(heartbeatTimeoutMs, noProgressTimeoutMs)',
      heartbeatTimeoutMs,
      noProgressTimeoutMs,
    },
    summary: {
      status,
      highestSeverity,
      findingCount: findings.length,
      bySeverity,
      runCount,
      reportedRunCount: runs.length,
      escalatedRunCount: runs.filter((run) => run.lastAction === 'escalate').length,
      staleObservationRunCount: runs.filter((run) => run.stale).length,
      adverseConditionRunCount: runs.filter((run) => run.lastCondition !== 'healthy'
        && run.lastCondition !== 'long_build' && run.lastCondition !== 'unknown').length,
      recoveryTablesPresent,
      totalRecoveryCheckpoints: totalCheckpoints,
      reportedRecoveryCheckpoints: checkpoints.length,
      openRecoveryCheckpoints: checkpoints.filter((checkpoint) => checkpoint.status === 'open').length,
      unverifiedRecoveryCheckpoints: checkpoints.filter((checkpoint) => !checkpoint.verified).length,
      truncated,
    },
    limits: {
      limit,
      maxLimit: RELIABILITY_DIAGNOSTICS_MAX_LIMIT,
      truncated,
      runsTruncated,
      checkpointsTruncated,
    },
    runs,
    checkpoints,
    findings,
    recommendedOwnerActions,
    limitations: LIMITATIONS,
  };
}

/**
 * Register the owner-only, GET-only diagnostics route. The existing central
 * auth gate already answers 401 for signed-out callers and 403 for a signed-in
 * non-owner on every /api/v1/v7/* route that falls through to its owner-only
 * branch; this module adds no auth bypass. No other HTTP method is registered,
 * so Hono answers 404 for owner POST/PUT/PATCH/DELETE requests.
 */
export function registerV7ReliabilityDiagnosticsRoute(app, {
  db,
  v7Runtime,
  now = () => Date.now(),
} = {}) {
  if (!app || typeof app.get !== 'function') throw new TypeError('app.get is required');
  if (!db || typeof db.prepare !== 'function') throw new TypeError('db is required');
  if (!v7Runtime || typeof v7Runtime.watchdogStatus !== 'function') throw new TypeError('v7Runtime.watchdogStatus is required');
  if (typeof now !== 'function') throw new TypeError('now must be a function');

  app.get(RELIABILITY_DIAGNOSTICS_PATH, (c) => {
    c.header('cache-control', 'no-store');
    try {
      const limit = parseReliabilityDiagnosticsLimit(c.req.query('limit'));
      if (limit === null) {
        return c.json({
          error: `limit must be an integer from 1 to ${RELIABILITY_DIAGNOSTICS_MAX_LIMIT}`,
          code: 'reliability/invalid-limit',
        }, 400);
      }
      const watchdog = v7Runtime.watchdogStatus({ eventLimit: 1 });
      const recovery = readRecoverySnapshot(db, { limit });
      return c.json(buildReliabilityDiagnostics({ now: now(), watchdog, recovery, limit }));
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      const code = typeof error?.code === 'string' ? error.code : 'reliability/unavailable';
      return c.json({ error: 'reliability diagnostics unavailable', code }, status);
    }
  });
}
